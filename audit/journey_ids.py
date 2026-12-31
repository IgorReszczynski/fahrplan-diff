import argparse
import sys
from pathlib import Path

import duckdb


def show(con, title, query):
    result = con.execute(query)
    print(f"\n{title}\n  {[column[0] for column in result.description]}")
    for row in result.fetchall():
        print(f"  {row}")


def journeys(con, out, side, feed, edition):
    base = (out / feed).as_posix()
    con.execute(
        f"""
        CREATE TEMP TABLE {side} AS
        WITH place AS (
          SELECT line_key, CASE WHEN bool_or(kind IN ('municipality', 'lake')) THEN 'switzerland' WHEN bool_or(kind = 'liechtenstein') THEN 'liechtenstein' ELSE 'abroad' END AS place
          FROM '{base}/line_stop.parquet'
          JOIN (SELECT number AS stop_number, kind FROM '{(out / "boundaries").as_posix()}/place.parquet' WHERE source = '{feed}' AND edition = '{edition}') USING (stop_number)
          GROUP BY line_key
        )
        SELECT line_key, min(CASE place WHEN 'switzerland' THEN mode ELSE place END) AS mode, min(agency) AS agency, min(line) AS line, sjyid, fingerprint,
               first_stop, last_stop, first_dep, last_arr, list(DISTINCT trip_number) AS numbers, count(*) AS trips
        FROM '{base}/trip.parquet' JOIN '{base}/line.parquet' USING (line_key) JOIN place USING (line_key)
        GROUP BY line_key, sjyid, fingerprint, first_stop, last_stop, first_dep, last_arr
        """
    )


DEFINITIONS = {
    "same line, stops and times": "line_key, fingerprint",
    "same stops and times, on any line": "fingerprint",
    "same line, first and last stop, start and end": "line_key, first_stop, last_stop, first_dep, last_arr",
    "same trip number, line and start": "line_key, unnest(numbers), first_dep",
}


