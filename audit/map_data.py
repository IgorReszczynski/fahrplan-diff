import argparse
import gzip
import json
import math
import shutil
import sqlite3
import subprocess
import sys
import time
import zipfile
from collections import Counter, defaultdict
from pathlib import Path

import duckdb

sys.path.insert(0, str(Path(__file__).parent))
import preview_pages as pages
from draft_coverage import lines as load_line_names, repeated_trips
from municipality_by_location import lv95, place as locate, polygons, region_kind, regions, rings

COMPARISON = "final2026-final2027"
OLD, NEW = pages.COMPARISONS[COMPARISON][:2]
SIDES = {"old": OLD, "new": NEW}
DATA_VERSION = "preview-2027-01-01"
BOUNDARIES = {"edition": "2026-01", "credit": "©swisstopo"}
BOUNDARY_FILE = "swissboundaries3d_2026-01_2056_5728.gpkg.zip"
LAKE_FILE = "swisstlmregio_2026_2056.gpkg.zip"
MAPSHAPER = "mapshaper@0.8.41"
COUNTRY_BORDERS = {"interval": 250, "lake_m2": 1_000_000, "quantization": 10_000, "gzip": 150_000}
CANTON_BORDERS = {"interval": 55, "lake_m2": 50_000, "quantization": 20_000, "gzip": 60_000}
LAKE_POINTS = 100
LEFT_OUT = "cable"
NEAR_M = 200
MIN_CHANGE = 1
MEASURED_M = (50, 100, 150, 200, 250, 300, 400, 600, 1000, 2000, 5000)
NAMED_FROM = 50
LARGEST = {"losses": 20, "gains": 10}


def load_labels(con):
    joined = pages.joined_operators(con, OLD, NEW)
    con.execute("CREATE TABLE joined (agency_id TEXT, new_id TEXT)")
    for pair in joined.items():
        con.execute("INSERT INTO joined VALUES (?, ?)", pair)
    for feed in SIDES.values():
        con.execute(
            f"CREATE TABLE {feed}.named AS SELECT line, name, mode, agency_id, coalesce(new_id, agency_id) AS operator_id FROM {feed}.line LEFT JOIN joined USING (agency_id)"
        )
    con.execute(
        "CREATE TABLE interval_name AS "
        + " UNION ".join(f"SELECT name, operator_id FROM {feed}.named SEMI JOIN {feed}.interval_line USING (line)" for feed in SIDES.values())
    )
    con.execute(
        f"""
        CREATE TABLE label AS
        SELECT row_number() OVER (ORDER BY name, operator_id)::INT AS label, name, operator_id
        FROM (SELECT name, operator_id, mode FROM {OLD}.named UNION SELECT name, operator_id, mode FROM {NEW}.named)
        ANTI JOIN interval_name USING (name, operator_id)
        WHERE mode <> '{LEFT_OUT}' GROUP BY name, operator_id
        """
    )
    for feed in SIDES.values():
        con.execute(f"CREATE TABLE {feed}.line_label AS SELECT line, label, mode FROM {feed}.named JOIN label USING (name, operator_id) WHERE mode <> '{LEFT_OUT}'")


def load_counts(con, feed, cantons):
    con.execute(
        f"""
        CREATE TABLE {feed}.grouped AS
        SELECT canton, stop_number, label, service_id, shift, count(*)::INT AS n
        FROM {feed}.departure JOIN {feed}.line_label USING (line) GROUP BY ALL
        """
    )
    con.execute(f"CREATE TABLE {feed}.line_date (canton TEXT, stop_number INT, label INT, day_type TEXT, date DATE, n INT)")
    for canton in cantons:
        con.execute(
            f"""
            INSERT INTO {feed}.line_date
            SELECT day.canton, stop_number, label, day_type, date, sum(n)::INT
            FROM (
              SELECT stop_number, label, date + shift AS date, n
              FROM {feed}.grouped JOIN {feed}.service_date USING (service_id) WHERE canton = '{canton}'
              UNION ALL
              SELECT stop_number, label, date, -count(*)
              FROM {feed}.repeated JOIN {feed}.line_label USING (line) WHERE canton = '{canton}' GROUP BY ALL
            )
            JOIN {feed}.day USING (date)
            WHERE day.canton = '{canton}'
            GROUP BY ALL HAVING sum(n) > 0
            """
        )
    con.execute(f"CREATE TABLE {feed}.dates AS SELECT canton, day_type, count(*) AS dates FROM {feed}.day GROUP BY ALL")
    for table, keys in (("line_normal", "stop_number, label"), ("stop_normal", "stop_number")):
        con.execute(
            f"""
            CREATE TABLE {feed}.{table} AS
            SELECT {keys}, day_type,
                   CASE WHEN (dates + 1) // 2 <= dates - count(*) THEN 0 ELSE list_sort(list(n))[(dates + 1) // 2 - (dates - count(*))] END AS normal,
                   sum(n)::BIGINT AS total, dates
            FROM (SELECT canton, {keys}, day_type, date, sum(n)::INT AS n FROM {feed}.line_date GROUP BY ALL)
            JOIN {feed}.dates USING (canton, day_type)
            GROUP BY {keys}, day_type, dates
            """
        )


def load_platforms(con, work, feed):
    base = (work / feed).as_posix()
    con.execute(
        f"""
        CREATE TABLE {feed}.platform AS
        SELECT label, s.stop_number, lat, lon, count(*) AS calls, count(*) FILTER (coalesce(pickup_type, '0') <> '1') AS boardings
        FROM '{base}/stop_times.parquet' c
        JOIN {feed}.trip USING (trip_id) JOIN {feed}.line_label USING (line) JOIN '{base}/stops.parquet' s USING (stop_id)
        GROUP BY ALL
        """
    )


def extract(files, name, target, ending=".gpkg"):
    with zipfile.ZipFile(files[name]["path"]) as archive:
        member = next(info for info in archive.infolist() if info.filename.endswith(ending))
        with archive.open(member) as source, target.open("wb") as copy:
            shutil.copyfileobj(source, copy)
    return target


def read_table(path, query):
    con = sqlite3.connect(f"file:{path.as_posix()}?mode=ro", uri=True)
    rows = con.execute(query).fetchall()
    con.close()
    return rows


