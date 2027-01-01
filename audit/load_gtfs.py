import argparse
import json
import sys
import time
import zipfile
from pathlib import Path

import duckdb

sys.path.insert(0, str(Path(__file__).parent))
from raw_store import MB, checked_members

SECONDS = "(split_part({0}, ':', 1)::INT * 3600 + split_part({0}, ':', 2)::INT * 60 + split_part({0}, ':', 3)::INT)"
STOP_NUMBER = """
CASE
  WHEN regexp_matches(stop_id, '^(Parent)?[0-9]{7}(:|$)') THEN regexp_extract(stop_id, '([0-9]{7})', 1)::INT
  ELSE try_cast(didok AS INT)
END
"""


def stored_file(store, name):
    for line in (store / "manifest.jsonl").read_text(encoding="utf-8").splitlines():
        entry = json.loads(line)
        if entry["name"] == name:
            return store / entry["file_hash"][:2] / entry["file_hash"]
    raise SystemExit(f"{name} is not in {store}")


def load(store, work, name, feed_id):
    target = work / feed_id
    target.mkdir(parents=True, exist_ok=True)
    unpacked = work / f"{feed_id}-unpacked"
    unpacked.mkdir(exist_ok=True)
    con = duckdb.connect(config={"memory_limit": "2GB", "threads": 4, "temp_directory": str(work / "spill")})
    con.execute("SET preserve_insertion_order = false")
    with zipfile.ZipFile(stored_file(store, name)) as archive:
        names = [f"{member}.txt" for member in ("agency", "routes", "stops", "trips", "calendar", "calendar_dates", "stop_times", "feed_info")]
        if "frequencies.txt" in archive.namelist():
            names.append("frequencies.txt")
        for member in checked_members(archive, names, 6000 * MB):
            archive.extract(member, unpacked)

    def source(member):
        return f"read_csv('{(unpacked / member).as_posix()}.txt', all_varchar = true, header = true, delim = ',', quote = '\"', escape = '\"')"

    def write(table, query):
        con.execute(f"COPY ({query}) TO '{(target / table).as_posix()}.parquet' (FORMAT parquet, COMPRESSION zstd)")

    columns = {row[0] for row in con.execute(f"DESCRIBE SELECT * FROM {source('stops')}").fetchall()}
    didok = "didok" if "didok" in columns else "NULL AS didok"
    write("agency", f"SELECT agency_id, agency_name FROM {source('agency')}")
    write("routes", f"SELECT route_id, agency_id, route_short_name, route_desc, route_type::INT AS route_type FROM {source('routes')}")
    write(
        "stops",
        f"SELECT stop_id, stop_name, stop_lat::DOUBLE AS lat, stop_lon::DOUBLE AS lon, {STOP_NUMBER} AS stop_number "
        f"FROM (SELECT stop_id, stop_name, stop_lat, stop_lon, {didok} FROM {source('stops')})",
    )
    write("trips", f"SELECT trip_id, route_id, service_id, trip_headsign, trip_short_name, direction_id FROM {source('trips')}")
    write("feed_info", f"SELECT * FROM {source('feed_info')}")
    write(
        "calendar",
        "SELECT service_id, strptime(start_date, '%Y%m%d')::DATE AS start_date, strptime(end_date, '%Y%m%d')::DATE AS end_date, "
        "[monday, tuesday, wednesday, thursday, friday, saturday, sunday]::INT[] AS runs "
        f"FROM {source('calendar')}",
    )
    write(
        "calendar_dates",
        f"SELECT service_id, strptime(date, '%Y%m%d')::DATE AS date, exception_type::INT AS exception_type FROM {source('calendar_dates')}",
    )
    write(
        "stop_times",
        f"SELECT trip_id, stop_sequence::INT AS seq, stop_id, {SECONDS.format('arrival_time')} AS arr_s, "
        f"{SECONDS.format('departure_time')} AS dep_s, pickup_type, drop_off_type FROM {source('stop_times')}",
    )
    if "frequencies.txt" in names:
        write("frequencies", f"SELECT * FROM {source('frequencies')}")
    counts = {}
    for path in sorted(target.glob("*.parquet")):
        counts[path.stem] = con.execute(f"SELECT count(*) FROM '{path.as_posix()}'").fetchone()[0]
    missing = con.execute(f"SELECT count(*) FROM '{(target / 'stops').as_posix()}.parquet' WHERE stop_number IS NULL").fetchone()[0]
    con.close()
    for path in unpacked.iterdir():
        path.unlink()
    unpacked.rmdir()
    return {**counts, "stops_without_number": missing}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("store", type=Path)
    parser.add_argument("work", type=Path)
    parser.add_argument("feeds", nargs="+", help="feed_id=file name")
    arguments = parser.parse_args()
    for feed in arguments.feeds:
        feed_id, name = feed.split("=", 1)
        started = time.perf_counter()
        print(feed_id, load(arguments.store, arguments.work, name, feed_id), f"{time.perf_counter() - started:.0f}s", flush=True)
