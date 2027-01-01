import argparse
import importlib.util
import json
import shutil
from pathlib import Path

import pytest
from preview_feeds import A1, A2, A3, B1, B2, C1, C2, change_time_file, trip, write_feed, write_store

SCRIPT = Path(__file__).parents[2] / "audit" / "change_reference.py"
spec = importlib.util.spec_from_file_location("change_reference", SCRIPT)
change_reference = importlib.util.module_from_spec(spec)
spec.loader.exec_module(change_reference)

STOPS = [A1, A2, A3, B1, B2, C1, C2]
MUNICIPALITIES = [1, 1, 1, 2, 2, 3, 3]
DIRECT = trip("5", "workday", 8, [A1, B1, B2, C1])


def at(hours, minutes):
    return (hours * 60 + minutes + 0.01) / 60


def documents(folder, apart=()):
    (folder / "stops").mkdir(parents=True)
    days = {"weekday": {"old": "2026-05-12", "new": "2027-05-11"}}
    names = [{"bfs_nr": bfs, "name": f"Gemeinde {bfs}"} for bfs in (1, 2, 3)]
    (folder / "map.json").write_text(json.dumps({"days": days, "timetables": {}, "municipalities": names}), encoding="utf-8")
    (folder / "stops.json").write_text(json.dumps({"bfs": MUNICIPALITIES}), encoding="utf-8")
    rows = [{"i": index, "stop_number": stop, "name": f"Halt {stop}", **({"not_compared": [{"mode": "cable"}]} if stop in apart else {})} for index, stop in enumerate(STOPS)]
    (folder / "stops" / "ZH.json").write_text(json.dumps({"stops": rows}), encoding="utf-8")


@pytest.fixture
def calculate(tmp_path):
    def run(old, new, changes=(), links=(), pairs=None, interval=(), apart=()):
        for name in ("raw", "work", "data"):
            shutil.rmtree(tmp_path / name, ignore_errors=True)
        write_feed(tmp_path / "work", "final2026", old)
        write_feed(tmp_path / "work", "final2027", new, interval)
        files = {name: change_time_file((pairs or {}).get(side, ())) for side, name in change_reference.PAIR_FILES.items()}
        write_store(tmp_path / "raw", {"final2027": links}, files=files, changes={"final2027": changes})
        documents(tmp_path / "data", apart)
        target = tmp_path / "reference.json"
        change_reference.run(argparse.Namespace(store=tmp_path / "raw", work=tmp_path / "work", data=tmp_path / "data", target=target, pairs=[f"1:{C1}"], memory="500MB"))
        return json.loads(target.read_text(encoding="utf-8"))["pairs"][0]["weekday"]

    return run


def test_a_slower_ride_that_arrives_no_earlier_is_not_counted(calculate):
    slow = trip("4", "workday", 7.75, [A1, A2, A3, B1, B2, C2, C1])
    result = calculate([slow], [slow, DIRECT, trip("5", "workday", 10, [A1, B1, B2, C2, C1])])
    assert result["old"] == {"count": 1, "direct": 1, "shortest_min": 20, "first": "08:00", "last": "08:00"}
    assert result["new"] == {"count": 2, "direct": 2, "shortest_min": 15, "first": "08:05", "last": "10:05"}


def test_a_change_at_the_same_stop_takes_two_minutes_when_the_file_has_no_value(calculate):
    feeder = trip("6", "workday", 9, [A1, B1])
    early, late = (trip("7", "workday", at(9, minute), [B1, C1]) for minute in (6, 7))
    result = calculate([feeder, early], [feeder, early, late])
    assert result["old"] == {"count": 0, "direct": 0, "shortest_min": None, "first": None, "last": None}
    assert result["new"] == {"count": 1, "direct": 0, "shortest_min": 12, "first": "09:05", "last": "09:05"}


def test_the_time_of_the_file_holds_for_the_stop_and_for_the_walk(calculate):
    feeder = trip("6", "workday", 10, [A1, B1])
    same_stop = [trip("7", "workday", at(10, minute), [B1, C1]) for minute in (8, 14)]
    other_stop = [trip("8", "workday", at(10, minute), [B2, C1]) for minute in (9, 10)]
    trips = [feeder, *same_stop, *other_stop]
    result = calculate(trips, trips, changes=[(B1, B1, 540), (B1, B2, 300)])
    assert result["old"]["shortest_min"] == 13
    assert result["new"] == {"count": 1, "direct": 0, "shortest_min": 15, "first": "10:05", "last": "10:05"}


