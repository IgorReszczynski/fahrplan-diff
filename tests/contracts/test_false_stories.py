import datetime as dt

import pytest
from test_l3_identity import BROKEN as IDENTITY
from test_l4_changes import BROKEN as CHANGES
from whole_world import CHECKS, NATIONAL_DAYS, broken, file_hash, honest

EVENING = [("post", "23:10"), ("dorf", "23:15"), ("bahnhof", "23:30")]
LATER = [("post", "23:11"), ("dorf", "23:16"), ("bahnhof", "23:31")]
HILL = [("hof", "8:00"), ("alp", "8:20")]


def change(world, table, update, **where):
    def apply(rows):
        found = [row for row in rows[table] if all(row.get(name) == value for name, value in where.items())]
        assert found
        for row in found:
            row.update(update(row) if callable(update) else update)

    world.after.append(apply)


def drop(world, table, **where):
    def apply(rows):
        kept = [row for row in rows[table] if any(row.get(name) != value for name, value in where.items())]
        assert len(kept) < len(rows[table])
        rows[table] = kept

    world.after.append(apply)


def hill(world, sides=("old", "new"), matched=True, operator="801"):
    world.stop("hof", 8570011, "Musterwil, Hof", 0, 5_000, "bfs:1", sides)
    world.stop("alp", 8570012, "Musterwil, Alp", 0, 6_000, "bfs:1", sides)
    if matched:
        for uid in ("hof", "alp"):
            world.match_stop(uid, uid)
    world.line("77", "scope 77", sides, operator)


def evening_bus_is_cut(world):
    world.trip("old", "o2", "10", "daily", EVENING)
    world.pair("o2", None, "trip_removed")
    return world


def last_bus_from_nowhere():
    world = honest()
    world.both("o2", "n2", "10", "daily", EVENING)
    world.pair("o2", "n2")
    change(world, "municipality_metric", {"new_value": 25_560}, bfs_nr=1, day_type="weekday", metric="last_departure")
    return world


