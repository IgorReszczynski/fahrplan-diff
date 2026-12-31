import datetime as dt
import random

import duckdb
import pytest
from conftest import CONTRACTS, LINEAGE, feed, insert, stop, trip

CHECKS = CONTRACTS / "checks"
CALL = {
    "feed_id": "old",
    "trip_uid": "t1",
    "seq": 0,
    "stop_uid": "A",
    "arr_s": 90_000,
    "dep_s": 90_060,
    "can_board": True,
    "can_alight": True,
    "on_request": "unknown",
    **LINEAGE,
}
LINK = {
    "feed_id": "old",
    "from_trip_uid": "t1",
    "to_trip_uid": "t2",
    "at_stop_uid": "B",
    "service_uid": "s1",
    "kind": "split",
    **LINEAGE,
}
FREQUENCY = {
    "feed_id": "old",
    "trip_uid": "t1",
    "start_s": 30_600,
    "end_s": 61_200,
    "headway_s": 60,
    "exact": False,
    **LINEAGE,
}
PLATFORM = {**stop("P"), "level": "platform", "parent_uid": "A"}

CALL_PLATFORM = {"feed_id": "old", "trip_uid": "t1", "seq": 0, "service_uid": "s1", "platform_uid": "P", **LINEAGE}
SAME_TIMETABLE = {"feed_a": "new", "feed_b": "old", "basis": "test"}

REJECTED = {
    "departure before arrival": ("call", CALL, {"dep_s": 89_999}),
    "boarding without a departure time": ("call", CALL, {"dep_s": None}),
    "alighting without an arrival time": ("call", CALL, {"arr_s": None}),
    "call at an unknown stop": ("call", CALL, {"stop_uid": "X"}),
    "call without a source row": ("call", CALL, {"source_row_ref": None}),
    "stop of an unknown level": ("stop", stop("C"), {"level": "quay"}),
    "platform without its station": ("stop", PLATFORM, {"parent_uid": None}),
    "platform identifier on a station": ("stop", stop("C"), {"platform_sloid": "ch:1:sloid:3000:501:33"}),
    "route point instead of a stop": ("stop", {**stop("C"), "stop_number": 8503000}, {"stop_number": 174}),
    "operator identifier without its prefix": (
        "operator",
        {"feed_id": "old", "operator_id": "o2", "name": "Test", "sboid": "ch:1:sboid:100612", **LINEAGE},
        {"sboid": "100612"},
    ),
    "country as a word": ("stop", stop("C"), {"country": "Schweiz"}),
    "line identifier from another register": (
        "line",
        {
            "feed_id": "old",
            "line_uid": "l2",
            "operator_id": "o1",
            "public_name": "R56",
            "mode": "rail",
            "slnid": "ch:1:slnid:1024410",
            **LINEAGE,
        },
        {"slnid": "ch:1:sloid:1024410"},
    ),
    "journey identifier without its operator": (
        "trip",
        {**trip("t3"), "sjyid": "ch:1:sjyid:100001:2-002"},
        {"sjyid": "ch:1:sjyid:2-002"},
    ),
    "same timetable declared twice in both orders": (
        "same_timetable",
        SAME_TIMETABLE,
        {"feed_a": "old", "feed_b": "new"},
    ),
    "unknown word for a stop on request": ("call", CALL, {"on_request": "maybe"}),
    "trip that continues as itself": ("trip_link", LINK, {"to_trip_uid": "t1"}),
    "operation that ends before it starts": ("trip_frequency", FREQUENCY, {"end_s": 30_600}),
}

STATION_SLOIDS = ["ch:1:sloid:3000", "ch:1:sloid:10", "ch:1:sloid:1100079", "ch:1:sloid:1401761"]
PLATFORM_SLOIDS = [
    "ch:1:sloid:3000:501:33",
    "ch:1:sloid:1104775:1:1",
    "ch:1:sloid:1401761::1",
    "ch:1:sloid:3677:0:",
    "ch:1:sloid:94562:0:A",
]
NO_SLOIDS = [
    "missingSLOID",
    "missingSLOID_5457076",
    "8014228_gen:missingSLOID_pf:10",
    "ch:1:sloid:1100863_gen:missingSLOID_pf:8",
    "ch:1:sloid:10_gen:ch:1:sloid:10:3:6_pf:6AB",
    "Parentch:1:sloid:10",
    "ParentmissingSLOID_8302589",
    "Parent8503000",
    "8503000:0:22",
    "8011121",
    "ch:1:sloid:",
    "ch:1:sloid:3000::",
    "",
]

