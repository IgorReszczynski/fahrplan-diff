import datetime as dt
import re

import duckdb
import pytest
from conftest import CONTRACTS, FILE_HASH, LINEAGE, REF_DATE, feed, insert, stop, trip

CHECKS = CONTRACTS / "checks"
STATUS = {
    "comparison_id": "c1",
    "ref_date": REF_DATE,
    "as_of": dt.date(2028, 5, 20),
    "boundary_file_hash": FILE_HASH,
    "joint_stop_shift_m": 50,
    "day_cut_s": 10_800,
    "min_date_share": 0.8,
    "pipeline_version": "test",
}
OTHER_STATUS = {**STATUS, "comparison_id": "c2"}
OTHER_COMPARISON = {"comparison_id": "c2", "old_feed_id": "new", "new_feed_id": "old", "purpose": "backtest", "pipeline_version": "test"}
KEY = {"comparison_id": "c1", "ref_date": REF_DATE, "bfs_nr": 1, "scope": "inside", "day_type": "weekday"}
SIDES = {
    "old_state": "value",
    "old_value": 84_600,
    "old_dates_holding": 240,
    "old_dates_total": 250,
    "new_state": "value",
    "new_value": 81_000,
    "new_dates_holding": 245,
    "new_dates_total": 250,
    "comparable": True,
    "confirmation": "confirmed",
    "evidence_id": "ev1",
    "pipeline_version": "test",
}
METRIC = {**KEY, "metric": "last_departure", **SIDES}
TOTAL = {
    **METRIC,
    "metric": "stop_departures",
    "old_value": 600,
    "old_dates_holding": None,
    "new_value": 597,
    "new_dates_holding": None,
}
DIRECT = {**KEY, "place_id": "bfs:2", "direction": "to_place", "metric": "last_direct", **SIDES}
JOURNEYS = {**DIRECT, **TOTAL, "metric": "direct_journeys"}
WAIT = {**KEY, "place_id": "bfs:2", "direction": "to_place", "band": "morning", **SIDES, "old_value": 900, "new_value": 916}
LIFT = {**KEY, "line_side": "old", "line_uid": "lift", "metric": "operating_start", **SIDES, "old_value": 30_600, "new_value": 30_600}
RESULTS = {"municipality_metric": METRIC, "place_metric": DIRECT, "place_wait": WAIT, "interval_service": LIFT}
DESTINATION = {
    **KEY,
    "place_id": "bfs:2",
    "old_dates_served": 250,
    "old_dates_total": 250,
    "old_trips": 4_500,
    "old_linked_trips": 0,
    "new_dates_served": 250,
    "new_dates_total": 250,
    "new_trips": 4_250,
    "new_linked_trips": 0,
    "status": "kept",
    "confirmation": "confirmed",
    "evidence_id": "ev1",
    "pipeline_version": "test",
}
OPEN = {"comparable": False, "confirmation": "not_confirmed"}
UNCLEAR = {**DESTINATION, "status": "not_comparable", "reason": "low_match_confidence"}
COVERAGE = {"comparison_id": "c1", "operator_id": "o1", "status": "complete", "basis": "test", "evidence_id": "ev1"}
FOREIGN = {"ref_date": REF_DATE, "place_id": "foreign:konstanz", "kind": "foreign", "name": "Konstanz", "country": "DE", **LINEAGE}
SINGEN = {**FOREIGN, "place_id": "foreign:singen", "name": "Singen"}
CENTRE = {"list_id": "test", "ref_date": REF_DATE, "bfs_nr": 1, "centre_place_id": "bfs:2", "source_url": "https://example.org"}
EVENING = {"band": "evening", "start_s": 61_200, "end_s": 68_400}


def municipality(ref_date, bfs_nr=1, canton="TG"):
    return {"bfs_nr": bfs_nr, "ref_date": ref_date, "name": "Testwil", "canton": canton, "geom_wkb": b"\x00", **LINEAGE}


def municipal_place(bfs_nr, name):
    return {**FOREIGN, "place_id": f"bfs:{bfs_nr}", "kind": "municipality", "bfs_nr": bfs_nr, "name": name, "country": "CH"}


def serves(bfs_nr, line_uid, line_side="old"):
    return {
        "comparison_id": "c1",
        "ref_date": REF_DATE,
        "bfs_nr": bfs_nr,
        "scope": "inside",
        "line_side": line_side,
        "line_uid": line_uid,
        "pipeline_version": "test",
    }


def assigned(feed_id, stop_uid, place_id):
    return {
        "comparison_id": "c1",
        "ref_date": REF_DATE,
        "feed_id": feed_id,
        "stop_uid": stop_uid,
        "place_id": place_id,
        "basis": "inside_polygon",
        "pipeline_version": "test",
    }


def call(trip_uid, seq, stop_uid):
    return {
        "feed_id": "old",
        "trip_uid": trip_uid,
        "seq": seq,
        "stop_uid": stop_uid,
        "arr_s": 30_000 + 600 * seq,
        "dep_s": 30_000 + 600 * seq,
        "can_board": True,
        "can_alight": True,
        "on_request": "no",
        **LINEAGE,
    }