def compare(con):
    con.execute(
        """
        CREATE TEMP TABLE unchanged AS
        SELECT o.line_key, o.fingerprint, min(o.agency) AS agency, min(o.line) AS line, min(o.mode) AS mode,
               min(o.first_stop) AS first_stop, min(o.first_dep) AS first_dep,
               bool_or(o.sjyid IS NOT NULL) AND bool_or(n.sjyid IS NOT NULL) AS id_in_both,
               coalesce(bool_or(o.sjyid = n.sjyid), false) AS same_id,
               bool_or(list_has_any(o.numbers, n.numbers)) AS same_number,
               min(o.sjyid) AS old_id, min(n.sjyid) AS new_id
        FROM old o JOIN new n USING (line_key, fingerprint)
        GROUP BY o.line_key, o.fingerprint
        """
    )
    con.execute(
        """
        CREATE TEMP TABLE shared_id AS
        WITH both_files AS (
          SELECT sjyid, min(agency) AS agency, min(mode) AS mode
          FROM old SEMI JOIN new USING (sjyid) WHERE sjyid IS NOT NULL GROUP BY sjyid
        ),
        same_line AS (SELECT DISTINCT sjyid FROM old SEMI JOIN new USING (sjyid, line_key)),
        same_journey AS (SELECT DISTINCT sjyid FROM old SEMI JOIN new USING (sjyid, fingerprint)),
        ends AS (
          SELECT DISTINCT o.sjyid, min(abs(o.first_dep - n.first_dep)) AS shift
          FROM (SELECT DISTINCT sjyid, first_stop, last_stop, first_dep FROM old) o
          JOIN (SELECT DISTINCT sjyid, first_stop, last_stop, first_dep FROM new) n USING (sjyid, first_stop, last_stop)
          GROUP BY o.sjyid
        )
        SELECT b.*, s.sjyid IS NOT NULL AS same_line, j.sjyid IS NOT NULL AS same_journey, ends.shift
        FROM both_files b LEFT JOIN same_line s USING (sjyid) LEFT JOIN same_journey j USING (sjyid) LEFT JOIN ends USING (sjyid)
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
    journeys(con, arguments.out, "old", arguments.old, arguments.edition)
    journeys(con, arguments.out, "new", arguments.new, arguments.edition)
    compare(con)
    con.execute(f"CREATE TEMP TABLE names AS SELECT number, name FROM '{(arguments.out / 'boundaries').as_posix()}/register.parquet'")
    for side in ("old", "new"):
        show(
            con,
            f"{side} file: trips with an SJYID, and distinct SJYIDs that stand for more than one journey",
            f"""
            WITH ids AS (
              SELECT sjyid, min(mode) AS mode, count(DISTINCT line_key) AS lines, count(DISTINCT fingerprint) AS journeys,
                     count(DISTINCT (first_stop, last_stop)) AS ends
              FROM {side} WHERE sjyid IS NOT NULL GROUP BY sjyid
            ),
            trips AS (SELECT mode, sum(trips)::BIGINT AS trips, coalesce(sum(trips) FILTER (sjyid IS NOT NULL), 0)::BIGINT AS with_id FROM {side} GROUP BY mode)
            SELECT mode, min(trips) AS trips, min(with_id) AS with_id, count(sjyid) AS ids,
                   count(*) FILTER (journeys > 1) AS several_journeys, count(*) FILTER (ends > 1) AS several_ends, count(*) FILTER (lines > 1) AS several_lines
            FROM trips LEFT JOIN ids USING (mode) GROUP BY mode ORDER BY trips DESC
            """,
        )
    for title, places in (("lines in Switzerland", "NOT IN"), ("lines in Liechtenstein only, and abroad", "IN")):
        show(
            con,
            f"{title}: journeys that did not change, do they keep their SJYID?",
            f"""
            SELECT coalesce(mode, 'all') AS mode, count(*) AS unchanged, count(*) FILTER (id_in_both) AS id_in_both, count(*) FILTER (same_id) AS same_id,
                   round(100 * count(*) FILTER (same_id) / nullif(count(*) FILTER (id_in_both), 0), 1) AS percent, count(*) FILTER (same_number) AS same_trip_number
            FROM unchanged WHERE mode {places} ('liechtenstein', 'abroad') GROUP BY ROLLUP (mode) ORDER BY unchanged DESC, mode
            """,
        )
        show(
            con,
            f"{title}: SJYIDs that are in both files, do they name the same journey?",
            f"""
            SELECT coalesce(mode, 'all') AS mode, count(*) AS shared, count(*) FILTER (same_journey) AS same_journey, count(*) FILTER (same_line) AS same_line,
                   count(*) FILTER (shift IS NOT NULL) AS same_ends, count(*) FILTER (shift <= 600) AS same_ends_10_min,
                   round(100 * count(*) FILTER (shift <= 600) / count(*), 1) AS percent
            FROM shared_id WHERE mode {places} ('liechtenstein', 'abroad') GROUP BY ROLLUP (mode) ORDER BY shared DESC, mode
            """,
        )
    selects = " UNION ALL ".join(
        f"""
        SELECT '{name}' AS definition, count(*) AS unchanged, count(*) FILTER (len(o.ids) > 0 AND len(n.ids) > 0) AS id_in_both, count(*) FILTER (list_has_any(o.ids, n.ids)) AS same_id
        FROM (SELECT ({key}) AS journey, coalesce(list(DISTINCT sjyid) FILTER (sjyid IS NOT NULL), []) AS ids FROM old WHERE mode NOT IN ('liechtenstein', 'abroad') GROUP BY 1) o
        JOIN (SELECT ({key}) AS journey, coalesce(list(DISTINCT sjyid) FILTER (sjyid IS NOT NULL), []) AS ids FROM new WHERE mode NOT IN ('liechtenstein', 'abroad') GROUP BY 1) n USING (journey)
        """
        for name, key in DEFINITIONS.items()
    )
    show(con, "lines in Switzerland, the first question with other definitions of a journey that did not change", f"SELECT *, round(100 * same_id / nullif(id_in_both, 0), 1) AS percent FROM ({selects}) ORDER BY definition")
    show(
        con,
        "operators by the share of unchanged journeys that keep the SJYID, only operators with an SJYID in both files",
        """
        WITH operator AS (
          SELECT agency, count(*) FILTER (id_in_both) AS n, count(*) FILTER (same_id) / count(*) FILTER (id_in_both) AS share
          FROM unchanged WHERE mode NOT IN ('liechtenstein', 'abroad') GROUP BY agency HAVING count(*) FILTER (id_in_both) > 0
        )
        SELECT CASE WHEN share = 0 THEN '0 none' WHEN share < 0.05 THEN '1 under 5 %' WHEN share < 0.5 THEN '2 5 to 50 %'
                    WHEN share < 0.95 THEN '3 50 to 95 %' WHEN share < 1 THEN '4 95 to 100 %' ELSE '5 all' END AS keep_the_id,
               count(*) AS operators, sum(n)::BIGINT AS unchanged, count(*) FILTER (n >= 100) AS operators_100_or_more, sum(n) FILTER (n >= 100)::BIGINT AS their_unchanged,
               string_agg(agency, '; ' ORDER BY n DESC, agency) FILTER (n >= 100) AS names_100_or_more
        FROM operator GROUP BY 1 ORDER BY 1
        """,
    )
    show(
        con,
        "operators with the most unchanged journeys",
        """
        SELECT u.agency, count(*) AS unchanged, count(*) FILTER (id_in_both) AS id_in_both, count(*) FILTER (same_id) AS same_id,
               round(100 * count(*) FILTER (same_id) / nullif(count(*) FILTER (id_in_both), 0), 1) AS percent,
               min(s.shared) AS shared_ids, min(s.same) AS same_ends_10_min
        FROM unchanged u LEFT JOIN (SELECT agency, count(*) AS shared, count(*) FILTER (shift <= 600) AS same FROM shared_id GROUP BY 1) s ON s.agency = u.agency
        GROUP BY u.agency ORDER BY id_in_both DESC, u.agency LIMIT 60
        """,
    )
    show(
        con,
        "operators whose shared SJYIDs name another journey: other ends, or more than 10 minutes apart",
        """
        SELECT agency, count(*) AS shared, count(*) FILTER (shift IS NULL OR shift > 600) AS other_journey
        FROM shared_id GROUP BY 1 HAVING other_journey > 0 ORDER BY other_journey DESC, agency LIMIT 15
        """,
    )
    clock = "printf('%02d:%02d', first_dep // 3600, first_dep // 60 % 60)"
    show(
        con,
        "ten unchanged journeys with another SJYID, one per operator",
        f"""
        SELECT agency, line, line_key, name AS first_stop, {clock} AS departure, old_id, new_id FROM unchanged LEFT JOIN names ON number = first_stop WHERE id_in_both AND NOT same_id AND mode <> 'abroad'
        QUALIFY row_number() OVER (PARTITION BY agency ORDER BY line_key, first_dep, first_stop, fingerprint) = 1 ORDER BY count(*) OVER (PARTITION BY agency) DESC, agency LIMIT 10
        """,
    )
    show(
        con,
        "ten SJYIDs that name another journey, one per operator",
        """
        WITH other AS (
          SELECT * FROM shared_id WHERE (shift IS NULL OR shift > 600) AND mode <> 'abroad'
          QUALIFY row_number() OVER (PARTITION BY agency ORDER BY sjyid) = 1 ORDER BY count(*) OVER (PARTITION BY agency) DESC, agency LIMIT 10
        ),
        side AS (
          SELECT sjyid, 'old' AS file, line, first_stop, last_stop, first_dep FROM old UNION ALL SELECT sjyid, 'new', line, first_stop, last_stop, first_dep FROM new
        )
        SELECT other.agency, sjyid, file, arg_min((line, a.name, b.name, printf('%02d:%02d', first_dep // 3600, first_dep // 60 % 60)), first_dep) AS journey
        FROM other JOIN side USING (sjyid) LEFT JOIN names a ON a.number = first_stop LEFT JOIN names b ON b.number = last_stop GROUP BY ALL ORDER BY sjyid, file DESC
        """,
    )
