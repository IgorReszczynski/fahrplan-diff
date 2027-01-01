import argparse
import hashlib
import inspect
import json
import math
import pickle
import shutil
import sqlite3
import struct
import sys
import time
from array import array
from collections import defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import map_data
import preview_pages as pages
import network_links
import network_routing as routing
from municipality_by_location import lv95, place as locate

SIDES = map_data.SIDES
LAYER_FILE = map_data.LAKE_FILE
LAYER_MEMBER = "Product_LV95.gpkg"
LAYERS = ("railway", "road", "ship")
MOTORWAYS = ("Autobahn", "Autostr", "Autobahn_Rampe", "Autostr_Rampe", "Autob_Ri", "Autob_Ri_Rampe")
FAST_BUS_KMH = 50
NETWORKS = {
    "normal": ("railway", {"NS_Bahn": 1, "MS_Bahn": 1.3, "NS_BahnAuto": 1}),
    "narrow": ("railway", {"SS_Bahn": 1, "MS_Bahn": 1.3, "SS_BahnAuto": 1}),
    "rope": ("railway", {"Luftseilbahn": 1, "Standseilbahn": 1}),
    "water": ("ship", {"Kursschiff_Linie": 1, "Autofaehre": 1}),
    "road": (
        "road",
        {
            **{kind: 1 for kind in ("HauptStrAB6", "HauptStrAB4", "VerbindStr6", "VerbindStr4", "NebenStr6")},
            **{kind: 1.1 for kind in ("NebenStr3", "HauptStrAB_Rampe", "VerbindStr_Rampe", "NebenStr_Rampe")},
            **{kind: 1.6 for kind in MOTORWAYS},
            "Fahrstraes": 1.4,
            "Fussweg": 2,
        },
    ),
}
RULES = {
    "normal": {"radius": 700, "candidates": 6, "snap_price": 5, "other_point": 400, "detour_searched": 4, "search_extra": 5000},
    "narrow": {"radius": 700, "candidates": 6, "snap_price": 5, "other_point": 400, "detour_searched": 4, "search_extra": 5000},
    "rope": {"radius": 400, "candidates": 4, "snap_price": 2, "other_point": 200, "detour_searched": 3, "search_extra": 1000},
    "water": {"radius": 1000, "candidates": 4, "snap_price": 2, "other_point": 200, "detour_searched": 3, "search_extra": 3000},
    "road": {"radius": 300, "candidates": 5, "snap_price": 2, "other_point": 400, "detour_searched": 3, "search_extra": 2000},
}
CHOICES = {"rail": ("normal", "narrow"), "tram": ("road", "narrow"), "bus": ("road",), "boat": ("water",), "cable": ("rope",)}
OTHER_NETWORK = 300
TRACKS = ("normal", "narrow")
LIMITS = {
    "rail": {"snap_m": 300, "gap_m": 700, "detour": 4, "fastest_kmh": 200},
    "tram": {"snap_m": 120, "gap_m": 300, "detour": 3, "fastest_kmh": 90},
    "bus": {"snap_m": 120, "gap_m": 300, "detour": 3, "fastest_kmh": 90},
    "boat": {"snap_m": 400, "detour": 2, "fastest_kmh": 30},
    "cable": {"snap_m": 200, "detour": 2, "fastest_kmh": 60},
}
SHORT_WAY_M = 300
MINUTE_S = 60
LONG_RAIL_M = 15000
TWO_LINES = {"price": 1.25, "longer": 1.15, "shared": 0.7, "faster": 0.1}
GAP_SHARE = 0.125
LARGEST_GAP_M = 300
TOLERANCE = {"rail": 15, "local": 8, "road": 15}
MAIN_ROADS = {"Autobahn", "Autostr", "HauptStrAB6", "HauptStrAB4"}
SMALL_ROADS = {"VerbindStr6", "VerbindStr4", "NebenStr6", "NebenStr3"}


