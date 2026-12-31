import argparse
import sys
from pathlib import Path

import duckdb

BUS = "('B', 'BN', 'EXB', 'RUB', 'EV', 'CAR')"


def report(con, base):
    con.execute(f"CREATE OR REPLACE TEMP TABLE code AS SELECT operator, kind, coalesce(code, '') AS code, n FROM '{base}/code.parquet'")
    con.execute(f"CREATE OR REPLACE TEMP TABLE trip AS SELECT * FROM '{base}/trip.parquet'")
    con.execute(f"CREATE OR REPLACE TEMP TABLE mode AS SELECT operator, CASE WHEN count(*) FILTER (category IN {BUS}) * 2 > count(*) THEN 'bus' ELSE 'other' END AS mode FROM trip GROUP BY operator")
    print(f"== {base}")
    con.sql("SELECT kind, sum(n) AS lines FROM code WHERE code = '' GROUP BY kind ORDER BY lines DESC").show()
    con.sql(
        """
        SELECT count(*) AS trips, count(DISTINCT operator) AS operators, count(DISTINCT (operator, number)) AS operator_and_number, count(sjyid) AS with_jy, count(DISTINCT sjyid) AS different_jy,
          count(further) AS with_cycle, count(*) FILTER (first_min >= 1440) AS start_after_24, count(*) FILTER (last_min >= 1440) AS end_after_24, count(*) FILTER (last_min < first_min) AS end_before_start
        FROM trip
        """
    ).show(max_width=250)
    con.sql(
        """
        SELECT code, sum(n) FILTER (mode = 'bus') AS trips_of_bus_operators, count(DISTINCT operator) FILTER (mode = 'bus') AS bus_operators, sum(n) FILTER (mode = 'other') AS trips_of_others, count(DISTINCT operator) FILTER (mode = 'other') AS others
        FROM code JOIN mode USING (operator) WHERE n > 0 AND code IN ('PF', 'JY', 'X', 'XR', 'SD', 'cycle', 'several dates', 'several lines', 'several categories', 'no line', 'starts after 24:00', 'ends after 24:00') GROUP BY code ORDER BY code
        """
    ).show(max_width=250)
    con.sql(
        f"""
        WITH name AS (SELECT operator, any_value(name) AS name FROM '{base}/operator.parquet' GROUP BY operator)
        SELECT operator, name, max(n) FILTER (kind = '*Z' AND code = '') AS trips, sum(n) FILTER (code = 'PF') AS pf, sum(n) FILTER (code = 'JY') AS jy, sum(n) FILTER (code IN ('X', 'XR')) AS on_request,
          sum(n) FILTER (code = 'SD') AS alighting_only, sum(n) FILTER (code = 'cycle') AS cycles, sum(n) FILTER (code = 'starts after 24:00') AS after_24
        FROM code LEFT JOIN name USING (operator) GROUP BY ALL ORDER BY trips DESC
        """
    ).show(max_rows=30, max_width=250)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser()
    parser.add_argument("work", type=Path)
    parser.add_argument("feeds", nargs="+")
    arguments = parser.parse_args()
    con = duckdb.connect(config={"memory_limit": "1GB", "threads": 3})
    for feed in arguments.feeds:
        report(con, (arguments.work / feed).as_posix())