def box(outline):
    return [
        math.floor(min(min(xs) for xs, _ in outline)),
        math.floor(min(min(ys) for _, ys in outline)),
        math.ceil(max(max(xs) for xs, _ in outline)),
        math.ceil(max(max(ys) for _, ys in outline)),
    ]


def point_inside(outline):
    _, low, _, high = box(outline)
    best = (0, None)
    for step in range(1, 20):
        y = low + (high - low) * step / 20 + 0.0005
        crossings = sorted(
            xs[i] + (y - ys[i]) * (xs[i + 1] - xs[i]) / (ys[i + 1] - ys[i])
            for xs, ys in outline
            for i in range(len(xs) - 1)
            if (ys[i] > y) != (ys[i + 1] > y)
        )
        for left, right in zip(crossings[::2], crossings[1::2]):
            if right - left > best[0]:
                best = (right - left, [round((left + right) / 2), round(y)])
    return best[1]


def load_areas(con, path):
    numbers = dict(read_table(path, "SELECT bfs_nummer, kantonsnummer FROM tlm_hoheitsgebiet"))
    cantons = read_table(path, "SELECT kantonsnummer, name, geom FROM tlm_kantonsgebiet ORDER BY kantonsnummer")
    municipalities = {number: (name, outline) for number, name, kind, outline in regions(path) if kind == "municipality"}
    codes = defaultdict(set)
    for bfs, canton in con.execute("SELECT DISTINCT bfs, canton FROM place WHERE kind = 'municipality'").fetchall():
        if bfs in municipalities:
            codes[numbers[bfs]].add(canton)
    if any(len(found) != 1 for found in codes.values()) or codes.keys() != {number for number, _, _ in cantons}:
        raise SystemExit(f"stop register and boundaries disagree about the cantons: {dict(codes)}")
    code = {number: min(found) for number, found in codes.items()}
    return (
        [{"code": code[number], "name": name, "bbox": box(list(rings(blob)))} for number, name, blob in cantons],
        {bfs: {"bfs_nr": bfs, "name": name, "canton": code[numbers[bfs]], "bbox": box(outline), "at": point_inside(outline)} for bfs, (name, outline) in municipalities.items()},
    )


def stop_names(con):
    names = {}
    for side, feed in SIDES.items():
        names[side] = {}
        for stop, found in con.execute(f"SELECT stop_number, list(DISTINCT stop_name) FROM {feed}.stop GROUP BY 1").fetchall():
            if len(found) > 1:
                raise SystemExit(f"{feed}: stop number {stop} has several names: {found}")
            names[side][stop] = min(found)
    return names


def stop_positions(con):
    positions = {}
    for feed in SIDES.values():
        sums = defaultdict(lambda: [0, 0, 0])
        for stop, lat, lon, calls in con.execute(f"SELECT stop_number, lat, lon, sum(calls)::BIGINT FROM {feed}.platform GROUP BY ALL ORDER BY ALL").fetchall():
            for i, value in enumerate((*lv95(lat, lon), 1)):
                sums[stop][i] += value * calls
        positions |= {stop: (east / calls, north / calls) for stop, (east, north, calls) in sums.items()}
    return positions


def load_stops(con, files, municipalities):
    names, positions = stop_names(con), stop_positions(con)
    place = dict(con.execute("SELECT stop_number, bfs FROM place WHERE kind = 'municipality'").fetchall())
    register = files[pages.STOP_REGISTER]["path"].as_posix()
    swiss = {
        number
        for number, country in con.execute(
            f"SELECT number::INT, arg_max(isoCountryCode, validFrom) FROM read_csv('{register}', all_varchar = true, header = true, delim = ';') GROUP BY 1"
        ).fetchall()
        if country == "CH"
    }
    stops, abroad, nowhere = {}, [], []
    for stop, position in positions.items():
        old, new = (names[side].get(stop) for side in SIDES)
        entry = {"stop_number": stop, "name": new or old, "bfs": place.get(stop), "position": position}
        entry |= {"name_old": old} if old and new and old != new else {}
        if place.get(stop) in municipalities:
            stops[stop] = entry
        else:
            (nowhere if stop in swiss else abroad).append(entry)
    order = sorted(stops, key=lambda stop: (municipalities[stops[stop]["bfs"]]["canton"], stops[stop]["bfs"], stops[stop]["name"], stop))
    for index, stop in enumerate(order):
        stops[stop]["index"] = index
    return {stop: stops[stop] for stop in order}, abroad, nowhere


def normal_days(con):
    lines = {side: defaultdict(dict) for side in SIDES}
    totals = {side: defaultdict(dict) for side in SIDES}
    for side, feed in SIDES.items():
        for stop, label, day_type, n in con.execute(f"SELECT stop_number, label, day_type, normal FROM {feed}.line_normal WHERE normal > 0").fetchall():
            lines[side][stop, label][day_type] = n
        for stop, day_type, n in con.execute(f"SELECT stop_number, day_type, normal FROM {feed}.stop_normal WHERE normal > 0").fetchall():
            totals[side][stop][day_type] = n
    return lines, totals


def line_changes(lines, stops):
    changes = defaultdict(dict)
    for stop, label in lines["old"].keys() | lines["new"].keys():
        for day_type in pages.DAY_TYPES:
            difference = lines["new"].get((stop, label), {}).get(day_type, 0) - lines["old"].get((stop, label), {}).get(day_type, 0)
            if difference and stop in stops:
                changes[label, day_type][stop] = difference
    return changes


class Distances:
    def __init__(self, con):
        self.platforms = {side: defaultdict(list) for side in SIDES}
        for side, feed in SIDES.items():
            for label, stop, lat, lon in con.execute(f"SELECT label, stop_number, lat, lon FROM {feed}.platform WHERE boardings > 0 ORDER BY ALL").fetchall():
                self.platforms[side][label, stop].append(lv95(lat, lon))
        self.known = {}

    def metres(self, label, lost, gained):
        key = (label, lost, gained)
        if key not in self.known:
            self.known[key] = round(min(math.dist(a, b) for a in self.platforms["old"][label, lost] for b in self.platforms["new"][label, gained]))
        return self.known[key]


def moved_departures(changes, metres, near_m):
    lost = {stop: -n for stop, n in changes.items() if n < 0}
    gained = {stop: n for stop, n in changes.items() if n > 0}
    pairs = sorted((metres(a, b), a, b) for a in lost for b in gained)
    moves = []
    for distance, a, b in pairs:
        n = min(lost[a], gained[b])
        if distance <= near_m and n:
            lost[a] -= n
            gained[b] -= n
            moves.append((a, b, distance, n))
    return moves


