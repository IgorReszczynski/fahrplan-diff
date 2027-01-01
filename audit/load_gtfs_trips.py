import argparse
import csv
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
  ELSE didok::INT
END
"""
FILES = ["agency", "routes", "stops", "trips", "calendar", "calendar_dates", "transfers", "frequencies", "stop_times"]


def stored_file(store, name):
    for line in (store / "manifest.jsonl").read_text(encoding="utf-8").splitlines():
        entry = json.loads(line)
        if entry["name"] == name:
            return store / entry["file_hash"][:2] / entry["file_hash"]
    raise SystemExit(f"{name} is not in {store}")


def canton_stops(register, canton, date):
    with open(register, encoding="utf-8-sig", newline="") as rows:
        return sorted(
            {
                int(row["number"])
                for row in csv.DictReader(rows, delimiter=";")
                if row["cantonAbbreviation"] == canton and row["validFrom"] <= date <= row["validTo"]
            }
        )


def load(store, work, name, feed, canton, date, register):
    folder, target = work / f"{feed}-files", work / feed
    folder.mkdir(parents=True, exist_ok=True)
    target.mkdir(exist_ok=True)
    with zipfile.ZipFile(stored_file(store, name)) as archive:
        for member in checked_members(archive, [f"{name}.txt" for name in FILES], 6000 * MB):
            archive.extract(member, folder)
    con = duckdb.connect(config={"memory_limit": "1GB", "threads": 3, "temp_directory": str(work / "spill")})
    con.execute("SET preserve_insertion_order = false")

    def source(member):
        return f"read_csv('{(folder / member).as_posix()}.txt', all_varchar = true, header = true, delim = ',', quote = '\"', escape = '\"')"

    def write(table, query):
        con.execute(f"COPY ({query}) TO '{(target / table).as_posix()}.parquet' (FORMAT parquet, COMPRESSION zstd)")

    def table(name):
        return f"'{(target / name).as_posix()}.parquet'"

    def has(member, column):
        return column in {row[0] for row in con.execute(f"DESCRIBE SELECT * FROM {source(member)}").fetchall()}

    con.execute("CREATE TABLE canton_stop (stop INT)")
    con.executemany("INSERT INTO canton_stop VALUES (?)", [[stop] for stop in canton_stops(stored_file(store, register), canton, date)])
    write("canton_stop", "FROM canton_stop")
    write("operator", f"SELECT agency_id AS operator, agency_name AS name FROM {source('agency')}")
    didok = "didok" if has("stops", "didok") else "NULL"
    write("stop", f"SELECT stop_id, stop_name AS name, {STOP_NUMBER} AS stop FROM (SELECT stop_id, stop_name, {didok} AS didok FROM {source('stops')})")
    write(
        "service",
        f"""
        WITH base AS (
          SELECT service_id, unnest(range(strptime(start_date, '%Y%m%d'), strptime(end_date, '%Y%m%d') + INTERVAL 1 DAY, INTERVAL 1 DAY))::DATE AS date,
            [monday, tuesday, wednesday, thursday, friday, saturday, sunday] AS runs
          FROM {source('calendar')}
        ),
        exception AS (SELECT service_id, strptime(date, '%Y%m%d')::DATE AS date, exception_type FROM {source('calendar_dates')})
        SELECT service_id AS service, date FROM base WHERE runs[isodow(date)] = '1' AND (service_id, date) NOT IN (SELECT (service_id, date) FROM exception WHERE exception_type = '2')
        UNION
        SELECT service_id, date FROM exception WHERE exception_type = '1'
        """,
    )
    service_link = "service_id" if has("transfers", "service_id") else "NULL"
    write(
        "transfer",
        f"SELECT transfer_type::INT AS kind, from_trip_id AS trip_1, to_trip_id AS trip_2, from_stop_id AS stop_id_1, to_stop_id AS stop_id_2, {service_link} AS service "
        f"FROM {source('transfers')} WHERE transfer_type IN ('1', '4', '5')",
    )
    write("frequency", f"SELECT trip_id, {SECONDS.format('start_time')} AS start_s, {SECONDS.format('end_time')} AS end_s, headway_secs::INT AS headway_s, exact_times FROM {source('frequencies')}")
    con.execute(
        f"""
        CREATE TABLE times AS
        SELECT trip_id, stop_sequence::INT AS seq, stop, {SECONDS.format('arrival_time')} AS arr_s, {SECONDS.format('departure_time')} AS dep_s,
          pickup_type = '0' OR pickup_type = '' AS board, drop_off_type = '0' OR drop_off_type = '' AS alight, pickup_type, drop_off_type
        FROM {source('stop_times')} JOIN {table('stop')} USING (stop_id)
        """
    )
    write("times_kind", "SELECT pickup_type, drop_off_type, count(*)::BIGINT AS n FROM times GROUP BY ALL")
    con.execute("CREATE TABLE near AS SELECT DISTINCT trip_id FROM times SEMI JOIN canton_stop USING (stop)")
    write("call", "SELECT * EXCLUDE (pickup_type, drop_off_type) FROM times SEMI JOIN near USING (trip_id)")
    write(
        "ends",
        "SELECT trip_id, arg_min(stop, seq) AS first_stop, arg_min(dep_s, seq) AS first_s, arg_max(stop, seq) AS last_stop, arg_max(arr_s, seq) AS last_s, count(*)::INT AS calls FROM times GROUP BY trip_id",
    )
    con.execute("DROP TABLE times")
    write(
        "trip",
        f"""
        SELECT t.trip_id, t.trip_short_name AS number, r.agency_id AS operator, r.route_id, r.route_short_name AS line, r.route_desc AS category, r.route_type::INT AS route_type,
          t.service_id AS service, t.original_trip_id AS sjyid, t.block_id, t.hints, e.* EXCLUDE (trip_id)
        FROM {source('trips')} t JOIN {source('routes')} r USING (route_id) JOIN {table('ends')} e ON e.trip_id = t.trip_id
        """,
    )
    counts = {path.stem: con.execute(f"SELECT count(*) FROM '{path.as_posix()}'").fetchone()[0] for path in sorted(target.glob("*.parquet"))}
    counts["stops_without_number"] = con.execute(f"SELECT count(*) FROM {table('stop')} WHERE stop IS NULL").fetchone()[0]
    counts["trips_in_file"] = con.execute(f"SELECT count(*) FROM {source('trips')}").fetchone()[0]
    con.close()
    if counts["trips_in_file"] != counts["trip"]:
        raise SystemExit(f"{feed}: {counts['trips_in_file']} trips in the file, {counts['trip']} loaded")
    for path in folder.iterdir():
        path.unlink()
    folder.rmdir()
    return counts


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("store", type=Path)
    parser.add_argument("work", type=Path)
    parser.add_argument("feeds", nargs="+", help="feed=file name")
    parser.add_argument("--canton", default="TG")
    parser.add_argument("--date", default="2027-03-09")
    parser.add_argument("--register", default="full-swiss-service-point.csv")
    arguments = parser.parse_args()
    for feed in arguments.feeds:
        feed, name = feed.split("=", 1)
        started = time.perf_counter()
        counts = load(arguments.store, arguments.work, name, feed, arguments.canton, arguments.date, arguments.register)
        print(feed, counts, f"{time.perf_counter() - started:.0f}s", flush=True)
