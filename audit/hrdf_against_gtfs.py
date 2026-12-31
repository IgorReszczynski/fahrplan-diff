import argparse
import sys
import time
from pathlib import Path

import duckdb

PLACE = "operator, category, line, stop, date, minute"
CONTENT = "wait, board, alight, goes_on"
PARTS = 8
STRIP = "CASE WHEN {line} LIKE {category} || '%' THEN trim(substr({line}, length({category}) + 1)) ELSE {line} END"
DEPARTURE = "board AND goes_on"


def read_hrdf(con, base):
    line = STRIP.format(line="coalesce(n.name, c.line, '')", category="c.category")
    con.execute(
        f"""
        CREATE TABLE hrdf_run AS
        WITH bit AS (SELECT service, first_date, bits, unnest(range(length(bits)))::INT AS day FROM '{base}/service.parquet'),
        running AS (SELECT service, first_date + day AS date FROM bit WHERE bits[day + 1] = '1')
        SELECT DISTINCT trip_id, begin_at, end_at, date
        FROM '{base}/trip_dates.parquet' SEMI JOIN '{base}/call.parquet' USING (trip_id) JOIN running USING (service)
        """
    )
    con.execute(
        f"""
        CREATE TABLE hrdf_call AS
        SELECT trip_id, ltrim(t.number, '0') AS number, ltrim(t.operator, '0') AS operator, c.category, {line} AS line, c.stop, c.seq,
          coalesce(c.dep_min, c.arr_min) + k * coalesce(t.interval_min, 0) AS clock, coalesce(c.dep_min - c.arr_min, 0) AS wait,
          c.board, c.alight, c.seq < t.calls - 1 AS goes_on, c.on_request, t.first_min, t.last_min
        FROM '{base}/call.parquet' c
        JOIN (SELECT *, unnest(range(coalesce(further, 0) + 1))::INT AS k FROM '{base}/trip.parquet') t USING (trip_id)
        LEFT JOIN '{base}/line_name.parquet' n ON n.line = c.line
        SEMI JOIN '{base}/canton_stop.parquet' s ON s.stop = c.stop
        WHERE NOT c.passes
        """
    )
    con.execute(
        """
        CREATE TABLE hrdf AS
        SELECT DISTINCT trip_id, seq, number, operator, category, line, stop, r.date + (clock // 1440)::INT AS date, (clock % 1440)::INT AS minute,
          wait, board, alight, goes_on, on_request,
          last_min < first_min AS backwards
        FROM hrdf_call c JOIN hrdf_run r USING (trip_id)
        WHERE c.seq >= r.begin_at AND (c.seq < r.end_at OR c.seq = r.end_at AND NOT c.goes_on)
        """
    )


def read_gtfs(con, base):
    line = STRIP.format(line="t.line", category="t.category")
    con.execute(
        f"""
        CREATE TABLE gtfs_call AS
        WITH frequency AS (SELECT trip_id, unnest(range(start_s, end_s, headway_s)) AS begin_s FROM '{base}/frequency.parquet')
        SELECT trip_id, ltrim(t.number, '0') AS number, t.operator, t.category, {line} AS line, c.stop, c.seq,
          (c.dep_s + coalesce(f.begin_s - t.first_s, 0)) // 60 AS clock, CASE WHEN c.seq IN (c.first_seq, c.last_seq) THEN 0 ELSE (c.dep_s - c.arr_s) // 60 END AS wait,
          c.board AND c.seq < c.last_seq AS board, c.alight AND c.seq > c.first_seq AS alight, c.seq < c.last_seq AS goes_on, t.service
        FROM (SELECT *, min(seq) OVER (PARTITION BY trip_id) AS first_seq, max(seq) OVER (PARTITION BY trip_id) AS last_seq FROM '{base}/call.parquet') c
        JOIN '{base}/trip.parquet' t USING (trip_id)
        LEFT JOIN frequency f USING (trip_id)
        SEMI JOIN '{base}/canton_stop.parquet' s ON s.stop = c.stop
        WHERE c.board OR c.alight
        """
    )
    con.execute(
        f"""
        CREATE TABLE gtfs AS
        SELECT trip_id, seq, number, operator, category, line, stop, s.date + (clock // 1440)::INT AS date, (clock % 1440)::INT AS minute,
          wait::INT AS wait, board, alight, goes_on
        FROM gtfs_call JOIN '{base}/service.parquet' s USING (service)
        """
    )