def measure_distances(changes, distances):
    patterns = defaultdict(lambda: defaultdict(dict))
    for (label, day_type), found in changes.items():
        for stop, n in found.items():
            patterns[label][stop][day_type] = n
    nearest = {}
    for label, found in patterns.items():
        sides = defaultdict(lambda: ([], []))
        for stop, pattern in found.items():
            if len({n > 0 for n in pattern.values()}) == 1:
                sides[tuple(sorted((day_type, abs(n)) for day_type, n in pattern.items()))][min(pattern.values()) > 0].append(stop)
        for lost, gained in sides.values():
            used = set()
            for metres, a, b in sorted((distances.metres(label, a, b), a, b) for a in lost for b in gained):
                if not used & {a, b}:
                    used |= {a, b}
                    nearest[a, b] = metres
    counts = Counter(next((edge for edge in MEASURED_M if metres <= edge), None) for metres in nearest.values())
    print(f"{len(nearest)} pairs of stops where a line loses at one exactly what it gains at the other, by distance:")
    low = 0
    for edge in MEASURED_M:
        print(f"  {low} to {edge} m: {counts[edge]}, per 100 m {counts[edge] / (edge - low) * 100:.1f}")
        low = edge
    print(f"  farther: {counts[None]}")


def compare(stops, totals, moves):
    net = defaultdict(lambda: defaultdict(int))
    for (_, day_type), found in moves.items():
        for lost, gained, _, n in found:
            net[lost][day_type] -= n
            net[gained][day_type] += n
    change = {
        stop: {
            day_type: totals["new"].get(stop, {}).get(day_type, 0) - totals["old"].get(stop, {}).get(day_type, 0) - net[stop][day_type]
            for day_type in pages.DAY_TYPES
        }
        for stop in stops
    }
    return net, change


def check_municipalities(con, published):
    files = sorted(published.glob("*.departures.json"))
    if not files:
        raise SystemExit(f"no municipality to compare with in {published}")
    wrong, compared = [], []
    for path in files:
        document = json.loads(path.read_text(encoding="utf-8"))
        bfs = document["bfs_nr"]
        for side, feed in SIDES.items():
            listed = {(row["stop_number"], row["day_type"]): row[side]["value"] for row in document["by_stop"] if row[side]["value"]}
            counted = {
                (stop, day_type): total
                for stop, day_type, total in con.execute(
                    f"SELECT stop_number, day_type, total FROM {feed}.stop_normal JOIN place USING (stop_number) WHERE bfs = ?", [bfs]
                ).fetchall()
            }
            wrong += [f"{bfs} {side} {key}: page {listed.get(key)}, map {counted.get(key)}" for key in sorted(listed.keys() | counted.keys()) if listed.get(key) != counted.get(key)]
        compared.append(bfs)
    if wrong:
        raise SystemExit("the map does not agree with the municipality pages\n" + "\n".join(wrong[:20]))
    print(f"all stops of {compared} agree with the municipality pages")
    return compared


def all_day_types(values):
    return {day_type: values.get(day_type, 0) for day_type in pages.DAY_TYPES}


def stop_lines(con, stops, lines, moves):
    operators = pages.operator_names(con, OLD, NEW)
    labels = {label: (name, operator) for label, name, operator in con.execute("SELECT label, name, operator_id FROM label").fetchall()}
    partners = defaultdict(lambda: defaultdict(dict))
    for (label, day_type), found in moves.items():
        for lost, gained, metres, n in found:
            for key, stop, other in (("moved_to", lost, gained), ("moved_from", gained, lost)):
                partners[stop, label][key].setdefault(other, {"i": stops[other]["index"], "metres": metres, **all_day_types({})})[day_type] = n
    result = defaultdict(list)
    for stop, label in lines["old"].keys() | lines["new"].keys():
        if stop not in stops:
            continue
        name, operator = labels[label]
        old, new = (operators[side].get(operator) for side in SIDES)
        entry = {"name": name, "operator": new or old}
        entry |= {"operator_old": old} if old and new and old != new else {}
        entry |= {side: all_day_types(lines[side].get((stop, label), {})) for side in SIDES}
        entry |= {key: sorted(found.values(), key=lambda row: (row["metres"], row["i"])) for key, found in partners[stop, label].items()}
        result[stop].append(entry)
    for found in result.values():
        found.sort(key=lambda entry: (entry["name"], entry["operator"]))
    return result


def map_documents(files, infos, cantons, municipalities, stops, lines_of, totals, net, change):
    columns = {"x": [], "y": [], "bfs": [], "old": {}, "new": {}, "moved": {}}
    for stop in stops.values():
        columns["x"].append(round(stop["position"][0]))
        columns["y"].append(round(stop["position"][1]))
        columns["bfs"].append(stop["bfs"])
    for day_type in pages.DAY_TYPES:
        for side in SIDES:
            columns[side][day_type] = [totals[side].get(stop, {}).get(day_type, 0) for stop in stops]
        columns["moved"][day_type] = [net[stop][day_type] for stop in stops]
    listed = {canton["code"]: [] for canton in cantons}
    counts = {bfs: {"stops": 0, **{kind: all_day_types({}) for kind in ("fewer", "more")}} for bfs in municipalities}
    for number, stop in stops.items():
        entry = {"i": stop["index"], "stop_number": number, "name": stop["name"]}
        entry |= {"name_old": stop["name_old"]} if "name_old" in stop else {}
        listed[municipalities[stop["bfs"]]["canton"]].append({**entry, "lines": lines_of[number]})
        count = counts[stop["bfs"]]
        count["stops"] += 1
        for day_type in pages.DAY_TYPES:
            count["fewer"][day_type] += change[number][day_type] <= -MIN_CHANGE
            count["more"][day_type] += change[number][day_type] >= MIN_CHANGE
    boxes = list(zip(*(canton["bbox"] for canton in cantons)))
    head = {
        "schema_version": "1",
        "notice": pages.NOTICE,
        "data_version": DATA_VERSION,
        "comparison_id": COMPARISON,
        "timetables": {
            side: {"timetable_year": infos[feed]["last"].year, "published_on": str(infos[feed]["published_on"]), "file_hash": files[pages.FILES[feed]]["file_hash"]}
            for side, feed in SIDES.items()
        },
        "boundaries": BOUNDARIES,
        "near_m": NEAR_M,
        "extent": [min(boxes[0]), min(boxes[1]), max(boxes[2]), max(boxes[3])],
        "cantons": cantons,
        "municipalities": [{**municipality, **counts[bfs]} for bfs, municipality in municipalities.items()],
    }
    search = sorted([stop["name"], stop["index"]] for stop in stops.values())
    return {"map.json": head, "stops.json": columns, "search.json": search, **{f"stops/{code}.json": {"stops": found} for code, found in listed.items()}}


