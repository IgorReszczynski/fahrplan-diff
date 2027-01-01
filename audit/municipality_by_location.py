import argparse
import csv
import json
import math
import sqlite3
import struct
import sys
import zipfile
from array import array
from bisect import bisect_left
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import duckdb

sys.path.insert(0, str(Path(__file__).parent))
from raw_store import MB, checked_members

CELL = 500


def stored_file(store, name):
    for line in (store / "manifest.jsonl").read_text(encoding="utf-8").splitlines():
        entry = json.loads(line)
        if entry["name"] == name:
            return store / entry["file_hash"][:2] / entry["file_hash"]
    raise SystemExit(f"{name} is not in {store}")


def lv95(lat, lon):
    p = (lat * 3600 - 169028.66) / 10000
    q = (lon * 3600 - 26782.5) / 10000
    east = 2600072.37 + 211455.93 * q - 10938.51 * q * p - 0.36 * q * p * p - 44.54 * q**3
    north = 1200147.07 + 308807.95 * p + 3745.25 * q * q + 76.63 * p * p - 194.56 * q * q * p + 119.79 * p**3
    return east, north


def polygons(blob):
    if blob[:2] != b"GP" or not blob[3] & 1:
        raise SystemExit("geometry is not a little-endian GeoPackage blob")
    at = 8 + {0: 0, 1: 32, 2: 48, 3: 48, 4: 64}[blob[3] >> 1 & 7]
    kind, number = struct.unpack_from("<II", blob, at + 1)
    if kind % 1000 not in (3, 6):
        raise SystemExit(f"geometry type {kind} is not a polygon")
    size = 2 + (kind // 1000 in (1, 3)) + (kind // 1000 in (2, 3))
    at, number = (at, 1) if kind % 1000 == 3 else (at + 9, number)
    for _ in range(number):
        count = struct.unpack_from("<I", blob, at + 5)[0]
        at += 9
        outline = []
        for _ in range(count):
            points = struct.unpack_from("<I", blob, at)[0]
            values = array("d")
            values.frombytes(blob[at + 4 : at + 4 + points * size * 8])
            at += 4 + points * size * 8
            outline.append((values[0::size], values[1::size]))
        yield outline


def rings(blob):
    for outline in polygons(blob):
        yield from outline


def region_kind(object_type, country, number):
    if object_type == "Gemeindegebiet":
        return {"CH": "municipality", "LI": "liechtenstein"}.get(country, "enclave")
    if object_type == "Kantonsgebiet" and number >= 9000:
        return "lake"
    return "shared area"


def regions(path):
    con = sqlite3.connect(f"file:{path.as_posix()}?mode=ro", uri=True)
    rows = con.execute("SELECT bfs_nummer, name, objektart, icc, geom FROM tlm_hoheitsgebiet ORDER BY bfs_nummer").fetchall()
    con.close()
    return [(number, name, region_kind(object_type, country, number), list(rings(blob))) for number, name, object_type, country, blob in rows]


def segment_distance(x, y, x1, y1, x2, y2):
    dx, dy = x2 - x1, y2 - y1
    length = dx * dx + dy * dy
    part = 0 if length == 0 else max(0, min(1, ((x - x1) * dx + (y - y1) * dy) / length))
    return math.hypot(x - x1 - part * dx, y - y1 - part * dy)


def place(points, areas):
    order = sorted(range(len(points)), key=lambda i: points[i][1])
    norths = [points[i][1] for i in order]
    cells = defaultdict(list)
    for i, (x, y) in enumerate(points):
        for a in (-1, 0, 1):
            for b in (-1, 0, 1):
                cells[int(x // CELL) + a, int(y // CELL) + b].append(i)
    inside = [None] * len(points)
    nearest = [{} for _ in points]
    for index, (_, _, _, outline) in enumerate(areas):
        odd = set()
        for xs, ys in outline:
            x1, y1 = xs[0], ys[0]
            for x2, y2 in zip(xs[1:], ys[1:]):
                low, high = (y1, y2) if y1 < y2 else (y2, y1)
                at = bisect_left(norths, low)
                while at < len(norths) and norths[at] < high:
                    i = order[at]
                    if points[i][0] < x1 + (norths[at] - y1) * (x2 - x1) / (y2 - y1):
                        odd ^= {i}
                    at += 1
                for a in range(int(min(x1, x2) // CELL), int(max(x1, x2) // CELL) + 1):
                    for b in range(int(low // CELL), int(high // CELL) + 1):
                        for i in cells.get((a, b), ()):
                            distance = segment_distance(*points[i], x1, y1, x2, y2)
                            if distance < nearest[i].get(index, CELL):
                                nearest[i][index] = distance
                x1, y1 = x2, y2
        for i in odd:
            if inside[i] is not None:
                raise SystemExit(f"point {points[i]} lies in two regions")
            inside[i] = index
    return inside, nearest


def place_edition(store, folder, name, file, points):
    with zipfile.ZipFile(stored_file(store, file)) as archive:
        [member] = checked_members(archive, [next(name for name in archive.namelist() if name.endswith(".gpkg"))], 300 * MB)
        path = folder / f"{name}.gpkg"
        path.write_bytes(archive.read(member))
    areas = regions(path)
    inside, nearest = place(points, areas)
    return [area[:3] for area in areas], inside, nearest


def show(con, title, query):
    result = con.execute(query)
    print(f"\n{title}\n  {[column[0] for column in result.description]}")
    for row in result.fetchall():
        print(f"  {row}")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser()
    parser.add_argument("store", type=Path)
    parser.add_argument("work", type=Path, help="tables of load_gtfs.py")
    parser.add_argument("out", type=Path)
    parser.add_argument("register_date", help="date on which the stop register is read")
    parser.add_argument("editions", nargs="+", help="edition=file name")
    parser.add_argument("--feeds", nargs="+", required=True, help="feed_id, tables of load_gtfs.py")
    arguments = parser.parse_args()
    folder = arguments.out / "boundaries"
    folder.mkdir(parents=True, exist_ok=True)
    con = duckdb.connect(config={"memory_limit": "1GB", "threads": 3})
    con.execute(
        f"""
        CREATE TEMP TABLE register AS
        SELECT number::INT AS number, designationOfficial AS name, isoCountryCode AS country, fsoNumber::INT AS bfs, municipalityName AS municipality,
               stopPoint = 'true' AS is_stop, lv95East::DOUBLE AS east, lv95North::DOUBLE AS north, wgs84North::DOUBLE AS lat, wgs84East::DOUBLE AS lon, validFrom AS since
        FROM read_csv('{stored_file(arguments.store, "full-swiss-service-point.csv").as_posix()}', all_varchar = true, header = true, delim = ';', quote = '"')
        WHERE status = 'VALIDATED' AND validFrom <= '{arguments.register_date}' AND validTo >= '{arguments.register_date}'
        """
    )
    sources = [("register", number, east, north) for number, east, north in con.execute("SELECT number, east, north FROM register WHERE east IS NOT NULL ORDER BY number").fetchall()]
    print("largest error of the coordinate formula in metres, stops in Switzerland:", end=" ")
    errors = [math.dist(lv95(lat, lon), (east, north)) for lat, lon, east, north in con.execute("SELECT lat, lon, east, north FROM register WHERE bfs IS NOT NULL").fetchall()]
    print(round(max(errors), 2))
    for feed in arguments.feeds:
        base = (arguments.work / feed).as_posix()
        rows = con.execute(f"SELECT stop_number, arg_min((lat, lon), (NOT starts_with(stop_id, 'Parent'), stop_id)) FROM '{base}/stops.parquet' GROUP BY 1 ORDER BY 1").fetchall()
        sources += [(feed, number, *lv95(lat, lon)) for number, (lat, lon) in rows]
    points = sorted({(east, north) for _, _, east, north in sources})
    position = {point: i for i, point in enumerate(points)}
    con.execute("CREATE TEMP TABLE place (edition TEXT, source TEXT, number INT, bfs INT, municipality TEXT, kind TEXT, boundary_m DOUBLE, nearest TEXT)")
    con.execute("CREATE TEMP TABLE region (edition TEXT, bfs INT, municipality TEXT, kind TEXT)")
    names, files = zip(*(edition.split("=", 1) for edition in arguments.editions))
    count = len(names)
    work = ([arguments.store] * count, [folder] * count, names, files, [points] * count)
    if count == 1:
        placed = list(map(place_edition, *work))
    else:
        with ProcessPoolExecutor(2) as pool:
            placed = list(pool.map(place_edition, *work))
    for name, (areas, inside, nearest) in zip(names, placed):
        with (folder / "place.csv").open("w", encoding="utf-8", newline="") as file:
            writer = csv.writer(file)
            for source, number, east, north in sources:
                i = position[east, north]
                area = areas[inside[i]] if inside[i] is not None else (None, None, "abroad")
                others = sorted((distance, areas[index][0]) for index, distance in nearest[i].items() if index != inside[i])
                border = min(nearest[i].values(), default=None)
                writer.writerow([name, source, number, *area, border, " ".join(f"{bfs}:{distance:.1f}" for distance, bfs in others)])
        con.execute(f"INSERT INTO place FROM read_csv('{(folder / 'place.csv').as_posix()}', header = false, all_varchar = true, quote = '\"')")
        con.executemany("INSERT INTO region VALUES (?, ?, ?, ?)", [(name, *area) for area in areas])
    (folder / "place.csv").unlink()
    con.execute(f"COPY place TO '{(folder / 'place.parquet').as_posix()}' (FORMAT parquet)")
    con.execute(f"COPY region TO '{(folder / 'region.parquet').as_posix()}' (FORMAT parquet)")
    con.execute(f"COPY register TO '{(folder / 'register.parquet').as_posix()}' (FORMAT parquet)")
    show(con, "regions per edition", "SELECT edition, kind, count(*) AS n FROM region GROUP BY ALL ORDER BY ALL")
    show(con, "points per source and kind of region", "SELECT edition, source, kind, count(*) AS n FROM place GROUP BY ALL ORDER BY ALL")