def line_with_a_trip(line_uid, stops, feed_id="old"):
    feed = {"feed_id": feed_id}
    pattern = {
        "pattern_uid": f"p-{line_uid}",
        "line_uid": line_uid,
        "direction": "0",
        "stop_sequence": stops,
        "pipeline_version": "test",
    }
    return [
        ("line", {**feed, "line_uid": line_uid, "operator_id": "o1", "public_name": line_uid, "mode": "test", **LINEAGE}),
        ("pattern", {**feed, **pattern}),
        ("trip", {**trip(f"t-{line_uid}"), **feed, "pattern_uid": f"p-{line_uid}"}),
        *[("call", {**call(f"t-{line_uid}", seq, uid), **feed}) for seq, uid in enumerate(stops)],
    ]


def runs_at_intervals(line_uid, stops, feed_id="old"):
    frequency = {"feed_id": feed_id, "trip_uid": f"t-{line_uid}", "start_s": 30_600, "end_s": 61_200, "headway_s": 900, "exact": True}
    return [*line_with_a_trip(line_uid, stops, feed_id), ("trip_frequency", {**frequency, **LINEAGE})]


def matched(stop_uid, relation="same"):
    return {
        "comparison_id": "c1",
        "old_uid": stop_uid,
        "new_uid": stop_uid,
        "relation": relation,
        "method": "sloid",
        "confidence": 1.0,
        "evidence_id": "ev1",
    }


def evidence(side):
    return {"evidence_id": "ev1", "side": side, "source_file_hash": FILE_HASH, "source_row_ref": "stop_times.txt:2"}


def procedure(line_scope, canton="TG"):
    return {
        "canton": canton,
        "timetable_year": 2028,
        "line_scope": line_scope,
        "status": "does_not_accept",
        "next_window": "test",
        "source_url": "https://example.org",
        "checked_on": dt.date(2026, 12, 31),
    }


SETUP = [
    ("comparison", OTHER_COMPARISON),
    ("municipal_status", STATUS),
    ("place", municipal_place(1, "Testwil")),
    ("place", municipal_place(2, "Zentrum")),
    ("place", FOREIGN),
    ("municipality_line", serves(1, "lift")),
    ("time_band", {"band": "morning", "start_s": 25_200, "end_s": 32_400}),
]
GOOD = [
    ("stop", {**stop("K"), "country": "DE"}),
    ("stop", {**stop("A-1"), "level": "platform", "parent_uid": "A"}),
    ("stop", stop("T")),
    ("stop", {**stop("A"), "feed_id": "new", "e_lv95": 2_690_040.0}),
    ("stop", {**stop("B"), "feed_id": "new"}),
    ("stop_place", assigned("old", "A", "bfs:1")),
    ("stop_place", assigned("old", "T", "bfs:1")),
    ("stop_place", assigned("old", "B", "bfs:2")),
    ("stop_place", assigned("old", "K", "foreign:konstanz")),
    ("stop_place", assigned("new", "A", "bfs:1")),
    ("stop_place", assigned("new", "B", "bfs:2")),
    ("stop_match", matched("A")),
    ("stop_match", matched("B")),
    ("call", call("t1", 0, "A")),
    ("call", call("t1", 1, "B")),
    *runs_at_intervals("lift", ["A", "T"]),
    *line_with_a_trip("rail", ["B", "K"]),
    *line_with_a_trip("unlisted", ["B", "K"]),
    ("coverage", {**COVERAGE, "old_line_uid": "lift"}),
    ("municipality_line", serves(1, "bus")),
    ("municipality_line", serves(2, "bus")),
    ("municipality_line", serves(2, "rail")),
    ("municipality_line", serves(2, "unlisted")),
    ("evidence", evidence("old")),
    ("evidence", evidence("new")),
    ("canton_procedure", procedure("regional")),
    ("canton_procedure", procedure("long_distance")),
    ("municipality_metric", METRIC),
    ("municipality_metric", TOTAL),
    ("municipality_metric", {**TOTAL, **OPEN, "bfs_nr": 2, "reason": "trips_may_be_missing"}),
    (
        "municipality_metric",
        {**METRIC, "metric": "first_departure", "old_dates_holding": 130, "comparable": False, "reason": "differs_between_dates"},
    ),
    ("place_metric", DIRECT),
    ("place_metric", JOURNEYS),
    ("place_wait", WAIT),
    ("interval_service", LIFT),
    ("direct_destination", DESTINATION),
    (
        "direct_destination",
        {**UNCLEAR, "place_id": "foreign:konstanz", "new_dates_served": 0, "new_trips": 0, "reason": "link_only_in_one_feed"},
    ),
]


@pytest.fixture
def con(con):
    for table, row in SETUP:
        insert(con, table, row)
    return con


@pytest.fixture
def good(con):
    for table, row in GOOD:
        insert(con, table, row)
    return con


