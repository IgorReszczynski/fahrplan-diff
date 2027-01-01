import argparse
import json
import sys
from pathlib import Path

import duckdb

sys.path.insert(0, str(Path(__file__).parent))
from raw_store import quoted, stored_path

FIRST_NUMBER_ABROAD = 7000


def raw_path(store, name):
    with (store / "manifest.jsonl").open(encoding="utf-8") as file:
        for entry in map(json.loads, file):
            if entry["name"] == name:
                return stored_path(store, entry).as_posix()
    raise SystemExit(f"{name} is not in {store}")


def show(con, title, query):
    result = con.execute(query)
    print(f"\n{title}\n  {[column[0] for column in result.description]}")
    for row in result.fetchall():
        print(f"  {row}")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser()
    parser.add_argument("store", type=Path)
    parser.add_argument("folder", type=Path, help="output folder of draft_coverage.py")
    parser.add_argument("register_date", help="date on which the stop register is read")
    arguments = parser.parse_args()
    folder = quoted(arguments.folder)
    con = duckdb.connect(config={"memory_limit": "1GB", "threads": 4})
    con.execute(f"CREATE VIEW line_period AS SELECT * FROM '{folder}/lines_*.parquet' WHERE in_draft")
    con.execute(
        f"""
        CREATE TEMP TABLE place AS
        SELECT number::INT AS stop_number, any_value(fsoNumber::INT) AS bfs, any_value(municipalityName) AS name,
               any_value(cantonAbbreviation) AS canton, any_value(fsoNumber::INT) < {FIRST_NUMBER_ABROAD} AS is_municipality
        FROM read_csv($register, all_varchar = true, header = true, delim = ';')
        WHERE validFrom <= $date AND validTo >= $date AND fsoNumber IS NOT NULL
        GROUP BY 1
        """,
        {"register": raw_path(arguments.store, "full-swiss-service-point.csv"), "date": arguments.register_date},
    )
    con.execute(
        f"""
        CREATE TEMP TABLE stop_period AS
        SELECT regexp_extract(filename, 'stops_([0-9a-z-]+)', 1) AS period, * EXCLUDE (filename)
        FROM read_parquet('{folder}/stops_*.parquet', filename = true)
        """
    )
    con.execute(
        """
        CREATE TEMP TABLE municipality AS
        SELECT period, bfs, any_value(name) AS name, any_value(canton) AS canton,
               sum(old_n)::BIGINT AS old_n, sum(draft_n)::BIGINT AS draft_n, sum(final_n)::BIGINT AS final_n,
               coalesce(sum(old_n) FILTER (NOT in_draft), 0) = 0 AS all_in_draft
        FROM stop_period JOIN place USING (stop_number)
        WHERE is_municipality
        GROUP BY period, bfs
        HAVING sum(old_n) > 0
        """
    )
    show(
        con,
        "stops without a municipality",
        """
        SELECT period, coalesce(name, 'not in the register') AS place, count(DISTINCT stop_number) AS stops, sum(old_n)::BIGINT AS departures
        FROM stop_period LEFT JOIN place USING (stop_number)
        WHERE is_municipality IS NOT TRUE AND period = 'year' GROUP BY ALL ORDER BY ALL
        """,
    )
    show(
        con,
        "lines of the draft: departures from stop to next stop",
        """
        SELECT period, mode, count(*) AS n_lines, sum(old_n)::BIGINT AS old_n, sum(announced)::BIGINT AS missing_in_draft,
               sum(not_real)::BIGINT AS did_not_come, round(100 * sum(not_real) / nullif(sum(announced), 0), 1) AS percent
        FROM line_period GROUP BY ALL ORDER BY ALL
        """,
    )
    show(
        con,
        "lines with a drafted loss that did not come, most first",
        """
        SELECT agency, line, line_key, mode, count(*) AS periods, sum(stop_announced)::BIGINT AS missing_in_draft, sum(stop_not_real)::BIGINT AS did_not_come
        FROM line_period WHERE period <> 'year' GROUP BY ALL HAVING sum(stop_not_real) > 0 ORDER BY did_not_come DESC, line_key LIMIT 20
        """,
    )
    show(
        con,
        "municipalities",
        """
        SELECT period, count(*) AS n, count(*) FILTER (all_in_draft) AS all_lines_in_draft,
               round(100 * sum(old_n) FILTER (all_in_draft) / sum(old_n), 1) AS percent_of_departures
        FROM municipality GROUP BY 1 ORDER BY 1
        """,
    )
    show(
        con,
        "all lines in the draft, change of at least 2 % in the draft: what came",
        """
        SELECT period, CASE WHEN draft_n < old_n THEN 'loss' ELSE 'gain' END AS draft_says, count(*) AS n,
               count(*) FILTER (CASE WHEN draft_n < old_n THEN final_n >= old_n ELSE final_n <= old_n END) AS nothing_came,
               count(*) FILTER (abs(final_n - old_n) < 0.02 * old_n OR (draft_n < old_n) <> (final_n < old_n)) AS less_than_2_percent_came
        FROM municipality WHERE all_in_draft AND abs(draft_n - old_n) >= 0.02 * old_n GROUP BY ALL ORDER BY ALL
        """,
    )
    show(
        con,
        "all lines in the draft, final timetable with at least 2 % fewer: what the draft said",
        """
        SELECT period, count(*) AS n, count(*) FILTER (draft_n >= old_n) AS draft_shows_no_loss
        FROM municipality WHERE all_in_draft AND final_n <= 0.98 * old_n GROUP BY 1 ORDER BY 1
        """,
    )
    show(
        con,
        "Thurgau, whole year, all municipalities, draft says at least 2 % fewer",
        """
        SELECT count(*) AS n, count(*) FILTER (final_n >= old_n) AS no_loss_came
        FROM municipality WHERE period = 'year' AND canton = 'TG' AND draft_n <= 0.98 * old_n
        """,
    )
    show(
        con,
        "all lines in the draft: what the draft said and what came",
        """
        SELECT period, CASE WHEN draft_n < old_n THEN 'fewer' WHEN draft_n > old_n THEN 'more' ELSE 'same' END AS draft_says,
               count(*) AS n, count(*) FILTER (final_n < old_n) AS final_fewer,
               count(*) FILTER (final_n = old_n) AS final_same, count(*) FILTER (final_n > old_n) AS final_more
        FROM municipality WHERE all_in_draft GROUP BY ALL ORDER BY ALL
        """,
    )
    show(
        con,
        "all lines in the draft, draft says fewer: by size",
        """
        SELECT period, CASE WHEN share < 0.02 THEN '1 under 2 %' WHEN share < 0.05 THEN '2 2 to 5 %' WHEN share < 0.1 THEN '3 5 to 10 %'
                            WHEN share < 0.2 THEN '4 10 to 20 %' ELSE '5 20 % and more' END AS size,
               count(*) AS n, count(*) FILTER (final_n >= old_n) AS no_loss_came
        FROM (SELECT *, (old_n - draft_n) / old_n AS share FROM municipality WHERE all_in_draft AND draft_n < old_n)
        GROUP BY ALL ORDER BY ALL
        """,
    )
    show(
        con,
        "whole year, draft says at least 2 % fewer: line with the largest drafted loss",
        f"""
        WITH affected AS (
          SELECT * FROM municipality WHERE period = 'year' AND all_in_draft AND draft_n <= 0.98 * old_n
        ),
        by_line AS (
          SELECT bfs, line_key, sum(draft_n - old_n) AS change
          FROM stop_period JOIN place USING (stop_number) SEMI JOIN affected USING (bfs)
          WHERE period = 'year' GROUP BY ALL
        ),
        main AS (SELECT * FROM by_line QUALIFY row_number() OVER (PARTITION BY bfs ORDER BY change, line_key) = 1)
        SELECT any_value(j.agency) AS agency, any_value(j.line) AS line, line_key, any_value(old_days) AS old_days,
               any_value(draft_days) AS draft_days, any_value(final_days) AS final_days, any_value(old_journeys) AS old_journeys,
               any_value(draft_journeys) AS draft_journeys, any_value(final_journeys) AS final_journeys,
               count(*) AS n, count(*) FILTER (final_n >= old_n) AS no_loss_came, string_agg(name, ', ' ORDER BY name) AS names
        FROM main JOIN affected USING (bfs) LEFT JOIN '{folder}/journeys.parquet' j USING (line_key)
        GROUP BY line_key ORDER BY no_loss_came DESC, n DESC, line_key
        """,
    )
    show(
        con,
        "lines of the old timetable with a Swiss stop",
        f"""
        SELECT mode, count(*) AS n, count(draft_journeys) AS in_draft, count(*) FILTER (draft_journeys IS NULL AND final_journeys IS NOT NULL) AS only_missing_in_draft
        FROM '{folder}/journeys.parquet' WHERE swiss_stop GROUP BY 1 ORDER BY 1
        """,
    )