def report(con, stops, lines, totals, net, change, moves, abroad, nowhere, municipalities):
    names = {label: name for label, name in con.execute("SELECT label, name FROM label").fetchall()}
    for day_type in pages.DAY_TYPES:
        values = [change[stop][day_type] for stop in stops]
        moved = [found for (_, kind), found in moves.items() if kind == day_type]
        print(
            f"{day_type}: {sum(n <= -MIN_CHANGE for n in values)} stops with fewer, {sum(n >= MIN_CHANGE for n in values)} with more, "
            f"{sum(net[stop][day_type] != 0 for stop in stops)} with moved departures, {sum(n == 0 for n in values)} unchanged, "
            f"{sum(n for found in moved for *_, n in found)} departures moved in {sum(map(len, moved))} pairs"
        )
    print(f"stops {len(stops)}, abroad and left out {len(abroad)}, in Switzerland without a municipality and left out {len(nowhere)}: {sorted((stop['stop_number'], stop['name']) for stop in nowhere)}")
    idle = [stop for stop in stops if not any(totals[side].get(stop) for side in SIDES)]
    print(f"stops with a call but without a departure on a normal day in either year: {len(idle)}")
    for feed in SIDES.values():
        left = con.execute(
            f"""
            SELECT count(*) FILTER (mode = '{LEFT_OUT}'), list(name || ' ' || mode) FILTER (mode <> '{LEFT_OUT}'),
                   (SELECT count(DISTINCT stop_number) FROM {feed}.departure ANTI JOIN {feed}.platform USING (stop_number))
            FROM {feed}.named ANTI JOIN {feed}.line_label USING (line)
            """
        ).fetchone()
        print(f"{feed} left out: {left[0]} lines of the mode {LEFT_OUT}, other lines with interval service {left[1]}, stops with such lines only {left[2]}")
    ranked = sorted(stops, key=lambda stop: (change[stop]["weekday"], stop))

    def show(stop):
        found = []
        for label in sorted({label for number, label in lines["old"].keys() | lines["new"].keys() if number == stop}):
            old, new = (lines[side].get((stop, label), {}).get("weekday", 0) for side in SIDES)
            found += [f"{names[label]} {old}->{new}"] if old != new else []
        old, new = (totals[side].get(stop, {}).get("weekday", 0) for side in SIDES)
        return f"  {change[stop]['weekday']:+} ({old} -> {new}, moved {net[stop]['weekday']:+}) {stop} {stops[stop]['name']} in {municipalities[stops[stop]['bfs']]['name']}: {', '.join(found)}"

    print("largest losses on a weekday:", *map(show, ranked[: LARGEST["losses"]]), sep="\n")
    print("largest gains on a weekday:", *map(show, ranked[: -LARGEST["gains"] - 1 : -1]), sep="\n")
    print(f"stop numbers in one year only with {NAMED_FROM} or more departures a day:")
    for stop in stops:
        old, new = (totals[side].get(stop, {}) for side in SIDES)
        present = [con.execute(f"SELECT count(*) FROM {feed}.platform WHERE stop_number = ?", [stop]).fetchone()[0] > 0 for feed in SIDES.values()] if not old or not new else [True, True]
        if not all(present) and max([*old.values(), *new.values()], default=0) >= NAMED_FROM:
            print(f"{show(stop)} only in {'the old' if present[0] else 'the new'} timetable")


def choose_dates(con, feed):
    con.execute(
        f"""
        CREATE TABLE {feed}.chosen AS
        WITH expected AS (SELECT bfs, day_type, sum(normal)::INT AS normal FROM {feed}.line_normal JOIN on_map USING (stop_number) GROUP BY ALL),
        seen AS (
          SELECT bfs, day_type, date, sum(abs(n - normal) - normal)::INT AS off
          FROM {feed}.line_date JOIN {feed}.line_normal USING (stop_number, label, day_type) JOIN on_map USING (stop_number) GROUP BY ALL
        )
        SELECT bfs, day_type, date, coalesce(normal, 0) + coalesce(off, 0) AS distance
        FROM (SELECT DISTINCT bfs, canton FROM on_map) JOIN {feed}.day USING (canton)
        LEFT JOIN expected USING (bfs, day_type) LEFT JOIN seen USING (bfs, day_type, date)
        QUALIFY row_number() OVER (PARTITION BY bfs, day_type ORDER BY distance, date) = 1
        """
    )
    rows = con.execute(
        f"""
        SELECT day_type, count(*), count(*) FILTER (abs(coalesce(n, 0) - normal) >= {MIN_CHANGE}), count(DISTINCT bfs) FILTER (abs(coalesce(n, 0) - normal) >= {MIN_CHANGE}), max(abs(coalesce(n, 0) - normal))
        FROM {feed}.stop_normal JOIN on_map USING (stop_number) JOIN {feed}.chosen USING (bfs, day_type)
        LEFT JOIN (SELECT stop_number, date, sum(n)::INT AS n FROM {feed}.line_date GROUP BY ALL) USING (stop_number, date)
        GROUP BY 1 ORDER BY 1
        """
    ).fetchall()
    for day_type, stops, differing, municipalities, most in rows:
        print(f"{feed} {day_type}: on the chosen date {differing} of {stops} stops differ from their median by {MIN_CHANGE} or more, in {municipalities} municipalities, at most by {most}")