LINE = {"feed_id": "old", "line_uid": "l2", "operator_id": "o1", "public_name": "2", "mode": "bus", **LINEAGE}
PATTERN = {
    "feed_id": "old",
    "pattern_uid": "p2",
    "line_uid": "bus",
    "direction": "0",
    "stop_sequence": ["A", "B"],
    "pipeline_version": "test",
}
REFERENCES = {
    "feed": (feed("third", 2027, "final"), {"source_file_hash": "f" * 64}),
    "operator": ({"feed_id": "old", "operator_id": "o2", "name": "Test", **LINEAGE}, {"feed_id": "none"}),
    "stop": (PLATFORM, {"parent_uid": "none"}),
    "line": (LINE, {"operator_id": "none"}),
    "line_fahrplanfeld": (
        {"feed_id": "old", "line_uid": "bus", "fahrplanfeld": "80.921", **LINEAGE},
        {"line_uid": "none"},
    ),
    "pattern": (PATTERN, {"line_uid": "none"}),
    "trip": (trip("t3"), {"pattern_uid": "none"}),
    "trip_frequency": (FREQUENCY, {"trip_uid": "none"}),
    "trip_link": (LINK, {"from_trip_uid": "none", "to_trip_uid": "none", "at_stop_uid": "none"}),
    "call": (CALL, {"trip_uid": "none", "stop_uid": "none"}),
    "call_platform": (CALL_PLATFORM, {"seq": 1, "platform_uid": "none"}),
    "service_day": (
        {"feed_id": "old", "service_uid": "s1", "date": dt.date(2027, 3, 1), **LINEAGE},
        {"feed_id": "none"},
    ),
    "same_timetable": (SAME_TIMETABLE, {"feed_a": "none", "feed_b": "older"}),
}
OUT_OF_RANGE = {
    "feed": (
        feed("third", 2027, "final"),
        {"kind": "preview", "format": "csv", "valid_to": dt.date(2020, 1, 1)},
    ),
    "stop": (PLATFORM, {"level": "sector"}),
    "pattern": (PATTERN, {"stop_sequence": ["A"]}),
    "trip_frequency": (FREQUENCY, {"start_s": -1, "headway_s": 0}),
    "trip_link": (LINK, {"kind": "maybe"}),
    "call": (CALL, {"seq": -1, "arr_s": -1}),
}

DAYS = [dt.date(2027, 3, 1), dt.date(2027, 3, 2)]


@pytest.mark.parametrize("case", REJECTED)
def test_rejects_the_false_row(rejects, case):
    rejects(*REJECTED[case])


@pytest.mark.parametrize("table", REFERENCES)
def test_rejects_a_reference_to_nothing(con, table):
    row, changes = REFERENCES[table]
    if table == "call_platform":
        insert(con, "stop", PLATFORM)
        insert(con, "call", CALL)
    for column, value in changes.items():
        with pytest.raises(duckdb.ConstraintException, match="foreign key"):
            insert(con, table, {**row, column: value})
    insert(con, table, row)


def test_rejects_a_stop_of_an_unknown_feed(con):
    with pytest.raises(duckdb.ConstraintException, match="foreign key"):
        insert(con, "stop", {**stop("C"), "feed_id": "none"})


@pytest.mark.parametrize("table", OUT_OF_RANGE)
def test_rejects_a_value_out_of_range(con, table):
    row, changes = OUT_OF_RANGE[table]
    for column, value in changes.items():
        with pytest.raises(duckdb.ConstraintException):
            insert(con, table, {**row, column: value})
    insert(con, table, row)


def test_rejects_a_departure_before_the_service_day(con):
    with pytest.raises(duckdb.ConstraintException):
        insert(con, "call", {**CALL, "arr_s": None, "dep_s": -1, "can_alight": False})


@pytest.mark.parametrize("sjyid", ["ch:1:sjyid:100007:plan:1048", "ch:1:sjyid:AT817000:25862-001", "CH:1:sjyid:100019:plan:2810eb6d-427d-4cd3-89d2-6b07a2891cb0"])
def test_accepts_the_real_journey_identifier(con, sjyid):
    insert(con, "trip", {**trip("t3"), "sjyid": sjyid})


@pytest.mark.parametrize("sboid", ["ch:1:sboid:100612", "ch:2:sboid:DEsbg034", "ch:2:sboid:FR87_DIB"])
def test_accepts_the_real_operator_identifier(con, sboid):
    insert(con, "operator", {"feed_id": "old", "operator_id": "o2", "name": "Test", "sboid": sboid, **LINEAGE})