REJECTED = {
    "edition from the future": ("municipal_status", OTHER_STATUS, {"as_of": dt.date(2027, 12, 31)}),
    "typical value that half of the dates contradict": ("municipal_status", OTHER_STATUS, {"min_date_share": 0.5}),
    "result for a wider scope that nothing delivers yet": ("municipality_metric", METRIC, {"scope": "reachable"}),
    "two foreign places with one name": ("place", SINGEN, {"name": "Konstanz"}),
    "negative tolerance": ("municipal_status", OTHER_STATUS, {"joint_stop_shift_m": -1}),
    "day that starts on the next day": ("municipal_status", OTHER_STATUS, {"day_cut_s": 86_400}),
    "foreign place with a Swiss number": ("place", SINGEN, {"bfs_nr": 1}),
    "foreign place in Switzerland": ("place", SINGEN, {"country": "CH"}),
    "foreign place that uses a municipality id": ("place", SINGEN, {"place_id": "bfs:9"}),
    "municipality with the id of another": ("place", SINGEN, {**municipal_place(1, "Testwil"), "place_id": "bfs:7"}),
    "municipality that is not in the edition": ("place", SINGEN, municipal_place(99, "Nirgendwo")),
    "Liechtenstein as a Swiss municipality": ("municipality", municipality(REF_DATE, 3), {"bfs_nr": 7001}),
    "lake as a municipality": ("municipality", municipality(REF_DATE, 3), {"bfs_nr": 9329}),
    "municipality without a number": ("municipality", municipality(REF_DATE, 3), {"bfs_nr": 0}),
    "lift that does not serve the municipality": ("interval_service", LIFT, {"line_uid": "chairlift"}),
    "total that names only the dates it holds for": ("municipality_metric", TOTAL, {"old_dates_holding": 240}),
    "regional centre of itself": ("regional_centre", CENTRE, {"centre_place_id": "bfs:1"}),
    "time band that ends before it starts": ("time_band", EVENING, {"end_s": 3_600}),
    "time band before midnight": ("time_band", EVENING, {"start_s": -1}),
    "count of journeys per time band": ("place_metric", DIRECT, {"metric": "departures_in_band"}),
    "median interval for a whole municipality": ("municipality_metric", METRIC, {"metric": "median_headway"}),
    "wait with both directions pooled": ("place_wait", WAIT, {"direction": "both"}),
    "connection from a municipality to itself": ("place_metric", DIRECT, {"place_id": "bfs:1"}),
    "wait for a trip to the same municipality": ("place_wait", WAIT, {"place_id": "bfs:1"}),
    "link from a municipality to itself": ("direct_destination", DESTINATION, {"place_id": "bfs:1"}),
    "lost link that is still served": (
        "direct_destination",
        {**DESTINATION, "status": "lost", "new_dates_served": 0, "new_trips": 0},
        {"new_dates_served": 3, "new_trips": 3},
    ),
    "gained link that existed before": (
        "direct_destination",
        {**DESTINATION, "status": "gained", "old_dates_served": 0, "old_trips": 0},
        {"old_dates_served": 3, "old_trips": 3},
    ),
    "kept link without service": ("direct_destination", DESTINATION, {"new_dates_served": 0, "new_trips": 0}),
    "link that is not comparable because it runs on few dates": ("direct_destination", UNCLEAR, {"reason": "differs_between_dates"}),
    "lost link with an unknown new side": (
        "direct_destination",
        {**DESTINATION, "status": "lost", "new_dates_served": 0, "new_trips": 0},
        {"new_dates_served": None, "new_dates_total": None, "new_trips": None, "new_linked_trips": None},
    ),
    "kept link that nobody confirmed": ("direct_destination", DESTINATION, {"confirmation": "not_confirmed"}),
    "link that is not comparable without a reason": ("direct_destination", UNCLEAR, {"reason": None}),
}
EVERY_RESULT = {
    "unknown value called comparable": (
        {},
        {"new_state": "unknown", "new_value": None, "new_dates_holding": None, "new_dates_total": None},
    ),
    "not comparable without a reason": ({"comparable": False, "reason": "low_match_confidence"}, {"reason": None}),
    "comparable with a reason against it": ({}, {"reason": "differs_between_dates"}),
    "comparable value that nobody confirmed": ({}, {"confirmation": "not_confirmed"}),
    "no service with a value": ({"new_state": "no_service", "new_value": None}, {"new_value": 5}),
    "state that has no meaning": ({"new_state": "no_service", "new_value": None}, {"new_state": "other"}),
    "value without a number": ({}, {"new_value": None}),
    "negative value": ({}, {"new_value": -1}),
    "value without the dates it holds for": ({}, {"new_dates_holding": None}),
    "unknown value with dates": (
        {
            "comparable": False,
            "reason": "source_missing",
            "new_state": "unknown",
            "new_value": None,
            "new_dates_holding": None,
            "new_dates_total": None,
        },
        {"new_dates_holding": 5, "new_dates_total": 250},
    ),
    "value that holds on more dates than exist": ({}, {"new_dates_holding": 251}),
    "value that holds on no date": ({}, {"new_dates_holding": 0}),
}
EVERY_LINK = {
    "served on more dates than exist": {"new_dates_served": 251},
    "served on fewer dates than none": {"new_dates_served": -1},
    "year without dates": {"new_dates_served": 0, "new_trips": 0, "new_dates_total": 0},
    "served dates without a trip": {"new_trips": 0},
    "trips without a served date": {"new_dates_served": 0},
    "fewer trips than served dates": {"new_trips": 249},
    "served dates without a number of trips": {"new_trips": None, "new_linked_trips": None},
    "trips without the number over a link": {"new_linked_trips": None},
    "more trips over a link than trips": {"new_linked_trips": 4_501},
    "fewer trips over a link than none": {"new_linked_trips": -1},
    "trips of an unknown year": {"new_dates_served": None, "new_dates_total": None},
    "dates without a total": {"new_dates_total": None},
}


