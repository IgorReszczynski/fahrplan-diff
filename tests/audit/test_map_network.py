import argparse
import importlib.util
import io
import json
import pickle
import sqlite3
import struct
import zipfile
from array import array
from pathlib import Path

import pytest
from preview_feeds import A1, A2, A3, B1, C1, change_time_file, trip, write_feed, write_store
from test_map_data import ABROAD, PLACES, POSITIONS, QUIET, boundaries, map_data, published

SCRIPT = Path(__file__).parents[2] / "audit" / "map_network.py"
spec = importlib.util.spec_from_file_location("map_network", SCRIPT)
network = importlib.util.module_from_spec(spec)
spec.loader.exec_module(network)
routing = network.routing

RAIL, BUS, TRAM = 100, 700, 900


def line(*points):
    return struct.pack("<2sBBi4d", b"GP", 0, 3, 2056, 0, 0, 0, 0) + struct.pack("<BII", 1, 1002, len(points)) + b"".join(struct.pack("<3d", x, y, 400.0) for x, y in points)


def layers(path, railway=(), road=(), ship=()):
    con = sqlite3.connect(path)
    for name, rows in (("railway", railway), ("road", road), ("ship", ship)):
        con.execute(f"CREATE TABLE tlmregio_transportation_{name} (id INTEGER PRIMARY KEY, objval TEXT, construct TEXT, geom BLOB)")
        con.executemany(f"INSERT INTO tlmregio_transportation_{name} (objval, geom) VALUES (?, ?)", [(kind, line(*points)) for kind, *points in rows])
    con.commit()
    con.close()
    content = io.BytesIO()
    with zipfile.ZipFile(content, "w") as archive:
        archive.write(path, "swissTLMRegio_Product_LV95.gpkg")
    path.unlink()
    return content.getvalue()


def at(stop, east=0, north=0):
    return POSITIONS[stop][0] + east, POSITIONS[stop][1] + north


def ride(line_name, kind, calls, starts=(8,), service="workday"):
    return [{**trip(line_name, service, start, calls), "type": kind} for start in starts]


class Result:
    def __init__(self, folder, positions, output):
        self.folder, self.output = folder, output
        self.index = {stop: number for number, stop in enumerate(positions)}
        self.sections = {}
        for path in [folder / "rail.json", *(folder / "local").glob("*.json")]:
            document = json.loads(path.read_text(encoding="utf-8"))
            found = document["sections"]
            for place, path_points in enumerate(found["path"]):
                self.sections[document["first"] + place] = {
                    "points": self.decode(path_points),
                    "kind": found["kind"][place],
                    "straight": found["straight"][place],
                    "weekday": (found["old"]["weekday"][place], found["new"]["weekday"][place]),
                    "uneven": found["uneven"]["weekday"][place],
                }
        self.links = [row for path in (folder / "links").glob("*.json") for row in json.loads(path.read_text(encoding="utf-8"))["links"]]
        self.tracks = [self.decode(path) for path in json.loads((folder / "tracks.json").read_text(encoding="utf-8"))["path"]]

    @staticmethod
    def decode(path):
        points = [tuple(path[:2])]
        for dx, dy in zip(path[2::2], path[3::2]):
            points.append((points[-1][0] + dx, points[-1][1] + dy))
        return points

    def link(self, a, b, kind):
        rows = [row for row in self.links if row[:3] == [*sorted((self.index[a], self.index[b])), kind]]
        assert len(rows) == 1
        return [self.sections[number if number >= 0 else -number - 1] for number in rows[0][3]]

    def points(self, a, b, kind):
        row = next(row for row in self.links if row[:3] == [*sorted((self.index[a], self.index[b])), kind])
        points = []
        for number in row[3]:
            part = self.sections[number]["points"] if number >= 0 else self.sections[-number - 1]["points"][::-1]
            assert not points or points[-1] == part[0]
            points += part[1:] if points else part
        return points


@pytest.fixture
def make(tmp_path, capsys):
    def run(old, new, places=(), positions=None, **shapes):
        where = POSITIONS | (positions or {})
        for feed, trips in (("final2026", old), ("final2027", new)):
            write_feed(tmp_path / "work", feed, QUIET + trips, places=where, positions=where)
        files = {map_data.BOUNDARY_FILE: boundaries(tmp_path / "boundaries.gpkg"), network.LAYER_FILE: layers(tmp_path / "layers.gpkg", **shapes)}
        files |= {name: change_time_file() for name in map_data.CHANGE_TIME_FILES}
        write_store(tmp_path / "raw", {}, PLACES, files)
        published(tmp_path / "pages")
        shared = {"store": tmp_path / "raw", "work": tmp_path / "work", "memory": "700MB"}
        map_data.run(argparse.Namespace(**shared, pages=tmp_path / "pages", target=tmp_path / "map", borders=False))
        network.run(argparse.Namespace(**shared, map=tmp_path / "map", target=tmp_path / "network", places=list(places)))
        order = {row["i"]: row["stop_number"] for row in json.loads((tmp_path / "map" / "stops" / "ZH.json").read_text(encoding="utf-8"))["stops"]}
        return Result(tmp_path / "network" / "data" / "network", [order[number] for number in sorted(order)], capsys.readouterr().out)

    return run


