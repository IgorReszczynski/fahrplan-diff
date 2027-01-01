import importlib.util
from pathlib import Path

import pytest

SCRIPT = Path(__file__).parents[2] / "audit" / "map_network.py"
spec = importlib.util.spec_from_file_location("map_network", SCRIPT)
network = importlib.util.module_from_spec(spec)
spec.loader.exec_module(network)
routing = network.routing

RULES = {"radius": 300, "candidates": 5, "snap_price": 2, "other_point": 400, "detour_searched": 3, "search_extra": 2000}
TWO_LINES = {"price": 1.25, "longer": 1.15, "shared": 0.7, "faster": 0.1}


def graph(*lines, points=()):
    found = routing.Lines([(factor if isinstance(factor, tuple) else (factor, factor), *zip(*shape)) for factor, shape in lines])
    places = {(number, offset) for point in points for _, number, offset in found.near(*point, 300, 5)}
    return found, routing.Graph(found.lines, places)


def ways(points, links, *lines, fast=(), place=lambda stop: stop):
    found, built = graph(*lines, points=points.values())
    routed = routing.find_ways(built, found, links, points, RULES, fast, place)
    return {link: list(dict.fromkeys(routing.outline(way[3], lambda piece: built.pieces[piece][2]))) for link, way in routed.items()}


@pytest.mark.parametrize(
    "kind, change, reason",
    [
        ("bus", {}, None),
        ("bus", {"pieces": []}, "same point"),
        ("bus", {"snap": (0, 125)}, None),
        ("bus", {"snap": (126, 0)}, "far from the line"),
        ("bus", {"length": 2400, "straight_m": 2400, "snap": (299, 0)}, None),
        ("bus", {"length": 9000, "straight_m": 9000, "seconds": 600, "snap": (301, 0)}, "far from the line"),
        ("bus", {"length": 1000, "straight_m": 233, "seconds": 300}, "detour"),
        ("bus", {"length": 1000, "straight_m": 234, "seconds": 300}, None),
        ("bus", {"length": 3001, "straight_m": 3000, "seconds": 60}, "too fast"),
        ("rail", {"length": 3001, "straight_m": 3000, "seconds": 60}, None),
        ("boat", {"length": 1001, "straight_m": 1000, "seconds": 60}, "too fast"),
    ],
)
def test_limits_of_a_computed_way(kind, change, reason):
    way = {"pieces": [1], "snap": (0, 0), "length": 1000, "straight_m": 1000, "seconds": 300} | change
    assert network.doubt(way, network.LIMITS[kind]) == reason


def test_no_way_is_a_reason():
    assert network.doubt(None, network.LIMITS["bus"]) == "no way"


def test_a_slow_bus_does_not_take_the_motorway_next_to_the_road_and_a_fast_one_does():
    points = {"a": (0, 0), "b": (5000, 0)}
    motorway = ((1.6, 1), [(0, 0), (2500, 100), (5000, 0)])
    road = ((1, 1), [(0, 0), (2500, -700), (5000, 0)])
    assert ways(points, {("a", "b"): 1}, motorway, road)["a", "b"][1] == (2500, -700)
    assert ways(points, {("a", "b"): 1}, motorway, road, fast={("a", "b")})["a", "b"][1] == (2500, 100)


def test_all_links_of_a_stop_end_at_one_point_if_the_way_is_not_much_longer():
    points = {"a": (0, 0), "stop": (1000, 50), "b": (2000, 110)}
    lines = [(1, [(0, 0), (1000, 0), (2000, 0)]), (1, [(1000, 110), (2000, 110)]), (1, [(2000, 0), (2000, 110)])]
    found = ways(points, {("a", "stop"): 5, ("stop", "b"): 1}, *lines)
    assert found["a", "stop"][-1] == found["stop", "b"][0] == (1000, 0)


def test_a_link_leaves_from_another_point_of_the_station_if_the_usual_one_is_a_long_way_round():
    points = {"west": (-3000, 0), "station": (0, 50), "east": (2000, 110)}
    lines = [(1, [(-3000, 0), (-1000, 0)]), (1, [(-1000, 0), (0, 0)]), (1, [(-1000, 0), (-900, 200), (0, 110), (2000, 110)])]
    found = ways(points, {("west", "station"): 9, ("station", "east"): 1}, *lines)
    assert (found["west", "station"][-1], found["station", "east"]) == ((0, 0), [(0, 110), (2000, 110)])