def departures_from_nowhere():
    world = honest()
    change(world, "municipality_metric", lambda row: {"new_value": row["new_value"] // 2}, bfs_nr=1, day_type="sunday", metric="stop_departures")
    return world


def link_lost_on_paper():
    world = honest()
    change(world, "direct_destination", {"new_dates_served": 0, "new_trips": 0, "status": "lost"}, bfs_nr=1, day_type="weekday")
    return world


def direct_trips_from_nowhere():
    world = honest()
    change(world, "direct_destination", lambda row: {"new_trips": row["new_trips"] + 1}, bfs_nr=1, day_type="sunday")
    return world


def trips_over_a_link_from_nowhere():
    world = honest()
    change(world, "direct_destination", lambda row: {"new_linked_trips": 1}, bfs_nr=1, day_type="sunday")
    return world


def link_that_nobody_mentions():
    world = honest()
    drop(world, "direct_destination", bfs_nr=1, day_type="saturday")
    return world


def sunday_left_out():
    world = honest()
    world.trip("old", "o2", "10", "sundays", EVENING)
    world.pair("o2", None, "trip_removed")
    drop(world, "municipality_metric", bfs_nr=1, day_type="sunday")
    return world


def hours_of_the_lift_left_out():
    world = honest()
    drop(world, "interval_service", bfs_nr=3, day_type="sunday")
    return world


def bus_reported_as_a_lift():
    world = honest()

    def copied(rows):
        rows["interval_service"] += [{**row, "line_uid": "10"} for row in rows["interval_service"] if row["bfs_nr"] == 1]

    world.after.append(copied)
    return world


def open_line_hidden_by_a_lift_row():
    world = bus_reported_as_a_lift()
    world.status["10"] = "trips_may_be_missing"
    world.rows["line_confirmation"] = [row for row in world.rows["line_confirmation"] if row["old_line_uid"] != "10"]
    world.rows["change_event"].clear()
    world.rows["event_match"].clear()
    world.rows["residual"] += [
        {"comparison_id": "c", "match_id": row["match_id"], "reason": "no_rule"} for row in world.rows["trip_match"] if row["old_uid"] == "o1"
    ]
    change(world, "municipality_metric", {"comparable": True, "reason": None, "confirmation": "confirmed"}, bfs_nr=1)
    change(world, "interval_service", {"confirmation": "not_confirmed"}, line_uid="10")
    return world


def draft_file_named_final():
    world = honest("final")
    world.feed("f28d", 2028, "draft", "new", dt.date(2027, 5, 20), "draft")
    return evening_bus_is_cut(world)


def rows_of_another_file():
    world = honest()
    change(world, "call", {"source_file_hash": "typed in by hand"}, feed_id="f27", trip_uid="o1")
    return world


def number_proved_by_a_map():
    world = honest()
    for side in ("old", "new"):
        world.add("evidence", evidence_id="map", side=side, source_file_hash=file_hash("boundaries"), source_row_ref="polygon 1")
    change(world, "municipality_metric", {"evidence_id": "map"}, bfs_nr=1)
    return world


def operator_missing_from_the_final_file():
    world = honest("final")
    world.add("operator", feed_id="f27", operator_id="900", name="Bergbus", **world.source("old"))
    hill(world, ("old",), matched=False, operator="900")
    for uid in ("hof", "alp"):
        world.match_stop(uid, None, "only_old", "unmatched")
    world.match_line("77", None, "only_old")
    world.trip("old", "b1", "77", "daily", HILL)
    world.pair("b1", None, "line_removed")
    world.event("closed", "stop_closed", stop="hof", old_ref="hof")
    return world


def same_stop_declared_closed():
    world = honest("final")
    hill(world, matched=False)
    for uid in ("hof", "alp"):
        world.match_stop(uid, None, "only_old", "unmatched")
        world.match_stop(None, uid, "only_new", "unmatched")
    world.match_line("77", None, "only_old")
    world.match_line(None, "77", "only_new")
    world.both("b1", "b1", "77", "daily", HILL)
    world.pair("b1", None, "line_removed")
    world.pair(None, "b1", residual="no_rule")
    world.event("closed", "stop_closed", stop="hof", old_ref="hof")
    return world


def one_minute_called_a_cut():
    world = honest()
    world.both("o2", "n2", "10", "daily", EVENING, LATER)
    world.pair("o2", None, "trip_removed")
    world.pair(None, "n2", residual="no_rule")
    return world


def after_midnight(*events, **options):
    world = honest()
    world.trip("old", "o2", "10", "daily", [("post", "24:05"), ("dorf", "24:10"), ("bahnhof", "24:25")])
    world.trip("new", "n2", "10", "daily", [("post", "0:05"), ("dorf", "0:10"), ("bahnhof", "0:25")])
    world.pair("o2", "n2", *events, method="replaced", **options)
    return world


def interval_written_by_the_new_file():
    world = honest("final")
    quarters = [f"{20 + minutes // 60}:{minutes % 60:02}" for minutes in range(5, 60, 15)]
    ends = [f"{20 + minutes // 60}:{minutes % 60:02}" for minutes in range(25, 80, 15)]
    for number, (start, end) in enumerate(zip(quarters, ends)):
        world.trip("old", f"q{number}", "10", "daily", [("post", start), ("bahnhof", end)])
        world.pair(f"q{number}", None, "trip_removed")
    world.trip("new", "q", "10", "daily", [("post", "20:00"), ("bahnhof", "20:20")])
    world.every("new", "q", 900, "20:00", "21:00")
    world.pair(None, "q", method="interval_in_one_feed", residual="interval_in_one_feed")
    return world


def interval_matched_as_one_trip():
    world = honest("final")
    world.both("o2", "n2", "10", "daily", EVENING)
    world.every("new", "n2", 900, "23:10", "23:40")
    world.pair("o2", "n2", "trip_shifted")
    return world


def confirmed_by_a_distant_canton():
    world = honest(confirmed=("G",))
    world.rows["change_event"].clear()
    world.rows["event_match"].clear()
    world.confirm("10", by="GE")
    for row in world.rows["trip_match"]:
        if row["old_uid"] == "o1":
            world.add("residual", comparison_id="c", match_id=row["match_id"], reason="no_rule")
    return evening_bus_is_cut(world)


def confirmed_after_the_page():
    world = honest()
    change(world, "line_confirmation", {"confirmed_on": dt.date(2099, 1, 1)}, old_line_uid="10")
    return world


def replacement_that_never_runs():
    world = honest()
    world.line("11", "scope 10", ("new",))
    change(world, "line_confirmation", {"has_replacement": True}, old_line_uid="10")
    key = {"old_feed_id": "f27", "old_line_uid": "10", "draft_feed_id": "f28", "confirmed_by": "operator", "confirmed_on": dt.date(2027, 5, 24)}
    world.add("line_replacement", **key, public_name="11", draft_line_uid="11")
    return evening_bus_is_cut(world)


def gain_on_an_uncertain_line():
    world = honest()
    hill(world)
    world.confirm("77")
    world.match_line("77", "77", certain=False)
    world.status["77"] = "line_match_uncertain"
    world.both("b1", "b1", "77", "daily", HILL)
    world.pair("b1", "b1")
    world.trip("new", "b2", "77", "daily", [("hof", "12:00"), ("post", "12:20")])
    world.pair(None, "b2", "trip_added")
    return world


def lift_with_an_uncertain_match():
    world = honest("final")
    hill(world, ("old", "new"))
    world.rows["line"] = [row for row in world.rows["line"] if (row["feed_id"], row["line_uid"]) != ("f28", "77")]
    world.rows["scope_line"] = [row for row in world.rows["scope_line"] if (row["side"], row["line_uid"]) != ("new", "77")]
    world.line("78", "scope 77", ("new",))
    world.match_line("77", None, "only_old", certain=False)
    world.match_line(None, "78", "only_new", certain=False)
    world.status["77"] = "line_match_uncertain"
    world.trip("old", "b1", "77", "daily", HILL)
    world.trip("new", "b2", "78", "daily", HILL)
    world.every("new", "b2", 900, "8:00", "18:00")
    world.pair("b1", None, residual="interval_in_one_feed", method="interval_in_one_feed")
    world.pair(None, "b2", residual="interval_in_one_feed", method="interval_in_one_feed")
    return world


def loss_because_a_lift_is_written_differently():
    world = lift_with_an_uncertain_match()
    change(world, "municipality_metric", {"comparable": True, "reason": None}, bfs_nr=1, metric="stop_departures")
    return world


def bus_with_an_uncertain_match(new="final"):
    world = honest(new)
    hill(world)
    world.match_line("77", "77", certain=False)
    world.status["77"] = "line_match_uncertain"
    world.both("b1", "b1", "77", "daily", HILL)
    world.pair("b1", "b1")
    world.trip("new", "b2", "77", "daily", [("hof", "12:00"), ("alp", "12:20")])
    world.pair(None, "b2", residual="line_match_uncertain")
    return world


def draft_total_with_an_uncertain_match():
    world = bus_with_an_uncertain_match("draft")
    change(world, "municipality_metric", {"comparable": True, "reason": None, "confirmation": "confirmed"}, bfs_nr=1, metric="stop_departures")
    return world


def booking(*events):
    world = honest()
    world.trip("old", "o2", "10", "daily", EVENING)
    world.trip("new", "n2", "10", "daily", EVENING, on_request="booking_required")
    world.pair("o2", "n2", *events)
    return world


def through_service_that_never_was():
    world = honest()
    world.event("through", "through_running_removed", line="10", old_ref="o1")
    return world


def skipped_stop(*events):
    world = honest()
    world.both("o2", "n2", "10", "daily", EVENING, [("post", "23:10"), ("bahnhof", "23:29")])
    world.pair("o2", "n2", *events, skipped=[("old", 1)])
    return world


def merged_stop_given_to_the_neighbour():
    world = honest("final")
    world.stop("hof", 8570011, "Musterwil, Hof", 0, 5_000, "bfs:1", ("old",))
    world.stop("hof", 8570011, "Musterwil, Hof", 0, 5_000, "bfs:3", ("new",))
    world.stop("hof2", 8570013, "Musterwil, Hof Nord", 0, 5_020, "bfs:1", ("old",))
    world.match_stop("hof", "hof", "merged")
    world.match_stop("hof2", "hof", "merged", "manual")
    world.line("77", "scope 77")
    world.match_line("77", "77")
    world.both("b1", "b1", "77", "daily", [("hof", "8:00"), ("bahnhof", "8:20")])
    world.pair("b1", "b1")
    return world


def national_day(holidays, listed):
    return honest(holidays=frozenset(holidays), listed=frozenset(listed))


def ended_line_that_never_ran():
    world = honest("final")
    world.line("88", "scope 10", ("old",))
    world.match_line("88", None, "only_old")
    world.status["88"] = "complete"
    world.event("ended", "line_removed", line="88", old_ref="88")
    return world


FALSE = {
    "the last bus leaves at 07:06, but the file has one at 23:15": (last_bus_from_nowhere, {"l5_departures"}),
    "half of the departures are gone, but every trip is still there": (departures_from_nowhere, {"l5_departures"}),
    "the direct link is lost, but the trip still runs": (link_lost_on_paper, {"l5_destinations"}),
    "one direct trip more than the timetable has": (direct_trips_from_nowhere, {"l5_destinations"}),
    "a trip over a link that the timetable does not have": (trips_over_a_link_from_nowhere, {"l5_destinations"}),
    "a direct link exists and the page does not say so": (link_that_nobody_mentions, {"l5_destinations"}),
    "the Sunday bus is cut and the page has no Sunday": (sunday_left_out, {"l5_missing_result"}),
    "a lift runs on Sundays and the page has no Sunday": (hours_of_the_lift_left_out, {"l5_missing_result"}),
    "a bus is reported like a lift": (bus_reported_as_a_lift, {"l5_interval_line"}),
    "a line that nobody confirmed is hidden behind a lift row": (open_line_hidden_by_a_lift_row, {"l5_interval_line", "l5_line_coverage"}),
    "a cut in the final timetable, read from the draft file": (draft_file_named_final, {"l2_one_file_one_role"}),
    "calls that come from no file": (rows_of_another_file, {"l2_row_of_another_file"}),
    "a number whose proof is a map": (number_proved_by_a_map, {"l5_evidence"}),
    "a line is removed, but its whole operator is missing from the file": (operator_missing_from_the_final_file, {"l4_coverage_rule"}),
    "a stop is closed, but it is in both files": (same_stop_declared_closed, {"l3_unmatched_stop_pair"}),
    "a bus is cut, but it leaves one minute later": (one_minute_called_a_cut, {"l3_unmatched_trip_pair"}),
    "a bus is replaced, but 24:05 became 00:05": (lambda: after_midnight("trip_replaced"), {"l4_across_midnight"}),
    "four buses are cut, but the new file writes them as an interval": (interval_written_by_the_new_file, {"l3_interval_trip"}),
    "an interval is compared like one trip": (interval_matched_as_one_trip, {"l3_interval_trip"}),
    "a cut is confirmed by a canton without a stop of the line": (confirmed_by_a_distant_canton, {"l5_confirming_canton"}),
    "a cut is confirmed in the year 2099": (confirmed_after_the_page, {"l7_confirmation_date"}),
    "a cut is confirmed with a new line that has no trip": (replacement_that_never_runs, {"l4_confirmation"}),
    "a new bus on a line whose match is uncertain": (gain_on_an_uncertain_line, {"l4_event_type"}),
    "nothing changed, but the bus now needs a booking": (booking, {"l3_alignment"}),
    "a through service is gone that never existed": (through_service_that_never_was, {"l4_event_type"}),
    "the bus is faster, but it leaves out a stop": (lambda: skipped_stop("trip_faster"), {"l4_every_part_of_a_change"}),
    "departures move to the neighbour, but the stop did not": (merged_stop_given_to_the_neighbour, {"l5_joint_stop"}),
    "a bus is missing on a weekday that is the national day": (lambda: national_day(set(), NATIONAL_DAYS), {"l3_public_holiday"}),
    "a loss, because one file writes the lift as an interval": (loss_because_a_lift_is_written_differently, {"l5_line_coverage"}),
    "a total of a draft with an uncertain line": (draft_total_with_an_uncertain_match, {"l5_line_coverage"}),
    "the list of holidays lacks the national day": (lambda: national_day(set(), set()), {"l3_public_holiday"}),
    "a line has ended that no page can show": (ended_line_that_never_ran, {"l5_event_without_place"}),
}


def evening(old, new, *events, **options):
    world = honest()
    if old:
        world.trip("old", "o2", "10", old, EVENING)
    if new:
        world.trip("new", "n2", "10", new, EVENING)
    if old and new and not events:
        world.pair("o2", "n2", **options)
    else:
        for pair, event in zip((("o2", None), (None, "n2")), events):
            if event:
                world.pair(*pair, event, **options)
    return world


def through_service(linked=("old", "new")):
    world = honest()
    world.stop("alp", 8570012, "Nachbardorf, Alp", 9_000, 0, "bfs:3")
    world.match_stop("alp", "alp")
    world.line("12", "scope 10")
    world.match_line("12", "12")
    world.confirm("12")
    world.both("t1", "t1", "10", "daily", [("post", "9:00"), ("bahnhof", "9:20")])
    world.both("t2", "t2", "12", "daily", [("bahnhof", "9:25"), ("alp", "9:40")])
    world.pair("t1", "t1")
    world.pair("t2", "t2")
    for side in linked:
        world.link(side, "t1", "t2", "bahnhof")
    if linked == ("old",):
        for day_type in ("weekday", "saturday", "sunday"):
            world.event(f"through {day_type}", "through_running_removed", day_type, line="10", old_ref="t1")
    return world


def stop_that_closes():
    world = honest()
    hill(world, ("old",), matched=False)
    for uid in ("hof", "alp"):
        world.match_stop(uid, None, "only_old", "unmatched")
    world.match_line("77", None, "only_old")
    world.status["77"] = "absent_unexplained"
    world.trip("old", "b1", "77", "daily", HILL)
    world.pair("b1", None, "not_in_draft")
    return world


def line_that_ends():
    world = honest("final")
    hill(world, ("old",), matched=False)
    for uid in ("hof", "alp"):
        world.match_stop(uid, None, "only_old", "unmatched")
    world.match_line("77", None, "only_old")
    world.trip("old", "b1", "77", "daily", HILL)
    world.pair("b1", None, "line_removed")
    world.event("closed", "stop_closed", stop="hof", old_ref="hof")
    return world


def replacement_that_runs():
    world = honest()
    hill(world)
    world.line("78", "scope 77", ("new",))
    world.match_line("77", "77")
    world.match_line(None, "78", "only_new")
    world.confirm("77", replacement="78")
    world.both("b1", "b1", "77", "daily", HILL)
    world.pair("b1", "b1")
    world.trip("new", "b2", "78", "daily", [("hof", "12:00"), ("bahnhof", "12:20")])
    world.pair(None, "b2", "line_added")
    return world


RIDES = {
    "one trip": ({"t1": [("post", "9:00"), ("bahnhof", "9:20")]}, [], {"bfs:2": (1, 0)}),
    "a link counts the ride once": (
        {"t1": [("post", "9:00"), ("bahnhof", "9:20")], "t2": [("bahnhof", "9:25"), ("alp", "9:40")]},
        [("t1", "t2", "bahnhof")],
        {"bfs:2": (1, 0), "bfs:3": (1, 1)},
    ),
    "a place in the same trip and again behind a link": (
        {"t1": [("post", "9:00"), ("bahnhof", "9:20")], "t2": [("bahnhof", "9:25"), ("markt", "9:30")]}, [("t1", "t2", "bahnhof")], {"bfs:2": (1, 0)},
    ),
    "two stops here and two stops there": (
        {"t1": [("post", "9:00"), ("dorf", "9:05"), ("bahnhof", "9:20"), ("markt", "9:25")]}, [], {"bfs:2": (1, 0)},
    ),
    "the trip number changes inside the municipality": (
        {"t1": [("post", "9:00"), ("dorf", "9:05")], "t2": [("dorf", "9:05"), ("post", "9:08"), ("bahnhof", "9:20")]},
        [("t1", "t2", "dorf")],
        {"bfs:2": (1, 0)},
    ),
    "a link that splits": (
        {
            "t1": [("post", "9:00"), ("bahnhof", "9:20")],
            "t2": [("bahnhof", "9:25"), ("alp", "9:40")],
            "t3": [("bahnhof", "9:26"), ("alp", "9:45")],
        },
        [("t1", "t2", "bahnhof", "split"), ("t1", "t3", "bahnhof", "split")],
        {"bfs:2": (1, 0), "bfs:3": (1, 1)},
    ),
    "a bus that comes back and leaves again": (
        {
            "t1": [("post", "9:00"), ("bahnhof", "9:20")],
            "t2": [("bahnhof", "9:25"), ("post", "9:45"), ("bahnhof", "10:10")],
            "t3": [("bahnhof", "10:15"), ("alp", "10:30")],
        },
        [("t1", "t2", "bahnhof"), ("t2", "t3", "bahnhof")],
        {"bfs:2": (2, 0), "bfs:3": (1, 1)},
    ),
}


def ride(name):
    calls, links, _ = RIDES[name]
    world = honest("final")
    world.stop("alp", 8570012, "Nachbardorf, Alp", 9_000, 0, "bfs:3")
    world.stop("markt", 8570013, "Zentrum, Markt", 5_500, 0, "bfs:2")
    for stop in ("alp", "markt"):
        world.match_stop(stop, stop)
    for uid, stops in calls.items():
        world.both(uid, uid, "10", "daily", stops)
        world.pair(uid, uid)
    for side in ("old", "new"):
        for link in links:
            world.link(side, *link)
    return world


TRUE = {
    "a draft in which every line is confirmed": honest,
    "two final timetables": lambda: honest("final"),
    "a draft in which nobody confirmed the bus": lambda: honest(confirmed=("G",)),
    "a draft in which nobody confirmed the lift": lambda: honest(confirmed=("10",)),
    "the evening bus is cut": lambda: evening("daily", None, "trip_removed"),
    "the evening bus is new": lambda: evening(None, "daily", None, "trip_added"),
    "the evening bus moves from Saturdays to weekdays": lambda: evening("saturdays", "weekdays", "trip_removed", "trip_added"),
    "the evening bus stays, on Sundays only": lambda: evening("sundays", "sundays"),
    "the evening bus leaves out a stop and is faster": lambda: skipped_stop("trip_faster", "call_removed"),
    "24:05 became 00:05 and nobody can say what happened": lambda: after_midnight(residual="no_rule"),
    "the bus now needs a booking": lambda: booking("call_use_changed"),
    "a through service that stays": through_service,
    "a through service that ends": lambda: through_service(("old",)),
    "a line that the draft lacks": stop_that_closes,
    "a line and its stop that end": line_that_ends,
    "a confirmed line with a new line beside it": replacement_that_runs,
    "two final timetables with an uncertain line": bus_with_an_uncertain_match,
    "a draft with an uncertain line": lambda: bus_with_an_uncertain_match("draft"),
    "two final timetables with an uncertain lift": lift_with_an_uncertain_match,
}


@pytest.mark.parametrize("story", TRUE)
def test_no_rule_stops_the_true_story(story):
    assert broken(TRUE[story]().build()) == {}


def test_numbers_of_the_honest_world():
    con = honest().build()
    weekday = con.execute(
        "SELECT metric, old_value, old_dates_total, new_value, new_dates_total FROM municipality_metric "
        "WHERE bfs_nr = 1 AND day_type = 'weekday' ORDER BY metric"
    ).fetchall()
    assert weekday == [
        ("first_departure", 25_200, 260, 25_260, 259),
        ("last_departure", 25_500, 260, 25_560, 259),
        ("stop_departures", 520, 260, 518, 259),
    ]
    assert con.execute("SELECT DISTINCT old_state, new_state FROM municipality_metric WHERE bfs_nr = 2").fetchall() == [
        ("no_service", "no_service")
    ]
    assert con.execute("SELECT DISTINCT bfs_nr, place_id, status FROM direct_destination").fetchall() == [(1, "bfs:2", "kept")]


@pytest.mark.parametrize("name", RIDES)
def test_direct_trips_count_each_ride_once(name):
    con = ride(name).build()
    expected = {place: (rides + (place == "bfs:2"), linked) for place, (rides, linked) in RIDES[name][2].items()}
    for side in ("old", "new"):
        query = f"SELECT place_id, {side}_trips / {side}_dates_total, {side}_linked_trips / {side}_dates_total FROM direct_destination WHERE bfs_nr = 1 AND day_type = 'weekday'"
        assert {place: (rides, linked) for place, rides, linked in con.execute(query).fetchall()} == expected
    assert broken(con) == {}


def test_every_rule_has_stopped_something():
    planted = {name for cases in (IDENTITY, CHANGES) for name, *_ in cases.values()}
    stories = set().union(*(rules for _, rules in FALSE.values()))
    elsewhere = {"l3_evidence_missing", "l4_draft_outcome"}
    rules = {path.stem for path in CHECKS.glob("l[347]_*.sql")}
    assert rules == {name for name in planted | stories | elsewhere if name[:3] in ("l3_", "l4_", "l7_")}


def test_an_uncertain_line_blocks_the_total_of_a_draft_only():
    query = "SELECT DISTINCT comparable FROM municipality_metric WHERE bfs_nr = 1 AND metric = 'stop_departures'"
    assert bus_with_an_uncertain_match().build().execute(query).fetchall() == [(True,)]
    assert bus_with_an_uncertain_match("draft").build().execute(query).fetchall() == [(False,)]
    assert lift_with_an_uncertain_match().build().execute(query).fetchall() == [(False,)]


@pytest.mark.parametrize("story", FALSE)
def test_only_the_named_rules_stop_the_false_story(story):
    tell, rules = FALSE[story]
    assert broken(tell().build()).keys() == rules
