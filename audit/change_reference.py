import argparse
import datetime as dt
import json
import shutil
import sys
import tempfile
import zipfile
from pathlib import Path

import duckdb

sys.path.insert(0, str(Path(__file__).parent))
from raw_store import MB, checked_members, stored_path

DAY = 86400
DAY_BEGINS = 4 * 3600 + 29 * 60
STANDARD_S = 120
CABLE_TYPES = "route_type BETWEEN 1300 AND 1499 OR route_type IN (6, 7)"
ON_DEMAND = 715
FEEDS = {"old": ("final2026", "GTFS_FP2026_20251210.zip"), "new": ("final2027", "GTFS_FP2027_20261210.zip")}
PAIR_FILES = {"old": "OeV_Sammlung_CH_HRDF_5_40_41_2026_20250523_212417.zip", "new": "OeV_Sammlung_CH_HRDF_5_40_41_2027_20261218_204413.zip"}
PAIR_BYTES = 330_000


def stored(store, name):
    for line in (store / "manifest.jsonl").read_text(encoding="utf-8").splitlines():
        entry = json.loads(line)
        if entry["name"] == name:
            return stored_path(store, entry)
    raise SystemExit(f"{name} is not in {store}")


def load_transfers(con, store, name, spill):
    with zipfile.ZipFile(stored(store, name)) as archive:
        archive.extract(*checked_members(archive, ["transfers.txt"], 1000 * MB), spill)
    path = (spill / "transfers.txt").as_posix()
    con.execute(f"CREATE OR REPLACE TABLE transfer AS FROM read_csv('{path}', all_varchar = true, header = true, delim = ',', quote = '\"', union_by_name = true)")
    if "service_id" not in {row[0] for row in con.execute("DESCRIBE transfer").fetchall()}:
        con.execute("ALTER TABLE transfer ADD COLUMN service_id VARCHAR")


def load_pair_rows(con, store):
    con.execute("CREATE TABLE pair_row (file TEXT, stop_number INT, operator TEXT, category TEXT, name TEXT, direction TEXT, operator_2 TEXT, category_2 TEXT, name_2 TEXT, direction_2 TEXT, seconds INT)")
    for side, file in PAIR_FILES.items():
        with zipfile.ZipFile(stored(store, file)) as archive:
            lines, pairs = checked_members(archive, ["LINIE", "UMSTEIGL"], PAIR_BYTES)
            numbered = {"#" + text[:7]: text[12:].strip() for text in archive.read(lines).decode("utf-8").splitlines() if text[8] == "N"}
            for text in archive.read(pairs).decode("utf-8").splitlines():
                one = [text[a:b].strip() for a, b in ((8, 14), (15, 18), (19, 27), (28, 29))]
                two = [text[a:b].strip() for a, b in ((30, 36), (37, 40), (41, 49), (50, 51))]
                for end in (one, two):
                    end[2] = numbered.get(end[2], end[2])
                    end[3] = end[3].replace("H", "0").replace("R", "1")
                con.execute("INSERT INTO pair_row VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", [side, int(text[:7]), *one, *two, 60 * int(text[52:55])])


def load_pairs(con, base, side):
    con.execute(
        f"""
        CREATE OR REPLACE TABLE kind AS
        SELECT dense_rank() OVER (ORDER BY lpad(agency_id, 6, '0'), route_desc, route_short_name, direction_id) AS kind, trip_id,
               lpad(agency_id, 6, '0') AS operator, route_desc AS category, route_short_name AS name, direction_id::TEXT AS direction
        FROM '{base}/trips.parquet' JOIN '{base}/routes.parquet' USING (route_id)
        """
    )
    con.execute("CREATE OR REPLACE TABLE kinds AS SELECT DISTINCT kind, operator, category, name, direction FROM kind")
    fits = " AND ".join(
        f"{k}.operator = p.operator{n} AND {k}.category = p.category{n} AND p.name{n} IN ('*', {k}.name, replace({k}.name, {k}.category, '')) AND p.direction{n} IN ('*', {k}.direction)" for k, n in (("a", ""), ("b", "_2"))
    )
    con.execute(
        f"""
        CREATE OR REPLACE TABLE pair AS
        WITH matching AS (
          SELECT file, stop_number, a.kind AS from_kind, b.kind AS to_kind, seconds, (p.name = '*')::INT + (p.name_2 = '*')::INT AS open,
                 concat_ws('|', a.operator, a.name, b.operator, b.name) AS lines
          FROM pair_row p JOIN kinds a ON a.operator = p.operator JOIN kinds b ON b.operator = p.operator_2 WHERE {fits}
        )
        SELECT stop_number, from_kind, to_kind, arg_min(seconds, open) AS seconds
        FROM matching m
        WHERE file = '{side}' OR ('{side}' = 'old' AND NOT EXISTS (FROM matching o WHERE o.file = 'old' AND o.stop_number = m.stop_number AND o.lines = m.lines))
        GROUP BY ALL
        """
    )


