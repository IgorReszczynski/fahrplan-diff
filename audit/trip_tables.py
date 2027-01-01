import argparse
import json
import sys
import time
import zipfile
from pathlib import Path

import duckdb

sys.path.insert(0, str(Path(__file__).parent))
from raw_store import MB, checked_members

LINE_KEY = "regexp_replace(route_id, '-j[0-9]{2}-[0-9]+$', '')"

MODE = """
CASE
  WHEN route_type BETWEEN 100 AND 199 OR route_type = 2 THEN 'rail'
  WHEN route_type BETWEEN 700 AND 799 OR route_type = 3 THEN 'bus'
  WHEN route_type BETWEEN 900 AND 999 OR route_type = 0 THEN 'tram'
  WHEN route_type BETWEEN 1000 AND 1099 OR route_type = 4 THEN 'ship'
  WHEN route_type BETWEEN 1300 AND 1499 OR route_type IN (6, 7) THEN 'cable'
  ELSE 'other'
END
"""


def stored_file(store, name):
    for line in (store / "manifest.jsonl").read_text(encoding="utf-8").splitlines():
        entry = json.loads(line)
        if entry["name"] == name:
            return store / entry["file_hash"][:2] / entry["file_hash"]
    raise SystemExit(f"{name} is not in {store}")


def identifiers(con, store, name, target):
    with zipfile.ZipFile(stored_file(store, name)) as archive:
        for member, packed in zip(("trips", "stops"), checked_members(archive, ["trips.txt", "stops.txt"], 1000 * MB)):
            unpacked = Path(archive.extract(packed, target))
            source = f"read_csv('{unpacked.as_posix()}', all_varchar = true, header = true, delim = ',', quote = '\"', escape = '\"')"
            columns = {row[0] for row in con.execute(f"DESCRIBE SELECT * FROM {source}").fetchall()}
            if member == "trips":
                query = f"SELECT trip_id, nullif(original_trip_id, '') AS sjyid FROM {source}"
            else:
                original = "nullif(original_stop_id, '')" if "original_stop_id" in columns else "NULL::VARCHAR"
                query = f"SELECT stop_id, {original} AS original_stop_id, nullif(parent_station, '') AS parent_station FROM {source}"
            con.execute(f"COPY ({query}) TO '{(target / f"{member[:-1]}_source").as_posix()}.parquet' (FORMAT parquet, COMPRESSION zstd)")
            unpacked.unlink()


def tables(con, base, target):
    def write(table, query):
        con.execute(f"COPY ({query}) TO '{(target / table).as_posix()}.parquet' (FORMAT parquet, COMPRESSION zstd)")

    write(
        "line",
        f"SELECT {LINE_KEY} AS line_key, route_short_name AS line, {MODE} AS mode, agency_id, agency_name AS agency "
        f"FROM '{base}/routes.parquet' JOIN '{base}/agency.parquet' USING (agency_id)",
    )
    write(
        "active",
        f"""
        WITH planned AS (
          SELECT service_id, unnest(range(start_date::TIMESTAMP, end_date::TIMESTAMP + INTERVAL 1 DAY, INTERVAL 1 DAY))::DATE AS date, runs
          FROM '{base}/calendar.parquet'
        )
        SELECT service_id, date FROM planned WHERE runs[isodow(date)] = 1
        EXCEPT SELECT service_id, date FROM '{base}/calendar_dates.parquet' WHERE exception_type = 2
        UNION SELECT service_id, date FROM '{base}/calendar_dates.parquet' WHERE exception_type = 1
        """,
    )
    con.execute(
        f"""
        CREATE OR REPLACE TEMP TABLE shape AS
        SELECT trip_id, count(*) AS calls,
               arg_min(stop_number, seq) AS first_stop, arg_min(dep_s, seq) AS first_dep,
               arg_max(stop_number, seq) AS last_stop, arg_max(arr_s, seq) AS last_arr,
               (sum(hash(stop_number, seq)) % 18446744073709551616)::UBIGINT AS path,
               (sum(hash(stop_number, dep_s)) % 18446744073709551616)::UBIGINT AS fingerprint
        FROM '{base}/stop_times.parquet' JOIN '{base}/stops.parquet' USING (stop_id)
        GROUP BY trip_id
        """
    )
    intervals = (
        f"SELECT trip_id, string_agg(start_time || '-' || end_time || '/' || headway_secs, ',' ORDER BY start_time) AS intervals FROM '{base}/frequencies.parquet' GROUP BY 1"
        if (Path(base) / "frequencies.parquet").exists()
        else "SELECT NULL::VARCHAR AS trip_id, NULL::VARCHAR AS intervals WHERE false"
    )
    write(
        "trip",
        f"""
        SELECT trip_id, {LINE_KEY} AS line_key, service_id, trip_short_name AS trip_number, sjyid, shape.* EXCLUDE (trip_id), intervals
        FROM '{base}/trips.parquet'
        JOIN '{(target / "trip_source").as_posix()}.parquet' USING (trip_id)
        JOIN shape USING (trip_id)
        LEFT JOIN ({intervals}) USING (trip_id)
        """,
    )
    write(
        "line_segment",
        f"""
        SELECT DISTINCT line_key, least(stop_number, next_number) AS a, greatest(stop_number, next_number) AS b
        FROM (
          SELECT {LINE_KEY} AS line_key, stop_number, lead(stop_number) OVER (PARTITION BY trip_id ORDER BY seq) AS next_number
          FROM '{base}/stop_times.parquet'
          JOIN (
            SELECT any_value(trip_id) AS trip_id, any_value(route_id) AS route_id
            FROM '{base}/trips.parquet' JOIN shape USING (trip_id) GROUP BY {LINE_KEY}, path
          ) USING (trip_id)
          JOIN '{base}/stops.parquet' USING (stop_id)
        )
        WHERE next_number <> stop_number
        """,
    )
    write(
        "line_stop",
        f"""
        SELECT {LINE_KEY} AS line_key, stop_number, count(DISTINCT trip_id) AS trips
        FROM '{base}/stop_times.parquet' JOIN '{base}/trips.parquet' USING (trip_id) JOIN '{base}/stops.parquet' USING (stop_id)
        GROUP BY ALL
        """,
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("store", type=Path)
    parser.add_argument("work", type=Path, help="tables of load_gtfs.py")
    parser.add_argument("out", type=Path)
    parser.add_argument("feeds", nargs="+", help="feed_id=file name")
    arguments = parser.parse_args()
    arguments.out.mkdir(exist_ok=True)
    for feed in arguments.feeds:
        feed_id, name = feed.split("=", 1)
        started = time.perf_counter()
        target = arguments.out / feed_id
        target.mkdir(exist_ok=True)
        con = duckdb.connect(config={"memory_limit": "1GB", "threads": 3, "temp_directory": str(arguments.out / "spill")})
        con.execute("SET preserve_insertion_order = false")
        identifiers(con, arguments.store, name, target)
        tables(con, (arguments.work / feed_id).as_posix(), target)
        counts = {path.stem: con.execute(f"SELECT count(*) FROM '{path.as_posix()}'").fetchone()[0] for path in sorted(target.glob("*.parquet"))}
        print(feed_id, counts, f"{time.perf_counter() - started:.0f}s", flush=True)