def test_operators_share_the_usual_point_of_a_station():
    points = {("a", 1): (0, 0), ("station", 1): (1000, 0), ("station", 2): (1040, 0), ("b", 2): (2000, 0)}
    links = {(("a", 1), ("station", 1)): 9, (("station", 2), ("b", 2)): 1}
    found = ways(points, links, (1, [(0, 0), (2000, 0)]), place=lambda stop: stop[0])
    assert found[("station", 2), ("b", 2)][0] == found[("a", 1), ("station", 1)][-1] == (1000, 0)


@pytest.mark.parametrize("north_kmh, south_kmh, chosen, reason", [(50, 100, -1100, "faster line"), (100, 50, 1000, "fastest line"), (80, 82, 1000, "open")])
def test_the_speed_of_the_other_trains_decides_between_two_lines_of_nearly_the_same_length(north_kmh, south_kmh, chosen, reason):
    _, built = graph((1, [(0, 0), (9000, 1000), (18000, 0)]), (1, [(0, 0), (9000, -1100), (18000, 0)]))
    way = built.way({0: 0}, {1: 0}, 99999)
    found, judged = routing.compare_lines(built, way, {0: north_kmh / 3.6, 1: south_kmh / 3.6}, TWO_LINES)
    assert (built.pieces[found[3][0][0]][2][1][1], judged) == (chosen, reason)


def test_a_much_longer_line_is_no_choice():
    _, built = graph((1, [(0, 0), (18000, 0)]), (1, [(0, 0), (9000, 6000), (18000, 0)]))
    assert routing.compare_lines(built, built.way({0: 0}, {1: 0}, 99999), {0: 5, 1: 50}, TWO_LINES)[1] == "only way"


def test_the_trips_over_a_cut_must_stay_the_same_when_edges_are_joined():
    laid = {"x": [("p", True), ("q", True)], "y": [("q", True)]}
    lengths = {"p": 10, "q": 10}
    sections, groups, routes = routing.join_pieces(laid, {"p": (0, 1), "q": (1, 2)})
    assert (sections, groups, routes) == ([[("p", True)], [("q", True)]], [("x",), ("x", "y")], {"x": [0, 1], "y": [1]})
    packed = {"old": {"x": 2, "y": 3}}
    network.check_sums(laid, sections, groups, routes, lengths, packed)
    with pytest.raises(SystemExit, match="not the trips of its section"):
        network.check_sums(laid, sections, [("x",), ("x",)], routes, lengths, packed)
    with pytest.raises(SystemExit, match="are not its way"):
        network.check_sums(laid, sections, groups, {"x": [0], "y": [1]}, lengths, packed)


def test_simplifying_keeps_the_ends_the_corners_and_shared_points():
    points = [(0, 0), (500, 4), (1000, 0), (1500, 200), (2000, 0)]
    assert routing.simplify(points, 15) == [(0, 0), (1000, 0), (1500, 200), (2000, 0)]
    assert routing.simplify(points, 15, {(500, 4)}) == points


def option(cost, snap=0):
    return {"cost": cost, "snap": (snap, 0), "pieces": [1], "length": 1000, "straight_m": 1000, "seconds": 120}


def test_a_cheaper_way_on_a_track_far_from_the_station_does_not_win():
    link = (1, 2, "rail", "sbb")
    found = {"normal": {"ways": {link: option(3000)}}, "narrow": {"ways": {link: option(1000, snap=500)}}}
    assert network.choose_networks(found, {link: 1}, network.LIMITS) == {link: "normal"}


@pytest.mark.parametrize("extra, chosen", [(299, "narrow"), (301, "normal")])
def test_an_operator_stays_on_its_gauge_if_the_other_one_is_only_a_little_shorter(extra, chosen):
    usual, close = (1, 2, "rail", "rhb"), (2, 3, "rail", "rhb")
    found = {"normal": {"ways": {close: option(1000)}}, "narrow": {"ways": {usual: option(1000), close: option(1000 + extra)}}}
    assert network.choose_networks(found, {usual: 9, close: 1}, network.LIMITS)[close] == chosen