def test_one_train_can_split_into_two(con):
    insert(con, "trip", trip("t3"))
    insert(con, "trip_link", LINK)
    insert(con, "trip_link", {**LINK, "to_trip_uid": "t3"})
    assert con.execute("SELECT count(*) FROM trip_link WHERE from_trip_uid = 't1'").fetchone() == (2,)


@pytest.mark.parametrize("sloid", STATION_SLOIDS)
def test_accepts_the_real_station_identifier(con, sloid):
    insert(con, "stop", {**stop("C"), "station_sloid": sloid})


@pytest.mark.parametrize("sloid", PLATFORM_SLOIDS)
def test_accepts_the_real_platform_identifier(con, sloid):
    insert(con, "stop", {**PLATFORM, "platform_sloid": sloid})


@pytest.mark.parametrize("sloid", NO_SLOIDS)
def test_rejects_what_is_no_official_identifier(con, sloid):
    for column in ("station_sloid", "platform_sloid"):
        with pytest.raises(duckdb.ConstraintException):
            insert(con, "stop", {**PLATFORM, column: sloid})


def test_the_two_identifier_columns_cannot_be_swapped(con):
    for column, sloid in (("station_sloid", "ch:1:sloid:3000:501:33"), ("platform_sloid", "ch:1:sloid:3000")):
        with pytest.raises(duckdb.ConstraintException):
            insert(con, "stop", {**PLATFORM, column: sloid})


def timetable(feed_id, prefix="", one_service_per_day=False, shift=0):
    base = {**LINEAGE, "feed_id": feed_id}
    uid = prefix.__add__
    services = {uid(f"s{n}"): [day] for n, day in enumerate(DAYS)} if one_service_per_day else {uid("s"): DAYS}
    rows = [
        ("feed", {**feed(feed_id, 2027, "final"), "schema_date": dt.date(2026, 6, 17)}),
        ("operator", {**base, "operator_id": "11", "name": "Test"}),
        ("line", {**base, "line_uid": uid("l"), "operator_id": "11", "public_name": "S1", "mode": "rail"}),
    ]
    for number in (8503000, 8506000, 8506302):
        station = {"feed_id": feed_id, "stop_uid": uid(str(number)), "stop_number": number}
        rows.append(("stop", {**stop(""), **station, "station_sloid": f"ch:1:sloid:{number - 8500000}"}))
        rows.append(
            ("stop", {**stop(""), **station, "stop_uid": uid(f"{number}/1"), "level": "platform", "parent_uid": uid(str(number))})
        )
    legs = {
        "a": [(8503000, None, 21_600), (8506000, 22_800, None)],
        "b": [(8506000, None, 23_000), (8506302, 25_000 + shift, None)],
    }
    for service_uid, days in services.items():
        rows += [("service_day", {**base, "service_uid": service_uid, "date": day}) for day in days]
    for leg, calls in legs.items():
        stops = [uid(str(number)) for number, _, _ in calls]
        pattern = {"feed_id": feed_id, "pattern_uid": uid(f"p{leg}"), "line_uid": uid("l"), "direction": "0"}
        rows.append(("pattern", {**pattern, "stop_sequence": stops, "pipeline_version": "test"}))
        for service_uid in services:
            trip_uid = f"{leg}/{service_uid}"
            rows.append(("trip", {**base, "trip_uid": trip_uid, "pattern_uid": uid(f"p{leg}"), "service_uid": service_uid}))
            for seq, (number, arr_s, dep_s) in enumerate(calls):
                times = {"arr_s": arr_s, "dep_s": dep_s, "can_board": dep_s is not None, "can_alight": arr_s is not None}
                rows.append(
                    ("call", {**base, "trip_uid": trip_uid, "seq": seq, "stop_uid": uid(str(number)), **times, "on_request": "no"})
                )
    for service_uid in services:
        link = {"from_trip_uid": f"a/{service_uid}", "to_trip_uid": f"b/{service_uid}", "service_uid": service_uid}
        rows.append(("trip_link", {**base, **link, "at_stop_uid": uid("8506000"), "kind": "through"}))
    return rows


def load(con, rows):
    for table, row in rows:
        insert(con, table, row)


def broken(con, name):
    cursor = con.execute((CHECKS / f"l2_{name}.sql").read_text(encoding="utf-8"))
    columns = [column[0] for column in cursor.description]
    rows = [dict(zip(columns, row, strict=True)) for row in cursor.fetchall()]
    return [row for row in rows if row.get("feed_id", "x") == "x"]


