import argparse
import sys
from pathlib import Path

import duckdb

DEFINITIONS = {
    "operator and number, stops": ("o.agency = n.agency AND o.line = n.line", "stop"),
    "operator and number, segments": ("o.agency = n.agency AND o.line = n.line", "segment"),
    "operator code and number, stops": ("o.agency_id = n.agency_id AND o.line = n.line", "stop"),
    "number and mode without operator, stops": ("o.mode = n.mode AND o.line = n.line", "stop"),
    "route key without the year, stops": ("o.line_key = n.line_key", "stop"),
}
CLASSES = """
CREATE MACRO overlap_class(j) AS
CASE WHEN j = 0 THEN '1 nothing shared' WHEN j < 0.25 THEN '2 under 0.25' WHEN j < 0.5 THEN '3 0.25 to 0.5' WHEN j < 0.75 THEN '4 0.5 to 0.75'
     WHEN j < 0.9 THEN '5 0.75 to 0.9' WHEN j < 1 THEN '6 0.9 to 1' ELSE '7 the same' END
"""


def show(con, title, query):
    result = con.execute(query)
    print(f"\n{title}\n  {[column[0] for column in result.description]}")
    for row in result.fetchall():
        print(f"  {row}")


def lines(con, out, side, feed, edition):
    base = (out / feed).as_posix()
    con.execute(
        f"""
        CREATE TEMP TABLE {side}_line AS
        SELECT line_key, line, mode, agency_id, agency,
               CASE WHEN bool_or(kind IN ('municipality', 'lake')) THEN 'switzerland' WHEN bool_or(kind = 'liechtenstein') THEN 'liechtenstein' ELSE 'abroad' END AS place
        FROM '{base}/line.parquet' JOIN '{base}/line_stop.parquet' USING (line_key)
        JOIN (SELECT number AS stop_number, kind FROM '{(out / "boundaries").as_posix()}/place.parquet' WHERE source = '{feed}' AND edition = '{edition}') USING (stop_number)
        GROUP BY ALL
        """
    )
    con.execute(f"CREATE TEMP TABLE {side}_stop AS SELECT line_key, stop_number AS part FROM '{base}/line_stop.parquet'")
    con.execute(f"CREATE TEMP TABLE {side}_segment AS SELECT line_key, (a, b) AS part FROM '{base}/line_segment.parquet'")