def mirrored(row):
    swap = {"old_": "new_", "new_": "old_"}
    return {swap.get(name[:4], name[:4]) + name[4:]: value for name, value in row.items()}


@pytest.mark.parametrize("case", REJECTED)
def test_rejects_the_false_row(rejects, case):
    rejects(*REJECTED[case])


@pytest.mark.parametrize("turn", [dict, mirrored])
@pytest.mark.parametrize("table", RESULTS)
@pytest.mark.parametrize("case", EVERY_RESULT)
def test_rejects_the_false_result_on_both_sides(rejects, table, case, turn):
    base, change = EVERY_RESULT[case]
    rejects(table, {**RESULTS[table], **turn(base)}, turn(change))


@pytest.mark.parametrize("turn", [dict, mirrored])
@pytest.mark.parametrize("case", EVERY_LINK)
def test_rejects_the_false_link_on_both_sides(rejects, case, turn):
    rejects("direct_destination", UNCLEAR, turn(EVERY_LINK[case]))


TOTALS = {"municipality_metric": TOTAL, "place_metric": JOURNEYS}
EVERY_TOTAL = {
    "zero that is no service": ({}, {"old_value": 0}),
    "total with a typical share": ({}, {"old_dates_holding": 240}),
    "total without the number of dates": ({}, {"old_dates_total": None}),
    "total over no dates": ({"old_state": "no_service", "old_value": None}, {"old_dates_total": 0}),
}


@pytest.mark.parametrize("turn", [dict, mirrored])
@pytest.mark.parametrize("table", TOTALS)
@pytest.mark.parametrize("case", EVERY_TOTAL)
def test_rejects_the_false_total_on_both_sides(rejects, table, case, turn):
    base, change = EVERY_TOTAL[case]
    rejects(table, {**TOTALS[table], **turn(base)}, turn(change))


TABLES = {
    "municipality": municipality(REF_DATE, 3),
    "municipality_crosswalk": {
        "old_bfs": 700,
        "new_bfs": 6831,
        "valid_from": dt.date(2026, 1, 1),
        "relation": "renumbered",
        **LINEAGE,
    },
    "municipal_status": OTHER_STATUS,
    "place": SINGEN,
    "stop_place": assigned("old", "A", "bfs:1"),
    "regional_centre": CENTRE,
    "time_band": EVENING,
    "municipality_line": serves(1, "bus"),
    **RESULTS,
    "direct_destination": DESTINATION,
}
SIDE_COLUMNS = {
    "old_value",
    "new_value",
    "old_dates_holding",
    "new_dates_holding",
    "old_dates_total",
    "new_dates_total",
    "reason",
}
OPTIONAL = {
    "place": {"bfs_nr"},
    **{table: SIDE_COLUMNS for table in RESULTS},
    "direct_destination": {"old_dates_served", "new_dates_served", "old_dates_total", "new_dates_total", "old_trips", "new_trips", "old_linked_trips", "new_linked_trips", "reason"},
}
VOCABULARY = {
    "relation",
    "kind",
    "basis",
    "scope",
    "day_type",
    "canton",
    "confirmation",
    "metric",
    "direction",
    "line_side",
    "old_state",
    "new_state",
    "status",
    "reason",
}
NOWHERE = {
    "comparison_id": "none",
    "ref_date": dt.date(2026, 1, 1),
    "bfs_nr": 99,
    "feed_id": "none",
    "stop_uid": "none",
    "line_uid": "none",
    "place_id": "bfs:99",
    "centre_place_id": "bfs:99",
    "band": "none",
    "source_file_hash": "b" * 64,
    "boundary_file_hash": "b" * 64,
}
DEFINED_HERE = {
    "municipality": {"bfs_nr", "ref_date"},
    "municipal_status": {"ref_date"},
    "place": {"bfs_nr", "ref_date", "place_id"},
    "time_band": {"band"},
    "municipality_line": {"line_uid"},
}


def accepted(con, table, changes):
    result = []
    for column, value in changes.items():
        row = {**TABLES[table], column: value}
        if column == "reason":
            row |= {"status": "not_comparable"} if table == "direct_destination" else {"comparable": False}
        con.execute("BEGIN")
        try:
            insert(con, table, row)
            result.append(column)
        except duckdb.ConstraintException:
            pass
        con.execute("ROLLBACK")
    return result


