import argparse
import datetime as dt
import gzip
import json
import math
import random
import re
import shutil
import sqlite3
import subprocess
import sys
import time
import zipfile
from collections import Counter, defaultdict
from itertools import count, groupby, product
from pathlib import Path

import duckdb

sys.path.insert(0, str(Path(__file__).parent))
import preview_pages as pages
from municipality_by_location import lv95, place as locate, polygons, region_kind, regions, rings
from raw_store import MB, checked_members, quoted

COMPARISON = "final2026-final2027"
OLD, NEW = pages.COMPARISONS[COMPARISON][:2]
SIDES = {"old": OLD, "new": NEW}
DATA_VERSION = "preview-2027-01-01"
BOUNDARIES = {"edition": "2026-01", "credit": "©swisstopo"}
CHECKED_BY_HAND = 0
SOURCES = [
    *pages.SOURCES,
    {
        "id": "swisstopo",
        "attribution": "©swisstopo, swissBOUNDARIES3D und swissTLMRegio",
        "url": "https://www.swisstopo.admin.ch",
        "terms_url": "https://www.swisstopo.admin.ch/de/nutzungsbedingungen-kostenlose-geodaten-und-geodienste",
    },
]
BOUNDARY_FILE = "swissboundaries3d_2026-01_2056_5728.gpkg.zip"
LAKE_FILE = "swisstlmregio_2026_2056.gpkg.zip"
MAPSHAPER = Path(__file__).parent / "mapshaper"
CANTON_CODE = re.compile(r"[A-Z]{2}")
COUNTRY_BORDERS = {"interval": 250, "lake_m2": 1_000_000, "quantization": 10_000, "gzip": 150_000}
CANTON_BORDERS = {"interval": 55, "lake_m2": 50_000, "quantization": 20_000, "gzip": 60_000}
LAKE_POINTS = 100
CONTINUOUS_S = 60
SEASON_WEEKS = 13
NEAR_M = 200
MENTIONED_WITHIN_M = 500
MENTIONED_STOPS = 3
MIN_CHANGE = 1
KINDS = ("fewer", "more", "uneven", "incomplete")
CONFIRMED_SHARE = 0.5
OUTSIDE_DAYS = 43
CONTRADICTING_SHARE = 0.02
YEAR = dt.timedelta(days=364)
WEEK = dt.timedelta(days=7)
SEASON_GAP = 21
OTHER_DATES_SHARE = 0.5
MISSING_DAYS = 90
FULL_YEAR_SHARE = 0.95
UNUSUAL_SHARE = 0.01
PROVEN_SHARE = 0.9
PAIRS_CHECKED = 200
PAIRS_SEED = 2027
CHANGE_TIME_FILES = ("OeV_Sammlung_CH_HRDF_5_40_41_2026_20250523_212417.zip", "OeV_Sammlung_CH_HRDF_5_40_41_2027_20261218_204413.zip")
PAIR_BYTES = 330_000
CHANGE_TIME_SOURCE = "https://www.tp-info.ch/sites/default/files/2023-03/datenmanagement_umsteigezeit_transfertzeit_ski_v.0.3_de.pdf"
PAIR_ROW = re.compile(r"(\d{7}) (.{6}) (.{3}) (.{8}) ([HR*]) (.{6}) (.{3}) (.{8}) ([HR*]) (\d{3})[! ]")
DIRECTIONS = {"H": "0", "R": "1"}
MEASURED_M = (50, 100, 150, 200, 250, 300, 400, 600, 1000, 2000, 5000)
NAMED_FROM = 50
RENAME_ATTEMPTS = 30
LARGEST = 10
COPIES_LISTED = 20


def load_cable(con):
    for feed in SIDES.values():
        con.execute(
            f"""
            CREATE TABLE {feed}.cable_hop AS
            SELECT DISTINCT line, service_id, stop_number AS a, next AS b, dep_s
            FROM (
              SELECT t, stop_number, dep_s, lead(stop_number) OVER (PARTITION BY t ORDER BY seq) AS next
              FROM {feed}.call SEMI JOIN (SELECT t FROM {feed}.trip SEMI JOIN (FROM {feed}.line WHERE mode = 'cable') USING (line)) USING (t)
            ) JOIN {feed}.trip USING (t) WHERE next IS NOT NULL AND next <> stop_number
            """
        )
        con.execute(
            f"""
            CREATE TABLE {feed}.cable_gap AS
            SELECT a, b, mode(gap) AS gap
            FROM (
              SELECT a, b, dep_s - lag(dep_s) OVER (PARTITION BY a, b, date ORDER BY dep_s) AS gap
              FROM (SELECT DISTINCT a, b, date, dep_s FROM {feed}.cable_hop JOIN {feed}.service_date USING (service_id))
            )
            WHERE gap > 0 GROUP BY a, b
            """
        )


def installations(pairs):
    root = {}

    def find(stop):
        while root.setdefault(stop, stop) != stop:
            stop = root[stop]
        return stop

    for a, b in pairs:
        root[find(a)] = find(b)
    return {stop: find(stop) for stop in list(root)}


def longest_row(weeks):
    return max((len(list(row)) for _, row in groupby(sorted(weeks), key=lambda week, count=count(): week - next(count))), default=0)


def judge_cable(pairs, gaps, weeks):
    if not all(pairs.values()):
        return "one_year"
    if any((gaps["old"].get(pair) == CONTINUOUS_S) != (gaps["new"].get(pair) == CONTINUOUS_S) for pair in pairs["old"] & pairs["new"]):
        return "continuous"
    if pairs["old"] != pairs["new"]:
        return "stops"
    if max(longest_row(weeks["new"] - weeks["old"]), longest_row(weeks["old"] - weeks["new"])) >= SEASON_WEEKS:
        return "season"
    return None


def load_cable_apart(con, matched):
    load_cable(con)
    gaps = {side: {(a, b): gap for a, b, gap in con.execute(f"SELECT a, b, gap FROM {feed}.cable_gap").fetchall()} for side, feed in SIDES.items()}
    hops = {side: con.execute(f"SELECT DISTINCT line, a, b FROM {feed}.cable_hop").fetchall() for side, feed in SIDES.items()}
    of = installations((a, b) for found in hops.values() for _, a, b in found)
    parts = {number: {"pairs": {side: set() for side in SIDES}, "weeks": {side: set() for side in SIDES}, "lines": {side: set() for side in SIDES}} for number in of.values()}
    for side, feed in SIDES.items():
        for line, a, b in hops[side]:
            parts[of[a]]["pairs"][side].add((a, b))
            parts[of[a]]["lines"][side].add(line)
        for a, week in con.execute(
            f"SELECT DISTINCT a, date_diff('day', (SELECT min(date) FROM {feed}.day), date) // 7 FROM (SELECT DISTINCT a, service_id FROM {feed}.cable_hop) JOIN {feed}.service_date USING (service_id)"
        ).fetchall():
            parts[of[a]]["weeks"][side].add(week)
        con.execute(f"CREATE TABLE {feed}.cable_apart (line TEXT, reason TEXT)")
    reasons, lines = Counter(), {side: {} for side in SIDES}
    for part in parts.values():
        reason = judge_cable(part["pairs"], gaps, part["weeks"])
        reasons[reason or "compared"] += 1
        for side in SIDES:
            for line in part["lines"][side]:
                if lines[side].setdefault(line, reason) != reason:
                    raise SystemExit(f"{line} runs on a cable car that is compared and on one that is not")
        if not reason and all(len(found) == 1 for found in part["lines"].values()):
            matched["pairs"][next(iter(part["lines"]["old"]))] = next(iter(part["lines"]["new"]))
    for side, feed in SIDES.items():
        rows = [(line, reason) for line, reason in sorted(lines[side].items()) if reason]
        if rows:
            con.executemany(f"INSERT INTO {feed}.cable_apart VALUES (?, ?)", rows)
    print(f"cable cars by the form of the two files: {dict(sorted(reasons.items()))}")


def load_labels(con, matched):
    load_cable_apart(con, matched)
    joined = pages.joined_operators(con, OLD, NEW)
    con.execute("CREATE TABLE joined (agency_id TEXT, new_id TEXT)")
    for pair in joined.items():
        con.execute("INSERT INTO joined VALUES (?, ?)", pair)
    for feed in SIDES.values():
        con.execute(
            f"CREATE TABLE {feed}.named AS SELECT line, name, mode, CASE WHEN on_demand THEN 'on_demand' ELSE reason END AS apart, agency_id, coalesce(new_id, agency_id) AS operator_id "
            f"FROM {feed}.line LEFT JOIN joined USING (agency_id) LEFT JOIN {feed}.cable_apart USING (line)"
        )
    con.execute(
        "CREATE TABLE interval_name AS "
        + " UNION ".join(f"SELECT name, operator_id FROM {feed}.named SEMI JOIN {feed}.interval_line USING (line) WHERE mode <> 'cable'" for feed in SIDES.values())
    )
    for feed in SIDES.values():
        con.execute(f"UPDATE {feed}.named SET apart = 'interval' WHERE apart IS NULL AND mode <> 'cable' AND (name, operator_id) IN (FROM interval_name)")
    listed = {side: defaultdict(set) for side in SIDES}
    for side, feed in SIDES.items():
        for line, name, operator in con.execute(
            f"SELECT line, name, operator_id FROM {feed}.named WHERE apart IS NULL"
        ).fetchall():
            listed[side][name, operator].add(line)
    renamed, uncertain = renamed_lines(listed, matched)
    rows = []
    for name, operator in sorted((listed["old"].keys() | listed["new"].keys()) - renamed.keys()):
        former = next((old for old, new in renamed.items() if new == (name, operator)), (name, operator))
        rows.append((len(rows) + 1, name, operator, *former, (name, operator) in uncertain))
    con.execute("CREATE TABLE label (label INT, name TEXT, operator_id TEXT, name_old TEXT, operator_old TEXT, uncertain BOOLEAN)")
    con.execute("INSERT INTO label SELECT unnest(?), unnest(?), unnest(?), unnest(?), unnest(?), unnest(?)", [list(column) for column in zip(*rows)])
    for side, feed in SIDES.items():
        keys = "name_old = n.name AND operator_old = n.operator_id" if side == "old" else "label.name = n.name AND label.operator_id = n.operator_id"
        con.execute(f"CREATE TABLE {feed}.line_label AS SELECT line, label, mode FROM {feed}.named n JOIN label ON {keys} WHERE apart IS NULL")
        con.execute(f"CREATE TABLE {feed}.left_line AS SELECT line, name, operator_id, mode, apart FROM {feed}.named WHERE apart IS NOT NULL")
    con.execute(
        "CREATE TABLE on_demand_name AS SELECT row_number() OVER (ORDER BY name, operator_id)::INT AS label, name, operator_id FROM ("
        + " UNION ".join(f"SELECT name, operator_id FROM {feed}.left_line WHERE apart = 'on_demand'" for feed in SIDES.values())
        + ")"
    )
    for feed in SIDES.values():
        con.execute(f"CREATE TABLE {feed}.on_demand_label AS SELECT line, label FROM {feed}.left_line JOIN on_demand_name USING (name, operator_id) WHERE apart = 'on_demand'")
    print(f"{len(renamed)} lines have another name or operator number in the new year, {len(uncertain)} names exist in one year only and may be another line under a new name")


def renamed_lines(listed, matched):
    of = {side: {line: name for name, lines in listed[side].items() for line in lines} for side in SIDES}
    successor = {old: new for old, new in matched["pairs"].items() if old in of["old"] and new in of["new"]}
    predecessor = {new: old for old, new in successor.items()}
    only = {"old": listed["old"].keys() - listed["new"].keys(), "new": listed["new"].keys() - listed["old"].keys()}
    renamed = {}
    for name in only["old"]:
        after = {of["new"].get(successor.get(line)) for line in listed["old"][name]}
        new = next(iter(after))
        if len(after) == 1 and new in only["new"] and {of["old"].get(predecessor.get(line)) for line in listed["new"][new]} == {name}:
            renamed[name] = new
    known = {"old": matched["removed"], "new": matched["added"]}
    uncertain = {name for side in SIDES for name in only[side] - renamed.keys() - set(renamed.values()) if listed[side][name] - known[side]}
    return renamed, uncertain