def overlaps(con):
    for part in ("stop", "segment"):
        con.execute(
            f"""
            CREATE TEMP TABLE {part}_overlap AS
            WITH o AS (SELECT line_key, count(*) AS n FROM old_{part} GROUP BY 1), n AS (SELECT line_key, count(*) AS n FROM new_{part} GROUP BY 1),
            shared AS (SELECT o.line_key AS old_key, n.line_key AS new_key, count(*) AS shared FROM old_{part} o JOIN new_{part} n USING (part) GROUP BY ALL)
            SELECT old_key, new_key, shared / (o.n + n.n - shared) AS overlap FROM shared JOIN o ON o.line_key = old_key JOIN n ON n.line_key = new_key
            """
        )
    con.execute("CREATE TEMP TABLE result (definition TEXT, old_key TEXT, candidates INT, overlap DOUBLE, new_key TEXT, best_overlap DOUBLE, best_key TEXT, best_is_candidate BOOLEAN)")
    for name, (condition, part) in DEFINITIONS.items():
        con.execute(
            f"""
            INSERT INTO result
            WITH candidate AS (
              SELECT o.line_key AS old_key, n.line_key AS new_key, coalesce(v.overlap, 0) AS overlap
              FROM old_line o JOIN new_line n ON {condition} LEFT JOIN {part}_overlap v ON v.old_key = o.line_key AND v.new_key = n.line_key
            ),
            same AS (SELECT old_key, count(*) AS candidates, max(overlap) AS overlap, arg_max(new_key, (overlap, new_key)) AS new_key FROM candidate GROUP BY 1),
            best AS (SELECT old_key, max(overlap) AS best_overlap, arg_max(new_key, (overlap, new_key)) AS best_key FROM {part}_overlap GROUP BY 1)
            SELECT '{name}', line_key, coalesce(candidates, 0), same.overlap, same.new_key, coalesce(best_overlap, 0), best_key, coalesce(best_overlap, 0) <= coalesce(same.overlap, -1)
            FROM old_line LEFT JOIN same ON same.old_key = line_key LEFT JOIN best ON best.old_key = line_key
            """
        )


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser()
    parser.add_argument("out", type=Path, help="tables of trip_tables.py and municipality_by_location.py")
    parser.add_argument("old")
    parser.add_argument("new")
    parser.add_argument("edition", help="boundaries that separate lines in Switzerland, in Liechtenstein and abroad")
    arguments = parser.parse_args()
    con = duckdb.connect(config={"memory_limit": "1GB", "threads": 3, "temp_directory": str(arguments.out / "spill")})
    con.execute(CLASSES)
    lines(con, arguments.out, "old", arguments.old, arguments.edition)
    lines(con, arguments.out, "new", arguments.new, arguments.edition)
    overlaps(con)
    first = next(iter(DEFINITIONS))
    con.execute(f"CREATE TEMP TABLE main AS SELECT r.*, l.* EXCLUDE (line_key) FROM result r JOIN old_line l ON l.line_key = r.old_key WHERE definition = '{first}'")
    for side in ("old", "new"):
        show(
            con,
            f"{side} file: is operator and number one line?",
            f"""
            WITH name AS (SELECT place, agency, line, count(*) AS n FROM {side}_line GROUP BY ALL)
            SELECT place, sum(n)::BIGINT AS lines, count(*) AS names, count(*) FILTER (n > 1) AS names_with_several, coalesce(sum(n) FILTER (n > 1), 0)::BIGINT AS lines_behind_them, max(n) AS most,
                   count(*) FILTER (line IS NULL OR line = '') AS without_number
            FROM name GROUP BY 1 ORDER BY lines DESC
            """,
        )
        show(
            con,
            f"{side} file: pairs of lines in Switzerland with the same operator and number, by shared stops",
            f"""
            SELECT a.mode, count(*) AS pairs, count(*) FILTER (shared IS NULL) AS no_common_stop, count(*) FILTER (shared = 1) AS one_common_stop
            FROM {side}_line a JOIN {side}_line b ON a.agency = b.agency AND a.line = b.line AND a.line_key < b.line_key
            LEFT JOIN (SELECT x.line_key AS a_key, y.line_key AS b_key, count(*) AS shared FROM {side}_stop x JOIN {side}_stop y USING (part) WHERE x.line_key < y.line_key GROUP BY ALL) s
              ON s.a_key = a.line_key AND s.b_key = b.line_key
            WHERE a.place = 'switzerland' AND b.place = 'switzerland' GROUP BY 1 ORDER BY pairs DESC
            """,
        )
    show(
        con,
        "old lines: overlap with the best new line of the same operator and number",
        """
        SELECT CASE WHEN overlap IS NULL THEN '0 no such line' ELSE overlap_class(overlap) END AS stops, count(*) FILTER (place = 'switzerland') AS switzerland,
               count(*) FILTER (place = 'switzerland' AND mode = 'bus') AS bus, count(*) FILTER (place = 'switzerland' AND mode = 'rail') AS rail, count(*) FILTER (place = 'switzerland' AND mode = 'tram') AS tram,
               count(*) FILTER (place = 'switzerland' AND mode = 'cable') AS cable, count(*) FILTER (place = 'switzerland' AND mode NOT IN ('bus', 'rail', 'tram', 'cable')) AS other,
               count(*) FILTER (place = 'liechtenstein') AS liechtenstein, count(*) FILTER (place = 'abroad') AS abroad
        FROM main GROUP BY 1 ORDER BY 1
        """,
    )
    show(
        con,
        "bus, rail and tram lines in Switzerland: how many new lines carry the same operator and number?",
        """
        SELECT CASE WHEN candidates >= 3 THEN '3 and more' ELSE candidates::TEXT END AS new_lines, count(*) AS n, count(*) FILTER (overlap = 1) AS same_stops, count(*) FILTER (overlap >= 0.5) AS half_or_more,
               count(*) FILTER (overlap = 0) AS nothing_shared, count(*) FILTER (NOT best_is_candidate) AS another_line_fits_better
        FROM main WHERE place = 'switzerland' AND mode IN ('bus', 'rail', 'tram') GROUP BY 1 ORDER BY 1
        """,
    )
    show(
        con,
        "the same question with other definitions, bus, rail and tram lines in Switzerland",
        """
        SELECT definition, count(*) AS n, count(*) FILTER (candidates = 0) AS no_such_line, count(*) FILTER (overlap = 1) AS the_same, count(*) FILTER (overlap >= 0.5) AS half_or_more,
               count(*) FILTER (overlap < 0.5) AS under_half, count(*) FILTER (overlap = 0) AS nothing_shared, count(*) FILTER (NOT best_is_candidate AND candidates > 0) AS another_line_fits_better,
               count(*) FILTER (candidates = 0 AND best_overlap >= 0.5) AS no_such_line_but_another_with_half
        FROM result JOIN old_line ON line_key = old_key WHERE place = 'switzerland' AND mode IN ('bus', 'rail', 'tram') GROUP BY 1 ORDER BY 1
        """,
    )
    show(
        con,
        "operators with the most bus, rail and tram lines in Switzerland",
        """
        SELECT agency, count(*) AS lines, count(*) FILTER (overlap = 1) AS same_stops, count(*) FILTER (overlap >= 0.5 AND overlap < 1) AS half_or_more, count(*) FILTER (overlap > 0 AND overlap < 0.5) AS under_half,
               count(*) FILTER (overlap = 0) AS nothing_shared, count(*) FILTER (candidates = 0) AS no_such_line
        FROM main WHERE place = 'switzerland' AND mode IN ('bus', 'rail', 'tram') GROUP BY 1 ORDER BY lines DESC, agency LIMIT 20
        """,
    )
    pair = """
        SELECT o.agency, o.line, o.mode, old_key, (SELECT count(*) FROM old_stop WHERE line_key = old_key) AS old_stops, main.new_key, (SELECT count(*) FROM new_stop WHERE line_key = main.new_key) AS new_stops, round(overlap, 2) AS overlap
        FROM main JOIN old_line o ON o.line_key = old_key
    """
    show(con, "ten lines that keep operator, number and stops, one per operator", f"{pair} WHERE o.place = 'switzerland' AND o.mode IN ('bus', 'rail', 'tram') AND candidates = 1 AND overlap = 1 QUALIFY row_number() OVER (PARTITION BY o.agency ORDER BY old_stops DESC, old_key) = 1 ORDER BY old_stops DESC, old_key LIMIT 10")
    show(con, "ten lines with the same operator and number and the fewest common stops, one per operator", f"{pair} WHERE o.place = 'switzerland' AND o.mode IN ('bus', 'rail', 'tram') AND candidates > 0 QUALIFY row_number() OVER (PARTITION BY o.agency ORDER BY overlap, old_stops DESC, old_key) = 1 ORDER BY overlap, old_stops DESC, old_key LIMIT 10")
    show(
        con,
        "ten lines whose stops are found again under another operator or number",
        """
        SELECT o.agency, o.line, old_key, n.agency AS new_agency, n.line AS new_line, best_key, round(best_overlap, 2) AS overlap
        FROM main JOIN old_line o ON o.line_key = old_key JOIN new_line n ON n.line_key = best_key
        WHERE o.place = 'switzerland' AND o.mode IN ('bus', 'rail', 'tram') AND candidates = 0
        QUALIFY row_number() OVER (PARTITION BY o.agency ORDER BY best_overlap DESC, old_key) = 1 ORDER BY best_overlap DESC, old_key LIMIT 10
        """,
    )