def test_a_ride_over_a_link_is_direct(calculate):
    trips = [trip("5", "workday", 8, [A1, B1]), trip("5", "workday", 8.25, [B1, C1])]
    result = calculate(trips, trips, links=[("t0", "t1")], changes=[(B1, B1, 3600)])
    assert result["old"]["direct"] == 0
    assert result["new"] == {"count": 1, "direct": 1, "shortest_min": 20, "first": "08:05", "last": "08:05"}


def bus(line, direction="*"):
    return "1", "B", line, direction


def test_two_lines_with_their_own_time_go_before_the_time_of_the_stop(calculate):
    trips = [trip("6", "workday", 10, [A1, B1]), *(trip(line, "workday", at(10, minute), [B1, C1]) for line, minute in (("7", 8), ("7", 14), ("8", 12)))]
    old = [(B1, bus("6"), bus("7"), 3)]
    new = [(B1, bus("6"), bus("7"), 5), (B1, bus("6"), bus("8"), 8), (B1, bus("*"), bus("*"), 2)]
    result = calculate(trips, trips, changes=[(B1, B1, 240)], pairs={"old": old, "new": new})
    assert (result["old"]["shortest_min"], result["new"]["shortest_min"]) == (13, 19)


def test_a_time_for_the_other_direction_does_not_hold(calculate):
    trips = [trip("6", "workday", 10, [A1, B1]), *(trip("7", "workday", at(10, minute), [B1, C1]) for minute in (8, 14))]
    result = calculate(trips, trips, pairs={"old": [(B1, bus("6", "R"), bus("7"), 5)], "new": [(B1, bus("6", "H"), bus("7"), 5)]})
    assert result["new"]["shortest_min"] == 19
    assert calculate(trips, trips, pairs={"new": [(B1, bus("6", "R"), bus("7"), 5)]})["new"]["shortest_min"] == 13


def test_a_time_that_only_the_new_file_has_holds_in_the_old_year_too(calculate):
    trips = [trip("6", "workday", 10, [A1, B1]), *(trip("7", "workday", at(10, minute), [B1, C1]) for minute in (8, 14))]
    only_new = calculate(trips, trips, pairs={"new": [(B1, bus("6"), bus("7"), 5)]})
    assert (only_new["old"]["shortest_min"], only_new["new"]["shortest_min"]) == (19, 19)


def test_a_passenger_leaves_by_the_line_that_arrives_and_not_by_the_one_the_vehicle_becomes(calculate):
    linked = [trip("6", "workday", 10, [A1, B1]), trip("9", "workday", at(10, 5), [B1, B2])]
    trips = [*linked, *(trip("7", "workday", at(10, minute), [B1, C1]) for minute in (8, 14))]
    pairs = {"new": [(B1, bus("6"), bus("7"), 5), (B1, bus("9"), bus("7"), 0)]}
    assert calculate(trips, trips, links=[("t0", "t1")], pairs=pairs)["new"]["shortest_min"] == 19


def test_a_cable_car_runs_at_every_interval_up_to_the_end_and_not_at_all_if_it_is_not_compared(calculate):
    lift = [{**trip("70", "workday", 9, [A1, C1]), "type": 1300}]
    result = calculate(lift, lift, interval={"t0": (1200, 3600)})
    assert (result["old"]["count"], result["new"]["count"], result["new"]["last"]) == (1, 4, "10:05")
    assert calculate(lift, lift, interval={"t0": (1200, 3600)}, apart=[A1, C1])["new"]["count"] == 0


def test_a_bus_on_demand_is_no_connection(calculate):
    result = calculate([DIRECT], [DIRECT, {**trip("70", "workday", 9, [A1, C1]), "type": 715}])
    assert result["new"] == result["old"]


def test_the_pairs_of_lines_are_not_read_from_an_archive_that_unpacks_to_too_much(calculate):
    abroad = (8000001, bus("1"), bus("2"), 3)
    assert calculate([DIRECT], [DIRECT], pairs={"new": [abroad] * 1000})["new"]["count"] == 1
    with pytest.raises(SystemExit, match="LINIE, UMSTEIGL would unpack to"):
        calculate([DIRECT], [DIRECT], pairs={"new": [abroad] * 6000})
