import contextlib
import csv
import datetime
import hashlib
import io
import json
import runpy
import sqlite3
import struct
import subprocess
import sys
import zipfile
from pathlib import Path

import pytest

AUDIT = Path(__file__).parents[2] / "audit"
WEST, EAST, VALLEY, LAKE = 4001, 4002, 7001, 9329
CORNER = 2700000, 1250000
SIDE = 1000


def wgs84(east, north):
    y, x = (east - 2600000) / 1000000, (north - 1200000) / 1000000
    lon = 2.6779094 + 4.728982 * y + 0.791484 * y * x + 0.1306 * y * x * x - 0.0436 * y**3
    lat = 16.9023892 + 3.238272 * x - 0.270978 * y * y - 0.002528 * x * x - 0.0447 * y * y * x - 0.0140 * x**3
    return lat * 100 / 36, lon * 100 / 36


def square(column, row=0, size=SIDE, inset=0):
    east, north = CORNER[0] + column * SIDE + inset, CORNER[1] + row * SIDE + inset
    return [(east, north), (east + size, north), (east + size, north + size), (east, north + size), (east, north)]


def multipolygon(*polygons):
    blob = struct.pack("<2sBBi4d", b"GP", 0, 3, 2056, 0, 0, 0, 0) + struct.pack("<BII", 1, 1006, len(polygons))
    for rings in polygons:
        blob += struct.pack("<BII", 1, 1003, len(rings))
        for ring in rings:
            blob += struct.pack("<I", len(ring)) + b"".join(struct.pack("<3d", x, y, 400.0) for x, y in ring)
    return blob


REGIONS = [
    (WEST, "West", "Gemeindegebiet", "CH", multipolygon([square(0), square(0, size=200, inset=400)])),
    (EAST, "East", "Gemeindegebiet", "CH", multipolygon([square(1)])),
    (VALLEY, "Valley", "Gemeindegebiet", "LI", multipolygon([square(2)])),
    (LAKE, "Lake", "Kantonsgebiet", "CH", multipolygon([square(0, 1)])),
]