def load_rides(con, feed, twins):
    pages.load_entries(con, feed, "SELECT bfs FROM on_map")
    pages.load_linked(con, feed)
    con.execute(
        f"""
        CREATE TABLE {feed}.ride AS
        SELECT e.bfs, e.canton, c.day_type, e.t, e.seq, e.shift, s.date, l.from_t IS NOT NULL AS goes_on
        FROM {feed}.entry e
        JOIN {feed}.chosen c USING (bfs)
        JOIN {feed}.service_date s ON s.service_id = e.service_id AND s.date = c.date - e.shift
        JOIN {feed}.trip USING (t) SEMI JOIN {feed}.line_label USING (line)
        LEFT JOIN {twins} w USING (trip_id)
        LEFT JOIN (SELECT DISTINCT from_t, date FROM {feed}.linked) l ON l.from_t = e.t AND l.date = s.date
        QUALIFY row_number() OVER (PARTITION BY e.bfs, c.day_type, e.shift, coalesce(kept_id, trip_id) ORDER BY goes_on DESC, trip_id) = 1
        """
    )
    con.execute(
        f"""
        CREATE TABLE {feed}.start AS
        WITH RECURSIVE needed AS (
          SELECT DISTINCT t FROM {feed}.ride
          UNION
          SELECT to_t FROM needed JOIN {feed}.linked ON from_t = needed.t
        )
        SELECT t, label, mode, arg_min(dep_s, seq) AS start_s
        FROM {feed}.call SEMI JOIN needed USING (t) JOIN {feed}.trip USING (t) JOIN {feed}.line_label USING (line) GROUP BY ALL
        """
    )
    con.execute(
        f"""
        CREATE TABLE {feed}.shape_of AS
        WITH timed AS (
          SELECT t, count(*) AS calls, sum(hash(seq, stop_number, arr_s - start_s, dep_s - start_s, can_board, can_alight)) AS content
          FROM {feed}.call JOIN {feed}.start USING (t) GROUP BY t
        )
        SELECT t, start_s, min(t) OVER (PARTITION BY label, mode, calls, content) AS shape FROM timed JOIN {feed}.start USING (t)
        """
    )
    con.execute(
        f"""
        CREATE TABLE {feed}.shape AS
        SELECT t AS shape, label, mode, list([seq, stop_number, arr_s - start_s, dep_s - start_s, can_board::INT, can_alight::INT] ORDER BY seq) AS calls
        FROM {feed}.call JOIN {feed}.start USING (t) SEMI JOIN {feed}.shape_of ON shape = t GROUP BY ALL
        """
    )