def compare(con):
    con.execute("CREATE TABLE total (operator TEXT, category TEXT, line TEXT, stop INT, date DATE, h INT, g INT, equal INT, equal_with_number INT)")
    con.execute(f"CREATE TABLE difference AS SELECT number, {PLACE}, 0 AS h, 0 AS g FROM hrdf LIMIT 0")
    con.execute("CREATE TABLE content (h BIGINT, g BIGINT, equal BIGINT)")
    for part in range(PARTS):
        con.execute(
            f"""
            CREATE OR REPLACE TEMP TABLE part AS
            SELECT number, {PLACE}, {CONTENT}, sum(h)::INT AS h, sum(g)::INT AS g
            FROM (
              SELECT number, {PLACE}, {CONTENT}, 1 AS h, 0 AS g FROM hrdf WHERE stop % {PARTS} = {part}
              UNION ALL SELECT number, {PLACE}, {CONTENT}, 0, 1 FROM gtfs WHERE stop % {PARTS} = {part}
            )
            GROUP BY ALL
            """
        )
        con.execute("INSERT INTO content SELECT sum(h), sum(g), sum(least(h, g)) FROM part")
        con.execute(f"CREATE OR REPLACE TEMP TABLE departure AS SELECT number, {PLACE}, sum(h)::INT AS h, sum(g)::INT AS g FROM part WHERE {DEPARTURE} GROUP BY ALL")
        con.execute("INSERT INTO difference SELECT * FROM departure WHERE h <> g")
        con.execute(
            f"""
            INSERT INTO total
            SELECT operator, category, line, stop, date, sum(h), sum(g), sum(least(h, g)), sum(same)
            FROM (SELECT {PLACE}, sum(h) AS h, sum(g) AS g, sum(least(h, g)) AS same FROM departure GROUP BY ALL)
            GROUP BY ALL
            """
        )


def causes(con):
    con.execute(
        """
        CREATE TABLE cause AS
        WITH row AS (
          SELECT *, CASE WHEN h > g THEN 'hrdf' ELSE 'gtfs' END AS only_in, abs(h - g) AS departures FROM difference
        ),
        other AS (
          SELECT 'gtfs' AS only_in, * EXCLUDE (on_request, backwards) FROM hrdf SEMI JOIN difference USING (number, operator)
          UNION ALL SELECT 'hrdf', * FROM gtfs SEMI JOIN difference USING (number, operator)
        ),
        known AS (SELECT DISTINCT only_in, number, operator FROM other),
        seen AS (
          SELECT r.only_in, r.number, r.operator, r.category, r.line, r.stop, r.date, r.minute, r.departures,
            count(o.number) FILTER (o.minute = r.minute AND NOT o.board) AS banned,
            count(o.number) FILTER (o.minute = r.minute AND o.board) AS other_line,
            count(o.number) FILTER (o.minute <> r.minute) AS other_minute
          FROM row r LEFT JOIN other o ON o.only_in = r.only_in AND o.number = r.number AND o.operator = r.operator AND o.stop = r.stop AND o.date = r.date AND o.goes_on
          GROUP BY ALL
        ),
        flagged AS (SELECT DISTINCT number, operator, stop, date, minute FROM hrdf WHERE on_request AND NOT board),
        reverse AS (SELECT DISTINCT number, operator, stop, date, minute, 1 AS found FROM hrdf WHERE backwards)
        SELECT s.* EXCLUDE (banned, other_line, other_minute),
          CASE
            WHEN banned > 0 AND only_in = 'gtfs' AND f.number IS NOT NULL THEN 'HRDF: alighting only, on request. GTFS: boarding allowed'
            WHEN only_in = 'hrdf' AND b.found = 1 THEN 'HRDF: trip arrives before it leaves, the clock goes back. GTFS: no such trip'
            WHEN banned > 0 THEN 'boarding allowed in one file only'
            WHEN other_line > 0 THEN 'same trip, other line or number of rows'
            WHEN other_minute > 0 THEN 'same trip, other minute'
            WHEN k.number IS NULL THEN 'trip number only in one file'
            ELSE 'trip not on this date or not at this stop'
          END AS cause
        FROM seen s
        LEFT JOIN flagged f USING (number, operator, stop, date, minute)
        LEFT JOIN reverse b USING (number, operator, stop, date, minute)
        LEFT JOIN known k USING (only_in, number, operator)
        """
    )


