import argparse
import sys
import time
from pathlib import Path

import duckdb

STRIP = "CASE WHEN {line} LIKE {category} || '%' THEN trim(substr({line}, length({category}) + 1)) ELSE {line} END"
MODE = "CASE WHEN {0} IN ('B', 'BN', 'EXB', 'RUB', 'EV', 'CAR', 'BP') THEN 'bus' WHEN {0} = 'T' THEN 'tram' WHEN {0} IN ('BAT', 'FAE') THEN 'ship' WHEN {0} IN ('FUN', 'GB', 'PB', 'SL', 'CC', 'ASC') THEN 'cable' ELSE 'rail' END"
KEY = "operator_1, number_1, operator_2, number_2, stop, last_min, first_min, shift"


def hrdf_trips(con, base):
    line = STRIP.format(line="coalesce(n.name, t.line, '')", category="t.category")
    con.execute(f"CREATE TABLE feed AS SELECT min(first_date) AS first_date, max(length(bits)) AS days FROM '{base}/service.parquet'")
    con.execute(f"CREATE TABLE service AS SELECT service, bits::BIT AS days FROM '{base}/service.parquet'")
    con.execute(
        f"""
        CREATE TABLE trip AS
        SELECT t.trip_id::TEXT AS trip_id, ltrim(t.number, '0') AS number, ltrim(t.operator, '0') AS operator, t.category, {line} AS line, first_stop, first_min, last_stop, last_min,
          bit_or(s.days) AS days, bit_or(s.days) FILTER (d.begin_at = 0) AS days_first, bit_or(s.days) FILTER (d.end_at = t.calls - 1) AS days_last
        FROM '{base}/trip.parquet' t JOIN '{base}/trip_dates.parquet' d USING (trip_id) JOIN service s ON s.service = d.service
        LEFT JOIN '{base}/line_name.parquet' n ON n.line = t.line
        GROUP BY ALL
        """
    )
    con.execute(
        f"""
        CREATE TABLE link AS
        SELECT row_number() OVER () AS link, ltrim(number_1, '0') AS number_1, ltrim(operator_1, '0') AS operator_1, stop_1,
          ltrim(number_2, '0') AS number_2, ltrim(operator_2, '0') AS operator_2, stop_2, s.days
        FROM '{base}/link.parquet' JOIN service s USING (service)
        """
    )
    con.execute(
        """
        CREATE TABLE candidate AS
        SELECT l.link, l.stop_1 AS stop, l.days AS link_days, a.trip_id AS trip_1, b.trip_id AS trip_2
        FROM link l
        LEFT JOIN trip a ON a.number = l.number_1 AND a.operator = l.operator_1 AND a.last_stop = l.stop_1
        LEFT JOIN trip b ON b.number = l.number_2 AND b.operator = l.operator_2 AND b.first_stop = l.stop_2
        """
    )


def gtfs_trips(con, base):
    line = STRIP.format(line="t.line", category="t.category")
    con.execute(f"CREATE TABLE feed AS SELECT min(date) AS first_date, (max(date) - min(date) + 1)::INT AS days FROM '{base}/service.parquet'")
    size = con.execute("SELECT days FROM feed").fetchone()[0]
    con.execute(f"CREATE TABLE service AS SELECT service, bitstring_agg((date - first_date)::INT, 0, {size - 1}) AS days FROM '{base}/service.parquet', feed GROUP BY service")
    con.execute(
        f"""
        CREATE TABLE trip AS
        SELECT t.trip_id, ltrim(t.number, '0') AS number, t.operator, t.category, {line} AS line, first_stop, first_s // 60 AS first_min, last_stop, last_s // 60 AS last_min,
          s.days, s.days AS days_first, s.days AS days_last
        FROM '{base}/trip.parquet' t JOIN service s USING (service)
        """
    )
    con.execute(f"CREATE TABLE link AS SELECT row_number() OVER () AS link, * FROM '{base}/transfer.parquet' WHERE kind = 4")
    con.execute(
        f"""
        CREATE TABLE candidate AS
        SELECT l.link, a.last_stop AS stop, CASE WHEN l.service IS NULL OR l.service = '' THEN ~set_bit(repeat('0', {size})::BIT, 0, 0) ELSE s.days END AS link_days,
          a.trip_id AS trip_1, b.trip_id AS trip_2
        FROM link l LEFT JOIN trip a ON a.trip_id = l.trip_1 LEFT JOIN trip b ON b.trip_id = l.trip_2 AND b.first_stop = a.last_stop
        LEFT JOIN service s ON s.service = l.service
        """
    )