@pytest.mark.parametrize("table", TABLES)
def test_the_row_used_below_is_valid(con, table):
    insert(con, table, TABLES[table])


@pytest.mark.parametrize("table", TABLES)
def test_only_the_listed_columns_may_be_empty(con, table):
    columns = {name for name, *_ in con.execute(f"DESCRIBE {table}").fetchall()}
    required = columns - OPTIONAL.get(table, set())
    assert required <= set(TABLES[table])
    assert accepted(con, table, dict.fromkeys(sorted(required))) == []


@pytest.mark.parametrize("table", TABLES)
def test_an_unknown_word_is_refused(con, table):
    columns = {name for name, *_ in con.execute(f"DESCRIBE {table}").fetchall()}
    assert accepted(con, table, dict.fromkeys(sorted(VOCABULARY & columns), "other")) == []


@pytest.mark.parametrize("table", TABLES)
def test_a_reference_to_nothing_is_refused(con, table):
    columns = (NOWHERE.keys() & TABLES[table].keys()) - DEFINED_HERE.get(table, set())
    assert accepted(con, table, {column: NOWHERE[column] for column in sorted(columns)}) == []


@pytest.mark.parametrize("table", TABLES)
def test_the_same_key_is_refused_twice(con, table):
    insert(con, table, TABLES[table])
    with pytest.raises(duckdb.ConstraintException, match="Duplicate key"):
        insert(con, table, TABLES[table])


NEEDS_A_WHOLE_WORLD = {"departures", "destinations", "missing_result"}


def broken(con, name):
    return con.execute((CHECKS / f"l5_{name}.sql").read_text(encoding="utf-8")).fetchall()


@pytest.mark.parametrize("name", sorted({path.stem.removeprefix("l5_") for path in CHECKS.glob("l5_*.sql")} - NEEDS_A_WHOLE_WORLD))
def test_checks_are_silent_on_good_rows(good, name):
    assert broken(good, name) == []


def newer_edition(con):
    insert(con, "municipality", municipality(dt.date(2028, 4, 1)))


def unassigned_station(con):
    con.execute("DELETE FROM stop_place WHERE feed_id = 'new' AND stop_uid = 'B'")


def assigned_platform(con):
    insert(con, "stop_place", assigned("old", "A-1", "bfs:1"))


def station_of_another_feed(con):
    con.execute("INSERT INTO feed SELECT * REPLACE ('other' AS feed_id) FROM feed WHERE feed_id = 'old'")
    insert(con, "stop", {**stop("A"), "feed_id": "other"})
    insert(con, "stop_place", assigned("other", "A", "bfs:1"))


def moved_across_the_boundary(con):
    con.execute("UPDATE stop_place SET place_id = 'bfs:2' WHERE feed_id = 'new' AND stop_uid = 'A'")


def split_station(con):
    con.execute("UPDATE stop_match SET relation = 'split' WHERE old_uid = 'A'")
    moved_across_the_boundary(con)


def confirmed_by_a_distant_canton(con):
    for canton in ("TG", "GE"):
        insert(con, "line_confirmation", {
            "old_feed_id": "old", "old_line_uid": "bus", "draft_feed_id": "new", "confirmed_by": canton,
            "confirmed_on": dt.date(2027, 6, 1), "answer": "as_drafted", "has_replacement": False, "evidence_id": "ev1",
        })


def evidence_of_another_file(con):
    insert(con, "raw_file", {"file_hash": "b" * 64, "size_bytes": 10, "media_type": "application/zip"})
    con.execute(f"UPDATE evidence SET source_file_hash = '{'b' * 64}' WHERE side = 'new'")


def unstable_value(table):
    return lambda con: con.execute(f"UPDATE {table} SET new_dates_holding = 199 WHERE comparable AND new_dates_holding IS NOT NULL")


def total_called_unstable(con):
    con.execute("UPDATE municipality_metric SET comparable = false, reason = 'differs_between_dates' WHERE metric = 'stop_departures' AND comparable")


def reason_without_cause(con):
    con.execute("UPDATE municipality_metric SET old_dates_holding = 240 WHERE reason = 'differs_between_dates'")


def incomplete_line_calls_here(con):
    insert(con, "municipality_line", serves(1, "rail"))


def line_without_a_coverage_row(con):
    insert(con, "municipality_line", serves(1, "unlisted"))


def bus_shown_as_a_lift(con):
    insert(con, "interval_service", {**LIFT, "line_uid": "bus"})


def gondola(con):
    for table, row in runs_at_intervals("gondola", ["A", "T"]):
        insert(con, table, row)
    insert(con, "municipality_line", serves(1, "gondola"))


def incomplete_lift(con):
    gondola(con)
    insert(con, "interval_service", {**LIFT, "line_uid": "gondola"})


def new_lift(con, **change):
    insert(con, "municipality_line", serves(1, "chairlift", "new"))
    side = {"line_side": "new", "line_uid": "chairlift", "old_state": "no_service", "old_value": None}
    insert(con, "interval_service", {**LIFT, **side, **change})