def show_copies(con, feed):
    dates = con.execute(f"SELECT count(DISTINCT date) FROM {feed}.day").fetchone()[0]
    counted = f"{feed}.repeated JOIN {feed}.line_label USING (line) JOIN {feed}.named USING (line)"
    modes = con.execute(f"SELECT line_label.mode, round(count(*) / {dates}, 1) FROM {counted} GROUP BY ALL ORDER BY 2 DESC").fetchall()
    lines = con.execute(
        f"""
        SELECT named.name, list(DISTINCT operator ORDER BY operator), list(DISTINCT line ORDER BY line), round(count(*) / {dates}, 1) AS n, count(DISTINCT stop_number)
        FROM {counted} JOIN {feed}.line USING (line) GROUP BY named.name, label HAVING n > {COPIES_LISTED} ORDER BY n DESC
        """
    ).fetchall()
    print(f"{feed}: departures a day that are a copy of another trip and not counted: {dict(modes)}, lines with more than {COPIES_LISTED}:")
    for row in lines:
        print("  ", *row)


def load_counts(con, feed, cantons, labels="line_label", prefix=""):
    con.execute(
        f"""
        CREATE TABLE {feed}.{prefix}grouped AS
        SELECT canton, stop_number, label, service_id, shift, count(*)::INT AS n
        FROM {feed}.departure JOIN {feed}.{labels} USING (line) GROUP BY ALL
        """
    )
    con.execute(f"CREATE TABLE {feed}.{prefix}line_date (canton TEXT, stop_number INT, label INT, day_type TEXT, date DATE, n INT)")
    for canton in cantons:
        con.execute(
            f"""
            INSERT INTO {feed}.{prefix}line_date
            SELECT day.canton, stop_number, label, day_type, date, sum(n)::INT
            FROM (
              SELECT stop_number, label, date + shift AS date, n
              FROM {feed}.{prefix}grouped JOIN {feed}.service_date USING (service_id) WHERE canton = $canton
              UNION ALL
              SELECT stop_number, label, date, -count(*)
              FROM {feed}.repeated JOIN {feed}.{labels} USING (line) WHERE canton = $canton GROUP BY ALL
            )
            JOIN {feed}.day USING (date)
            WHERE day.canton = $canton
            GROUP BY ALL HAVING sum(n) > 0
            """,
            {"canton": canton},
        )
    con.execute(f"CREATE TABLE IF NOT EXISTS {feed}.dates AS SELECT canton, day_type, count(*) AS dates FROM {feed}.day GROUP BY ALL")
    for table, keys in (("line_normal", "stop_number, label"), ("stop_normal", "stop_number")):
        con.execute(
            f"""
            CREATE TABLE {feed}.{prefix}{table} AS
            SELECT {keys}, day_type,
                   CASE WHEN (dates + 1) // 2 <= dates - count(*) THEN 0 ELSE list_sort(list(n))[(dates + 1) // 2 - (dates - count(*))] END AS normal,
                   sum(n)::BIGINT AS total, dates
            FROM (SELECT canton, {keys}, day_type, date, sum(n)::INT AS n FROM {feed}.{prefix}line_date GROUP BY ALL)
            JOIN {feed}.dates USING (canton, day_type)
            GROUP BY {keys}, day_type, dates
            """
        )


def load_incomplete(con):
    for feed in SIDES.values():
        con.execute(
            f"""
            CREATE TABLE {feed}.operator_dates AS
            SELECT operator_id, min(date) AS first, max(date) AS last, count(DISTINCT date) AS dates,
                   (SELECT min(date) FROM {feed}.day) AS opens, (SELECT max(date) FROM {feed}.day) AS closes
            FROM {feed}.line_date JOIN label USING (label) GROUP BY operator_id
            """
        )
    con.execute(
        "CREATE TABLE incomplete AS "
        + " UNION ALL ".join(
            f"""
            SELECT '{side}' AS side, operator_id, a.first, a.last
            FROM {SIDES[side]}.operator_dates a JOIN {SIDES[other]}.operator_dates b USING (operator_id)
            WHERE greatest(a.first - a.opens, a.closes - a.last) >= {MISSING_DAYS} AND b.dates >= {FULL_YEAR_SHARE} * (b.closes - b.opens + 1)
            """
            for side, other in (("old", "new"), ("new", "old"))
        )
    )


def load_platforms(con, work, feed):
    base = quoted(work / feed)
    con.execute(
        f"""
        CREATE TABLE {feed}.platform AS
        SELECT label, s.stop_number, lat, lon, count(*) AS calls, count(*) FILTER (coalesce(pickup_type, '0') <> '1') AS boardings
        FROM '{base}/stop_times.parquet' c
        JOIN {feed}.trip USING (trip_id) JOIN {feed}.line_label USING (line) JOIN '{base}/stops.parquet' s USING (stop_id)
        GROUP BY ALL
        """
    )
    con.execute(f"CREATE TABLE {feed}.left_out AS SELECT DISTINCT stop_number, mode, apart FROM {feed}.departure JOIN {feed}.left_line USING (line)")
    con.execute(
        f"""
        CREATE TABLE {feed}.left_platform AS
        SELECT s.stop_number, lat, lon, count(*) AS calls
        FROM '{base}/stop_times.parquet' c JOIN {feed}.trip USING (trip_id) SEMI JOIN {feed}.left_line USING (line) JOIN '{base}/stops.parquet' s USING (stop_id)
        SEMI JOIN {feed}.left_out ON left_out.stop_number = s.stop_number GROUP BY ALL
        """
    )


def extract(files, name, target, ending=".gpkg"):
    with zipfile.ZipFile(files[name]["path"]) as archive:
        [member] = checked_members(archive, [next(name for name in archive.namelist() if name.endswith(ending))], 1000 * MB)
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
    wrong = [found for found in code.values() if not CANTON_CODE.fullmatch(found)]
    if wrong:
        raise SystemExit(f"stop register: these are not codes of a canton: {wrong}")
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
    for table in ("left_platform", "platform"):
        for feed in SIDES.values():
            sums = defaultdict(lambda: [0, 0, 0])
            for stop, lat, lon, calls in con.execute(f"SELECT stop_number, lat, lon, sum(calls)::BIGINT FROM {feed}.{table} GROUP BY ALL ORDER BY ALL").fetchall():
                for i, value in enumerate((*lv95(lat, lon), 1)):
                    sums[stop][i] += value * calls
            positions |= {stop: (east / calls, north / calls) for stop, (east, north, calls) in sums.items()}
    return positions


def left_out(con, operators):
    not_compared, on_demand = defaultdict(dict), defaultdict(dict)
    for side, feed in SIDES.items():
        for stop, mode, reason in con.execute(f"SELECT stop_number, mode, apart FROM {feed}.left_out WHERE apart <> 'on_demand'").fetchall():
            entry = not_compared[stop].setdefault(mode, {"mode": mode, "old": False, "new": False, "reasons": []})
            entry[side] = True
            entry["reasons"] = sorted({*entry["reasons"], reason})
        for stop, name, operator in con.execute(f"SELECT DISTINCT stop_number, name, operator_id FROM {feed}.departure JOIN {feed}.left_line USING (line) WHERE apart = 'on_demand'").fetchall():
            entry = {"name": name, "operator": operators["new"].get(operator) or operators["old"].get(operator), "old": None, "new": None}
            on_demand[stop].setdefault((name, operator), entry)[side] = all_day_types({})
        rows = con.execute(f"SELECT stop_number, name, operator_id, day_type, normal FROM {feed}.on_demand_line_normal JOIN on_demand_name USING (label)").fetchall()
        for stop, name, operator, day_type, n in rows:
            on_demand[stop][name, operator][side][day_type] = n
    return {"not_compared": {stop: [found[mode] for mode in sorted(found)] for stop, found in not_compared.items()}, "on_demand": {stop: [found[key] for key in sorted(found)] for stop, found in on_demand.items()}}


