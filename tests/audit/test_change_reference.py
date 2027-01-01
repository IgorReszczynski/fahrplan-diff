import argparse
import importlib.util
import json
from pathlib import Path

import pytest
from preview_feeds import A1, A2, A3, B1, B2, C1, C2, trip, write_feed, write_store

SCRIPT = Path(__file__).parents[2] / "audit" / "change_reference.py"
spec = importlib.util.spec_from_file_location("change_reference", SCRIPT)
change_reference = importlib.util.module_from_spec(spec)
spec.loader.exec_module(change_reference)

STOPS = [A1, A2, A3, B1, B2, C1, C2]
MUNICIPALITIES = [1, 1, 1, 2, 2, 3, 3]
DIRECT = trip("5", "workday", 8, [A1, B1, B2, C1])


def at(hours, minutes):
    return (hours * 60 + minutes + 0.01) / 60


def documents(folder):
    (folder / "stops").mkdir(parents=True)
    days = {"weekday": {"old": "2026-05-12", "new": "2027-05-11"}}
    names = [{"bfs_nr": bfs, "name": f"Gemeinde {bfs}"} for bfs in (1, 2, 3)]
    (folder / "map.json").write_text(json.dumps({"days": days, "timetables": {}, "municipalities": names}), encoding="utf-8")
    (folder / "stops.json").write_text(json.dumps({"bfs": MUNICIPALITIES}), encoding="utf-8")
    rows = [{"i": index, "stop_number": stop, "name": f"Halt {stop}"} for index, stop in enumerate(STOPS)]
    (folder / "stops" / "ZH.json").write_text(json.dumps({"stops": rows}), encoding="utf-8")


@pytest.fixture
def calculate(tmp_path):
    def run(old, new, changes=(), links=()):
        write_feed(tmp_path / "work", "final2026", old)
        write_feed(tmp_path / "work", "final2027", new)
        write_store(tmp_path / "raw", {"final2027": links}, changes={"final2027": changes})
        documents(tmp_path / "data")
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


def test_a_bus_on_demand_is_no_connection(calculate):
    result = calculate([DIRECT], [DIRECT, {**trip("70", "workday", 9, [A1, C1]), "type": 715}])
    assert result["new"] == result["old"]