class Audit:
    def __init__(self, root):
        self.store, self.work, self.out = root / "store", root / "work", root / "out"
        for folder in (self.store, self.work, self.out):
            folder.mkdir()
        self.scratch = root / "scratch"
        self.scratch.mkdir()

    def keep(self, name, content):
        file_hash = hashlib.sha256(content).hexdigest()
        (self.store / file_hash[:2]).mkdir(exist_ok=True)
        (self.store / file_hash[:2] / file_hash).write_bytes(content)
        with (self.store / "manifest.jsonl").open("a", encoding="utf-8") as file:
            file.write(json.dumps({"name": name, "file_hash": file_hash}) + "\n")

    def feed(self, feed_id, trips, stops, frequencies=()):
        tables = {name: io.StringIO() for name in ("agency", "routes", "stops", "trips", "calendar", "calendar_dates", "stop_times", "feed_info", "frequencies")}
        write = {name: csv.writer(file, quoting=csv.QUOTE_ALL).writerow for name, file in tables.items()}
        write["agency"](["agency_id", "agency_name"])
        write["routes"](["route_id", "agency_id", "route_short_name", "route_desc", "route_type"])
        write["stops"](["stop_id", "stop_name", "stop_lat", "stop_lon", "parent_station", "platform_code", "original_stop_id"])
        write["trips"](["route_id", "service_id", "trip_id", "trip_headsign", "trip_short_name", "direction_id", "original_trip_id"])
        write["calendar"](["service_id", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "start_date", "end_date"])
        write["calendar_dates"](["service_id", "date", "exception_type"])
        write["stop_times"](["trip_id", "arrival_time", "departure_time", "stop_id", "stop_sequence", "pickup_type", "drop_off_type"])
        write["feed_info"](["feed_version"])
        write["feed_info"]([feed_id])
        write["frequencies"](["trip_id", "start_time", "end_time", "headway_secs", "exact_times"])
        for row in frequencies:
            write["frequencies"](row)
        year = feed_id[-2:]
        for agency in sorted({trip.get("agency", "Bus AG") for trip in trips}):
            write["agency"]([agency, agency])
        for key, agency, number, kind in sorted({(trip["line"], trip.get("agency", "Bus AG"), trip.get("number", "1"), trip.get("type", 700)) for trip in trips}):
            write["routes"]([f"{key}-j{year}-1", agency, number, "B", kind])
        for number, (name, east, north) in stops.items():
            lat, lon = wgs84(east, north)
            write["stops"]([f"{number}", name, f"{lat:.8f}", f"{lon:.8f}", "", "", f"ch:1:sloid:{number - 8500000}"])
        for index, trip in enumerate(trips):
            write["trips"]([f"{trip['line']}-j{year}-1", f"s{index}", f"t{index}", "", trip.get("trip_number", ""), "0", trip.get("sjyid", "")])
            write["calendar"]([f"s{index}", *"0000000", trip["dates"][0].replace("-", ""), trip["dates"][-1].replace("-", "")])
            for date in trip["dates"]:
                write["calendar_dates"]([f"s{index}", date.replace("-", ""), "1"])
            for sequence, (stop, clock) in enumerate(trip["calls"]):
                write["stop_times"]([f"t{index}", f"{clock}:00", f"{clock}:00", f"{stop}", sequence, "0", "0"])
        content = io.BytesIO()
        with zipfile.ZipFile(content, "w") as archive:
            for name, text in tables.items():
                archive.writestr(f"{name}.txt", text.getvalue())
        self.keep(f"{feed_id}.zip", content.getvalue())

    def register(self, rows):
        columns = ["number", "sloid", "designationOfficial", "isoCountryCode", "fsoNumber", "municipalityName", "stopPoint", "lv95East", "lv95North", "wgs84East", "wgs84North", "validFrom", "validTo", "status"]
        text = io.StringIO()
        write = csv.writer(text, delimiter=";").writerow
        write(columns)
        for number, name, country, bfs, east, north, *validity in rows:
            lat, lon = wgs84(east, north)
            write([number, f"ch:1:sloid:{number - 8500000}", name, country, bfs, "" if bfs == "" else f"M{bfs}", "true", east, north, lon, lat, *(validity or ("2020-01-01", "9999-12-31")), "VALIDATED"])
        self.keep("full-swiss-service-point.csv", text.getvalue().encode("utf-8"))

    def boundaries(self, name, regions=REGIONS):
        path = self.scratch / f"{name}.gpkg"
        con = sqlite3.connect(path)
        con.execute("CREATE TABLE tlm_hoheitsgebiet (bfs_nummer INTEGER, name TEXT, objektart TEXT, icc TEXT, geom BLOB)")
        con.executemany("INSERT INTO tlm_hoheitsgebiet VALUES (?, ?, ?, ?, ?)", regions)
        con.commit()
        con.close()
        content = io.BytesIO()
        with zipfile.ZipFile(content, "w") as archive:
            archive.write(path, "boundaries.gpkg")
        self.keep(f"{name}.zip", content.getvalue())

    def run(self, script, *arguments):
        written = io.TextIOWrapper(io.BytesIO(), encoding="utf-8")
        before = sys.argv
        sys.argv = [str(AUDIT / script), *map(str, arguments)]
        try:
            with contextlib.redirect_stdout(written):
                runpy.run_path(sys.argv[0], run_name="__main__")
        finally:
            sys.argv = before
        written.flush()
        return written.buffer.getvalue().decode("utf-8")

    def run_alone(self, script, *arguments):
        return subprocess.run([sys.executable, "-I", str(AUDIT / script), *map(str, arguments)], capture_output=True, text=True, encoding="utf-8")

    def place(self, feeds, editions=("now",)):
        arguments = [self.store, self.work, self.out, "2027-06-01", *(f"{edition}={edition}.zip" for edition in editions), "--feeds", *feeds]
        if len(editions) == 1:
            return self.run("municipality_by_location.py", *arguments)
        done = self.run_alone("municipality_by_location.py", *arguments)
        assert done.returncode == 0, done.stderr
        return done.stdout

    def prepare(self, *feeds, editions=("now",)):
        files = [f"{feed}={feed}.zip" for feed in feeds]
        self.run("load_gtfs.py", self.store, self.work, *files)
        self.run("trip_tables.py", self.store, self.work, self.out, *files)
        return self.place(feeds, editions)


def table(text, title):
    lines = text.splitlines()
    start = next(i for i, line in enumerate(lines) if line.startswith(title))
    columns = eval(lines[start + 1])
    rows = []
    for line in lines[start + 2 :]:
        if not line.startswith("  "):
            break
        rows.append(dict(zip(columns, eval(line, {"datetime": datetime}))))
    return rows


@pytest.fixture
def audit(tmp_path):
    made = Audit(tmp_path)
    made.boundaries("now")
    return made