def second_successor(con):
    load(con, [("trip", {**LINEAGE, "feed_id": "x", "trip_uid": "c", "pattern_uid": "pb", "service_uid": "s"})])
    link = {"feed_id": "x", "from_trip_uid": "a/s", "to_trip_uid": "c", "at_stop_uid": "8506000", "service_uid": "s"}
    insert(con, "trip_link", {**LINK, **link})


def second_predecessor(con):
    load(con, [("trip", {**LINEAGE, "feed_id": "x", "trip_uid": "c", "pattern_uid": "pa", "service_uid": "s"})])
    link = {"feed_id": "x", "from_trip_uid": "c", "to_trip_uid": "b/s", "at_stop_uid": "8506000", "service_uid": "s"}
    insert(con, "trip_link", {**LINK, **link, "kind": "join"})


def call_at_platform(con):
    row = {"feed_id": "x", "trip_uid": "a/s", "seq": 2, "stop_uid": "8506000/1", "arr_s": 23_000, "dep_s": 23_000}
    insert(con, "call", {**CALL, **row})


def foreign_platform(con):
    row = {"feed_id": "x", "trip_uid": "a/s", "seq": 0, "service_uid": "s", "platform_uid": "8506000/1"}
    insert(con, "call_platform", {**LINEAGE, **row})


def wrong_station_identifier(con):
    insert(con, "stop", {**stop("C"), "feed_id": "x", "stop_number": 8503001, "station_sloid": "ch:1:sloid:3000"})


BOARDABLE = "UPDATE call SET can_board = true, dep_s = arr_s WHERE feed_id = 'x' AND trip_uid = 'a/s' AND seq = 1"

PLANTED = {
    "a call is missing": ("calls_equal_pattern", "DELETE FROM call WHERE feed_id = 'x' AND trip_uid = 'a/s' AND seq = 0"),
    "a trip has no calls": ("calls_equal_pattern", "DELETE FROM call WHERE feed_id = 'x' AND trip_uid = 'a/s'"),
    "the terminus counts as a departure": (
        "last_call_boardable",
        "UPDATE call SET can_board = true, dep_s = arr_s WHERE feed_id = 'x' AND trip_uid = 'b/s' AND seq = 1",
    ),
    "both sides of a continuation are boardable": ("departure_counted_twice", BOARDABLE),
    "the next stop is reached before the last": (
        "times_decrease",
        "UPDATE call SET arr_s = 21599 WHERE feed_id = 'x' AND trip_uid = 'a/s' AND seq = 1",
    ),
    "a service has no date": ("service_without_date", "DELETE FROM service_day WHERE feed_id = 'x'"),
    "a service runs outside the feed": (
        "service_without_date",
        "UPDATE feed SET valid_from = '2027-04-01' WHERE feed_id = 'x'",
    ),
    "a platform is the parent of a platform": (
        "parent_chain",
        "UPDATE stop SET parent_uid = '8506000/1' WHERE feed_id = 'x' AND stop_uid = '8503000/1'",
    ),
    "the number and the identifier name two stations": ("station_sloid_number", wrong_station_identifier),
    "a split with one successor": ("trip_link_kind", "UPDATE trip_link SET kind = 'split' WHERE feed_id = 'x'"),
    "a through link with two successors": ("trip_link_kind", second_successor),
    "a join with one predecessor": ("trip_link_kind", "UPDATE trip_link SET kind = 'join' WHERE feed_id = 'x'"),
    "a through link with two predecessors": ("trip_link_kind", second_predecessor),
    "a feed without a schema date": (
        "feed_without_schema_date",
        "UPDATE feed SET schema_date = NULL WHERE feed_id = 'x'",
    ),
    "a call at a platform": ("call_level", call_at_platform),
    "a platform of another station": ("call_level", foreign_platform),
}


@pytest.mark.parametrize("case", PLANTED)
def test_the_check_finds_the_planted_error(con, case):
    name, plant = PLANTED[case]
    load(con, timetable("x"))
    assert broken(con, name) == []
    plant(con) if callable(plant) else con.execute(plant)
    assert broken(con, name) != []


def test_a_continuation_must_cover_every_date_of_a_boardable_last_call(con):
    load(con, timetable("x"))
    con.execute(BOARDABLE)
    assert broken(con, "last_call_boardable") == []
    insert(con, "service_day", {**LINEAGE, "feed_id": "x", "service_uid": "one day", "date": DAYS[0]})
    con.execute("UPDATE trip_link SET service_uid = 'one day' WHERE feed_id = 'x'")
    assert [row["dates_without_continuation"] for row in broken(con, "last_call_boardable")] == [1]