def load_intervals(con, base):
    con.execute("CREATE OR REPLACE TABLE later (trip_id TEXT, plus INT)")
    if Path(f"{base}/frequencies.parquet").exists():
        for trip, first, last, every in con.execute(
            f"SELECT trip_id, start_time, end_time, headway_secs::INT FROM '{base}/frequencies.parquet' JOIN '{base}/trips.parquet' USING (trip_id) JOIN '{base}/routes.parquet' USING (route_id) WHERE {CABLE_TYPES}"
        ).fetchall():
            first, last = (sum(int(part) * unit for part, unit in zip(text.split(":"), (3600, 60, 1))) for text in (first, last))
            con.execute("INSERT INTO later SELECT ?, unnest(range(0, ?, ?))", [trip, last - first + 1, every])
    con.execute(f"INSERT INTO later SELECT trip_id, 0 FROM '{base}/trips.parquet' ANTI JOIN later USING (trip_id)")


def load_day(con, base, date):
    con.execute(f"CREATE OR REPLACE TABLE stop AS SELECT stop_id, stop_number FROM '{base}/stops.parquet'")
    runs = " UNION ALL ".join(f"SELECT {offset} AS ahead, DATE '{date + dt.timedelta(days=offset)}' AS date" for offset in (-2, -1, 0, 1))
    con.execute(
        f"""
        CREATE OR REPLACE TABLE runs AS
        SELECT service_id, ahead FROM ({runs}) d JOIN '{base}/calendar.parquet' c ON d.date BETWEEN c.start_date AND c.end_date AND c.runs[isodow(d.date)] = 1
        WHERE NOT EXISTS (FROM '{base}/calendar_dates.parquet' x WHERE x.service_id = c.service_id AND x.date = d.date AND exception_type = 2)
        UNION
        SELECT service_id, ahead FROM ({runs}) d JOIN '{base}/calendar_dates.parquet' USING (date) WHERE exception_type = 1
        """
    )
    con.execute(
        f"""
        CREATE OR REPLACE TABLE running AS
        SELECT trip_id, ahead FROM '{base}/trips.parquet' JOIN '{base}/routes.parquet' USING (route_id) JOIN runs USING (service_id)
        WHERE route_type <> {ON_DEMAND} AND (NOT ({CABLE_TYPES}) OR EXISTS (FROM '{base}/stop_times.parquet' c JOIN stop USING (stop_id) WHERE c.trip_id = trips.trip_id AND stop_number NOT IN (FROM cable_apart)))
        """
    )
    con.execute(
        f"""
        CREATE OR REPLACE TABLE call AS
        SELECT trip_id, ahead * {DAY} + plus AS ahead, seq, stop_number, arr_s + {DAY} * ahead + plus AS arrives, dep_s + {DAY} * ahead + plus AS leaves,
               coalesce(pickup_type, '0') <> '1' AND dep_s + {DAY} * ahead + plus BETWEEN {DAY_BEGINS} AND {DAY_BEGINS + DAY - 1} AS boards, coalesce(drop_off_type, '0') <> '1' AS alights
        FROM '{base}/stop_times.parquet' JOIN running USING (trip_id) JOIN later USING (trip_id) JOIN stop USING (stop_id)
        """
    )
    con.execute(
        """
        CREATE OR REPLACE TABLE ends AS
        SELECT trip_id, ahead, min(leaves) AS begins, max(arrives) AS ends, arg_min(stop_number, seq) AS first_stop, arg_max(stop_number, seq) AS last_stop, min(seq) AS first_seq, max(seq) AS last_seq, arg_max(alights, seq) AS lets_out
        FROM call GROUP BY ALL
        """
    )
    con.execute(
        f"""
        CREATE OR REPLACE TABLE onward AS
        WITH RECURSIVE one AS (
          SELECT DISTINCT a.trip_id AS first, b.trip_id AS next, a.ahead, a.last_stop = b.first_stop AS same_stop, a.last_stop = b.first_stop AND a.lets_out AS left_before
          FROM transfer x JOIN ends a ON a.trip_id = x.from_trip_id JOIN ends b ON b.trip_id = x.to_trip_id AND b.ahead = a.ahead
          WHERE transfer_type = '4' AND a.trip_id <> b.trip_id AND b.begins >= a.ends
            AND (coalesce(x.service_id, '') = '' OR EXISTS (FROM runs WHERE runs.service_id = x.service_id AND runs.ahead * {DAY} = a.ahead))
        ),
        onward AS (FROM one UNION SELECT o.first, one.next, o.ahead, o.same_stop, one.left_before FROM onward o JOIN one ON one.first = o.next AND one.ahead = o.ahead)
        FROM onward
        """
    )
    con.execute(
        """
        CREATE OR REPLACE TABLE change AS
        SELECT a.stop_number AS from_stop, b.stop_number AS to_stop, min(min_transfer_time::INT) AS seconds
        FROM transfer x JOIN stop a ON a.stop_id = x.from_stop_id JOIN stop b ON b.stop_id = x.to_stop_id
        WHERE transfer_type = '2' AND coalesce(from_trip_id, '') = '' GROUP BY ALL
        """
    )