def report(con):
    con.sql("SELECT sum(h) AS hrdf, sum(g) AS gtfs, sum(equal) AS equal, sum(equal_with_number) AS equal_with_trip_number, sum(h) - sum(equal) AS only_hrdf, sum(g) - sum(equal) AS only_gtfs FROM total").show()
    con.sql("SELECT sum(h) AS hrdf_calls, sum(g) AS gtfs_calls, sum(equal) AS equal_in_every_field, sum(h) - sum(equal) AS only_hrdf, sum(g) - sum(equal) AS only_gtfs FROM content").show()
    con.sql(
        """
        SELECT 'stops with a departure' AS what, count(DISTINCT stop) FILTER (h > 0) AS hrdf, count(DISTINCT stop) FILTER (g > 0) AS gtfs, count(DISTINCT stop) FILTER (h > 0 AND g > 0) AS both FROM total
        UNION ALL SELECT 'lines', count(DISTINCT (operator, category, line)) FILTER (h > 0), count(DISTINCT (operator, category, line)) FILTER (g > 0), count(DISTINCT (operator, category, line)) FILTER (h > 0 AND g > 0) FROM total
        UNION ALL SELECT 'stop and date', count(*) FILTER (h > 0), count(*) FILTER (g > 0), count(*) FILTER (h = g AND h = equal) FROM (SELECT stop, date, sum(h) AS h, sum(g) AS g, sum(equal) AS equal FROM total GROUP BY ALL)
        UNION ALL SELECT 'line, stop and date', count(*) FILTER (h > 0), count(*) FILTER (g > 0), count(*) FILTER (h = g AND h = equal) FROM total
        """
    ).show()
    con.sql("SELECT only_in, cause, category, line, sum(departures) AS departures, count(DISTINCT date) AS dates, min(date) AS first, max(date) AS last, count(DISTINCT stop) AS stops FROM cause GROUP BY ALL ORDER BY departures DESC").show(max_rows=60, max_width=250)
    con.sql(
        """
        SELECT on_request, count(*) AS hrdf_calls_without_boarding, (SELECT count(*) FROM gtfs WHERE goes_on AND NOT board) AS all_gtfs_calls_without_boarding
        FROM hrdf WHERE goes_on AND NOT board GROUP BY on_request ORDER BY on_request
        """
    ).show(max_width=250)


def examples(con, base):
    con.execute(f"CREATE TEMP TABLE name AS SELECT stop, min(name) AS name FROM '{base}/stop.parquet' GROUP BY stop")
    shown = "date, printf('%02d:%02d', minute // 60, minute % 60) AS time, name AS stop, category, line, number AS trip"
    print("ten departures that are in both files, drawn by a hash")
    con.sql(f"SELECT {shown} FROM (SELECT DISTINCT number, {PLACE} FROM hrdf WHERE {DEPARTURE} AND date BETWEEN DATE '2027-03-08' AND DATE '2027-03-14') ANTI JOIN difference USING (number, {PLACE}) JOIN name USING (stop) ORDER BY hash(number, stop, date, minute) LIMIT 10").show(max_width=250)
    print("ten departures of every cause")
    con.sql(f"SELECT only_in, cause, {shown} FROM cause JOIN name USING (stop) QUALIFY row_number() OVER (PARTITION BY only_in, cause ORDER BY hash(number, stop, date)) <= 10 ORDER BY only_in, cause, date, minute").show(max_rows=100, max_width=250)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser()
    parser.add_argument("work", type=Path)
    parser.add_argument("hrdf")
    parser.add_argument("gtfs")
    parser.add_argument("--examples", action="store_true")
    arguments = parser.parse_args()
    path = arguments.work / f"{arguments.hrdf}_{arguments.gtfs}.duckdb"
    path.unlink(missing_ok=True)
    con = duckdb.connect(str(path), config={"memory_limit": "1GB", "threads": 3, "temp_directory": str(arguments.work / "spill")})
    con.execute("SET preserve_insertion_order = false")
    started = time.perf_counter()
    read_hrdf(con, (arguments.work / arguments.hrdf).as_posix())
    read_gtfs(con, (arguments.work / arguments.gtfs).as_posix())
    compare(con)
    causes(con)
    report(con)
    if arguments.examples:
        examples(con, (arguments.work / arguments.gtfs).as_posix())
    con.close()
    print(f"{time.perf_counter() - started:.0f}s")