def test_a_continuation_at_another_stop_does_not_count(con):
    load(con, timetable("x"))
    con.execute(BOARDABLE)
    con.execute("UPDATE trip_link SET at_stop_uid = '8503000' WHERE feed_id = 'x'")
    assert len(broken(con, "last_call_boardable")) == 1


@pytest.mark.parametrize(
    "table", ["operator", "stop", "line", "trip", "trip_frequency", "trip_link", "call", "call_platform", "service_day"]
)
def test_every_row_names_the_file_of_its_feed(con, table):
    load(con, timetable("x"))
    insert(con, "trip_frequency", {
        **LINEAGE, "feed_id": "x", "trip_uid": "a/s", "start_s": 21_600, "end_s": 25_200, "headway_s": 900, "exact": True,
    })
    platform = {"feed_id": "x", "trip_uid": "a/s", "seq": 0, "service_uid": "s", "platform_uid": "8503000/1"}
    insert(con, "call_platform", {**LINEAGE, **platform})
    assert broken(con, "row_of_another_file") == []
    unused = "AND stop_uid = '8506302/1'" if table == "stop" else ""
    con.execute(f"UPDATE {table} SET source_file_hash = 'typed in by hand' WHERE feed_id = 'x' {unused}")
    assert {row["source"] for row in broken(con, "row_of_another_file")} == {table}


@pytest.mark.parametrize("change, reported", [({}, 0), ({"kind": "draft"}, 1), ({"timetable_year": 2028}, 1), ({"format": "hrdf"}, 1)], ids=str)
def test_one_file_cannot_play_two_roles(con, change, reported):
    con.execute("DELETE FROM coverage; DELETE FROM comparison")
    con.execute("DELETE FROM feed WHERE feed_id = 'new'")
    insert(con, "feed", {**feed("again", 2027, "final"), **change})
    assert len(broken(con, "one_file_one_role")) == reported


def test_every_check_file_has_a_planted_error():
    tested = {name for name, _ in PLANTED.values()} | {"same_timetable_differs", "row_of_another_file", "one_file_one_role"}
    assert tested == {path.stem.removeprefix("l2_") for path in CHECKS.glob("l2_*.sql")}


def pair(con, **change):
    load(con, timetable("x"))
    second = timetable("y", prefix="other ", **change)
    first_tables = [row for row in second if row[0] in ("feed", "operator", "line", "pattern", "trip", "service_day")]
    stops = [row for row in second if row[0] == "stop"]
    calls = [row for row in second if row[0] == "call"]
    random.Random(1).shuffle(calls)
    links = [row for row in second if row[0] == "trip_link"]
    load(con, first_tables + stops + calls + links)
    insert(con, "same_timetable", {"feed_a": "x", "feed_b": "y", "basis": "test"})


@pytest.mark.parametrize("one_service_per_day", [False, True])
def test_two_exports_agree_whatever_their_keys_services_and_row_order(con, one_service_per_day):
    pair(con, one_service_per_day=one_service_per_day)
    assert con.execute("SELECT count(*) FROM journey_day WHERE feed_id = 'y'").fetchone() == (4,)
    assert broken(con, "same_timetable_differs") == []


def test_one_minute_between_two_exports_is_found_on_every_date(con):
    pair(con, shift=60)
    rows = broken(con, "same_timetable_differs")
    assert sorted((row["date"], row["journeys_a"], row["journeys_b"]) for row in rows) == [
        (day, *side) for day in DAYS for side in ((0, 1), (1, 0))
    ]


def test_a_doubled_journey_between_two_exports_is_found(con):
    pair(con)
    con.execute("INSERT INTO trip SELECT * REPLACE ('copy' AS trip_uid) FROM trip WHERE feed_id = 'y' AND trip_uid LIKE 'a/%'")
    con.execute("INSERT INTO call SELECT * REPLACE ('copy' AS trip_uid) FROM call WHERE feed_id = 'y' AND trip_uid LIKE 'a/%'")
    rows = broken(con, "same_timetable_differs")
    assert [(row["journeys_a"], row["journeys_b"]) for row in rows] == [(1, 2), (1, 2)]


def test_a_stop_without_boarding_in_one_export_is_found(con):
    pair(con)
    con.execute("UPDATE call SET can_board = false WHERE feed_id = 'y' AND trip_uid LIKE 'a/%' AND seq = 0")
    assert {row["date"] for row in broken(con, "same_timetable_differs")} == set(DAYS)