TRACK = ("NS_Bahn", at(A1, -2000), at(A1, 25000))
ROAD = ("HauptStrAB6", at(A1, -2000), at(A1, 25000))


def east(section):
    return [x - at(A1)[0] for x, _ in section["points"]]


def test_trips_of_two_lines_on_one_track_are_one_line(make):
    trips = ride("1", RAIL, [A1, A3, B1], (8, 9)) + ride("2", RAIL, [A1, B1], (10,))
    result = make(trips, trips + ride("2", RAIL, [A1, B1], (11,)), places=(1,), railway=[TRACK])
    rail = [section for section in result.sections.values() if section["kind"] == "rail"]
    assert sorted((east(section), section["weekday"]) for section in rail) == [([0, 3000], (3, 4)), ([3000, 10000], (3, 4))]
    assert len(result.link(A1, B1, "rail")) == 2 and len(result.link(A1, A3, "rail")) == 1
    assert not any(section["straight"] for section in rail) and "1: all " in result.output


def test_a_trip_under_two_routes_runs_once_on_its_track_and_a_bus_on_demand_not_at_all(make):
    once = ride("1", RAIL, [A1, B1])
    twice = once + [{**one, "name": "1"} for one in ride("1x", RAIL, [A1, B1])]
    result = make(once, twice + ride("70", 715, [A1, B1]), railway=[TRACK], road=[ROAD])
    assert [section["weekday"] for section in result.link(A1, B1, "rail")] == [(1, 1)]
    assert {row[2] for row in result.links if result.index[A1] in row[:2]} == {"rail"}


def test_a_cable_car_has_numbers_only_if_both_files_describe_it_alike(make):
    same = ride("7", 1300, [A1, B1], (8, 9)) + ride("7", 1300, [B1, A1], (8, 9))
    result = make(same, same + ride("8", 1300, [A3, C1], (8,)) + ride("8", 1300, [C1, A3], (8,)))
    assert [section["weekday"] for section in result.link(A1, B1, "cable")] == [(4, 4)]
    assert [(section["weekday"], section["uneven"]) for section in result.link(A3, C1, "cable")] == [((None, None), 0)]


def test_a_section_has_the_normal_day_of_all_its_trips(make):
    halves = ride("1", RAIL, [A1, A3, B1], service="spring") + ride("1", RAIL, [A1, B1], service="autumn")
    result = make(halves, halves, railway=[TRACK])
    assert [section["weekday"] for section in result.link(A1, B1, "rail")] == [(1, 1), (1, 1)]


def test_a_season_makes_a_section_uneven(make):
    result = make(ride("1", RAIL, [A1, B1], (8, 9, 10), "half"), ride("1", RAIL, [A1, B1], (8, 9, 10), "most"), railway=[TRACK])
    assert [(section["weekday"], section["uneven"]) for section in result.link(A1, B1, "rail")] == [((0, 3), 1)]


def test_trains_use_the_nearer_of_two_parallel_tracks_and_the_other_one_stays_without_trips(make):
    near, far = (("NS_Bahn", at(A1, -2000, north), at(A1, 25000, north)) for north in (30, 250))
    result = make(ride("1", RAIL, [A1, B1]), ride("1", RAIL, [A1, B1]), railway=[far, near])
    assert result.points(A1, B1, "rail") == [at(A1, 0, 30), at(B1, 0, 30)]
    assert sorted(result.tracks) == [[at(A1, -2000, 30), at(A1, 0, 30)], [at(A1, -2000, 250), at(A1, 25000, 250)], [at(B1, 0, 30), at(A1, 25000, 30)]]


def test_a_nearer_track_of_another_gauge_that_leads_elsewhere_is_not_used(make):
    narrow = ("SS_Bahn", at(A1, 0, 10), at(A1, 0, 9000))
    result = make(ride("1", RAIL, [A1, B1]), ride("1", RAIL, [A1, B1]), railway=[narrow, ("NS_Bahn", at(A1, -2000, 60), at(A1, 25000, 60))])
    assert result.points(A1, B1, "rail") == [at(A1, 0, 60), at(B1, 0, 60)]


def test_a_stop_between_two_ends_of_a_road_cuts_it(make):
    result = make(ride("5", BUS, [A1, A3]) + ride("5", BUS, [A2, A3]), ride("5", BUS, [A1, A3]), road=[ROAD])
    assert [(east(section), section["weekday"]) for section in result.link(A1, A3, "bus")] == [([0, 80], (1, 1)), ([80, 3000], (2, 1))]


