import pytest
from small_feeds import EAST, LAKE, REGIONS, VALLEY, WEST, audit, multipolygon, square, table

A, B, C, D, E = 8500001, 8500002, 8500003, 8500004, 8500005
POINTS = {A: ("Inside", 2700100, 1250100), B: ("Hole", 2700500, 1250500), C: ("Border", 2701010, 1250300), D: ("Boat", 2700500, 1251300), E: ("Vaduz", 2702500, 1250500)}
TRIP = {"line": "92-1", "dates": ["2027-03-09"], "calls": [(stop, f"08:0{i}") for i, stop in enumerate(POINTS)]}


def prepare(audit, register, points=POINTS, editions=("now",)):
    audit.register(register)
    audit.feed("final2027", [TRIP], points)
    audit.prepare("final2027", editions=editions)
    return audit.run("municipality_report.py", audit.out, "final2027", editions[-1])


def test_every_point_gets_the_region_it_lies_in(audit):
    rows = [(A, "Inside", "CH", WEST, 2700100, 1250100), (B, "Hole", "CH", "", 2700500, 1250500), (C, "Border", "CH", WEST, 2701010, 1250300), (D, "Boat", "CH", LAKE, 2700500, 1251300), (E, "Vaduz", "LI", VALLEY, 2702500, 1250500)]
    report = prepare(audit, rows)
    kinds = {row["kind"]: row for row in table(report, "register and location")}
    assert {kind: (row["points"], row["same"], row["different"]) for kind, row in kinds.items()} == {"municipality": (2, 1, 1), "abroad": (1, 0, 0), "lake": (1, 1, 0), "liechtenstein": (1, 1, 0)}
    assert [(row["number"], row["register_bfs"], row["bfs"]) for row in table(report, "all differences, one row")] == [(C, WEST, EAST)]


def test_a_merger_is_told_apart_from_a_moved_boundary(audit):
    merged = [(4003, "Union", "Gemeindegebiet", "CH", multipolygon([square(0)], [square(1, size=500)]))]
    rest = [(EAST, "East", "Gemeindegebiet", "CH", multipolygon([square(1, inset=500, size=500)]))]
    audit.boundaries("next", merged + rest)
    rows = [(A, "Inside", "CH", WEST, 2700100, 1250100), (C, "Border", "CH", EAST, 2701010, 1250300)]
    report = prepare(audit, rows, editions=("now", "next"))
    assert [(row["edition"], row["register_bfs"], row["bfs"], row["number_still_exists"]) for row in table(report, "all differences, grouped")] == [("next", EAST, 4003, True), ("next", WEST, 4003, False)]
    assert [(row["number"], row["metres_to_the_old_boundary"]) for row in table(report, "differences that no merger")] == [(C, 10.0)]


def test_the_distance_counts_to_the_line_and_not_to_its_corners(audit):
    report = prepare(audit, [(C, "Border", "CH", EAST, 2701010, 1250300)])
    closer = {row["limit_m"]: row["closer"] for row in table(report, "stations of final2027 by the distance")}
    assert (closer[5], closer[20], closer[100]) == (0, 1, 2)


def test_two_coordinates_of_one_station_are_compared(audit):
    report = prepare(audit, [(A, "Inside", "CH", EAST, 2701100, 1250100), (C, "Border", "CH", EAST, 2701012, 1250300)])
    assert [(row["number"], row["timetable"], row["register"]) for row in table(report, "stations whose two")] == [(A, "West", "East")]


def test_regions_that_overlap_stop_the_run(audit):
    audit.boundaries("broken", [*REGIONS, (4009, "Twice", "Gemeindegebiet", "CH", multipolygon([square(0, size=300)]))])
    audit.register([(A, "Inside", "CH", WEST, 2700100, 1250100)])
    audit.feed("final2027", [TRIP], POINTS)
    audit.prepare("final2027")
    with pytest.raises(SystemExit, match="lies in two regions"):
        audit.place(["final2027"], ["broken"])
