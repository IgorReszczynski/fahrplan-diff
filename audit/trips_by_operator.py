import argparse
import sys
import time
from pathlib import Path

import duckdb

sys.path.insert(0, str(Path(__file__).parent))
from trip_links import gtfs_trips, hrdf_trips

KEY = "operator, number, category, line, first_stop, first_min, last_stop, last_min"


def compare(con):
    con.execute(
        f"""
        CREATE TABLE side AS
        WITH h AS (SELECT {KEY}, sum(bit_count(days))::BIGINT AS n, bit_or(days) AS days, list(days) AS each FROM hrdf GROUP BY ALL),
        g AS (SELECT {KEY}, sum(bit_count(days))::BIGINT AS n, bit_or(days) AS days, list(days) AS each FROM gtfs GROUP BY ALL)
        SELECT {KEY}, h.n AS h, g.n AS g, h.days AS h_days, g.days AS g_days, h.each AS h_each, g.each AS g_each,
          coalesce(h.n, 0) = coalesce(bit_count(h.days), 0) AND coalesce(g.n, 0) = coalesce(bit_count(g.days), 0) AS single
        FROM h FULL JOIN g USING ({KEY})
        """
    )
    con.execute(
        f"""
        CREATE TABLE repeated AS
        WITH row AS (
          SELECT {KEY}, 1 AS h, 0 AS g, unnest(h_each) AS days FROM side WHERE NOT single
          UNION ALL SELECT {KEY}, 0, 1, unnest(g_each) FROM side WHERE NOT single
        ),
        dated AS (SELECT * EXCLUDE (days), days, unnest(range(bit_length(days)))::INT AS day FROM row)
        SELECT {KEY}, sum(least(hn, gn))::BIGINT AS equal FROM (SELECT {KEY}, day, sum(h) AS hn, sum(g) AS gn FROM dated WHERE get_bit(days, day) = 1 GROUP BY ALL) GROUP BY ALL
        """
    )
    con.execute(
        f"""
        CREATE TABLE result AS
        SELECT s.* EXCLUDE (h, g, h_each, g_each), coalesce(s.h, 0) AS h, coalesce(s.g, 0) AS g, CASE WHEN single THEN coalesce(bit_count(h_days & g_days), 0) ELSE r.equal END AS equal
        FROM side s LEFT JOIN repeated r USING ({KEY})
        """
    )


def report(con):
    con.sql("SELECT sum(h) AS hrdf_trip_dates, sum(g) AS gtfs_trip_dates, sum(equal) AS equal, sum(h) - sum(equal) AS only_hrdf, sum(g) - sum(equal) AS only_gtfs, count(DISTINCT operator) FILTER (h > 0) AS hrdf_operators, count(DISTINCT operator) FILTER (g > 0) AS gtfs_operators FROM result").show(max_width=250)
    con.sql(
        """
        SELECT count(*) AS operators, count(*) FILTER (h = equal AND g = equal) AS equal_on_every_trip_date FROM (SELECT operator, sum(h) AS h, sum(g) AS g, sum(equal) AS equal FROM result GROUP BY operator)
        """
    ).show()
    con.sql(
        """
        SELECT operator, name, sum(h) AS hrdf, sum(g) AS gtfs, sum(h) - sum(equal) AS only_hrdf, sum(g) - sum(equal) AS only_gtfs,
          coalesce(sum(h - equal) FILTER ((operator, number) IN (SELECT (operator, number) FROM several)), 0) AS only_hrdf_with_dates_per_section
        FROM result LEFT JOIN operator_name USING (operator) GROUP BY ALL HAVING only_hrdf + only_gtfs > 0 ORDER BY only_hrdf + only_gtfs DESC LIMIT 15
        """
    ).show(max_width=250)
    con.sql(
        """
        SELECT feed, count(*) AS trips, count(*) FILTER (first_min >= 1440) AS start_after_24, count(*) FILTER (last_min >= 1440) AS end_after_24, count(*) FILTER (first_min < 240) AS start_before_4,
          max(last_min) // 60 AS latest_hour, count(DISTINCT operator) FILTER (first_min >= 1440) AS operators_writing_24, count(DISTINCT operator) FILTER (first_min < 240) AS operators_writing_00
        FROM (SELECT 'hrdf' AS feed, * FROM hrdf UNION ALL SELECT 'gtfs', * FROM gtfs) GROUP BY feed ORDER BY feed DESC
        """
    ).show(max_width=250)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser()
    parser.add_argument("work", type=Path)
    parser.add_argument("hrdf")
    parser.add_argument("gtfs")
    arguments = parser.parse_args()
    started = time.perf_counter()
    path = arguments.work / f"trips_{arguments.hrdf}_{arguments.gtfs}.duckdb"
    path.unlink(missing_ok=True)
    con = duckdb.connect(str(path), config={"memory_limit": "1GB", "threads": 3, "temp_directory": str(arguments.work / "spill")})
    for name, feed, read in (("hrdf", arguments.hrdf, hrdf_trips), ("gtfs", arguments.gtfs, gtfs_trips)):
        read(con, (arguments.work / feed).as_posix())
        con.execute(f"ALTER TABLE trip RENAME TO {name}")
        for table in ("feed", "service", "link", "candidate"):
            con.execute(f"DROP TABLE {table}")
    con.execute(f"CREATE TABLE operator_name AS SELECT ltrim(operator, '0') AS operator, any_value(name) AS name FROM '{(arguments.work / arguments.gtfs / 'operator.parquet').as_posix()}' GROUP BY 1")
    base = (arguments.work / arguments.hrdf).as_posix()
    con.execute(
        f"CREATE TABLE several AS SELECT DISTINCT ltrim(operator, '0') AS operator, ltrim(number, '0') AS number FROM '{base}/trip.parquet' "
        f"SEMI JOIN (SELECT trip_id FROM '{base}/trip_dates.parquet' GROUP BY trip_id HAVING count(*) > 1) USING (trip_id)"
    )
    compare(con)
    report(con)
    con.close()
    print(f"{time.perf_counter() - started:.0f}s")