def test_a_section_that_runs_backwards_has_a_negative_number(make):
    fork = at(A1, 10000, 1000)
    trips = ride("1", RAIL, [A1, B1]) + ride("2", RAIL, [B1, C1])
    result = make(trips, trips, railway=[("NS_Bahn", at(stop), fork) for stop in (A1, B1, C1)])
    assert result.points(A1, B1, "rail") == [at(A1), fork, at(B1)] and result.points(B1, C1, "rail") == [at(B1), fork, at(C1)]
    assert sorted(number < 0 for row in result.links if row[2] == "rail" for number in row[3]) == [False, False, False, True]


def test_a_stop_abroad_has_its_name_and_no_index(make):
    trips = ride("1", RAIL, [B1, C1, ABROAD])
    result = make(trips, trips, positions={ABROAD: at(C1, 9000)}, railway=[("NS_Bahn", at(B1), at(C1, 20000))])
    row = next(row for row in result.links if None in row[:2])
    assert (row[0], row[1], row[2], row[4:]) == (result.index[C1], None, "rail", [f"Halt {ABROAD}"])
    number = row[3][0]
    section = result.sections[number if number >= 0 else -number - 1]
    assert (len(row[3]), section["straight"], sorted(section["points"])) == (1, 0, [at(C1), at(C1, 9000)])


def test_without_a_line_the_connection_is_straight_and_marked(make):
    result = make(ride("5", BUS, [A1, A3]), ride("5", BUS, [A1, A3]), railway=[TRACK])
    assert [(section["straight"], section["points"]) for section in result.link(A1, A3, "bus")] == [(1, [at(A1), at(A3)])]


def test_a_line_that_takes_another_road_in_the_new_year_loses_trips_on_one_and_gains_on_the_other(make):
    places = {A2: at(A1, 3000, 2000), A3: at(A1, 3000, -2000), B1: at(A1, 6000)}
    roads = [("HauptStrAB6", a, b) for middle in (places[A2], places[A3]) for a, b in ((at(A1), middle), (middle, places[B1]))]
    result = make(ride("5", BUS, [A1, A2, B1], (8, 9)), ride("5", BUS, [A1, A3, B1], (8, 9)), positions=places, road=roads)
    assert [section["weekday"] for middle in (A2, A3) for end in (A1, B1) for section in result.link(middle, end, "bus")] == [(2, 0), (2, 0), (0, 2), (0, 2)]


def test_a_tram_that_leaves_the_road_for_its_own_track_is_not_interrupted(make):
    places = {A2: at(A1, 1500), A3: at(A1, 3000)}
    trips = ride("2", TRAM, [A1, A2, A3])
    result = make(trips, trips, positions=places, road=[("HauptStrAB6", at(A1), places[A2])], railway=[("SS_Bahn", at(A1, 1500, 80), at(A1, 3000, 80))])
    assert result.points(A1, A2, "tram")[-1] == result.points(A2, A3, "tram")[0]
    assert not any(section["straight"] for stop in (A1, A3) for section in result.link(stop, A2, "tram"))


def test_another_order_of_the_published_stops_stops_the_run(make, tmp_path):
    trips = ride("5", BUS, [A1, A3])
    make(trips, trips, road=[ROAD])
    path = tmp_path / "map" / "stops.json"
    columns = json.loads(path.read_text(encoding="utf-8"))
    columns["x"][0], columns["x"][1] = columns["x"][1], columns["x"][0]
    path.write_text(json.dumps(columns), encoding="utf-8")
    with pytest.raises(SystemExit, match="first difference is at"):
        network.run(argparse.Namespace(store=tmp_path / "raw", work=tmp_path / "work", map=tmp_path / "map", target=tmp_path / "network", memory="700MB", places=[]))


def test_a_saved_step_comes_back_as_it_was_and_is_computed_once(tmp_path):
    value = {("a", 1): [(None, array("i", [1, -2])), {3, 4}, b"5", 0.5], "day": {"first": "2026-12-13"}}
    for compute in (lambda: value, lambda: pytest.fail("computed again")):
        assert network.step(tmp_path, "ways", "key", compute, print) == value
    assert network.step(tmp_path, "ways", "other key", lambda: 7, print) == 7


@pytest.mark.parametrize("position", ["key", "result"])
def test_a_saved_step_cannot_run_code(tmp_path, position):
    class Attack:
        def __reduce__(self):
            return Path.touch, (tmp_path / "ran",)

    with (tmp_path / "ways.pickle").open("wb") as file:
        for part in ("key", "result"):
            pickle.dump(Attack() if part == position else "key", file)
    with pytest.raises(pickle.UnpicklingError, match="only plain values"):
        network.step(tmp_path, "ways", "key", lambda: 1, print)
    assert not (tmp_path / "ran").exists()