def rail_calls_here_and_is_not_listed(con):
    insert(con, "call", {**call("t-rail", 2, "A")})


def linked_train_is_not_listed(con):
    link = {"feed_id": "old", "from_trip_uid": "t1", "to_trip_uid": "t-rail", "at_stop_uid": "B", "service_uid": "s1", "kind": "through", **LINEAGE}
    insert(con, "trip_link", link)


def new_line_is_not_listed(con):
    insert(con, "operator", {"feed_id": "new", "operator_id": "o1", "name": "Test", **LINEAGE})
    for table, row in line_with_a_trip("15", ["A", "B"], "new"):
        insert(con, table, row)


def listed_line_from_elsewhere(con):
    insert(con, "municipality_line", serves(1, "rail"))


def border_station(con):
    for bfs_nr, canton in ((3, "LU"), (4, "BE")):
        insert(con, "municipality", municipality(REF_DATE, bfs_nr, canton))
        insert(con, "place", municipal_place(bfs_nr, canton))
        insert(con, "canton_procedure", procedure("regional", canton))
        insert(con, "canton_procedure", procedure("long_distance", canton))
    insert(con, "stop", stop("St. Urban"))
    insert(con, "stop_place", assigned("old", "St. Urban", "bfs:4"))
    for table, row in line_with_a_trip("S12", ["St. Urban", "K"]):
        insert(con, table, row)
    insert(con, "municipality_line", serves(4, "S12"))


def border_station_counted_for_the_village(con):
    border_station(con)
    con.execute("DELETE FROM municipality_line WHERE line_uid = 'S12'")
    insert(con, "municipality_line", serves(3, "S12"))


def border_station_without_its_own_canton(con):
    border_station(con)
    con.execute("DELETE FROM canton_procedure WHERE canton = 'BE'")


def called(confirmation, table):
    return lambda con: con.execute(f"UPDATE {table} SET confirmation = '{confirmation}'")


def two_final_timetables(confirmation):
    def change(con):
        insert(con, "feed", feed("later", 2028, "final"))
        insert(con, "comparison", {**OTHER_COMPARISON, "comparison_id": "c3", "old_feed_id": "old", "new_feed_id": "later"})
        insert(con, "coverage", {**COVERAGE, "comparison_id": "c3", "old_line_uid": "bus"})
        insert(con, "municipal_status", {**STATUS, "comparison_id": "c3"})
        insert(con, "municipality_line", {**serves(1, "bus"), "comparison_id": "c3"})
        insert(con, "municipality_metric", {**METRIC, "comparison_id": "c3", "confirmation": confirmation})

    return change


def municipality_without_a_line(con):
    con.execute("DELETE FROM interval_service")
    con.execute("DELETE FROM municipality_line WHERE bfs_nr = 1")


def confirmation_is_not_shown(con):
    con.execute("UPDATE municipality_metric SET confirmation = 'not_confirmed' WHERE reason = 'differs_between_dates'")


def reason_that_l4_does_not_give(con):
    con.execute("UPDATE municipality_metric SET reason = 'outside_draft_coverage' WHERE bfs_nr = 2")


def unconfirmed_without_an_open_line(con):
    con.execute("UPDATE municipality_metric SET comparable = false, reason = 'unconfirmed' WHERE metric = 'last_departure'")


def missing_evidence(con):
    con.execute("DELETE FROM evidence WHERE side = 'new'")


def after_midnight_on_the_wrong_day(table, metric):
    return lambda con: con.execute(f"UPDATE {table} SET new_value = 900 WHERE metric = '{metric}'")


def one_day_too_late(con):
    con.execute("UPDATE municipality_metric SET new_value = 97200 WHERE metric = 'last_departure'")


def procedure_of_last_year(con):
    con.execute("UPDATE canton_procedure SET timetable_year = 2027")


def canton_without_a_procedure(con):
    con.execute("DELETE FROM canton_procedure WHERE line_scope = 'long_distance'")