def ride_query(boarding, leaving):
    return f"""
        SELECT a.stop_number AS from_stop, a.leaves, b.stop_number AS to_stop, b.arrives, a.trip_id AS entered, b.trip_id AS left_from
        FROM call a JOIN call b ON b.trip_id = a.trip_id AND b.ahead = a.ahead AND b.seq > a.seq WHERE a.boards AND b.alights AND {boarding} AND {leaving}
        UNION
        SELECT a.stop_number, a.leaves, b.stop_number, b.arrives, a.trip_id, b.trip_id
        FROM call a JOIN onward o ON o.first = a.trip_id AND o.ahead = a.ahead JOIN call b ON b.trip_id = o.next AND b.ahead = o.ahead
        JOIN ends f ON f.trip_id = a.trip_id AND f.ahead = a.ahead JOIN ends l ON l.trip_id = b.trip_id AND l.ahead = b.ahead
        WHERE a.boards AND b.alights AND {boarding} AND {leaving} AND NOT (o.same_stop AND a.seq = f.last_seq) AND NOT (o.left_before AND b.seq = l.first_seq)
    """


def undominated(rides):
    best = []
    earliest = None
    for leaves, arrives, changes in sorted(rides, key=lambda ride: (-ride[0], ride[1], ride[2])):
        if earliest is None or arrives < earliest:
            earliest = arrives
            best.append((leaves, arrives, changes))
    return best


def connections(con, starts, end):
    start = f"a.stop_number IN ({', '.join(map(str, starts))})"
    con.execute(f"CREATE OR REPLACE TABLE first_ride AS {ride_query(start, 'TRUE')}")
    con.execute(f"CREATE OR REPLACE TABLE last_ride AS {ride_query('TRUE', f'b.stop_number = {end}')}")
    return con.execute(
        f"""
        SELECT leaves, arrives, 0 FROM first_ride WHERE to_stop = {end}
        UNION
        SELECT f.leaves, min(l.arrives) AS arrives, 1
        FROM (
          SELECT leaves, first_ride.to_stop AS at, o.to_kind, arrives + coalesce(pair.seconds, change.seconds, {STANDARD_S}) AS ready
          FROM first_ride JOIN kind ON trip_id = left_from
          JOIN (SELECT DISTINCT from_stop AS at, kind AS to_kind FROM last_ride JOIN kind ON trip_id = entered) o ON o.at = first_ride.to_stop
          LEFT JOIN change ON change.from_stop = first_ride.to_stop AND change.to_stop = first_ride.to_stop
          LEFT JOIN pair ON pair.stop_number = first_ride.to_stop AND pair.from_kind = kind.kind AND pair.to_kind = o.to_kind
          UNION
          SELECT leaves, change.to_stop, kind, arrives + seconds
          FROM first_ride JOIN change ON change.from_stop = first_ride.to_stop AND change.to_stop <> change.from_stop JOIN (SELECT DISTINCT from_stop, kind FROM last_ride JOIN kind ON trip_id = entered) o ON o.from_stop = change.to_stop
        ) f JOIN (SELECT last_ride.*, kind FROM last_ride JOIN kind ON trip_id = entered) l ON l.from_stop = f.at AND l.kind = f.to_kind AND l.leaves >= f.ready
        GROUP BY f.leaves, f.at, f.ready
        """
    ).fetchall()