def part(calls, seq, shift, start_s, home):
    first = next(i for i, call in enumerate(calls) if call[0] == seq)
    begin = calls[first][3]
    found = [(stop, arr - begin, alight) for _, stop, arr, _, _, alight in calls[first:]]
    board = [i for i, (_, stop, _, dep, can_board, _) in enumerate(calls[first:]) if can_board and stop in home and (start_s + dep - pages.DAY_CUT_S) // 86400 == shift]
    return begin, found, board


def finish(found, board, linked_from, closed):
    last = max((i for i, (_, _, alight) in enumerate(found) if i > board[0] and alight and i not in closed), default=None)
    if last is None:
        return None
    found = found[: last + 1]
    return (
        tuple(stop for stop, _, _ in found),
        tuple(0 if i == 0 else seconds // 60 for i, (_, seconds, _) in enumerate(found)),
        tuple(i for i in board if i < last),
        tuple(i for i, (_, _, alight) in enumerate(found) if i and (not alight or i in closed)),
        linked_from if linked_from is not None and linked_from < last else None,
    )


def linked_paths(ride, first, trips, links, again):
    bfs, t, shift, date = ride
    paths, seen = [], {t}

    def follow(trip, calls, begin_s):
        following = [other for other in links.get((trip, date), ()) if other not in seen]
        if not following:
            paths.append(calls)
            return
        for other in following:
            if other in seen:
                paths.append(calls)
                continue
            seen.add(other)
            start_s, other_calls = trips[other]
            limit = again.get((bfs, other, shift), math.inf)
            added = [(stop, start_s + arr - begin_s, alight) for seq, stop, arr, _, _, alight in other_calls if seq < limit]
            if added and added[0][0] == calls[-1][0] and calls[-1][2] >= added[0][2]:
                added = added[1:]
            if limit < math.inf:
                paths.append(calls + added)
            else:
                follow(other, calls + added, begin_s)

    begin_s, found = first
    follow(t, found, begin_s)
    return paths


class Patterns:
    def __init__(self):
        self.lines, self.found = {}, {}

    def add(self, side, line, shape, day_type, minutes):
        number = self.lines.setdefault(line, len(self.lines))
        self.found.setdefault((side, number, *shape), {kind: [] for kind in pages.DAY_TYPES})[day_type].extend(minutes)


def collect_patterns(con, side, feed, canton, shapes, home, result):
    rows = con.execute(
        f"""
        SELECT bfs, shape, seq, shift, day_type, list(start_s ORDER BY start_s)
        FROM {feed}.ride JOIN {feed}.shape_of USING (t) WHERE canton = ? AND NOT goes_on GROUP BY ALL ORDER BY ALL
        """,
        [canton],
    ).fetchall()
    for bfs, shape, seq, shift, day_type, starts in rows:
        line, calls = shapes[shape]
        by_board = defaultdict(list)
        for start_s in starts:
            begin, found, board = part(calls, seq, shift, start_s, home[bfs])
            by_board[tuple(board)].append((start_s + begin - 86400 * shift) // 60)
        for board, minutes in by_board.items():
            pattern = finish(found, board, None, ())
            if pattern:
                result[bfs].add(side, line, pattern, day_type, minutes)
    rides = con.execute(
        f"SELECT bfs, t, seq, shift, day_type, date, shape, start_s FROM {feed}.ride JOIN {feed}.shape_of USING (t) WHERE canton = ? AND goes_on ORDER BY ALL", [canton]
    ).fetchall()
    con.execute(f"CREATE OR REPLACE TEMP TABLE going AS SELECT DISTINCT t, date FROM {feed}.ride WHERE canton = ? AND goes_on", [canton])
    con.execute(
        f"""
        CREATE OR REPLACE TEMP TABLE reached AS
        WITH RECURSIVE reached AS (
          SELECT from_t, to_t, l.date FROM {feed}.linked l JOIN going ON t = from_t AND going.date = l.date
          UNION
          SELECT l.from_t, l.to_t, l.date FROM reached r JOIN {feed}.linked l ON l.from_t = r.to_t AND l.date = r.date
        )
        FROM reached
        """
    )
    links = defaultdict(list)
    for from_t, to_t, date in con.execute("SELECT from_t, to_t, date FROM reached ORDER BY ALL").fetchall():
        links[from_t, date].append(to_t)
    trips = {
        t: (start_s, shapes[shape][1])
        for t, start_s, shape in con.execute(f"SELECT DISTINCT t, start_s, shape FROM reached JOIN {feed}.shape_of ON t = to_t").fetchall()
    }
    again = {
        (bfs, t, shift): seq
        for bfs, t, shift, seq in con.execute(f"SELECT bfs, t, shift, seq FROM {feed}.entry SEMI JOIN reached ON t = to_t WHERE canton = ?", [canton]).fetchall()
    }
    for bfs, t, seq, shift, day_type, date, shape, start_s in rides:
        line, calls = shapes[shape]
        begin, found, board = part(calls, seq, shift, start_s, home[bfs])
        minute = (start_s + begin - 86400 * shift) // 60
        reached = set()
        for number, path in enumerate(linked_paths((bfs, t, shift, date), (start_s + begin, found), trips, links, again)):
            closed = {i for i, (stop, _, _) in enumerate(path) if number and (i < len(found) or stop in reached)}
            reached |= {stop for i, (stop, _, alight) in enumerate(path) if i and alight}
            pattern = finish(path, board, len(found) - 1, closed)
            if pattern:
                result[bfs].add(side, line, pattern, day_type, [minute])


def place_document(bfs, days, patterns, stops, elsewhere, line_names):
    used = {}
    listed = []
    for (side, line, calls, minutes, board, no_alight, linked_from), departures in sorted(patterns.found.items(), key=lambda item: (item[0][:6], item[0][6] or 0)):
        entry = {"side": side, "line": line, "calls": [used.setdefault(stop, len(used)) for stop in calls], "minutes": minutes, "board": board}
        entry |= {"no_alight": no_alight} if no_alight else {}
        entry |= {"linked_from": linked_from} if linked_from is not None else {}
        listed.append({**entry, "departures": {day_type: sorted(found) for day_type, found in departures.items()}})
    rows = []
    for stop in used:
        if stop in stops:
            rows.append([stops[stop]["index"], stops[stop]["name"], stops[stop]["bfs"]])
        else:
            rows.append([None, elsewhere[stop]["name"], None, *map(round, elsewhere[stop]["position"])])
    lines = [{"name": line_names[label][0], "operator": line_names[label][1], "mode": mode} for label, mode in patterns.lines]
    return {"bfs_nr": bfs, "days": days, "stops": rows, "lines": lines, "patterns": listed}


def trips_from_patterns(document):
    rides = defaultdict(lambda: defaultdict(list))
    for number, pattern in enumerate(document["patterns"]):
        closed = set(pattern.get("no_alight", ()))
        linked_from = pattern.get("linked_from", math.inf)
        reached = {}
        for position, call in enumerate(pattern["calls"]):
            bfs = document["stops"][call][2]
            if position > pattern["board"][0] and position not in closed and bfs not in (None, document["bfs_nr"]):
                reached.setdefault(bfs, position > linked_from)
        splits = "linked_from" in pattern
        ride = (pattern["line"], *pattern["calls"][: linked_from + 1], *pattern["minutes"][: linked_from + 1]) if splits else number
        for day_type, departures in pattern["departures"].items():
            for minute, n in Counter(departures).items():
                for bfs, linked in reached.items():
                    rides[pattern["side"], day_type, bfs][ride, minute].append((n, linked))
    return {
        key: (sum(max(n for n, _ in found) for found in by_ride.values()), sum(max(n for n, _ in found) for found in by_ride.values() if all(linked for _, linked in found)))
        for key, by_ride in rides.items()
    }


def trips_from_calls(con, bfs, municipalities):
    counts = {}
    for side, feed in SIDES.items():
        schema = f"check_{side}"
        con.execute(f"CREATE SCHEMA {schema}")
        for table in ("trip", "link", "service_date", "call"):
            con.execute(f"CREATE VIEW {schema}.{table} AS FROM {feed}.{table}")
        con.execute(f"CREATE VIEW {schema}.wanted_stop AS FROM {feed}.wanted_stop WHERE bfs = {bfs}")
        con.execute(f"CREATE TABLE {schema}.day AS SELECT canton, date, day_type FROM {feed}.chosen JOIN (SELECT DISTINCT bfs, canton FROM on_map) USING (bfs) WHERE bfs = {bfs}")
        pages.load_destinations(con, schema, str(bfs), f"{side}_twin")
        for place, day_type, trips, linked in con.execute(f"SELECT place_id, day_type, trips, linked_trips FROM {schema}.direct_trips WHERE starts_with(place_id, 'bfs:')").fetchall():
            if int(place[4:]) in municipalities:
                counts[side, day_type, int(place[4:])] = (trips, linked)
        con.execute(f"DROP SCHEMA {schema} CASCADE")
    return counts


def write_places(con, folder, stops, elsewhere, municipalities, checked, say):
    con.execute("CREATE TABLE on_map (stop_number INT, bfs INT, canton TEXT)")
    rows = [(stop, entry["bfs"], municipalities[entry["bfs"]]["canton"]) for stop, entry in stops.items()]
    con.execute("INSERT INTO on_map SELECT unnest(?), unnest(?), unnest(?)", [list(column) for column in zip(*rows)])
    days = defaultdict(lambda: {day_type: {} for day_type in pages.DAY_TYPES})
    shapes = {}
    for side, feed in SIDES.items():
        choose_dates(con, feed)
        load_rides(con, feed, f"{side}_twin")
        for bfs, day_type, date in con.execute(f"SELECT bfs, day_type, date FROM {feed}.chosen").fetchall():
            days[bfs][day_type][side] = str(date)
        shapes[side] = {shape: ((label, mode), calls) for shape, label, mode, calls in con.execute(f"SELECT shape, label, mode, calls FROM {feed}.shape").fetchall()}
        say(f"{feed} {len(shapes[side])} kinds of trips on the chosen dates")
    operators = pages.operator_names(con, OLD, NEW)
    line_names = {
        label: (name, operators["new"].get(operator) or operators["old"][operator])
        for label, name, operator in con.execute("SELECT label, name, operator_id FROM label").fetchall()
    }
    home = defaultdict(set)
    for stop, entry in stops.items():
        home[entry["bfs"]].add(stop)
    sizes, counted = [], {}
    for canton in sorted({municipalities[bfs]["canton"] for bfs in home}):
        result = defaultdict(Patterns)
        for side, feed in SIDES.items():
            collect_patterns(con, side, feed, canton, shapes[side], home, result)
        for bfs in sorted(found for found in home if municipalities[found]["canton"] == canton):
            document = place_document(bfs, days[bfs], result[bfs], stops, elsewhere, line_names)
            path = folder / "places" / f"{bfs}.json"
            pages.write(path, document)
            sizes.append((path.stat().st_size, bfs, path))
            if bfs in checked:
                counted[bfs] = trips_from_patterns(document)
    wrong = []
    for bfs in checked:
        expected = trips_from_calls(con, bfs, municipalities)
        wrong += [f"{bfs} {key}: patterns {counted[bfs].get(key)}, calls {expected.get(key)}" for key in sorted(counted[bfs].keys() | expected.keys()) if counted[bfs].get(key) != expected.get(key)]
    if wrong:
        raise SystemExit(f"the patterns do not give the direct trips of the chosen dates, {len(wrong)} cases\n" + "\n".join(wrong[:20]))
    print(f"direct trips of {checked} on the chosen dates: patterns and calls agree")
    print(f"{len(sizes)} places, {sum(size for size, *_ in sizes)} bytes, largest:")
    for size, bfs, path in sorted(sizes, reverse=True)[:5]:
        print(f"  {municipalities[bfs]['name']} {size}, {len(gzip.compress(path.read_bytes(), mtime=0))} with gzip")


def feature(properties, shapes):
    coordinates = [[[[round(x, 2), round(y, 2)] for x, y in zip(xs, ys)] for xs, ys in outline] for outline in shapes]
    return {"type": "Feature", "properties": properties, "geometry": {"type": "MultiPolygon", "coordinates": coordinates}}


def border_features(boundaries, lakes, cantons):
    codes = {canton["name"]: canton["code"] for canton in cantons}
    outlines = [(codes[name], list(rings(blob))) for name, blob in read_table(boundaries, "SELECT name, geom FROM tlm_kantonsgebiet")]
    by_number = {number: codes[name] for number, name in read_table(boundaries, "SELECT kantonsnummer, name FROM tlm_kantonsgebiet")}
    areas = [
        feature({"id": number, "kind": region_kind(object_type, country, number), "canton": by_number[canton]}, polygons(blob))
        for number, object_type, country, canton, blob in read_table(boundaries, "SELECT bfs_nummer, objektart, icc, kantonsnummer, geom FROM tlm_hoheitsgebiet ORDER BY bfs_nummer")
        if canton in by_number
    ]
    smallest = CANTON_BORDERS["lake_m2"]
    large, points = [], []
    for number, blob in read_table(lakes, "SELECT id, geom FROM tlmregio_hydrography_lake ORDER BY id"):
        shapes = list(polygons(blob))
        size = sum(abs(ring_area(*ring)) * (1 if i == 0 else -1) for outline in shapes for i, ring in enumerate(outline))
        if size >= smallest:
            xs, ys = shapes[0][0]
            step = max(1, len(xs) // LAKE_POINTS)
            points += [(x, y) for x, y in zip(xs[::step], ys[::step])]
            large.append((number, size, shapes, len(points)))
    inside, _ = locate(points, [(code, code, "canton", outline) for code, outline in outlines])
    features, begin = [], 0
    for number, size, shapes, end in large:
        touched = sorted({outlines[index][0] for index in inside[begin:end] if index is not None})
        begin = end
        if touched:
            features.append(feature({"id": number, "m2": round(size), "cantons": " ".join(touched)}, shapes))
    return areas, features


def ring_area(xs, ys):
    return sum((xs[i] - xs[0]) * (ys[i + 1] - ys[0]) - (xs[i + 1] - xs[0]) * (ys[i] - ys[0]) for i in range(len(xs) - 1)) / 2


def mapshaper_commands(cantons):
    country, detail = COUNTRY_BORDERS, CANTON_BORDERS
    commands = [
        "mapshaper",
        "-i areas.json lakes.json combine-files",
        f"-simplify weighted interval={detail['interval']} keep-shapes target=areas,lakes",
    ]
    for canton in cantons:
        code = canton["code"]
        commands += [
            f"-filter 'canton == \"{code}\" && kind == \"municipality\"' + name=municipalities target=areas",
            f"-filter 'canton == \"{code}\"' + name=outline target=areas",
            "-dissolve canton + name=cantons target=outline",
            "-each 'id = canton, delete canton' target=cantons",
            f"-filter 'cantons.split(\" \").includes(\"{code}\")' + name=lake target=lakes",
            f"-rename-layers {code}_municipalities,{code}_cantons,{code}_lakes target=municipalities,cantons,lake",
            f"-o {code}.json format=topojson id-field=id quantization={detail['quantization']} target={code}_municipalities,{code}_cantons,{code}_lakes",
            f"-drop target=outline,{code}_municipalities,{code}_cantons,{code}_lakes",
        ]
    commands += [
        f"-simplify weighted interval={country['interval']} keep-shapes target=areas,lakes",
        "-filter 'kind == \"municipality\"' + name=CH_municipalities target=areas",
        "-dissolve canton + name=CH_cantons target=areas",
        "-each 'id = canton, delete canton' target=CH_cantons",
        f"-filter 'm2 >= {country['lake_m2']}' + name=CH_lakes target=lakes",
        f"-o CH.json format=topojson id-field=id quantization={country['quantization']} target=CH_municipalities,CH_cantons,CH_lakes",
    ]
    return "\n".join(commands) + "\n"


def check_borders(name, topology, municipalities, codes, limit):
    found = {kind: [geometry.get("id") for geometry in topology["objects"][kind]["geometries"] if geometry["type"]] for kind in ("municipalities", "cantons")}
    wrong = []
    if sorted(found["municipalities"]) != sorted(municipalities):
        wrong.append(f"municipalities differ: {sorted(set(found['municipalities']) ^ set(municipalities))[:10]}")
    if sorted(found["cantons"]) != sorted(codes):
        wrong.append(f"cantons {found['cantons']}")
    used = Counter()
    for geometry in topology["objects"]["municipalities"]["geometries"]:
        shapes = geometry["arcs"] if geometry["type"] == "MultiPolygon" else [geometry["arcs"]]
        used.update({arc if arc >= 0 else ~arc for shape in shapes for ring in shape for arc in ring})
    shared = sum(n == 2 for n in used.values())
    if max(used.values()) > 2 or (len(municipalities) > 1 and not shared):
        wrong.append(f"{shared} arcs are shared by two municipalities, an arc has up to {max(used.values())}")
    size = len(gzip.compress(json.dumps(topology, separators=(",", ":")).encode(), mtime=0))
    if size > limit:
        wrong.append(f"{size} bytes with gzip, the limit is {limit}")
    if wrong:
        raise SystemExit(f"borders {name}: " + "; ".join(wrong))
    return size, shared


def write_borders(files, spill, folder, cantons, municipalities):
    areas, lakes = border_features(spill / "boundaries.gpkg", extract(files, LAKE_FILE, spill / "lakes.gpkg", "Product_LV95.gpkg"), cantons)
    work = spill / "borders"
    work.mkdir()
    for name, features in (("areas", areas), ("lakes", lakes)):
        (work / f"{name}.json").write_text(json.dumps({"type": "FeatureCollection", "features": features}), encoding="utf-8")
    (work / "commands.txt").write_text(mapshaper_commands(cantons), encoding="utf-8")
    done = subprocess.run([shutil.which("npx"), "--yes", "--ignore-scripts", MAPSHAPER, "commands.txt"], cwd=work, capture_output=True, encoding="utf-8")
    if done.returncode:
        raise SystemExit(f"mapshaper: {done.stderr[-2000:]}")
    sizes = {}
    for code in ["CH", *(canton["code"] for canton in cantons)]:
        topology = json.loads((work / f"{code}.json").read_text(encoding="utf-8"))
        topology["objects"] = {kind: topology["objects"][f"{code}_{kind}"] for kind in ("municipalities", "cantons", "lakes") if f"{code}_{kind}" in topology["objects"]}
        topology["objects"].setdefault("lakes", {"type": "GeometryCollection", "geometries": []})
        for layer in topology["objects"].values():
            for geometry in layer["geometries"]:
                geometry.pop("properties", None)
        listed = [bfs for bfs, found in municipalities.items() if code in ("CH", found["canton"])]
        wanted = [canton["code"] for canton in cantons if code in ("CH", canton["code"])]
        sizes[code] = check_borders(code, topology, listed, wanted, (COUNTRY_BORDERS if code == "CH" else CANTON_BORDERS)["gzip"])
        pages.write(folder / ("borders.topojson" if code == "CH" else f"borders/{code}.topojson"), topology)
    print(f"{len(lakes)} lakes of swissTLMRegio; borders with gzip and arcs shared by two municipalities: {sizes}")


def replace_folder(target, staging):
    previous = target.parent / f"{target.name}-previous"
    shutil.rmtree(previous, ignore_errors=True)
    if target.exists():
        target.rename(previous)
    staging.rename(target)
    shutil.rmtree(previous, ignore_errors=True)


def run(arguments):
    started = time.perf_counter()
    files = pages.raw_files(arguments.store)
    spill = arguments.target.parent / f"{arguments.target.name}-spill"
    shutil.rmtree(spill, ignore_errors=True)
    spill.mkdir(parents=True)
    con = duckdb.connect(str(spill / "map.duckdb"), config={"memory_limit": arguments.memory, "threads": 3, "temp_directory": str(spill)})
    con.execute("SET preserve_insertion_order = false")

    def say(text):
        print(f"{text} after {time.perf_counter() - started:.0f} s", flush=True)

    pages.load_places(con, files)
    cantons, municipalities = load_areas(con, extract(files, BOUNDARY_FILE, spill / "boundaries.gpkg"))
    codes = [canton["code"] for canton in cantons]
    bases = {side: (arguments.work / feed).as_posix() for side, feed in SIDES.items()}
    load_line_names(con, bases)
    repeated_trips(con, bases)
    infos = {}
    for side, feed in SIDES.items():
        infos[feed] = pages.load_feed(con, arguments.work, files, feed, spill)
        pages.load_days(con, feed, infos[feed])
        pages.check_holidays(con, arguments.work, feed, infos[feed], codes)
        pages.load_calls(con, arguments.work, feed, "SELECT bfs FROM place")
        pages.load_departures(con, feed)
        pages.load_repeated(con, feed, f"{side}_twin")
        say(f"{feed} loaded")
    load_labels(con)
    for feed in SIDES.values():
        load_counts(con, feed, codes)
        load_platforms(con, arguments.work, feed)
    checked = check_municipalities(con, arguments.pages)
    say("normal days counted")
    stops, abroad, nowhere = load_stops(con, files, municipalities)
    lines, totals = normal_days(con)
    changes = line_changes(lines, stops)
    distances = Distances(con)
    measure_distances(changes, distances)
    moves = {key: moved_departures(found, lambda a, b, label=key[0]: distances.metres(label, a, b), NEAR_M) for key, found in changes.items()}
    net, change = compare(stops, totals, moves)
    documents = map_documents(files, infos, cantons, municipalities, stops, stop_lines(con, stops, lines, moves), totals, net, change)
    report(con, stops, lines, totals, net, change, moves, abroad, nowhere, municipalities)
    staging = arguments.target.parent / f"{arguments.target.name}-staging"
    shutil.rmtree(staging, ignore_errors=True)
    for name, document in documents.items():
        pages.write(staging / name, document)
    say("map written")
    if arguments.borders:
        write_borders(files, spill, staging, cantons, municipalities)
        say("borders written")
    else:
        print("no borders, because --borders is not given")
    write_places(con, staging, stops, {stop["stop_number"]: stop for stop in abroad + nowhere}, municipalities, checked, say)
    con.close()
    replace_folder(arguments.target, staging)
    shutil.rmtree(spill)
    say("finished")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser()
    parser.add_argument("store", type=Path)
    parser.add_argument("work", type=Path, help="tables of load_gtfs.py")
    parser.add_argument("pages", type=Path, help="pages/data/final2026-final2027 of preview_pages.py, every municipality in it must agree")
    parser.add_argument("target", type=Path, help="folder that is replaced by the result")
    parser.add_argument("--borders", action="store_true", help=f"also the borders, runs {MAPSHAPER} (MPL-2.0) with npx")
    parser.add_argument("--memory", default="3GB")
    run(parser.parse_args())