def load_stops(con, files, municipalities):
    names, positions = stop_names(con), stop_positions(con)
    place = dict(con.execute("SELECT stop_number, bfs FROM place WHERE kind = 'municipality'").fetchall())
    register = files[pages.STOP_REGISTER]["path"].as_posix()
    swiss = {
        number
        for number, country in con.execute(
            "SELECT number::INT, arg_max(isoCountryCode, validFrom) FROM read_csv(?, all_varchar = true, header = true, delim = ';') GROUP BY 1", [register]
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
    means = {side: defaultdict(dict) for side in SIDES}
    for side, feed in SIDES.items():
        for stop, label, day_type, n in con.execute(f"SELECT stop_number, label, day_type, normal FROM {feed}.line_normal WHERE normal > 0").fetchall():
            lines[side][stop, label][day_type] = n
        for stop, day_type, n in con.execute(f"SELECT stop_number, day_type, normal FROM {feed}.stop_normal WHERE normal > 0").fetchall():
            totals[side][stop][day_type] = n
        for stop, day_type, mean in con.execute(f"SELECT stop_number, day_type, total / dates FROM {feed}.stop_normal").fetchall():
            means[side][stop][day_type] = mean
    return lines, totals, means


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


def gains_nearby(changes, moves, metres):
    lost, gained = defaultdict(lambda: defaultdict(dict)), defaultdict(lambda: defaultdict(dict))
    for (label, day_type), found in changes.items():
        left = dict(found)
        for a, b, _, n in moves[label, day_type]:
            left[a] += n
            left[b] -= n
        for stop, n in left.items():
            if n:
                (gained if n > 0 else lost)[label][stop][day_type] = abs(n)
    nearby = {}
    for label, stops in lost.items():
        for stop, missing in stops.items():
            found = [
                (metres(label, stop, other), other, more)
                for other, more in gained[label].items()
                if other != stop and missing.keys() & more.keys()
            ]
            near = sorted((distance, other) for distance, other, _ in found if distance <= MENTIONED_WITHIN_M)[:MENTIONED_STOPS]
            if near:
                nearby[stop, label] = [(other, distance, all_day_types(gained[label][other])) for distance, other in near]
    return nearby


def moves_of_lines(moves):
    found = defaultdict(lambda: defaultdict(lambda: all_day_types({})))
    for (label, day_type), rows in moves.items():
        for lost, gained, metres, n in rows:
            found[label][lost, gained, metres][day_type] = n
    return {label: [(*pair, tuple(n.values())) for pair, n in sorted(rows.items())] for label, rows in found.items()}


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


def compare(stops, totals, means, moves):
    net = defaultdict(lambda: defaultdict(int))
    for (_, day_type), found in moves.items():
        for lost, gained, _, n in found:
            net[lost][day_type] -= n
            net[gained][day_type] += n
    change, uneven = {}, {}
    for stop in stops:
        change[stop], uneven[stop] = {}, {}
        for day_type in pages.DAY_TYPES:
            old, new = (totals[side].get(stop, {}).get(day_type, 0) for side in SIDES)
            mean_old, mean_new = (means[side].get(stop, {}).get(day_type, 0) for side in SIDES)
            difference, yearly = new - old - net[stop][day_type], mean_new - mean_old - net[stop][day_type]
            stated = abs(difference) >= MIN_CHANGE and confirmed(difference, yearly)
            change[stop][day_type] = difference if stated else 0
            if not stated and (abs(difference) >= MIN_CHANGE or abs(yearly) >= MIN_CHANGE):
                uneven[stop][day_type] = [round(mean_old, 1), round(mean_new, 1)]
    return net, change, uneven


def confirmed(difference, yearly):
    return difference * yearly > 0 and abs(yearly) >= CONFIRMED_SHARE * abs(difference)


def one_period(dates):
    total = sum(dates)
    reached = [0]
    for holds in dates:
        reached.append(reached[-1] + holds)
    best = (len(dates) - total, 0, len(dates), True)
    for holds in (True, False):
        low, start = 0, 0
        for end in range(1, len(dates) + 1):
            value = 2 * reached[end] - end if holds else end - 2 * reached[end]
            wrong = (total if holds else len(dates) - total) - (value - low)
            if (start, end) != (0, len(dates)) and wrong < best[0]:
                best = (wrong, start, end, holds)
            if value < low:
                low, start = value, end
    return best


def lower_middle(values):
    return sorted(values)[(len(values) - 1) // 2]


def find_period(days, dates, level, size):
    wrong, start, end, holds = one_period(dates)
    if (start, end) == (0, len(days)) or wrong > CONTRADICTING_SHARE * len(days):
        return None
    block, rest = days[start:end], [part for part in (days[:start], days[end:]) if part]
    outside = rest if holds else [block]
    if sum((part[-1][0] - part[0][0]).days + 1 for part in outside) < OUTSIDE_DAYS:
        return None
    middle = lower_middle([n for part in outside for _, n in part])
    if 2 * abs(middle - level) >= abs(size):
        return None
    as_outside = lambda part: [str(date) for date, n in part if 2 * abs(n - level) < abs(size)]
    if not holds:
        pause = as_outside(block)
        return {"pause": [pause[0], pause[-1]], "holds_until": str(days[start - 1][0]), "holds_from": str(days[end][0]), "outside": middle}
    earlier, later = as_outside(days[:start]), as_outside(days[end:])
    if start and not earlier or end < len(days) and not later:
        return None
    return {
        "from": str(block[0][0]) if start else None,
        "to": str(block[-1][0]) if end < len(days) else None,
        "outside_until": earlier[-1] if start else None,
        "outside_from": later[0] if end < len(days) else None,
        "outside": middle,
    }


def holds_nearly_always(held, dates):
    return dates - held <= CONTRADICTING_SHARE * dates


def change_period(old, new, before, after, net):
    level, size = before + net, after - before - net

    def holds(difference):
        return difference * size > 0 and 2 * abs(difference) >= abs(size)

    known = dict(old)
    dates = []
    for date, n in new:
        same_week = [known[date - YEAR + shift] for shift in (0 * WEEK, -WEEK, WEEK) if date - YEAR + shift in known] or [before]
        dates.append(2 * abs(n - level) >= abs(size) and any(holds(n - net - other) for other in same_week))
    found = {"holds": [sum(dates), len(dates)]}
    period = find_period(new, dates, level, size)
    if period:
        return {**found, "side": "new", **period}
    period = find_period(old, [holds(after - net - n) for _, n in old], after - net, size)
    return {**found, "side": "old", **period} if period else found


def change_periods(con, totals, net, change, lines_of):
    wanted = [(stop, day_type) for stop, found in change.items() if not any("incomplete" in line for line in lines_of[stop]) for day_type, n in found.items() if n]
    con.execute("CREATE TEMP TABLE stated (stop_number INT, day_type TEXT)")
    con.execute("INSERT INTO stated SELECT unnest(?), unnest(?)", [list(column) for column in zip(*wanted)] if wanted else [[], []])
    periods, unmentioned = defaultdict(dict), Counter()
    for canton, in con.execute("SELECT DISTINCT canton FROM on_map ORDER BY 1").fetchall():
        days = {side: defaultdict(list) for side in SIDES}
        counted = {side: defaultdict(dict) for side in SIDES}
        for side, feed in SIDES.items():
            for day_type, date in con.execute(f"SELECT day_type, date FROM {feed}.day WHERE canton = ? ORDER BY date", [canton]).fetchall():
                days[side][day_type].append(date)
            rows = con.execute(
                f"SELECT stop_number, day_type, date, sum(n)::INT FROM {feed}.line_date SEMI JOIN stated USING (stop_number, day_type) WHERE canton = ? GROUP BY ALL", [canton]
            ).fetchall()
            for stop, day_type, date, n in rows:
                counted[side][stop, day_type][date] = n
        for stop, day_type in con.execute("SELECT stop_number, day_type FROM stated JOIN on_map USING (stop_number) WHERE canton = ? ORDER BY ALL", [canton]).fetchall():
            old, new = ([(date, counted[side][stop, day_type].get(date, 0)) for date in days[side][day_type]] for side in SIDES)
            before, after = (totals[side].get(stop, {}).get(day_type, 0) for side in SIDES)
            for side, values, normal in (("old", old, before), ("new", new, after)):
                if lower_middle([n for _, n in values]) != normal:
                    raise SystemExit(f"{stop} {day_type}: the days of the {side} timetable do not have the median {normal}")
            found = change_period(old, new, before, after, net[stop][day_type])
            if "side" in found or not holds_nearly_always(*found["holds"]):
                periods[stop][day_type] = found
            elif found["holds"][0] < found["holds"][1]:
                unmentioned[day_type] += 1
    con.execute("DROP TABLE stated")
    for day_type in pages.DAY_TYPES:
        kinds = Counter((found[day_type].get("side", "no single period"), change[stop][day_type] < 0) for stop, found in periods.items() if day_type in found)
        print(f"{day_type}: changes that do not hold all year: " + ", ".join(f"{side} {'fewer' if fewer else 'more'} {n}" for (side, fewer), n in sorted(kinds.items())) + f", not mentioned because at most {CONTRADICTING_SHARE:.0%} of the dates differ {unmentioned[day_type]}")
    return periods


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


def line_names(con, operators):
    names = {}
    for label, name, operator, name_old, operator_old, uncertain, incomplete in con.execute("SELECT label.*, side FROM label LEFT JOIN incomplete USING (operator_id)").fetchall():
        old, new = operators["old"].get(operator_old), operators["new"].get(operator)
        names[label] = {"name": name, "operator": new or old}
        names[label] |= {"name_old": name_old} if name_old != name else {}
        names[label] |= {"operator_old": old} if old and new and old != new else {}
        names[label] |= {"uncertain": True} if uncertain else {}
        names[label] |= {"incomplete": incomplete} if incomplete else {}
    return names


def load_hops(con):
    for feed in SIDES.values():
        con.execute(
            f"""
            CREATE TABLE {feed}.hop AS
            WITH running AS (
              SELECT t, label, day_type
              FROM {feed}.trip JOIN {feed}.line_label USING (line) JOIN {feed}.service_date USING (service_id)
              JOIN (SELECT DISTINCT day_type, date FROM {feed}.chosen) USING (date)
              ANTI JOIN (SELECT t, date FROM {feed}.copied WHERE whole) c USING (t, date)
            )
            SELECT label, before, stop_number, after, count(*) AS n
            FROM running JOIN (
              SELECT t, stop_number, lag(stop_number) OVER trip AS before, lead(stop_number) OVER trip AS after
              FROM {feed}.call WHERE can_board OR can_alight WINDOW trip AS (PARTITION BY t ORDER BY seq)
            ) USING (t) GROUP BY ALL
            """
        )
        con.execute(f"CREATE TABLE {feed}.line_trips AS SELECT label, sum(n) AS trips FROM {feed}.hop WHERE before IS NULL GROUP BY label")


def line_flags(con, lines, moves):
    moved = {(stop, label) for (label, _), found in moves.items() for lost, gained, *_ in found for stop in (lost, gained)}
    flags = {}
    for flag, here, there in (("passes", "old", "new"), ("also_here", "new", "old")):
        rows = con.execute(
            f"""
            WITH direct AS (SELECT DISTINCT label, stop_number AS before, after FROM {SIDES[there]}.hop)
            SELECT h.label, h.stop_number, sum(h.n) FILTER (d.label IS NOT NULL) / sum(h.n), any_value(a.trips), any_value(b.trips)
            FROM {SIDES[here]}.hop h LEFT JOIN direct d ON d.label = h.label AND d.before = h.before AND d.after = h.after
            JOIN {SIDES[here]}.line_trips a ON a.label = h.label JOIN {SIDES[there]}.line_trips b ON b.label = h.label
            ANTI JOIN {SIDES[there]}.hop o ON o.label = h.label AND o.stop_number = h.stop_number
            GROUP BY h.label, h.stop_number
            """
        ).fetchall()
        shares = Counter()
        for label, stop, share, trips_here, trips_there in rows:
            if (stop, label) in moved or not lines[here].get((stop, label)) or lines[there].get((stop, label)):
                continue
            shares[min(int((share or 0) * 10), 9)] += 1
            if (share or 0) >= PROVEN_SHARE and (flag == "passes" or trips_here >= trips_there):
                flags[stop, label] = flag
        print(f"{flag}: {sum(found == flag for found in flags.values())} lines at a stop, share of trips that run directly between the neighbours in the other year, by tenths: {[shares[n] for n in range(10)]}")
    return flags


def stop_lines(con, stops, lines, moves, flags, nearby):
    operators = pages.operator_names(con, OLD, NEW)
    names = line_names(con, operators)
    partners = defaultdict(lambda: defaultdict(dict))
    for (label, day_type), found in moves.items():
        for lost, gained, metres, n in found:
            for key, stop, other in (("moved_to", lost, gained), ("moved_from", gained, lost)):
                partners[stop, label][key].setdefault(other, {"i": stops[other]["index"], "metres": metres, **all_day_types({})})[day_type] = n
    result = defaultdict(list)
    for stop, label in lines["old"].keys() | lines["new"].keys():
        if stop not in stops:
            continue
        entry = dict(names[label])
        entry |= {side: all_day_types(lines[side].get((stop, label), {})) for side in SIDES}
        entry |= {key: sorted(found.values(), key=lambda row: (row["metres"], row["i"])) for key, found in partners[stop, label].items()}
        entry |= {flags[stop, label]: True} if (stop, label) in flags else {}
        entry |= {"nearby": [[stops[other]["index"], metres, *more.values()] for other, metres, more in nearby[stop, label]]} if (stop, label) in nearby else {}
        result[stop].append(entry)
    for found in result.values():
        found.sort(key=lambda entry: (entry["name"], entry["operator"]))
    return result


def count_kinds(stop, lines_of, change, uneven):
    found = {}
    for day_type in pages.DAY_TYPES:
        kind = "uneven" if day_type in uneven[stop] else "fewer" if change[stop][day_type] <= -MIN_CHANGE else "more" if change[stop][day_type] >= MIN_CHANGE else None
        if kind:
            found[day_type] = "incomplete" if any("incomplete" in line for line in lines_of[stop]) else kind
    return found


def map_documents(files, infos, cantons, municipalities, stops, lines_of, totals, net, change, uneven, periods, incomplete, days, unusual, left):
    columns = {"x": [], "y": [], "bfs": [], "old": {}, "new": {}, "moved": {}, "uneven": {}, "incomplete": []}
    for stop in stops.values():
        columns["x"].append(round(stop["position"][0]))
        columns["y"].append(round(stop["position"][1]))
        columns["bfs"].append(stop["bfs"])
    columns["incomplete"] = [int(any("incomplete" in line for line in lines_of[stop])) for stop in stops]
    columns |= {kind: [int(stop in found) for stop in stops] for kind, found in left.items()}
    for day_type in pages.DAY_TYPES:
        for side in SIDES:
            columns[side][day_type] = [totals[side].get(stop, {}).get(day_type, 0) for stop in stops]
        columns["moved"][day_type] = [net[stop][day_type] for stop in stops]
        columns["uneven"][day_type] = [int(day_type in uneven[stop]) for stop in stops]
    listed = {canton["code"]: [] for canton in cantons}
    counts = {bfs: {"stops": 0, **{kind: 0 for kind in left}, **{kind: all_day_types({}) for kind in KINDS}} for bfs in municipalities}
    lines_differ, empty = all_day_types({}), all_day_types({})
    for number, stop in stops.items():
        entry = {"i": stop["index"], "stop_number": number, "name": stop["name"]}
        entry |= {"name_old": stop["name_old"]} if "name_old" in stop else {}
        entry |= {"year": uneven[number]} if uneven[number] else {}
        entry |= {"period": periods[number]} if number in periods else {}
        differing = [day_type for day_type in pages.DAY_TYPES if any(sum(line[side][day_type] for line in lines_of[number]) != totals[side].get(number, {}).get(day_type, 0) for side in SIDES)]
        entry |= {"lines_differ": differing} if differing else {}
        for day_type in pages.DAY_TYPES:
            lines_differ[day_type] += day_type in differing
            empty[day_type] += not any(totals[side].get(number, {}).get(day_type, 0) for side in SIDES) and not any(number in found for found in left.values())
        listed[municipalities[stop["bfs"]]["canton"]].append({**entry, "lines": lines_of[number], **{kind: found[number] for kind, found in left.items() if number in found}})
        count = counts[stop["bfs"]]
        count["stops"] += 1
        for kind, found in left.items():
            count[kind] += number in found
        for day_type, kind in count_kinds(number, lines_of, change, uneven).items():
            count[kind][day_type] += 1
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
        "sources": SOURCES,
        "checked_by_hand": CHECKED_BY_HAND,
        "near_m": NEAR_M,
        "days": days,
        "unusual": {day_type: sum(day_type in found for found in unusual.values()) for day_type in pages.DAY_TYPES},
        **{kind: {day_type: sum(count[kind][day_type] for count in counts.values()) for day_type in pages.DAY_TYPES} for kind in KINDS},
        **{kind: sum(count[kind] for count in counts.values()) for kind in left},
        "lines_differ": lines_differ,
        "no_normal_day": empty,
        "incomplete_operators": incomplete,
        "links_left_out": {side: infos[feed]["links_left_out"] for side, feed in SIDES.items()},
        "extent": [min(boxes[0]), min(boxes[1]), max(boxes[2]), max(boxes[3])],
        "cantons": cantons,
        "municipalities": [{**municipality, **counts[bfs]} for bfs, municipality in municipalities.items()],
    }
    search = sorted([stop["name"], stop["index"]] for stop in stops.values())
    return {"map.json": head, "stops.json": columns, "search.json": search, **{f"stops/{code}.json": {"stops": found} for code, found in listed.items()}}


def check_stop_files(documents):
    validator = pages.validators()["map-stops"]
    for name, document in documents.items():
        found = pages.problems(validator, document) if name.startswith("stops/") else []
        if found:
            raise SystemExit(f"{name} does not follow its contract: {found[:5]}")
        for stop in document["stops"] if name.startswith("stops/") else ():
            if any("side" not in period and holds_nearly_always(*period["holds"]) for period in stop.get("period", {}).values()):
                raise SystemExit(f"{name} does not follow its contract: {stop['name']} has a period for a change that holds on nearly all dates: {stop['period']}")


def incomplete_operators(con, stops, lines_of, change):
    operators = pages.operator_names(con, OLD, NEW)
    found = [
        {"operator": operators["new"].get(operator) or operators["old"].get(operator), "side": side, "first": str(first), "last": str(last)}
        for side, operator, first, last in con.execute("SELECT side, operator_id, first, last FROM incomplete ORDER BY ALL").fetchall()
    ]
    touched = [stop for stop in stops if any("incomplete" in line for line in lines_of[stop])]
    stated = {day_type: sum(change[stop][day_type] != 0 for stop in touched) for day_type in pages.DAY_TYPES}
    print(f"operators with departures in a part of one year only: {found}, {len(touched)} stops, counted as fewer or more {stated}")
    return found


def report(con, stops, lines, lines_of, totals, means, net, change, uneven, moves, abroad, nowhere, municipalities):
    names = {label: name for label, name in con.execute("SELECT label, name FROM label").fetchall()}
    for day_type in pages.DAY_TYPES:
        kinds = Counter(count_kinds(stop, lines_of, change, uneven).get(day_type) for stop in stops)
        moved = [found for (_, kind), found in moves.items() if kind == day_type]
        print(
            f"{day_type}: {kinds['fewer']} stops with fewer, {kinds['more']} with more, {kinds['uneven']} uneven, {kinds['incomplete']} not comparable, {kinds[None]} unchanged, "
            f"{sum(net[stop][day_type] != 0 for stop in stops)} with moved departures, {sum(n for found in moved for *_, n in found)} departures moved in {sum(map(len, moved))} pairs"
        )
    print(f"stops {len(stops)}, abroad and left out {len(abroad)}, in Switzerland without a municipality and left out {len(nowhere)}: {sorted((stop['stop_number'], stop['name']) for stop in nowhere)}")
    idle = [stop for stop in stops if not any(totals[side].get(stop) for side in SIDES)]
    print(f"stops with a call but without a departure on a normal day in either year: {len(idle)}")
    for feed in SIDES.values():
        left = con.execute(f"SELECT apart, count(*) FROM {feed}.left_line GROUP BY ALL ORDER BY ALL").fetchall()
        intervals = con.execute(f"SELECT name, mode FROM {feed}.left_line WHERE apart = 'interval' ORDER BY ALL").fetchall()
        alone = con.execute(f"SELECT count(DISTINCT stop_number) FROM {feed}.departure ANTI JOIN {feed}.platform USING (stop_number)").fetchone()[0]
        print(f"{feed} lines left out: {dict(left)}, of other modes because of interval service {intervals}, stops with such lines only {alone}")
    comparable = [stop for stop in stops if not any("incomplete" in line for line in lines_of[stop])]
    ranked = sorted(comparable, key=lambda stop: (change[stop]["weekday"], stop))

    def show(stop):
        found = []
        for label in sorted({label for number, label in lines["old"].keys() | lines["new"].keys() if number == stop}):
            old, new = (lines[side].get((stop, label), {}).get("weekday", 0) for side in SIDES)
            found += [f"{names[label]} {old}->{new}"] if old != new else []
        old, new = (totals[side].get(stop, {}).get("weekday", 0) for side in SIDES)
        return f"  {change[stop]['weekday']:+} ({old} -> {new}, moved {net[stop]['weekday']:+}, means {means['old'].get(stop, {}).get('weekday', 0):.1f} -> {means['new'].get(stop, {}).get('weekday', 0):.1f}) {stop} {stops[stop]['name']} in {municipalities[stops[stop]['bfs']]['name']}: {', '.join(found)}"

    print("largest losses on a weekday:", *map(show, ranked[:LARGEST]), sep="\n")
    print("largest gains on a weekday:", *map(show, ranked[: -LARGEST - 1 : -1]), sep="\n")
    print(f"stop numbers in one year only with {NAMED_FROM} or more departures a day:")
    for stop in stops:
        old, new = (totals[side].get(stop, {}) for side in SIDES)
        present = [con.execute(f"SELECT count(*) FROM {feed}.platform WHERE stop_number = ?", [stop]).fetchone()[0] > 0 for feed in SIDES.values()] if not old or not new else [True, True]
        if not all(present) and max([*old.values(), *new.values()], default=0) >= NAMED_FROM:
            print(f"{show(stop)} only in {'the old' if present[0] else 'the new'} timetable")


def clock_changes(years):
    ends = [dt.date(year, month, 31) for year in years for month in (3, 10)]
    return [end - dt.timedelta(days=end.isoweekday() % 7) for end in ends]


def is_clock_change(date):
    return date.isoweekday() == 7 and date.month in (3, 10) and (date + dt.timedelta(days=7)).month != date.month


def choose_dates(con):
    for feed in SIDES.values():
        years = [year for year, in con.execute(f"SELECT DISTINCT year(date) FROM {feed}.day ORDER BY 1").fetchall()]
        left_out = ", ".join(f"DATE '{date}'" for date in clock_changes(years))
        con.execute(
            f"""
            CREATE TABLE {feed}.off AS
            WITH cable AS (SELECT DISTINCT label FROM {feed}.line_label WHERE mode = 'cable'),
            expected AS (
              SELECT bfs, day_type, sum(normal)::INT AS normal, coalesce(sum(normal) FILTER (label IN (FROM cable)), 0)::INT AS cable_normal
              FROM {feed}.line_normal JOIN on_map USING (stop_number) GROUP BY ALL
            ),
            seen AS (
              SELECT bfs, day_type, date, sum(abs(n - normal) - normal)::INT AS off, coalesce(sum(abs(n - normal) - normal) FILTER (label IN (FROM cable)), 0)::INT AS cable_off
              FROM {feed}.line_date JOIN {feed}.line_normal USING (stop_number, label, day_type) JOIN on_map USING (stop_number) GROUP BY ALL
            )
            SELECT bfs, day_type, date, dayofyear(date) AS place_in_year, coalesce(normal, 0) + coalesce(off, 0) AS distance, coalesce(cable_normal, 0) + coalesce(cable_off, 0) AS cable_distance
            FROM (SELECT DISTINCT bfs, canton FROM on_map) JOIN {feed}.day USING (canton)
            LEFT JOIN expected USING (bfs, day_type) LEFT JOIN seen USING (bfs, day_type, date)
            """
        )
        con.execute(
            f"""
            CREATE TABLE {feed}.common_day AS
            SELECT date, any_value(day_type) AS day_type, any_value(place_in_year) AS place_in_year, sum(distance - cable_distance)::BIGINT AS distance
            FROM {feed}.off WHERE date NOT IN ({left_out}) GROUP BY date
            HAVING count(DISTINCT day_type) = 1 AND count(*) = (SELECT count(DISTINCT bfs) FROM on_map)
            """
        )
    con.execute(
        f"""
        CREATE TABLE date_pair AS
        SELECT day_type, min({{'distance': distance, 'gap': gap, 'old': old, 'new': new}}) AS best
        FROM (
          SELECT day_type, o.distance + n.distance AS distance, o.date AS old, n.date AS new,
                 least(abs(o.place_in_year - n.place_in_year), 365 - abs(o.place_in_year - n.place_in_year)) AS gap
          FROM {OLD}.common_day o JOIN {NEW}.common_day n USING (day_type)
        )
        WHERE gap <= {SEASON_GAP} GROUP BY ALL
        """
    )
    dates = defaultdict(dict)
    for day_type, best in con.execute("FROM date_pair").fetchall():
        changed = [str(best[side]) for side in SIDES if is_clock_change(best[side])]
        if changed:
            raise SystemExit(f"{day_type}: the clocks change on the chosen date {changed}, the night has an hour more or less")
        dates[day_type] = {side: str(best[side]) for side in SIDES}
        print(f"{day_type}: {best['old']} and {best['new']}, {best['distance']} departures away from the normal days of all municipalities, cable cars not counted")
    if dates.keys() != set(pages.DAY_TYPES):
        raise SystemExit(f"no pair of dates in one season for {set(pages.DAY_TYPES) - dates.keys()}")
    for side, feed in SIDES.items():
        con.execute(f"CREATE TABLE {feed}.chosen AS SELECT bfs, day_type, best.{side} AS date FROM (SELECT DISTINCT bfs FROM on_map) CROSS JOIN date_pair")
        show_deviation(con, feed)
    return {day_type: dates[day_type] for day_type in pages.DAY_TYPES}, unusual_places(con)


def unusual_places(con):
    for feed in SIDES.values():
        con.execute(
            f"""
            CREATE TABLE {feed}.deviation AS
            SELECT bfs, day_type, sum(abs(coalesce(n, 0) - normal)) AS off, sum(normal) AS normal, count(*) FILTER (coalesce(n, 0) <> normal) AS stops
            FROM {feed}.stop_normal JOIN on_map USING (stop_number) JOIN {feed}.chosen USING (bfs, day_type)
            LEFT JOIN (SELECT stop_number, date, sum(n)::INT AS n FROM {feed}.line_date GROUP BY ALL) USING (stop_number, date)
            GROUP BY ALL
            """
        )
    rows = con.execute(
        f"""
        SELECT bfs, day_type, bool_or(off > {UNUSUAL_SHARE} * normal), sum(stops)
        FROM (FROM {OLD}.deviation UNION ALL FROM {NEW}.deviation) GROUP BY ALL
        """
    ).fetchall()
    unusual = defaultdict(set)
    for bfs, day_type, is_unusual, _ in rows:
        if is_unusual:
            unusual[bfs].add(day_type)
    places = con.execute("SELECT count(DISTINCT bfs) FROM on_map").fetchone()[0]
    for day_type in pages.DAY_TYPES:
        off = [stops for _, kind, _, stops in rows if kind == day_type]
        print(
            f"{day_type}: of {places} municipalities {places - sum(stops > 0 for stops in off)} have no stop off its normal day, "
            f"{sum(day_type in found for found in unusual.values())} are unusual, more than {UNUSUAL_SHARE:.0%} of the departures off"
        )
    return unusual


def show_deviation(con, feed):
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


def load_rides(con, feed):
    pages.load_entries(con, feed, "SELECT bfs FROM on_map")
    pages.load_linked(con, feed)
    counted = f"(SELECT t FROM {feed}.trip SEMI JOIN {feed}.line_label USING (line))"
    ended = con.execute(f"DELETE FROM {feed}.linked WHERE from_t NOT IN {counted} OR to_t NOT IN {counted} RETURNING from_t, to_t").fetchall()
    print(f"{feed}: {len(set(ended))} links from or to a line that is left out are not followed")
    con.execute(f"CREATE TABLE {feed}.link_pair AS SELECT DISTINCT from_t, to_t FROM {feed}.linked")
    con.execute(
        f"""
        CREATE TABLE {feed}.ride AS
        SELECT e.bfs, e.canton, c.day_type, e.t, e.seq, e.shift, s.date, l.from_t IS NOT NULL AS goes_on, w.from_seq AS copy_from
        FROM {feed}.entry e
        JOIN {feed}.chosen c USING (bfs)
        JOIN {feed}.service_date s ON s.service_id = e.service_id AND s.date = c.date - e.shift
        JOIN {feed}.trip USING (t) SEMI JOIN {feed}.line_label USING (line)
        LEFT JOIN {feed}.copied w ON w.t = e.t AND w.date = s.date
        LEFT JOIN (SELECT DISTINCT from_t, date FROM {feed}.linked) l ON l.from_t = e.t AND l.date = s.date
        WHERE w.from_seq IS NULL OR w.from_seq > e.seq
        """
    )
    load_landings(con, feed)
    con.execute(
        f"""
        CREATE TABLE {feed}.start AS
        WITH RECURSIVE needed AS (
          SELECT DISTINCT t FROM {feed}.ride
          UNION
          SELECT DISTINCT t FROM {feed}.coming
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


def load_landings(con, feed):
    con.execute(
        f"""
        CREATE TABLE {feed}.exit AS
        SELECT bfs, canton, t, max(seq) AS seq
        FROM {feed}.call JOIN on_map USING (stop_number) JOIN {feed}.trip USING (t) SEMI JOIN {feed}.line_label USING (line)
        WHERE can_alight GROUP BY ALL
        """
    )
    con.execute(
        f"""
        CREATE TABLE {feed}.coming AS
        WITH RECURSIVE shifted AS (
          SELECT DISTINCT t, CAST(floor((dep_s - {pages.DAY_CUT_S}) / 86400) AS INT) AS shift FROM {feed}.call WHERE can_board
        ),
        coming AS (
          SELECT t, day_type, shift, s.date
          FROM shifted JOIN {feed}.trip USING (t) SEMI JOIN {feed}.line_label USING (line)
          JOIN {feed}.service_date s USING (service_id) JOIN (SELECT DISTINCT day_type, date FROM {feed}.chosen) c ON s.date = c.date - shift
          UNION
          SELECT l.to_t, day_type, shift, r.date FROM coming r JOIN {feed}.linked l ON l.from_t = r.t AND l.date = r.date
        )
        FROM coming
        """
    )
    con.execute(
        f"""
        CREATE TABLE {feed}.landing AS
        SELECT x.bfs, x.canton, c.day_type, c.t, x.seq, c.shift, c.date, l.to_t IS NOT NULL AS comes_on, w.from_seq AS copy_from
        FROM {feed}.coming c JOIN {feed}.exit x USING (t)
        LEFT JOIN {feed}.copied w ON w.t = c.t AND w.date = c.date
        LEFT JOIN (SELECT DISTINCT to_t, date FROM {feed}.linked) l ON l.to_t = c.t AND l.date = c.date
        """
    )


def part(calls, seq, shift, start_s, home, copy_from):
    first = next(i for i, call in enumerate(calls) if call[0] == seq)
    begin = calls[first][3]
    found = [(stop, arr - begin, alight, dep - begin) for _, stop, arr, dep, _, alight in calls[first:]]
    board = [i for i, (at, stop, _, dep, can_board, _) in enumerate(calls[first:]) if can_board and stop in home and (copy_from is None or at < copy_from) and (start_s + dep - pages.DAY_CUT_S) // 86400 == shift]
    return begin, found, board


def finish(found, board, linked_from, closed):
    last = max((i for i, (_, _, alight, _) in enumerate(found) if i > board[0] and alight and i not in closed), default=None)
    if last is None:
        return None
    found = found[: last + 1]
    return (
        tuple(stop for stop, *_ in found),
        tuple(0 if i == 0 else arrival // 60 for i, (_, arrival, _, _) in enumerate(found)),
        tuple(i for i in board if i < last),
        tuple(i for i, (_, _, alight, _) in enumerate(found) if i and (not alight or i in closed)),
        linked_from if linked_from is not None and linked_from < last else None,
        tuple((i, (found[i][3] - found[i][1]) // 60) for i in board if 0 < i < last and found[i][3] > found[i][1]),
    )


def linked_paths(ride, line, first, trips, links, again):
    bfs, t, shift, date = ride
    paths, seen = [], {t}

    def follow(trip, calls, line_at, begin_s):
        following = [other for other in links.get((trip, date), ()) if other not in seen]
        if not following:
            paths.append((calls, line_at))
            return
        for other in following:
            if other in seen:
                paths.append((calls, line_at))
                continue
            seen.add(other)
            start_s, other_line, other_calls = trips[other]
            limit = again.get((bfs, other, shift), math.inf)
            added = [(stop, start_s + arr - begin_s, alight, start_s + dep - begin_s) for seq, stop, arr, dep, _, alight in other_calls if seq < limit]
            if added and added[0][0] == calls[-1][0] and calls[-1][2] >= added[0][2]:
                added = added[1:]
            reached_on = line_at + [(len(calls), other_line)] if added else line_at
            if limit < math.inf:
                paths.append((calls + added, reached_on))
            else:
                follow(other, calls + added, reached_on, begin_s)

    begin_s, found = first
    follow(t, found, [(0, line)], begin_s)
    return paths


class Patterns:
    def __init__(self):
        self.lines, self.found = {}, {}

    def number(self, line):
        return self.lines.setdefault(line, len(self.lines))

    def add(self, side, line, shape, day_type, minutes):
        number = self.number(line)
        self.found.setdefault((side, number, *shape), {kind: [] for kind in pages.DAY_TYPES})[day_type].extend(minutes)


def collect_patterns(con, side, feed, canton, shapes, home, result):
    rows = con.execute(
        f"""
        SELECT bfs, shape, seq, shift, day_type, copy_from, list(start_s ORDER BY start_s)
        FROM {feed}.ride JOIN {feed}.shape_of USING (t) WHERE canton = ? AND NOT goes_on GROUP BY ALL ORDER BY ALL
        """,
        [canton],
    ).fetchall()
    for bfs, shape, seq, shift, day_type, copy_from, starts in rows:
        line, calls = shapes[shape]
        by_board = defaultdict(list)
        for start_s in starts:
            begin, found, board = part(calls, seq, shift, start_s, home[bfs], copy_from)
            by_board[tuple(board)].append((start_s + begin - 86400 * shift) // 60)
        for board, minutes in by_board.items():
            pattern = finish(found, board, None, ())
            if pattern:
                result[bfs].add(side, line, (*pattern, ()), day_type, minutes)
    rides = con.execute(
        f"SELECT bfs, t, seq, shift, day_type, date, shape, start_s, copy_from FROM {feed}.ride JOIN {feed}.shape_of USING (t) WHERE canton = ? AND goes_on ORDER BY ALL", [canton]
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
        t: (start_s, *shapes[shape])
        for t, start_s, shape in con.execute(f"SELECT DISTINCT t, start_s, shape FROM reached JOIN {feed}.shape_of ON t = to_t").fetchall()
    }
    again = {
        (bfs, t, shift): seq
        for bfs, t, shift, seq in con.execute(f"SELECT bfs, t, shift, seq FROM {feed}.entry SEMI JOIN reached ON t = to_t WHERE canton = ?", [canton]).fetchall()
    }
    for bfs, t, seq, shift, day_type, date, shape, start_s, copy_from in rides:
        line, calls = shapes[shape]
        begin, found, board = part(calls, seq, shift, start_s, home[bfs], copy_from)
        minute = (start_s + begin - 86400 * shift) // 60
        reached = set()
        for number, (path, line_at) in enumerate(linked_paths((bfs, t, shift, date), line, (start_s + begin, found), trips, links, again)):
            closed = {i for i, (stop, *_) in enumerate(path) if number and (i < len(found) or stop in reached)}
            reached |= {stop for i, (stop, _, alight, _) in enumerate(path) if i and alight}
            pattern = finish(path, board, len(found) - 1, closed)
            if pattern:
                numbers = tuple((position, result[bfs].number(reached_on)) for position, reached_on in line_at if position < len(pattern[0])) if pattern[4] is not None else ()
                result[bfs].add(side, line, (*pattern, numbers), day_type, [minute])


def arrival_part(calls, start_s, shift, copy_from):
    return [
        (stop, start_s + arr, start_s + dep, bool(can_board) and (copy_from is None or seq < copy_from) and (start_s + dep - pages.DAY_CUT_S) // 86400 == shift, bool(alight), seq)
        for seq, stop, arr, dep, can_board, alight in calls
    ]


def finish_arrival(path, home, junction, closed, line_at):
    last = max((i for i, (stop, _, _, _, alight, _) in enumerate(path) if alight and stop in home and i >= junction), default=None)
    if last is None:
        return None
    board = [i for i in range(last) if path[i][3] and i not in closed]
    if not board:
        return None
    first, found = board[0], path[board[0] : last + 1]
    begin, can_board = found[0][2], {i - first for i in board}
    linked_from = junction - first if junction > first else None
    shape = (
        tuple(stop for stop, *_ in found),
        tuple(0 if i == 0 else (call[1] - begin) // 60 for i, call in enumerate(found)),
        tuple(i for i, (stop, _, _, _, alight, _) in enumerate(found) if i and alight and stop in home and i + first >= junction),
        tuple(i for i in range(1, last - first) if i not in can_board),
        tuple((i, (found[i][2] - found[i][1]) // 60) for i in sorted(can_board) if i and found[i][2] > found[i][1]),
        linked_from,
    )
    if linked_from is None:
        return begin, shape, ()
    return begin, shape, tuple((max(position - first, 0), line) for n, (position, line) in enumerate(line_at) if n == len(line_at) - 1 or line_at[n + 1][0] > first)


def earlier_paths(t, date, calls, trips, links_back, last_exit, shift, copies):
    paths = []

    def follow(trip, calls, origins, seen):
        before = [other for other in links_back.get((trip, date, shift), ()) if other not in seen]
        if not before:
            paths.append((calls, origins))
            return
        for other in before:
            start_s, line, other_calls = trips[other]
            limit = last_exit.get(other, 0)
            added = [call for call in arrival_part(other_calls, start_s, shift, copies.get((other, date))) if call[5] > limit]
            here = list(calls)
            if added and added[-1][0] == here[0][0]:
                here[0] = (here[0][0], added[-1][1], *here[0][2:])
                added = added[:-1]
            whole = [(other, line)] * len(added) + origins
            if limit:
                paths.append((added + here, whole))
            else:
                follow(other, added + here, whole, seen | {other})

    follow(t, calls, [(t, trips[t][1])] * len(calls), {t})
    return paths


def collect_arrivals(con, side, feed, canton, shapes, home, result):
    rows = con.execute(
        f"""
        SELECT bfs, shape, shift, day_type, copy_from, list(start_s ORDER BY start_s)
        FROM {feed}.landing JOIN {feed}.shape_of USING (t) WHERE canton = ? AND NOT comes_on GROUP BY ALL ORDER BY ALL
        """,
        [canton],
    ).fetchall()
    for bfs, shape, shift, day_type, copy_from, starts in rows:
        line, calls = shapes[shape]
        by_board = defaultdict(list)
        for start_s in starts:
            by_board[tuple((start_s + call[3] - pages.DAY_CUT_S) // 86400 == shift for call in calls)].append(start_s)
        for found in by_board.values():
            finished = finish_arrival(arrival_part(calls, found[0], shift, copy_from), home[bfs], 0, (), ())
            if finished:
                begin, pattern, _ = finished
                result[bfs].add(side, line, (*pattern, ()), day_type, [(start_s + begin - found[0] - 86400 * shift) // 60 for start_s in found])
    rides = con.execute(f"SELECT bfs, t, shift, day_type, date, copy_from FROM {feed}.landing WHERE canton = ? AND comes_on ORDER BY ALL", [canton]).fetchall()
    con.execute(
        f"""
        CREATE OR REPLACE TEMP TABLE came AS
        WITH RECURSIVE came AS (
          SELECT DISTINCT from_t, to_t, l.date, x.shift
          FROM {feed}.linked l JOIN {feed}.landing x ON x.t = l.to_t AND x.date = l.date
          SEMI JOIN {feed}.coming c ON c.t = l.from_t AND c.date = l.date AND c.shift = x.shift WHERE canton = ? AND comes_on
          UNION
          SELECT l.from_t, l.to_t, l.date, r.shift
          FROM came r JOIN {feed}.linked l ON l.to_t = r.from_t AND l.date = r.date
          SEMI JOIN {feed}.coming c ON c.t = l.from_t AND c.date = l.date AND c.shift = r.shift
        )
        FROM came
        """,
        [canton],
    )
    links_back = defaultdict(list)
    for from_t, to_t, date, shift in con.execute("SELECT from_t, to_t, date, shift FROM came ORDER BY ALL").fetchall():
        links_back[to_t, date, shift].append(from_t)
    trips = {
        t: (start_s, *shapes[shape])
        for t, start_s, shape in con.execute(f"SELECT t, start_s, shape FROM {feed}.shape_of SEMI JOIN (SELECT from_t AS t FROM came UNION SELECT t FROM {feed}.landing WHERE canton = ? AND comes_on) USING (t)", [canton]).fetchall()
    }
    last_exit = defaultdict(dict)
    for bfs, t, seq in con.execute(f"SELECT bfs, t, seq FROM {feed}.exit SEMI JOIN came ON t = from_t WHERE canton = ?", [canton]).fetchall():
        last_exit[bfs][t] = seq
    copies = {(t, date): seq for t, date, seq in con.execute(f"SELECT t, date, from_seq FROM {feed}.copied JOIN (SELECT DISTINCT from_t AS t, date FROM came) USING (t, date)").fetchall()}
    for bfs, t, shift, day_type, date, copy_from in rides:
        start_s, line, calls = trips[t]
        taken = set()
        for path, origins in earlier_paths(t, date, arrival_part(calls, start_s, shift, copy_from), trips, links_back, last_exit[bfs], shift, copies):
            marks = [(trip, call[5]) for (trip, _), call in zip(origins, path)]
            closed = {i for i, mark in enumerate(marks) if mark in taken}
            taken |= set(marks)
            line_at = [(i, origin[1]) for i, origin in enumerate(origins) if i == 0 or origins[i - 1] != origin]
            junction = next(i for i, origin in enumerate(origins) if origin[0] == t)
            finished = finish_arrival(path, home[bfs], junction, closed, line_at)
            if finished:
                begin, pattern, at = finished
                numbers = tuple((position, result[bfs].number(found)) for position, found in at)
                result[bfs].add(side, line, (*pattern, numbers), day_type, [(begin - 86400 * shift) // 60])


def destinations(patterns):
    found = defaultdict(set)
    for (side, _, calls, _, board, no_alight, *_), departures in patterns.found.items():
        reached = {stop for position, stop in enumerate(calls) if position > board[0] and position not in no_alight}
        for day_type, minutes in departures.items():
            if minutes:
                found[side, day_type] |= reached
    return found


def dates_reached(con, feed, candidates):
    con.execute("CREATE OR REPLACE TEMP TABLE candidate (bfs INT, stop_number INT)")
    con.execute("INSERT INTO candidate SELECT unnest(?), unnest(?)", [list(column) for column in zip(*sorted(candidates))])
    con.execute(
        f"""
        CREATE OR REPLACE TEMP TABLE exit AS
        SELECT DISTINCT bfs, stop_number, t, seq
        FROM {feed}.call JOIN candidate USING (stop_number) JOIN {feed}.trip USING (t) SEMI JOIN {feed}.line_label USING (line) WHERE can_alight
        """
    )
    con.execute(
        f"""
        CREATE OR REPLACE TEMP TABLE behind AS
        WITH RECURSIVE back AS (
          SELECT DISTINCT bfs, t FROM exit
          UNION
          SELECT bfs, from_t FROM back JOIN {feed}.link_pair ON to_t = back.t
        )
        FROM back
        """
    )
    rows = con.execute(
        f"""
        WITH RECURSIVE ride AS (
          SELECT e.bfs, e.canton, e.shift, l.to_t AS t, l.date
          FROM {feed}.entry e SEMI JOIN behind b ON b.bfs = e.bfs AND b.t = e.t
          JOIN {feed}.trip USING (t) SEMI JOIN {feed}.line_label USING (line)
          JOIN {feed}.linked l ON l.from_t = e.t SEMI JOIN behind c ON c.bfs = e.bfs AND c.t = l.to_t
          UNION
          SELECT ride.bfs, ride.canton, ride.shift, l.to_t, ride.date
          FROM ride JOIN {feed}.linked l ON l.from_t = ride.t AND l.date = ride.date SEMI JOIN behind c ON c.bfs = ride.bfs AND c.t = l.to_t
        ),
        reached AS (
          SELECT r.bfs, r.canton, x.stop_number, r.date + r.shift AS date FROM ride r JOIN exit x USING (bfs, t)
          UNION
          SELECT bfs, canton, stop_number, s.date + shift
          FROM (SELECT DISTINCT e.bfs, e.canton, x.stop_number, e.service_id, e.shift FROM exit x JOIN {feed}.entry e ON e.bfs = x.bfs AND e.t = x.t AND x.seq > e.seq)
          JOIN {feed}.service_date s USING (service_id)
        )
        SELECT bfs, stop_number, day_type, count(*) FROM reached JOIN {feed}.day USING (canton, date) GROUP BY ALL
        """
    ).fetchall()
    return {(bfs, stop, day_type): n for bfs, stop, day_type, n in rows}


def find_other_dates(con, result, taken, moved):
    missing, known = {}, set()
    for bfs, patterns in result.items():
        found = destinations(patterns)
        pairs = [(lost, gained, n) for label in {label for label, _ in patterns.lines} for lost, gained, _, n in moved.get(label, ())]
        for position, day_type in enumerate(pages.DAY_TYPES):
            old, new = (found[side, day_type] for side in SIDES)
            known |= {(bfs, stop, day_type) for lost, gained, n in pairs if n[position] and lost in old and gained in new for stop in (lost, gained)}
            missing |= {(bfs, stop, day_type): "gone" for stop in old - new} | {(bfs, stop, day_type): "new" for stop in new - old}
    if not missing:
        return {}
    candidates = {(bfs, stop) for bfs, stop, _ in missing}
    dates = {side: dates_reached(con, feed, candidates) for side, feed in SIDES.items()}
    other = defaultdict(list)
    for (bfs, stop, day_type), kind in sorted(missing.items()):
        old, new = (dates[side].get((bfs, stop, day_type), 0) for side in SIDES)
        if not (old if kind == "gone" else new):
            raise SystemExit(f"{bfs}: {stop} is reached on the chosen {day_type}, but on no date")
        absent, present = (new, old) if kind == "gone" else (old, new)
        is_other = absent >= OTHER_DATES_SHARE * present
        taken[day_type, kind, is_other] += 1
        taken[day_type, kind, "moved"] += not is_other and (bfs, stop, day_type) in known
        if is_other:
            other[bfs].append((stop, day_type, old, new))
    return other


def checked_times(bfs, name, calls, minutes, wait):
    stays = dict(wait)
    if any(later < earlier + stays.get(i, 0) for i, (earlier, later) in enumerate(zip(minutes, minutes[1:]))):
        raise SystemExit(f"{bfs}: the times of {name} run backwards at {calls}: {minutes}")


def stop_rows(used, stops, elsewhere):
    rows = []
    for stop in used:
        if stop in stops:
            rows.append([stops[stop]["index"], stops[stop]["name"], stops[stop]["bfs"]])
        else:
            rows.append([None, elsewhere[stop]["name"], None, *map(round, elsewhere[stop]["position"])])
    return rows


def moved_rows(patterns, used, moved):
    lines = defaultdict(list)
    for line, (label, _) in enumerate(patterns.lines):
        lines[label].append(line)
    return [[used[lost], used[gained], found, metres, *n] for label, found in lines.items() for lost, gained, metres, n in moved.get(label, ()) if lost in used and gained in used]


def departures_sorted(departures):
    return {"departures": {day_type: sorted(found) for day_type, found in departures.items()}}


def place_document(bfs, days, unusual, patterns, stops, elsewhere, names, other, moved):
    used = {}
    listed = []
    for (side, line, calls, minutes, board, no_alight, linked_from, wait, line_at), departures in sorted(patterns.found.items(), key=lambda item: (item[0][:6], item[0][6] or 0, item[0][7:])):
        checked_times(bfs, names[list(patterns.lines)[line][0]], calls, minutes, wait)
        entry = {"side": side, "line": line, "calls": [used.setdefault(stop, len(used)) for stop in calls], "minutes": minutes, "board": board}
        entry |= {"no_alight": no_alight} if no_alight else {}
        entry |= {"wait": wait} if wait else {}
        entry |= {"linked_from": linked_from, "line_at": line_at} if linked_from is not None else {}
        listed.append({**entry, **departures_sorted(departures)})
    lines = [{**names[label], "mode": mode} for label, mode in patterns.lines]
    other_dates = [[used[stop], day_type, old, new] for stop, day_type, old, new in other]
    head = {"bfs_nr": bfs, "days": days} | ({"unusual": {day_type: True for day_type in pages.DAY_TYPES if day_type in unusual}} if unusual else {})
    return {**head, "stops": stop_rows(used, stops, elsewhere), "lines": lines, "patterns": listed, "other_dates": other_dates, "moved": moved_rows(patterns, used, moved)}


def arrival_document(bfs, patterns, stops, elsewhere, names, moved):
    used = {}
    listed = []
    for (side, line, calls, minutes, alight, no_board, wait, linked_from, line_at), departures in sorted(patterns.found.items(), key=lambda item: (item[0][:7], item[0][7] or 0, item[0][8])):
        checked_times(bfs, names[list(patterns.lines)[line][0]], calls, minutes, wait)
        entry = {"side": side, "line": line, "calls": [used.setdefault(stop, len(used)) for stop in calls], "minutes": minutes, "alight": alight}
        entry |= {"no_board": no_board} if no_board else {}
        entry |= {"wait": wait} if wait else {}
        entry |= {"linked_from": linked_from, "line_at": line_at} if linked_from is not None else {}
        listed.append({**entry, **departures_sorted(departures)})
    lines = [{**names[label], "mode": mode} for label, mode in patterns.lines]
    return {"bfs_nr": bfs, "stops": stop_rows(used, stops, elsewhere), "lines": lines, "patterns": listed, "moved": moved_rows(patterns, used, moved)}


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
        for table in ("trip", "link", "service_date", "call", "copied"):
            con.execute(f"CREATE VIEW {schema}.{table} AS FROM {feed}.{table}")
        con.execute(f"CREATE VIEW {schema}.wanted_stop AS FROM {feed}.wanted_stop WHERE bfs = {bfs}")
        con.execute(f"CREATE TABLE {schema}.day AS SELECT canton, date, day_type FROM {feed}.chosen JOIN (SELECT DISTINCT bfs, canton FROM on_map) USING (bfs) WHERE bfs = {bfs}")
        pages.load_destinations(con, schema, str(bfs))
        for place, day_type, trips, linked in con.execute(f"SELECT place_id, day_type, trips, linked_trips FROM {schema}.direct_trips WHERE starts_with(place_id, 'bfs:')").fetchall():
            if int(place[4:]) in municipalities:
                counts[side, day_type, int(place[4:])] = (trips, linked)
        con.execute(f"DROP SCHEMA {schema} CASCADE")
    return counts


def load_on_map(con, stops, municipalities):
    con.execute("CREATE TABLE on_map (stop_number INT, bfs INT, canton TEXT)")
    rows = [(stop, entry["bfs"], municipalities[entry["bfs"]]["canton"]) for stop, entry in stops.items()]
    con.execute("INSERT INTO on_map SELECT unnest(?), unnest(?), unnest(?)", [list(column) for column in zip(*rows)])


def show_sizes(kind, paths, municipalities):
    sizes = sorted(((path.stat().st_size, int(path.stem), len(gzip.compress(path.read_bytes(), mtime=0))) for path in paths), reverse=True)
    print(f"{kind}: {len(sizes)} files, {sum(size for size, *_ in sizes)} bytes, {sum(packed for *_, packed in sizes)} with gzip, largest:")
    for size, bfs, packed in sizes[:5]:
        print(f"  {municipalities[bfs]['name']} {size}, {packed} with gzip")


def write_places(con, folder, stops, elsewhere, municipalities, checked, days, unusual, moved, say):
    shapes = {}
    for side, feed in SIDES.items():
        load_rides(con, feed)
        shapes[side] = {shape: ((label, mode), calls) for shape, label, mode, calls in con.execute(f"SELECT shape, label, mode, calls FROM {feed}.shape").fetchall()}
        say(f"{feed} {len(shapes[side])} kinds of trips on the chosen dates")
    names = line_names(con, pages.operator_names(con, OLD, NEW))
    home = defaultdict(set)
    for stop, entry in stops.items():
        home[entry["bfs"]].add(stop)
    written, counted, taken, met = defaultdict(list), {}, Counter(), set()
    for canton in sorted({municipalities[bfs]["canton"] for bfs in home}):
        leaving, coming = defaultdict(Patterns), defaultdict(Patterns)
        for side, feed in SIDES.items():
            collect_patterns(con, side, feed, canton, shapes[side], home, leaving)
            collect_arrivals(con, side, feed, canton, shapes[side], home, coming)
        other = find_other_dates(con, leaving, taken, moved)
        for bfs in sorted(found for found in home if municipalities[found]["canton"] == canton):
            document = place_document(bfs, days, unusual.get(bfs, set()), leaving[bfs], stops, elsewhere, names, other.get(bfs, ()), moved)
            arrivals = arrival_document(bfs, coming[bfs], stops, elsewhere, names, moved)
            for kind, content in (("places", document), ("arrivals", arrivals)):
                path = folder / kind / f"{bfs}.json"
                pages.write(path, content)
                written[kind].append(path)
            met |= {stop for patterns in (leaving[bfs], coming[bfs]) for key in patterns.found for stop in key[2]}
            if bfs in checked:
                counted[bfs] = trips_from_patterns(document)
    say("places and arrivals written")
    wrong = []
    for bfs in checked:
        expected = trips_from_calls(con, bfs, municipalities)
        wrong += [f"{bfs} {key}: patterns {counted[bfs].get(key)}, calls {expected.get(key)}" for key in sorted(counted[bfs].keys() | expected.keys()) if counted[bfs].get(key) != expected.get(key)]
    if wrong:
        raise SystemExit(f"the patterns do not give the direct trips of the chosen dates, {len(wrong)} cases\n" + "\n".join(wrong[:20]))
    print(f"direct trips of {checked} on the chosen dates: patterns and calls agree")
    for day_type in pages.DAY_TYPES:
        print(f"{day_type}: destinations of all places reached on the chosen date of one year only: " + ", ".join(f"{kind} {taken[day_type, kind, False]}, {taken[day_type, kind, 'moved']} of them because a line moved to a stop nearby, on other dates and not called {kind} {taken[day_type, kind, True]}" for kind in ("gone", "new")))
    for kind, paths in written.items():
        show_sizes(kind, paths, municipalities)
    check_arrivals(folder, sorted(home), checked)
    return met


def direct_rides(document, positions, ends, over_links):
    found = set()
    identity = [row[0] if row[0] is not None else (row[1], *row[3:]) for row in document["stops"]]
    for pattern in document["patterns"]:
        minutes, stays, calls = pattern["minutes"], dict(pattern.get("wait", ())), pattern["calls"]
        for a, b in positions(pattern):
            if document["stops"][calls[a]][2] != ends[0] or document["stops"][calls[b]][2] != ends[1] or over_links(pattern, a, b):
                continue
            for day_type, departures in pattern["departures"].items():
                for minute in departures:
                    found.add((pattern["side"], day_type, identity[calls[a]], minute + minutes[a] + stays.get(a, 0), identity[calls[b]], minute + minutes[b]))
    return found


def check_arrivals(folder, places, checked):
    chance = random.Random(PAIRS_SEED)
    pairs = {(start, end) for start in checked for end in checked}
    wanted = len(pairs) + PAIRS_CHECKED
    for _ in range(20 * PAIRS_CHECKED):
        if len(pairs) == wanted:
            break
        start = chance.choice(places)
        document = json.loads((folder / "places" / f"{start}.json").read_text(encoding="utf-8"))
        reached = sorted({row[2] for row in document["stops"] if row[2] is not None})
        pairs.add((start, chance.choice(reached or places)))
    if len(places) > PAIRS_CHECKED and len(pairs) < wanted:
        raise SystemExit(f"only {len(pairs)} pairs of places found to compare places and arrivals")
    compared = wrong = 0
    examples = []
    for start, end in sorted(pairs):
        leaving = json.loads((folder / "places" / f"{start}.json").read_text(encoding="utf-8"))
        coming = json.loads((folder / "arrivals" / f"{end}.json").read_text(encoding="utf-8"))
        for linked in (False, True):
            a = direct_rides(leaving, leaving_positions, (start, end), lambda pattern, first, last: (last > pattern.get("linked_from", math.inf)) != linked)
            b = direct_rides(coming, coming_positions, (start, end), lambda pattern, first, last: (first < pattern.get("linked_from", -1)) != linked)
            if linked:
                a, b = best_rides(a | direct_rides(leaving, leaving_positions, (start, end), lambda *_: False)), best_rides(b | direct_rides(coming, coming_positions, (start, end), lambda *_: False))
            compared += len(a | b)
            if a != b:
                wrong += 1
                examples.append(f"{start} to {end}, {'with links' if linked else 'without links'}: only leaving {sorted(a - b, key=str)[:3]}, only arriving {sorted(b - a, key=str)[:3]}")
    if wrong:
        raise SystemExit(f"{wrong} of {len(pairs)} pairs of places differ between places and arrivals\n" + "\n".join(examples[:10]))
    print(f"{len(pairs)} pairs of places, {compared} direct rides: places and arrivals agree")


def leaving_positions(pattern):
    closed = set(pattern.get("no_alight", ()))
    return [(a, b) for a in pattern["board"] for b in range(a + 1, len(pattern["calls"])) if b not in closed]


def coming_positions(pattern):
    closed = set(pattern.get("no_board", ()))
    return [(a, b) for b in pattern["alight"] for a in range(b) if a not in closed]


def best_rides(rides):
    grouped = defaultdict(list)
    for side, day_type, _, leaves, _, arrives in rides:
        grouped[side, day_type].append((leaves, arrives))
    best = set()
    for key, found in grouped.items():
        earliest = math.inf
        for leaves, arrives in sorted(found, key=lambda ride: (-ride[0], ride[1])):
            if arrives < earliest:
                earliest = arrives
                best.add((*key, leaves, arrives))
    return best


def default_change_time(files):
    found = set()
    for name in CHANGE_TIME_FILES:
        with zipfile.ZipFile(files[name]["path"]) as archive:
            [member] = checked_members(archive, [next(member for member in archive.namelist() if member.endswith("UMSTEIGB"))], 10 * MB)
            with archive.open(member) as lines:
                found.add(lines.readline().split(maxsplit=3)[:3] == [b"9999999", b"02", b"02"])
    if found != {True}:
        raise SystemExit(f"the standard time to change is not 2 minutes in {CHANGE_TIME_FILES}")
    return 120


def load_change_times(con, files, spill):
    for feed in SIDES.values():
        path = spill / f"{feed}-transfers.txt"
        with zipfile.ZipFile(files[pages.FILES[feed]]["path"]) as archive, archive.open(*checked_members(archive, ["transfers.txt"], 1000 * MB)) as source, path.open("wb") as target:
            shutil.copyfileobj(source, target)
        con.execute(
            f"""
            CREATE TABLE {feed}.change_time AS
            SELECT a.stop_number AS from_stop, b.stop_number AS to_stop, min(min_transfer_time::INT) AS seconds, max(min_transfer_time::INT) AS longest
            FROM read_csv(?, all_varchar = true, header = true, delim = ',', quote = '"') x
            JOIN {feed}.stop a ON a.stop_id = x.from_stop_id JOIN {feed}.stop b ON b.stop_id = x.to_stop_id
            WHERE transfer_type = '2' AND coalesce(from_trip_id, '') = '' AND coalesce(from_route_id, '') = '' GROUP BY ALL
            """,
            [path.as_posix()],
        )
        path.unlink()
        several = con.execute(f"SELECT from_stop, to_stop, seconds, longest FROM {feed}.change_time WHERE seconds <> longest LIMIT 5").fetchall()
        if several:
            raise SystemExit(f"{feed}: several times to change between the same stops: {several}")


def pair_rows(files, name):
    with zipfile.ZipFile(files[name]["path"]) as archive:
        members = {member.rsplit("/", 1)[-1]: member for member in archive.namelist()}
        lines, pairs = (archive.read(member).decode("utf-8").splitlines() for member in checked_members(archive, [members["LINIE"], members["UMSTEIGL"]], PAIR_BYTES))
        names = {f"#{row[:7]}": row[12:].strip() for row in lines if row[8:12] == "N T "}
    rows = []
    for number, text in enumerate(pairs):
        found = PAIR_ROW.match(text)
        if not found:
            raise SystemExit(f"{name}: UMSTEIGL has a row of another form: {text}")
        stop, *sides, minutes = (value.strip() for value in found.groups())
        for side, (operator, category, line, direction) in zip(("from", "to"), (sides[:4], sides[4:])):
            rows.append((number, int(stop), side, operator, category, None if line == "*" else names.get(line, line), DIRECTIONS.get(direction), int(minutes) * 60))
    return rows


def load_pair_times(con, work, files):
    con.execute("CREATE TABLE pair_row (file TEXT, number INT, stop_number INT, side TEXT, operator TEXT, category TEXT, name TEXT, direction TEXT, seconds INT)")
    for side, name in zip(SIDES, CHANGE_TIME_FILES):
        con.executemany("INSERT INTO pair_row VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", [(side, *row) for row in pair_rows(files, name)])
    for feed in SIDES.values():
        base = quoted(work / feed)
        con.execute(
            f"""
            CREATE TABLE {feed}.line_at_stop AS
            WITH wanted AS (SELECT DISTINCT stop_number FROM pair_row SEMI JOIN on_map USING (stop_number)),
            passing AS (
              SELECT t, stop_number, lag(stop_number) OVER trip AS before, lead(stop_number) OVER trip AS after
              FROM {feed}.call SEMI JOIN (SELECT DISTINCT t FROM {feed}.call SEMI JOIN wanted USING (stop_number)) USING (t) WINDOW trip AS (PARTITION BY t ORDER BY seq)
            )
            SELECT stop_number, label, lpad(r.agency_id, 6, '0') AS operator, route_desc AS category, route_short_name AS name, direction_id::TEXT AS direction,
                   list(DISTINCT before) FILTER (before IS NOT NULL) AS before, list(DISTINCT after) FILTER (after IS NOT NULL) AS after
            FROM passing SEMI JOIN wanted USING (stop_number) JOIN {feed}.trip USING (t) JOIN {feed}.line_label USING (line)
            JOIN '{base}/trips.parquet' USING (trip_id) JOIN '{base}/routes.parquet' r ON r.route_id = trip.route_id GROUP BY ALL
            """
        )


def pair_times(con, file, feed):
    found = defaultdict(list)
    for number, side, stop, label, whole, direction, seconds, before, after in con.execute(
        f"""
        SELECT number, side, p.stop_number, label, p.name IS NULL, p.direction, seconds, flatten(list(before)), flatten(list(after))
        FROM pair_row p JOIN {feed}.line_at_stop l ON l.stop_number = p.stop_number AND l.operator = p.operator AND l.category = p.category
          AND (p.name IS NULL OR l.name IN (p.name, p.category || p.name)) AND (p.direction IS NULL OR l.direction = p.direction)
        WHERE file = ? GROUP BY ALL ORDER BY ALL
        """,
        [file],
    ).fetchall():
        beside = None if direction is None else tuple(sorted(set((before if side == "from" else after) or ())))
        if beside != ():
            found[number, side].append((stop, label, beside, whole, seconds))
    rows = con.execute("SELECT DISTINCT number, stop_number FROM pair_row SEMI JOIN on_map USING (stop_number) WHERE file = ? ORDER BY ALL", [file]).fetchall()
    times = defaultdict(list)
    for number, stop in rows:
        for (_, one, coming, whole_one, seconds), (_, other, going, whole_other, _) in product(found[number, "from"], found[number, "to"]):
            times[stop, one, other, coming, going].append((whole_one + whole_other, seconds))
    for key, values in times.items():
        nearest = {seconds for rank, seconds in values if rank == min(values)[0]}
        if len(nearest) > 1:
            raise SystemExit(f"{feed}: several times to change for the same lines: {key} {sorted(nearest)}")
        times[key] = nearest.pop()
    both = defaultdict(set)
    for stop, one, other, *sides in times:
        both[stop, one, other].add(tuple(sides))
    mixed = [key for key, forms in both.items() if len({(coming is None, going is None) for coming, going in forms}) > 1]
    if mixed:
        raise SystemExit(f"{feed}: times to change for the same lines with and without a direction: {mixed[:5]}")
    for (stop, one, other), forms in both.items():
        taken = Counter(beside for coming, going in forms for beside in product(coming or (None,), going or (None,)))
        if max(taken.values()) > 1:
            raise SystemExit(f"{feed}: the stops before and after do not tell the directions apart: {stop} {one} {other}")
    unused = sum(not (found[number, "from"] and found[number, "to"]) for number, _ in rows)
    print(f"{feed}: {len(rows)} rows of the {file} file with a time to change between two lines at a stop of the map, {unused} of them for lines that do not call there, {len(times)} pairs of lines")
    return times


def line_pairs(con, names, place, own, default):
    times = {"old": pair_times(con, "old", OLD), "new": pair_times(con, "new", NEW)}
    known = {key[:3] for key in times["old"]}
    assumed = {key: seconds for key, seconds in pair_times(con, "new", OLD).items() if key[:3] not in known}
    times["old"] |= assumed
    calling = defaultdict(lambda: defaultdict(set))
    for feed in SIDES.values():
        for stop, label in con.execute(f"SELECT DISTINCT stop_number, label FROM {feed}.line_at_stop").fetchall():
            calling[stop][names[label]["name"], names[label]["operator"]].add(label)
    lines, rows = {}, []
    for key in sorted(times["old"].keys() | times["new"].keys(), key=lambda key: (place[key[0]], *key[1:3], key[3] or (), key[4] or ())):
        stop, *labels, coming, going = key
        seconds = {side: found.get(key) for side, found in times.items()}
        if all(value in (None, usual) for value, usual in zip(seconds.values(), own.get(stop, (default, default)))):
            continue
        ends = [(names[label]["name"], names[label]["operator"]) for label in labels]
        if any(len(calling[stop][end]) > 1 for end in ends):
            raise SystemExit(f"two lines with the same name and operator stop at {stop}: {ends}")
        beside = {word: sorted(place[other] for other in found if other in place) for word, found in (("coming_from", coming), ("going_to", going)) if found is not None}
        if all(beside.values()):
            rows.append({"stop": place[stop], "from": lines.setdefault(ends[0], len(lines)), "to": lines.setdefault(ends[1], len(lines)), **seconds, **beside, **({"assumed": "old"} if key in assumed else {})})
    print(
        f"time to change between two lines: {len(rows)} pairs at {len({row['stop'] for row in rows})} stops, {sum('assumed' in row for row in rows)} of them with the time of the new file for both years, "
        f"{sum(row['old'] is not None and row['new'] is None for row in rows)} only in the old and {sum(row['new'] is not None and row['old'] is None for row in rows)} only in the new year"
    )
    return [list(line) for line in lines], rows


def change_document(con, default, stops, elsewhere, met, names):
    abroad = []
    place = {number: stop["index"] for number, stop in stops.items()}
    for number in sorted(met - stops.keys()):
        place[number] = len(stops) + len(abroad)
        abroad.append([elsewhere[number]["name"], *map(round, elsewhere[number]["position"])])
    times = {side: {(a, b): n for a, b, n in con.execute(f"SELECT from_stop, to_stop, seconds FROM {feed}.change_time").fetchall() if a in place and b in place} for side, feed in SIDES.items()}
    own, walks = [], []
    for a, b in sorted(times["old"].keys() | times["new"].keys(), key=lambda pair: (place[pair[0]], place[pair[1]])):
        old, new = (times[side].get((a, b)) for side in SIDES)
        if a != b:
            walks.append([place[a], place[b], old, new])
            continue
        old, new = (default if seconds is None else seconds for seconds in (old, new))
        if (old, new) != (default, default):
            own.append([place[a], old, new])
    print(
        f"time to change: {default} s where the file has no value, {len(own)} stops with another value, {sum(old != new for _, old, new in own)} of them not the same in both years, "
        f"{len(walks)} walks, {sum(old is None for *_, old, new in walks)} only in the new and {sum(new is None for *_, old, new in walks)} only in the old file"
    )
    numbers = {index: number for number, index in place.items()}
    lines, pairs = line_pairs(con, names, place, {numbers[index]: seconds for index, *seconds in own}, default)
    return {"default": default, "default_source": CHANGE_TIME_SOURCE, "elsewhere": abroad, "stops": own, "walks": walks, "pair_lines": lines, "line_pairs": pairs}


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
    for name in ("package.json", "package-lock.json"):
        shutil.copy(MAPSHAPER / name, work)
    for command in (["npm", "ci", "--ignore-scripts", "--no-audit", "--no-fund"], ["node", "node_modules/mapshaper/bin/mapshaper", "commands.txt"]):
        done = subprocess.run([shutil.which(command[0]), *command[1:]], cwd=work, capture_output=True, encoding="utf-8")
        if done.returncode:
            raise SystemExit(f"{' '.join(command)}: {done.stderr[-2000:]}")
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


def rename(source, target):
    for attempt in range(1, RENAME_ATTEMPTS + 1):
        try:
            source.rename(target)
            return
        except PermissionError as problem:
            if attempt == RENAME_ATTEMPTS:
                raise
            print(f"attempt {attempt}: {problem}", flush=True)
            time.sleep(1)


def replace_folder(target, staging):
    previous = target.parent / f"{target.name}-previous"
    if previous.exists():
        raise SystemExit(f"{previous} is left from a run that did not finish, look at it and remove it")
    exists = target.exists()
    if exists:
        rename(target, previous)
    try:
        rename(staging, target)
    except OSError:
        if exists:
            rename(previous, target)
        raise
    if exists:
        shutil.rmtree(previous)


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
    infos = {}
    for feed in SIDES.values():
        infos[feed] = pages.load_feed(con, arguments.work, files, feed, spill)
        pages.load_days(con, feed, infos[feed])
        pages.check_holidays(con, arguments.work, feed, infos[feed], codes)
        pages.load_calls(con, arguments.work, feed, "SELECT bfs FROM place")
        pages.expand_cable_intervals(con, arguments.work, feed)
        pages.load_departures(con, feed)
        pages.load_repeated(con, feed)
        say(f"{feed} loaded")
    matched = pages.match_lines(con, OLD, NEW, "final")
    matched["pairs"] = {old: new for new, old in con.execute(f"SELECT line, line_id FROM {NEW}.line_id SEMI JOIN {OLD}.line l ON l.line = line_id").fetchall()}
    load_labels(con, matched)
    for feed in SIDES.values():
        show_copies(con, feed)
        load_counts(con, feed, codes)
        load_counts(con, feed, codes, "on_demand_label", "on_demand_")
        load_platforms(con, arguments.work, feed)
    load_incomplete(con)
    checked = check_municipalities(con, arguments.pages)
    say("normal days counted")
    stops, abroad, nowhere = load_stops(con, files, municipalities)
    lines, totals, means = normal_days(con)
    changes = line_changes(lines, stops)
    distances = Distances(con)
    measure_distances(changes, distances)
    moves = {key: moved_departures(found, lambda a, b, label=key[0]: distances.metres(label, a, b), NEAR_M) for key, found in changes.items()}
    net, change, uneven = compare(stops, totals, means, moves)
    load_on_map(con, stops, municipalities)
    days, unusual = choose_dates(con)
    load_hops(con)
    nearby = gains_nearby(changes, moves, distances.metres)
    print(f"{len(nearby)} lines at a stop lose departures and gain some within {MENTIONED_WITHIN_M} m, mentioned and not subtracted")
    lines_of = stop_lines(con, stops, lines, moves, line_flags(con, lines, moves), nearby)
    incomplete = incomplete_operators(con, stops, lines_of, change)
    periods = change_periods(con, totals, net, change, lines_of)
    say("periods of the changes found")
    documents = map_documents(files, infos, cantons, municipalities, stops, lines_of, totals, net, change, uneven, periods, incomplete, days, unusual, left_out(con, pages.operator_names(con, OLD, NEW)))
    report(con, stops, lines, lines_of, totals, means, net, change, uneven, moves, abroad, nowhere, municipalities)
    check_stop_files(documents)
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
    default = default_change_time(files)
    load_change_times(con, files, spill)
    load_pair_times(con, arguments.work, files)
    elsewhere = {stop["stop_number"]: stop for stop in abroad + nowhere}
    met = write_places(con, staging, stops, elsewhere, municipalities, checked, days, unusual, moves_of_lines(moves), say)
    pages.write(staging / "changes.json", change_document(con, default, stops, elsewhere, met, line_names(con, pages.operator_names(con, OLD, NEW))))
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
    parser.add_argument("--borders", action="store_true", help="also the borders, installs mapshaper (MPL-2.0) from audit/mapshaper/package-lock.json with npm")
    parser.add_argument("--memory", default="3GB")
    run(parser.parse_args())