def clock(seconds):
    return f"{seconds // 3600:02}:{seconds % 3600 // 60:02}"


def describe(rides):
    best = undominated(rides)
    if not best:
        return {"count": 0, "direct": 0, "shortest_min": None, "first": None, "last": None}
    return {
        "count": len(best),
        "direct": sum(changes == 0 for *_, changes in best),
        "shortest_min": min(arrives - leaves for leaves, arrives, _ in best) // 60,
        "first": clock(min(leaves for leaves, *_ in best)),
        "last": clock(max(leaves for leaves, *_ in best)),
    }


def run(arguments):
    head = json.loads((arguments.data / "map.json").read_text(encoding="utf-8"))
    municipality, numbers, apart = json.loads((arguments.data / "stops.json").read_text(encoding="utf-8"))["bfs"], {}, []
    for path in (arguments.data / "stops").glob("*.json"):
        for stop in json.loads(path.read_text(encoding="utf-8"))["stops"]:
            numbers[stop["stop_number"]] = (stop["i"], stop["name"])
            apart += [stop["stop_number"] for row in stop.get("not_compared", ()) if row["mode"] == "cable"]
    names = {row["bfs_nr"]: row["name"] for row in head["municipalities"]}
    pairs = [tuple(map(int, pair.split(":"))) for pair in arguments.pairs]
    results = [{"from": {"bfs_nr": bfs, "name": names[bfs]}, "to": {"stop_number": stop, "i": numbers[stop][0], "name": numbers[stop][1]}} for bfs, stop in pairs]
    arguments.target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=arguments.target.parent) as folder:
        spill = Path(folder)
        con = duckdb.connect(str(spill / "reference.duckdb"), config={"memory_limit": arguments.memory, "threads": 3, "temp_directory": str(spill)})
        load_pair_rows(con, arguments.store)
        con.execute("CREATE TABLE cable_apart AS SELECT unnest(?::INT[]) AS stop_number", [apart])
        for side, (feed, name) in FEEDS.items():
            load_transfers(con, arguments.store, name, spill)
            load_pairs(con, (arguments.work / feed).as_posix(), side)
            load_intervals(con, (arguments.work / feed).as_posix())
            for day_type, dates in head["days"].items():
                load_day(con, (arguments.work / feed).as_posix(), dt.date.fromisoformat(dates[side]))
                for (bfs, stop), result in zip(pairs, results):
                    starts = [number for number, (index, _) in numbers.items() if municipality[index] == bfs]
                    result.setdefault(day_type, {})[side] = describe(connections(con, starts, stop))
        con.close()
    document = {"days": head["days"], "timetables": head["timetables"], "rule": "at most one change, no other way leaves later and arrives earlier or at the same time", "pairs": results}
    partial = arguments.target.with_suffix(".part")
    partial.write_text(json.dumps(document, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    shutil.move(partial, arguments.target)
    for result in results:
        print(result["from"]["name"], "to", result["to"]["name"])
        for day_type in head["days"]:
            print("  ", day_type, *(result[day_type][side] for side in FEEDS))


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser()
    parser.add_argument("store", type=Path)
    parser.add_argument("work", type=Path, help="tables of load_gtfs.py")
    parser.add_argument("data", type=Path, help="result of map_data.py, only its dates, the municipality of each stop and the stops with a cable car that is not compared are read")
    parser.add_argument("target", type=Path)
    parser.add_argument("pairs", nargs="+", help="municipality:stop number")
    parser.add_argument("--memory", default="2GB")
    run(parser.parse_args())