def pairs(con):
    con.execute(
        """
        CREATE TABLE pair AS
        SELECT c.link, c.stop, c.trip_1, c.trip_2, a.number AS number_1, a.operator AS operator_1, a.category AS category_1, a.line AS line_1, a.last_min, a.first_stop AS from_stop,
          b.number AS number_2, b.operator AS operator_2, b.category AS category_2, b.line AS line_2, b.first_min, b.last_stop AS to_stop,
          CASE WHEN b.first_min < a.last_min AND b.first_min + 1440 - a.last_min < a.last_min - b.first_min THEN 1 ELSE 0 END AS shift,
          c.link_days & a.days_last & (CASE WHEN shift = 1 THEN b.days_first << 1 ELSE b.days_first END) AS days
        FROM candidate c JOIN trip a ON a.trip_id = c.trip_1 JOIN trip b ON b.trip_id = c.trip_2
        """
    )
    con.execute(
        """
        CREATE TABLE used AS
        SELECT DISTINCT ON (trip_1, trip_2, shift) * REPLACE (all_days AS days)
        FROM (SELECT *, bit_or(days) OVER (PARTITION BY trip_1, trip_2, shift) AS all_days FROM pair WHERE bit_count(days) > 0 AND first_min + 1440 * shift >= last_min)
        """
    )
    con.execute(
        f"""
        CREATE TABLE fork AS
        WITH side AS (
          SELECT 'split' AS kind, (operator_1, number_1, last_min)::TEXT AS here, stop, {MODE.format('category_1')} AS mode, (operator_2, number_2, first_min + 1440 * shift)::TEXT AS there, to_stop AS far_stop, days FROM used
          UNION ALL
          SELECT 'join', (operator_2, number_2, first_min + 1440 * shift)::TEXT, stop, {MODE.format('category_2')}, (operator_1, number_1, last_min)::TEXT, from_stop, days FROM used
        ),
        many AS (SELECT * FROM side WHERE (kind, here, stop) IN (SELECT (kind, here, stop) FROM side GROUP BY kind, here, stop HAVING count(DISTINCT there) > 1)),
        dated AS (SELECT * EXCLUDE (days), unnest(range(bit_length(days)))::INT AS day, days FROM many)
        SELECT kind, here, stop, any_value(mode) AS mode, day, count(DISTINCT there) AS others, count(DISTINCT far_stop) AS far_stops
        FROM dated WHERE get_bit(days, day) = 1 GROUP BY kind, here, stop, day HAVING count(DISTINCT there) > 1
        """
    )


def report(con, name, canton):
    place = f"SEMI JOIN '{canton}' c USING (stop)"
    print(f"== {name}")
    con.sql(
        """
        SELECT (SELECT count(*) FROM link) AS links, count(DISTINCT link) FILTER (trip_1 IS NULL OR trip_2 IS NULL) AS without_trip,
          (SELECT count(DISTINCT link) FROM pair WHERE bit_count(days) > 0) AS with_a_common_date,
          (SELECT count(*) FROM pair WHERE bit_count(days) > 0 AND first_min + 1440 * shift < last_min) AS pairs_leaving_before_arrival,
          (SELECT count(*) FROM used) AS trip_pairs, (SELECT count(*) FROM trip) AS trips, (SELECT sum(bit_count(days)) FROM trip) AS trip_dates
        FROM candidate
        """
    ).show(max_width=250)
    for label, limit in (("all stops", ""), ("Thurgau", place)):
        con.sql(
            f"""
            SELECT '{label}' AS place, CASE WHEN operator_1 = operator_2 AND category_1 = category_2 AND line_1 = line_2 THEN 'same line' WHEN operator_1 = operator_2 THEN 'other line, same operator' ELSE 'other operator' END AS continues_as,
              {MODE.format('category_1')} AS mode, count(*) AS trip_pairs, sum(bit_count(days)) AS pair_dates, sum(bit_count(days)) FILTER (to_stop = from_stop) AS back_to_its_start, count(DISTINCT stop) AS stops
            FROM used {limit} GROUP BY ALL ORDER BY pair_dates DESC
            """
        ).show()
        con.sql(
            f"""
            SELECT '{label}' AS place, kind, mode, count(*) AS arrivals_or_departures, count(*) FILTER (far_stops > 1) AS with_different_ends, count(DISTINCT (here, stop)) AS trip_numbers, max(others) AS most
            FROM fork {limit} GROUP BY ALL ORDER BY kind, arrivals_or_departures DESC
            """
        ).show()
    con.sql("SELECT shift, count(*) AS trip_pairs, min(first_min + 1440 * shift - last_min) AS shortest_wait, median(first_min + 1440 * shift - last_min) AS median_wait, max(first_min + 1440 * shift - last_min) AS longest_wait FROM used GROUP BY 1 ORDER BY 1").show()