PLANTED = {
    "a newer edition was in force": ("status_date", newer_edition, 1),
    "a station has no place": ("unassigned_stop", unassigned_station, 1),
    "a platform is assigned on its own": ("unassigned_stop", assigned_platform, 1),
    "a station belongs to a third feed": ("unassigned_stop", station_of_another_feed, 1),
    "a stop moved 40 m across the boundary": ("joint_stop", moved_across_the_boundary, 1),
    "a split station is counted for the municipality next to it": ("joint_stop", split_station, 1),
    "a bus is shown as a lift": ("interval_line", bus_shown_as_a_lift, 1),
    "a canton confirms a line that never stops there": ("confirming_canton", confirmed_by_a_distant_canton, 1),
    "a value points to a row of another file": ("evidence", evidence_of_another_file, 6),
    "an unstable municipal value is comparable": ("date_share", unstable_value("municipality_metric"), 1),
    "a total is called unstable": ("date_share", total_called_unstable, 1),
    "an unstable place value is comparable": ("date_share", unstable_value("place_metric"), 1),
    "an unstable wait is comparable": ("date_share", unstable_value("place_wait"), 1),
    "an unstable lift is comparable": ("date_share", unstable_value("interval_service"), 1),
    "a stable value is called unstable": ("date_share", reason_without_cause, 1),
    "an incomplete line serves the municipality": ("line_coverage", incomplete_line_calls_here, 14),
    "a line has no coverage row": ("line_coverage", line_without_a_coverage_row, 14),
    "a lift is missing from the draft": ("line_coverage", incomplete_lift, 2),
    "a new lift in a draft is called confirmed": ("line_coverage", new_lift, 1),
    "a line calls here and is not listed": ("municipality_line", rail_calls_here_and_is_not_listed, 1),
    "a through train continues as a line that is not listed": ("municipality_line", linked_train_is_not_listed, 1),
    "a line that is new in the draft is not listed": ("municipality_line", new_line_is_not_listed, 2),
    "a listed line does not call here": ("municipality_line", listed_line_from_elsewhere, 1),
    "a border station is counted for the village next to it": ("municipality_line", border_station_counted_for_the_village, 2),
    "a municipal number of a draft is called final": ("line_coverage", called("final", "municipality_metric"), 4),
    "a place number of a draft is called final": ("line_coverage", called("final", "place_metric"), 2),
    "a wait of a draft is called final": ("line_coverage", called("final", "place_wait"), 1),
    "a lift of a draft is called final": ("line_coverage", called("final", "interval_service"), 1),
    "a link of a draft is called final": ("line_coverage", called("final", "direct_destination"), 2),
    "a total is confirmed although one line is open": ("line_coverage", called("confirmed", "municipality_metric"), 1),
    "a confirmation does not reach the page": ("line_coverage", confirmation_is_not_shown, 1),
    "a draft without a line in the municipality is called confirmed": ("line_coverage", municipality_without_a_line, 8),
    "two final timetables need a confirmation": ("line_coverage", two_final_timetables("confirmed"), 1),
    "a reason that L4 does not give": ("line_coverage", reason_that_l4_does_not_give, 1),
    "unconfirmed although every line is confirmed": ("line_coverage", unconfirmed_without_an_open_line, 1),
    "a shown value has no source row": ("evidence", missing_evidence, 6),
    "a departure at 00:15 is counted on the next day": ("clock_value", after_midnight_on_the_wrong_day("municipality_metric", "last_departure"), 1),
    "a direct trip at 00:15 is counted on the next day": ("clock_value", after_midnight_on_the_wrong_day("place_metric", "last_direct"), 1),
    "a lift that opens before the day starts": ("clock_value", after_midnight_on_the_wrong_day("interval_service", "operating_start"), 1),
    "a departure lies after the end of the day": ("clock_value", one_day_too_late, 1),
    "the procedure is from another year": ("comment_canton", procedure_of_last_year, 2),
    "the canton of a border station is missing": ("comment_canton", border_station_without_its_own_canton, 2),
    "nobody receives the comment": ("comment_canton", canton_without_a_procedure, 1),
}


@pytest.mark.parametrize("case", PLANTED)
def test_check_finds_the_planted_error(good, case):
    name, plant, rows = PLANTED[case]
    plant(good)
    assert len(broken(good, name)) == rows


def edition_after_publication(con):
    insert(con, "municipality", municipality(dt.date(2028, 6, 1)))


def real_move(con):
    insert(con, "stop", stop("C"))
    insert(con, "stop", {**stop("C"), "feed_id": "new", "e_lv95": 2_690_400.0})
    insert(con, "stop_place", assigned("old", "C", "bfs:1"))
    insert(con, "stop_place", assigned("new", "C", "bfs:2"))
    insert(con, "stop_match", matched("C", "moved"))


def quarter_past_midnight(con):
    con.execute("UPDATE municipality_metric SET new_value = 87300 WHERE metric = 'last_departure'")


def bus_on_one_weekday(con):
    con.execute("UPDATE direct_destination SET old_dates_served = 50, new_dates_served = 1 WHERE status = 'kept'")


def lost_link(con):
    con.execute("UPDATE direct_destination SET status = 'lost', new_dates_served = 0, new_trips = 0 WHERE status = 'kept'")


def new_link(con):
    con.execute("UPDATE direct_destination SET status = 'gained', old_dates_served = 0, old_trips = 0 WHERE status = 'kept'")


def new_lift_that_waits(con):
    new_lift(con, **OPEN, reason="unconfirmed")


def lift_outside_the_draft(con):
    gondola(con)
    insert(con, "interval_service", {**LIFT, **OPEN, "line_uid": "gondola", "reason": "outside_draft_coverage"})


def new_lift_with_the_id_of_a_missing_one(con):
    lift_outside_the_draft(con)
    insert(con, "municipality_line", serves(1, "gondola", "new"))
    insert(con, "interval_service", {**LIFT, **OPEN, "line_side": "new", "line_uid": "gondola", "reason": "unconfirmed"})