def linestring(blob):
    if blob[:2] != b"GP" or not blob[3] & 1:
        raise SystemExit("geometry is not a little-endian GeoPackage blob")
    at = 8 + {0: 0, 1: 32, 2: 48, 3: 48, 4: 64}[blob[3] >> 1 & 7]
    kind, points = struct.unpack_from("<II", blob, at + 1)
    if kind % 1000 != 2:
        raise SystemExit(f"geometry type {kind} is not a line")
    size = 2 + (kind // 1000 in (1, 3)) + (kind // 1000 in (2, 3))
    values = array("d")
    values.frombytes(blob[at + 9 : at + 9 + points * size * 8])
    return values[0::size], values[1::size]


def read_layers(path):
    con = sqlite3.connect(f"file:{path.as_posix()}?mode=ro", uri=True)
    layers = {}
    for layer in LAYERS:
        found = []
        for kind, construct, blob in con.execute(f"SELECT objval, {'NULL' if layer == 'ship' else 'construct'}, geom FROM tlmregio_transportation_{layer} ORDER BY id"):
            xs, ys = linestring(blob)
            found.append((kind, construct, array("i", map(round, xs)), array("i", map(round, ys))))
        layers[layer] = found
    con.close()
    return layers


def fingerprint(*parts):
    digest = hashlib.sha256()
    for part in parts:
        if isinstance(part, Path):
            state = part.stat()
            digest.update(f"{part.as_posix()} {state.st_size} {state.st_mtime_ns}".encode())
        else:
            digest.update(repr(part).encode())
    return digest.hexdigest()


class PlainValues(pickle.Unpickler):
    def find_class(self, module, name):
        if module != "array" or name not in ("array", "_array_reconstructor"):
            raise pickle.UnpicklingError(f"a saved step holds only plain values and arrays, not {module}.{name}")
        return super().find_class(module, name)


def step(folder, name, key, compute, say):
    path = folder / f"{name}.pickle"
    if path.exists():
        with path.open("rb") as file:
            if PlainValues(file).load() == key:
                result = PlainValues(file).load()
                say(f"{name} taken from {path}")
                return result
    result = compute()
    folder.mkdir(parents=True, exist_ok=True)
    unfinished = folder / f"{name}.unfinished"
    with unfinished.open("wb") as file:
        pickle.dump(key, file)
        pickle.dump(result, file, protocol=5)
    unfinished.replace(path)
    say(f"{name} computed")
    return result


def prepare(arguments, say):
    files = pages.raw_files(arguments.store)
    layer = files[LAYER_FILE]
    steps, spill = arguments.target / "steps", arguments.target / "spill"
    spill.mkdir(parents=True, exist_ok=True)

    def layers():
        path = map_data.extract(files, LAYER_FILE, spill / "swisstlmregio.gpkg", LAYER_MEMBER)
        found = read_layers(path)
        path.unlink()
        return found

    database = steps / "timetables.duckdb"

    def timetables():
        database.unlink(missing_ok=True)
        with network_links.connect(database, arguments.memory, spill) as con:
            return network_links.load_timetables(con, arguments, spill, say)

    def counted():
        with network_links.connect(database, arguments.memory, spill) as con:
            return network_links.count_links(con, arguments.work, say)

    steps.mkdir(exist_ok=True)
    tables = [path for feed in SIDES.values() for path in sorted((arguments.work / feed).glob("*.parquet"))]
    registers = [files[name]["file_hash"] for name in (pages.STOP_REGISTER, map_data.BOUNDARY_FILE)]
    loading, counting = Path(network_links.__file__).read_text(encoding="utf-8").split("def leave_out_interval_lines", 1)
    inputs = fingerprint(*tables, *registers, *(Path(module.__file__).read_text(encoding="utf-8") for module in (map_data, pages)), loading)
    geometry = step(steps, "layers", fingerprint(layer["file_hash"]), layers, say)
    places = step(steps, "timetables", inputs, timetables, say)
    sides = step(steps, "links", fingerprint(inputs, counting), counted, say)
    shutil.rmtree(spill)
    return geometry, {**places, "sides": sides}


def stop_points(links):
    sums = defaultdict(lambda: [0, 0, 0])
    for side in links["sides"].values():
        for stop, kind, agency, lat, lon, calls in side["platforms"]:
            for i, value in enumerate((*lv95(lat, lon), 1)):
                sums[stop, kind, agency][i] += value * calls
    return {key: (east / calls, north / calls) for key, (east, north, calls) in sums.items()}


def route(layers, links, say):
    points = stop_points(links)
    trips, seconds = link_facts(links)
    found = {}
    for network, (layer, factors) in NETWORKS.items():
        lines = routing.Lines([((factors[kind], 1 if kind in MOTORWAYS else factors[kind]), xs, ys) for kind, _, xs, ys in layers[layer] if kind in factors])
        wanted = {((a, kind, agency), (b, kind, agency)): n for (a, b, kind, agency), n in trips.items() if network in CHOICES[kind]}
        used = {stop: points[stop] for link in wanted for stop in link}
        places = {(number, offset) for point in used.values() for _, number, offset in lines.near(*point, RULES[network]["radius"], RULES[network]["candidates"])}
        graph = routing.Graph(lines.lines, places)
        fast = {(a, b) for a, b in wanted if speed_kmh(math.dist(used[a], used[b]), seconds[a[0], b[0], *a[1:]]) >= FAST_BUS_KMH}
        ways = routing.find_ways(graph, lines, wanted, used, RULES[network], fast, lambda stop: stop[:2])
        compared = {}
        if network in TRACKS:
            speeds = routing.line_speeds(graph, ways, {(a, b): seconds[a[0], b[0], *a[1:]] + MINUTE_S for a, b in ways}, LONG_RAIL_M)
            for link, way in ways.items():
                if way and routing.metres(graph, way[3]) > LONG_RAIL_M:
                    ways[link], compared[link] = routing.compare_lines(graph, way, speeds, TWO_LINES)
        kept = {}
        for (a, b), way in ways.items():
            if way:
                cost, begin, end, pieces = way
                link, length = (a[0], b[0], *a[1:]), routing.metres(graph, pieces)
                kept[link] = {
                    "cost": cost,
                    "length": length,
                    "straight_m": math.dist(points[a], points[b]),
                    "seconds": seconds[link],
                    "lines": compared.get((a, b)),
                    "snap": tuple(round(math.dist(points[stop], graph.positions[node])) for stop, node in ((a, begin), (b, end))),
                    "pieces": [((network, piece), forward) for piece, forward in pieces],
                }
        whole = network in TRACKS
        needed = range(len(graph.pieces)) if whole else {piece for way in kept.values() for (_, piece), _ in way["pieces"]}
        found[network] = {
            "ways": kept,
            "pieces": {piece: (graph.pieces[piece][0], graph.pieces[piece][1], graph.pieces[piece][2], graph.pieces[piece][4]) for piece in needed},
            "own": {number for number, line in enumerate(lines.lines) if line[0][0] == 1} if whole else set(),
        }
        say(f"{network}: {len(graph.pieces)} pieces, {len(wanted)} links, {len(kept)} ways")
    return found


def speed_kmh(metres, seconds):
    return metres / (seconds + MINUTE_S) * 3.6


def doubt(way, limits):
    if way is None:
        return "no way"
    if not way["pieces"]:
        return "same point"
    if max(way["snap"]) > max(limits["snap_m"], min(limits.get("gap_m", 0), GAP_SHARE * way["length"])):
        return "far from the line"
    if way["length"] > limits["detour"] * way["straight_m"] + SHORT_WAY_M:
        return "detour"
    if speed_kmh(way["length"], way["seconds"]) > limits["fastest_kmh"]:
        return "too fast"
    return None


def choose_networks(found, trips, limits):
    options = defaultdict(dict)
    for network, result in found.items():
        for link, way in result["ways"].items():
            options[link][network] = (doubt(way, limits[link[2]]) is not None, way["cost"])
    votes = defaultdict(lambda: defaultdict(int))
    for link, costs in options.items():
        best = min(sorted(costs), key=costs.get)
        if not costs[best][0]:
            votes[link[2:]][best] += trips[link] + 1
    usual = {operator: max(sorted(counts), key=counts.get) for operator, counts in votes.items()}

    def price(link, network):
        doubtful, cost = options[link][network]
        return doubtful, cost + (network != usual.get(link[2:])) * OTHER_NETWORK

    return {link: min(sorted(costs), key=lambda network: price(link, network)) for link, costs in options.items()}


def link_facts(links):
    trips, seconds = defaultdict(int), defaultdict(int)
    for side in links["sides"].values():
        for link, vector in side["vectors"].items():
            trips[link] += sum(array("H", vector))
        for link, (_, usual) in side["seconds"].items():
            seconds[link] = max(usual, seconds[link])
    return trips, seconds


def plan(links, found, points, limits):
    trips, _ = link_facts(links)
    network_of = choose_networks(found, trips, limits)
    options = defaultdict(list)
    for link in sorted(trips, key=lambda link: (-trips[link], link)):
        a, b, kind, agency = link
        network = network_of.get(link)
        way = found[network]["ways"][link] if network else None
        straight_m = math.dist(points[a, kind, agency], points[b, kind, agency])
        options[a, b, kind].append({"operator": agency, "network": network, "way": way, "straight_m": straight_m, "reason": doubt(way, limits[kind])})
    planned = {}
    for pair, listed in options.items():
        good = [option for option in listed if option["reason"] is None]
        for option in listed:
            taken = option if option["reason"] is None else good[0] if good else listed[0]
            network = taken["network"] if good else "straight"
            planned.setdefault((*pair, network), {**taken, "operators": []})["operators"].append(option["operator"])
    return planned


def lay_out(planned, found, points, usual):
    ways, ends, shapes = {}, {}, {}
    for (a, b, kind, network), option in planned.items():
        link = (a, b, kind, network)
        if network == "straight":
            piece, operator = (kind, "straight", (a, b)), option["operator"]
            ends[piece] = tuple((kind, "stop", stop) for stop in (a, b))
            shapes[piece] = [usual.get((stop, kind)) or tuple(map(round, points[stop, kind, operator])) for stop in (a, b)]
            ways[link] = [(piece, True)]
            continue
        ways[link] = []
        for (_, number), forward in option["way"]["pieces"]:
            piece = (kind, network, number)
            begin, end, shape, _ = found[network]["pieces"][number]
            ends[piece] = ((kind, network, begin), (kind, network, end))
            shapes[piece] = shape
            ways[link].append((piece, forward))
        if kind != "rail":
            ways[link] = [*close_gap(a, kind, ways[link][0], False, usual, ends, shapes), *ways[link], *close_gap(b, kind, ways[link][-1], True, usual, ends, shapes)]
    return ways, ends, shapes


def close_gap(stop, kind, step, last, usual, ends, shapes):
    piece, forward = step
    side = -1 if forward == last else 0
    point, wanted = shapes[piece][side], usual.get((stop, kind))
    if wanted is None or point == wanted or math.dist(point, wanted) > LARGEST_GAP_M:
        return []
    gap = (kind, "gap", (stop, point))
    ends[gap] = (ends[piece][side], (kind, "stop", stop))
    shapes[gap] = [point, wanted]
    return [(gap, last)]


def usual_points(planned, found, points, limits):
    counts = defaultdict(lambda: defaultdict(int))
    for (a, b, kind, network), option in planned.items():
        if network == "straight":
            continue
        pieces = option["way"]["pieces"]
        for stop, (piece, forward), last in ((a, pieces[0], False), (b, pieces[-1], True)):
            shape = found[network]["pieces"][piece[1]][2]
            point = shape[-1] if forward == last else shape[0]
            if math.dist(point, points[stop, kind, option["operator"]]) <= limits[kind]["snap_m"]:
                counts[stop, kind][point] += 1
    return {key: max(sorted(found), key=found.get) for key, found in counts.items()}


def packed_vectors(links, planned):
    packed = {side: defaultdict(int) for side in SIDES}
    used = 0
    for (a, b, kind, network), option in planned.items():
        for operator in option["operators"]:
            for side in SIDES:
                vector = links["sides"][side]["vectors"].get((a, b, kind, operator))
                if vector:
                    packed[side][a, b, kind, network] += int.from_bytes(vector, "little")
                    used += 1
    if used != sum(len(side["vectors"]) for side in links["sides"].values()):
        raise SystemExit("some links have no way or are counted twice")
    return packed


def counts_per_date(packed, days):
    counts = array("H")
    counts.frombytes(packed.to_bytes(2 * days, "little"))
    return counts


def normal_day(counts, positions):
    values = sorted(counts[position] for position in positions)
    return values[(len(values) - 1) // 2], sum(values) / len(values)


def judge(old, new):
    difference, yearly = new[0] - old[0], new[1] - old[1]
    stated = abs(difference) >= map_data.MIN_CHANGE and map_data.confirmed(difference, yearly)
    return int(not stated and (abs(difference) >= map_data.MIN_CHANGE or abs(yearly) >= map_data.MIN_CHANGE))


def middle(points):
    half = routing.length_of(*zip(*points)) / 2
    passed = 0
    for (x1, y1), (x2, y2) in zip(points, points[1:]):
        length = math.hypot(x2 - x1, y2 - y1)
        if passed + length >= half and length:
            part = (half - passed) / length
            return x1 + part * (x2 - x1), y1 + part * (y2 - y1)
        passed += length
    return points[0]


def cantons_at(points, outlines):
    inside, _ = locate(points, [(code, code, "canton", outline) for code, outline in outlines])
    return [outlines[index][0] if index is not None else None for index in inside]


def encode(points):
    coded = list(points[0])
    for (x1, y1), (x2, y2) in zip(points, points[1:]):
        if (x1, y1) != (x2, y2):
            coded += [x2 - x1, y2 - y1]
    return coded


def section_cantons(shapes, stops, outlines):
    found = cantons_at([middle(shape) for shape in shapes], outlines)
    known = {}
    for number, canton in enumerate(found):
        if canton is None:
            x, y = middle(shapes[number])
            place = round(x, -3), round(y, -3)
            if place not in known:
                known[place] = min((math.hypot(stop[2] - x, stop[3] - y), stop[4]) for stop in stops)[1]
            found[number] = known[place]
    return found


def build_network(links, planned, ways, ends, shapes, say):
    sections, groups, routes = routing.join_pieces(ways, ends)
    lengths = {piece: routing.length_of(*zip(*shape)) for piece, shape in shapes.items()}
    outlines = [routing.outline(section, shapes.get) for section in sections]
    cantons = section_cantons(outlines, links["stops"], links["cantons"])
    say(f"{len(sections)} sections")
    packed = packed_vectors(links, planned)
    numbers = []
    cache = {}
    apart = {link for link, option in planned.items() if network_links.APART in option["operators"]}
    for group, canton in zip(groups, cantons):
        if not apart.isdisjoint(group):
            numbers.append(None)
            continue
        if (group, canton) not in cache:
            counts = {side: counts_per_date(sum(packed[side].get(link, 0) for link in group), links["sides"][side]["days"]) for side in SIDES}
            cache[group, canton] = {
                day_type: tuple(normal_day(counts[side], links["sides"][side]["day_types"][canton][day_type]) for side in SIDES) for day_type in pages.DAY_TYPES
            }
        numbers.append(cache[group, canton])
    check_sums(ways, sections, groups, routes, lengths, packed)
    say("normal days of the sections")
    print(f"{sum(found is None for found in numbers)} sections of cable cars without numbers, because they are not compared")
    report(planned, groups, link_facts(links)[0])
    return {"sections": sections, "groups": groups, "routes": routes, "outlines": outlines, "cantons": cantons, "numbers": numbers, "packed": packed}


def check_sums(ways, sections, groups, routes, lengths, packed):
    for side, vectors in packed.items():
        before = defaultdict(int)
        for link, pieces in ways.items():
            for piece, _ in pieces:
                before[piece] += vectors.get(link, 0)
        for section, group in zip(sections, groups):
            total = sum(vectors.get(link, 0) for link in group)
            for piece, _ in section:
                if before.pop(piece) != total:
                    raise SystemExit(f"{side}: the trips on {piece} are not the trips of its section")
        if before:
            raise SystemExit(f"{side}: {len(before)} pieces with trips are in no section")
    metres = [sum(lengths[piece] for piece, _ in section) for section in sections]
    for link, pieces in ways.items():
        joined = sum(metres[number if number >= 0 else -number - 1] for number in routes[link])
        if abs(joined - sum(lengths[piece] for piece, _ in pieces)) > 1:
            raise SystemExit(f"the sections of {link} are not its way")


def check_stops(links):
    for side, data in links["sides"].items():
        sums = defaultdict(int)
        for (a, b, _, agency), vector in data["vectors"].items():
            if agency != network_links.APART:
                n = sum(array("H", vector))
                sums[a] += n
                sums[b] += n
        for stop, total in data["totals"].items():
            if sums[stop] != total["link"]:
                raise SystemExit(f"{side} {stop}: links {sums[stop]}, calls {total['link']}")
            if total["leaving"] - total["no_boarding"] + total["same_stop"] != total["departure"]:
                raise SystemExit(f"{side} {stop}: departures and links do not agree: {total}")


def check_published_stops(links, published):
    columns = json.loads((published / "stops.json").read_text(encoding="utf-8"))
    names = {index: name for name, index in json.loads((published / "search.json").read_text(encoding="utf-8"))}
    listed = [(names[index], x, y) for index, (x, y) in enumerate(zip(columns["x"], columns["y"]))]
    own = [(name, round(x), round(y)) for _, name, x, y, _ in links["stops"]]
    if listed != own:
        wrong = [index for index, (a, b) in enumerate(zip(listed, own)) if a != b]
        raise SystemExit(f"{len(listed)} stops are published, {len(own)} are computed, the first difference is at {wrong[:1]}")
    print(f"order of the stops: {len(own)}, the same as published")
    return columns


def compare_departures(links, columns):
    for side, data in links["sides"].items():
        sums = defaultdict(int)
        for (a, b, _, agency), vector in data["vectors"].items():
            if agency != network_links.APART:
                packed = int.from_bytes(vector, "little")
                sums[a] += packed
                sums[b] += packed
        found = {"equal": 0, "1 or 2 apart": 0, "more, calls without boarding": 0, "more, trips begin here and end elsewhere": 0, "more, other": []}
        for index, (stop, name, _, _, canton) in enumerate(links["stops"]):
            counts = counts_per_date(sums[stop], data["days"])
            total = data["totals"].get(stop, dict.fromkeys(network_links.TOTALS, 0))
            arriving = total["link"] - total["leaving"]
            for day_type in pages.DAY_TYPES:
                apart = abs(normal_day(counts, data["day_types"][canton][day_type])[0] - 2 * columns[side][day_type][index])
                if apart <= 2:
                    found["1 or 2 apart" if apart else "equal"] += 1
                elif total["no_boarding"] or total["same_stop"]:
                    found["more, calls without boarding"] += 1
                elif abs(arriving - total["leaving"]) > data["days"]:
                    found["more, trips begin here and end elsewhere"] += 1
                else:
                    found["more, other"].append((apart, name, day_type))
        others = sorted(found.pop("more, other"), reverse=True)
        print(f"{side}: trips on the links of a stop against twice its published departures, stops and day types: {found}, more apart for another reason {len(others)}: {others[:5]}")


def check_patterns(folder, published, places):
    known = defaultdict(set)
    for path in sorted((folder / "links").glob("*.json")):
        for a, b, kind, _, *names in json.loads(path.read_text(encoding="utf-8"))["links"]:
            names = iter(names)
            ends = [stop if stop is not None else next(names) for stop in (a, b)]
            known[frozenset(ends)].add(kind)
    for place in places:
        document = json.loads((published / f"places/{place}.json").read_text(encoding="utf-8"))
        ends = [row[0] if row[0] is not None else row[1] for row in document["stops"]]
        pairs = {(pattern["line"], frozenset((ends[a], ends[b]))) for pattern in document["patterns"] for a, b in zip(pattern["calls"], pattern["calls"][1:]) if ends[a] != ends[b]}
        missing = []
        for line, pair in pairs:
            mode = document["lines"][line]["mode"]
            kinds = {"rail", "bus"} if mode == "other" else {"boat"} if mode == "ship" else {mode}
            if not known[pair] & kinds:
                missing.append((document["lines"][line]["name"], *sorted(map(str, pair))))
        if missing:
            raise SystemExit(f"{place}: {len(missing)} of {len(pairs)} links of the patterns are missing: {sorted(missing)[:10]}")
        print(f"{place}: all {len(pairs)} links of the patterns exist")


def report(planned, groups, trips):
    counts = defaultdict(lambda: defaultdict(lambda: [0, 0, 0]))
    for (a, b, kind, network), option in planned.items():
        found = counts[kind][option["reason"] or "on the line"]
        n = sum(trips[a, b, kind, operator] for operator in option["operators"])
        for i, value in enumerate((1, n, n * option["straight_m"])):
            found[i] += value
    for kind, reasons in counts.items():
        totals = [sum(values) or 1 for values in zip(*reasons.values())]
        shown = ", ".join(f"{reason} {found[0]} ({found[0] / totals[0]:.1%} of the links, {found[1] / totals[1]:.1%} of the trips, {found[2] / totals[2]:.1%} of the kilometres)" for reason, found in sorted(reasons.items(), key=lambda item: -item[1][0]))
        print(f"{kind}: {sum(found[0] for found in reasons.values())} links, {sum(group[0][2] == kind for group in groups)} sections; {shown}")
    lines = defaultdict(int)
    for option in planned.values():
        if option["reason"] is None and option["way"]["lines"]:
            lines[option["way"]["lines"]] += 1
    print(f"rail links over {LONG_RAIL_M // 1000} km: {dict(lines)}")


def joined_lines(pieces, ends, shapes, blocked):
    at_node = defaultdict(list)
    for piece in pieces:
        for node in ends[piece]:
            at_node[node].append(piece)
    done, lines = set(), []
    for piece in sorted(pieces):
        if piece in done:
            continue
        done.add(piece)
        run = [(piece, True)]
        for forward in (True, False):
            while True:
                last, along = run[-1] if forward else run[0]
                node = ends[last][1 if along == forward else 0]
                following = [other for other in at_node[node] if other not in done]
                if node in blocked or len(at_node[node]) != 2 or not following:
                    break
                other = following[0]
                done.add(other)
                step = (other, (ends[other][0] == node) == forward)
                run = [*run, step] if forward else [step, *run]
        lines.append(routing.outline(run, shapes.get))
    return lines


def unused_tracks(found, ways):
    used = {(network, number) for pieces in ways.values() for (_, network, number), _ in pieces if network in TRACKS}
    lines = []
    for network in ("normal", "narrow"):
        pieces = found[network]["pieces"]
        free = {number for number in pieces if (network, number) not in used and pieces[number][3] in found[network]["own"]}
        blocked = {node for number, piece in pieces.items() if (network, number) in used for node in piece[:2]}
        lines += joined_lines(free, {number: pieces[number][:2] for number in free}, {number: pieces[number][2] for number in free}, blocked)
    return lines


def road_background(layers, outlines):
    classes = {"main": MAIN_ROADS, "small": SMALL_ROADS}
    lines, points = [], []
    for name, kinds in classes.items():
        chosen = [(list(zip(xs, ys))) for kind, _, xs, ys in layers["road"] if kind in kinds]
        ends = {number: (shape[0], shape[-1]) for number, shape in enumerate(chosen)}
        for line in joined_lines(set(ends), ends, dict(enumerate(chosen)), set()):
            lines.append((name, line))
            points.append(middle(line))
    roads = {code: {name: [] for name in classes} for code, _ in outlines}
    for (name, line), canton in zip(lines, cantons_at(points, outlines)):
        if canton:
            roads[canton][name].append(encode(routing.simplify(line, TOLERANCE["road"])))
    return roads


def section_document(network, numbers, first, fixed):
    chosen = [network["numbers"][number] for number in numbers]
    kinds = [network["groups"][number][0][2] for number in numbers]
    return {
        "schema_version": 1,
        "first": first,
        "sections": {
            "path": [encode(routing.simplify(network["outlines"][number], TOLERANCE["rail" if kind == "rail" else "local"], fixed)) for number, kind in zip(numbers, kinds)],
            "kind": kinds,
            "straight": [int(network["groups"][number][0][3] == "straight") for number in numbers],
            **{side: {day_type: [values and values[day_type][place][0] for values in chosen] for day_type in pages.DAY_TYPES} for place, side in enumerate(SIDES)},
            "uneven": {day_type: [judge(*values[day_type]) if values else 0 for values in chosen] for day_type in pages.DAY_TYPES},
        },
    }


def link_rows(network, links, position, wanted):
    index = {stop[0]: number for number, stop in enumerate(links["stops"])}
    names = {**links["names"]["old"], **links["names"]["new"]}
    rows = defaultdict(list)
    canton_of = {stop[0]: stop[4] for stop in links["stops"]}
    for (a, b, kind, _), route in sorted(network["routes"].items()):
        ids = [position[step] if step >= 0 else -position[-step - 1] - 1 for step in route]
        if a not in index and b in index or a in index and b in index and index[a] > index[b]:
            a, b, ids = b, a, [-number - 1 for number in reversed(ids)]
        row = [index.get(a), index.get(b), kind, ids]
        row += [names[stop] for stop in (a, b) if stop not in index]
        for name in {"rail"} if kind == "rail" else {canton_of[stop] for stop in (a, b) if stop in index} or {network["cantons"][abs_id(route[0])]}:
            rows[name].append(row)
    return rows


def abs_id(step):
    return step if step >= 0 else -step - 1


def write_network(folder, network, links, found, ways, layers):
    codes = sorted(code for code, _ in links["cantons"])
    members = defaultdict(list)
    for number, (group, canton) in enumerate(zip(network["groups"], network["cantons"])):
        members["rail" if group[0][2] == "rail" else canton].append(number)
    position = {}
    tracks = unused_tracks(found, ways)
    fixed = {point for track in tracks for point in (track[0], track[-1])}
    for name in ("rail", *codes):
        first = len(position)
        position |= {number: first + place for place, number in enumerate(members[name])}
        pages.write(folder / ("rail.json" if name == "rail" else f"local/{name}.json"), section_document(network, members[name], first, fixed))
    inside = cantons_at([middle(track) for track in tracks], links["cantons"])
    pages.write(folder / "tracks.json", {"path": [encode(routing.simplify(track, TOLERANCE["rail"])) for track, canton in zip(tracks, inside) if canton]})
    for code, roads in road_background(layers, links["cantons"]).items():
        pages.write(folder / f"roads/{code}.json", roads)
    rows = link_rows(network, links, position, codes)
    for name in ("rail", *codes):
        pages.write(folder / f"links/{name}.json", {"links": rows[name]})


def run(arguments):
    started = time.perf_counter()

    def say(text):
        print(f"{text} after {time.perf_counter() - started:.0f} s", flush=True)

    layers, links = prepare(arguments, say)
    steps = arguments.target / "steps"
    code = [Path(routing.__file__).read_text(encoding="utf-8"), inspect.getsource(route), inspect.getsource(stop_points), TWO_LINES, LONG_RAIL_M, FAST_BUS_KMH]
    parts = [(steps / f"{name}.pickle") for name in ("layers", "links")]
    ways = step(steps, "ways", fingerprint(*parts, NETWORKS, RULES, CHOICES, *code), lambda: route(layers, links, say), say)
    check_stops(links)
    compare_departures(links, check_published_stops(links, arguments.map))
    say("stops checked")
    points = stop_points(links)
    planned = plan(links, ways, points, LIMITS)
    laid, ends, shapes = lay_out(planned, ways, points, usual_points(planned, ways, points, LIMITS))
    say(f"{len(planned)} links laid out")
    network = build_network(links, planned, laid, ends, shapes, say)
    staging = arguments.target / "staging" / "network"
    shutil.rmtree(staging.parent, ignore_errors=True)
    write_network(staging, network, links, ways, laid, layers)
    check_patterns(staging, arguments.map, arguments.places)
    (arguments.target / "data").mkdir(exist_ok=True)
    map_data.replace_folder(arguments.target / "data" / "network", staging)
    staging.parent.rmdir()
    say("finished")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser()
    parser.add_argument("store", type=Path)
    parser.add_argument("work", type=Path, help="tables of load_gtfs.py")
    parser.add_argument("map", type=Path, help="map/data of map_data.py, the order of its stops must be the same")
    parser.add_argument("target", type=Path)
    parser.add_argument("--places", type=int, nargs="*", default=[], help="municipalities whose patterns must be covered by links")
    parser.add_argument("--memory", default="2GB")
    run(parser.parse_args())