def examples(con, stops, canton):
    con.execute(f"CREATE TEMP TABLE name AS SELECT stop, min(name) AS name FROM '{stops}' GROUP BY stop")
    con.execute("CREATE TEMP MACRO clock(m) AS printf('%02d:%02d', m // 60, m % 60)")
    con.execute(
        """
        CREATE TEMP TABLE shown AS
        SELECT u.*, category_1 || line_1 || ' ' || number_1 AS first_trip, clock(last_min) AS arrives, category_2 || line_2 || ' ' || number_2 AS next_trip, clock(first_min) AS leaves, n.name AS at_stop, e.name AS goes_to, f.name AS comes_from, bit_count(days) AS dates
        FROM used u JOIN name n ON n.stop = u.stop JOIN name e ON e.stop = u.to_stop JOIN name f ON f.stop = u.from_stop
        """
    )
    print("ten continuations in the canton, five on the same line and five on another line")
    con.sql(
        f"""
        SELECT at_stop, first_trip, comes_from, arrives, next_trip, leaves, goes_to, dates FROM shown SEMI JOIN '{canton}' c USING (stop) WHERE dates > 100
        QUALIFY row_number() OVER (PARTITION BY line_1 = line_2 ORDER BY hash(number_1, number_2)) <= 5 ORDER BY line_1 = line_2, at_stop, arrives
        """
    ).show(max_width=250)
    for kind, group, end in (("split", "operator_1, number_1, last_min", "to_stop"), ("join", "operator_2, number_2, first_min", "from_stop")):
        print(f"ten rows of trips that {kind}, on more than 100 common dates and with different ends")
        con.sql(
            f"""
            WITH fork AS (SELECT {group}, stop FROM shown WHERE dates > 100 AND category_1 NOT IN ('B', 'BN', 'EXB', 'RUB', 'EV') GROUP BY {group}, stop HAVING count(DISTINCT {end}) = 2 AND count(*) = 2 AND bit_count(bit_and(days)) > 100 ORDER BY hash({group}) LIMIT 5)
            SELECT at_stop, first_trip, comes_from, arrives, next_trip, leaves, goes_to, dates FROM shown SEMI JOIN fork USING ({group}, stop) ORDER BY at_stop, first_trip, next_trip
            """
        ).show(max_width=250)


def agree(con, work, first, second):
    con.execute(f"ATTACH '{work}/links_{first}.duckdb' AS a (READ_ONLY)")
    con.execute(f"ATTACH '{work}/links_{second}.duckdb' AS b (READ_ONLY)")
    con.sql(
        f"""
        WITH h AS (SELECT {KEY}, bit_or(days) AS days FROM a.used GROUP BY ALL), g AS (SELECT {KEY}, bit_or(days) AS days FROM b.used GROUP BY ALL),
        both_sides AS (SELECT h.days AS h, g.days AS g FROM h FULL JOIN g USING ({KEY}))
        SELECT count(h) AS hrdf_links, count(g) AS gtfs_links, count(*) FILTER (h = g) AS equal_on_every_date, count(*) FILTER (g IS NULL) AS only_hrdf, count(*) FILTER (h IS NULL) AS only_gtfs,
          sum(bit_count(h)) AS hrdf_dates, sum(bit_count(g)) AS gtfs_dates, sum(bit_count(h & g)) AS equal_dates
        FROM both_sides
        """
    ).show(max_width=250)
    con.sql(
        f"""
        WITH h AS (
          SELECT u.* EXCLUDE (days), u.days = p.days AND u.days = CASE WHEN shift = 1 THEN q.days << 1 ELSE q.days END AS link_and_both_trips_have_the_same_dates
          FROM a.used u JOIN a.trip p ON p.trip_id = u.trip_1 JOIN a.trip q ON q.trip_id = u.trip_2
        ),
        g AS (SELECT DISTINCT {KEY}, 1 AS found FROM b.used)
        SELECT link_and_both_trips_have_the_same_dates, count(*) AS hrdf_trip_pairs, count(found) AS also_in_gtfs FROM h LEFT JOIN g USING ({KEY}) GROUP BY ALL ORDER BY 1
        """
    ).show(max_width=250)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser()
    parser.add_argument("work", type=Path)
    parser.add_argument("hrdf")
    parser.add_argument("gtfs")
    parser.add_argument("--examples", action="store_true")
    arguments = parser.parse_args()
    started = time.perf_counter()
    settings = {"memory_limit": "1GB", "threads": 3, "temp_directory": str(arguments.work / "spill")}
    for feed, read in ((arguments.hrdf, hrdf_trips), (arguments.gtfs, gtfs_trips)):
        path = arguments.work / f"links_{feed}.duckdb"
        path.unlink(missing_ok=True)
        con = duckdb.connect(str(path), config=settings)
        read(con, (arguments.work / feed).as_posix())
        pairs(con)
        report(con, feed, (arguments.work / feed / "canton_stop.parquet").as_posix())
        if arguments.examples and read is hrdf_trips:
            examples(con, (arguments.work / arguments.gtfs / "stop.parquet").as_posix(), (arguments.work / feed / "canton_stop.parquet").as_posix())
        con.close()
    con = duckdb.connect(config=settings)
    agree(con, arguments.work.as_posix(), arguments.hrdf, arguments.gtfs)
    print(f"{time.perf_counter() - started:.0f}s")