ALLOWED = {
    "a link that is gone on all dates": ("date_share", lost_link),
    "a link that is new": ("date_share", new_link),
    "a lift marked as outside the draft": ("line_coverage", lift_outside_the_draft),
    "a border station that belongs to the other canton": ("municipality_line", border_station),
    "a border station with both cantons": ("comment_canton", border_station),
    "a new lift with the id of a missing one": ("line_coverage", new_lift_with_the_id_of_a_missing_one),
    "two final timetables": ("line_coverage", two_final_timetables("final")),
    "an edition from after the publication": ("status_date", edition_after_publication),
    "a stop that moved 400 m": ("joint_stop", real_move),
    "a last departure at 00:15": ("clock_value", quarter_past_midnight),
    "a lift that is new": ("line_coverage", new_lift_that_waits),
    "a link that remains on one date only": ("date_share", bus_on_one_weekday),
}


@pytest.mark.parametrize("case", ALLOWED)
def test_check_leaves_the_correct_case_alone(good, case):
    name, change = ALLOWED[case]
    change(good)
    assert broken(good, name) == []


REASON = {
    "unconfirmed": "unconfirmed",
    "replacement_not_in_draft": "replacement_not_in_draft",
    "trips_may_be_missing": "trips_may_be_missing",
    "absent_voluntary": "outside_draft_coverage",
    "absent_unexplained": "outside_draft_coverage",
    "line_match_uncertain": "low_match_confidence",
}


def test_every_coverage_status_has_its_reason(good):
    (rule,) = good.execute(
        "SELECT constraint_text FROM duckdb_constraints() WHERE table_name = 'coverage' AND constraint_text LIKE '%IN (%'"
    ).fetchone()
    statuses = set(re.findall(r"'([a-z_]+)'", rule)) - {"complete"}
    assert statuses <= REASON.keys()
    for number, status in enumerate(sorted(statuses), 3):
        place = {"bfs_nr": number, "metric": "last_departure"}
        insert(good, "municipality", municipality(REF_DATE, number))
        insert(good, "coverage", {**COVERAGE, "old_line_uid": status, "status": status})
        insert(good, "municipality_line", serves(number, status))
        insert(good, "municipality_metric", {**METRIC, **OPEN, **place, "reason": REASON[status]})
        assert broken(good, "line_coverage") == []
        for other in set(REASON.values()) - {REASON[status], "low_match_confidence"}:
            wrong = {**METRIC, **OPEN, **place, "metric": "first_departure", "reason": other}
            insert(good, "municipality_metric", wrong)
            assert [row[0] for row in broken(good, "line_coverage")] == ["reason_differs_from_l4"]
            good.execute("DELETE FROM municipality_metric WHERE bfs_nr = ? AND metric = 'first_departure'", [number])


def in_totals(con, line_uid):
    query = "SELECT in_totals FROM municipality_line_coverage WHERE comparison_id = 'c1' AND bfs_nr = 1 AND line_uid = ?"
    return con.execute(query, [line_uid]).fetchall()


def renamed_lift(con, relation="renumbered"):
    insert(con, "operator", {"feed_id": "new", "operator_id": "o1", "name": "Test", **LINEAGE})
    for table, row in runs_at_intervals("cabin", ["A", "B"], "new"):
        insert(con, table, row)
    pair = {"comparison_id": "c1", "old_uid": "bus", "new_uid": "cabin"}
    insert(con, "line_candidate", {**pair, "segment_overlap": 1.0, "shared_trips": 0, "same_operator": True})
    insert(con, "line_match", {
        **pair, "relation": relation, "method": "overlap", "certain": True, "confidence": 1.0, "evidence_id": "ev1",
    })


def test_only_an_interval_in_a_timetable_takes_a_line_out_of_the_totals(good):
    assert in_totals(good, "lift") == [(False,)]
    assert in_totals(good, "bus") == [(True,)]
    bus_shown_as_a_lift(good)
    assert in_totals(good, "bus") == [(True,)]
    renamed_lift(good)
    assert in_totals(good, "bus") == [(False,)]


def test_an_interval_of_another_comparison_changes_nothing(good):
    good.execute("DELETE FROM trip_frequency")
    assert in_totals(good, "lift") == [(True,)]
    insert(good, "feed", feed("later", 2028, "final"))
    insert(good, "comparison", {**OTHER_COMPARISON, "comparison_id": "c3", "old_feed_id": "later", "new_feed_id": "old"})
    insert(good, "operator", {"feed_id": "later", "operator_id": "o1", "name": "Test", **LINEAGE})
    for uid in ("A", "T"):
        insert(good, "stop", {**stop(uid), "feed_id": "later"})
    for table, row in runs_at_intervals("lift", ["A", "T"], "later"):
        insert(good, table, row)
    assert in_totals(good, "lift") == [(True,)]


def test_only_a_consultation_needs_a_canton(good):
    insert(good, "municipal_status", OTHER_STATUS)
    assert broken(good, "comment_canton") == []


def test_every_check_has_a_planted_error():
    names = {name for name, _, _ in PLANTED.values()} | NEEDS_A_WHOLE_WORLD | {"event_without_place"}
    assert names == {path.stem.removeprefix("l5_") for path in CHECKS.glob("l5_*.sql")}
