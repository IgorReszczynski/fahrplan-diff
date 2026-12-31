import datetime as dt
from pathlib import Path

import duckdb
import pytest

CONTRACTS = Path(__file__).parents[2] / "contracts"
ORDER = ["l0_raw", "l2_canonical", "l3_identity", "l4_changes", "l5_municipal", "outcomes"]
FILE_HASH = "a" * 64
LINEAGE = {"source_file_hash": FILE_HASH, "source_row_ref": "stop_times.txt:2", "pipeline_version": "test"}
MATCH = {
    "comparison_id": "c1",
    "old_uid": "A",
    "new_uid": "A",
    "relation": "same",
    "confidence": 1.0,
    "evidence_id": "ev1",
}


def feed(feed_id, year, kind):
    return {
        "feed_id": feed_id,
        "timetable_year": year,
        "kind": kind,
        "format": "gtfs",
        "valid_from": dt.date(year - 1, 12, 13),
        "valid_to": dt.date(year, 12, 11),
        "source_file_hash": FILE_HASH,
        "pipeline_version": "test",
    }


def stop(uid):
    return {
        "feed_id": "old",
        "stop_uid": uid,
        "level": "station",
        "name": uid,
        "country": "CH",
        "e_lv95": 2_690_000.0,
        "n_lv95": 1_250_000.0,
        **LINEAGE,
    }


def trip(uid):
    return {
        "feed_id": "old",
        "trip_uid": uid,
        "pattern_uid": "p1",
        "service_uid": "s1",
        "origin": "scheduled",
        **LINEAGE,
    }


def coverage(line_uid, status):
    return {
        "comparison_id": "c1",
        "old_line_uid": line_uid,
        "operator_id": "o1",
        "status": status,
        "basis": "test",
        "evidence_id": "ev1",
    }


ROWS = [
    ("raw_file", {"file_hash": FILE_HASH, "size_bytes": 10, "media_type": "application/zip"}),
    ("feed", feed("old", 2027, "final")),
    ("feed", feed("new", 2028, "draft")),
    ("operator", {"feed_id": "old", "operator_id": "o1", "name": "Test", **LINEAGE}),
    ("stop", stop("A")),
    ("stop", stop("B")),
    ("line", {"feed_id": "old", "line_uid": "l1", "operator_id": "o1", "public_name": "1", "mode": "bus", **LINEAGE}),
    (
        "pattern",
        {
            "feed_id": "old",
            "pattern_uid": "p1",
            "line_uid": "l1",
            "direction": "0",
            "stop_sequence": ["A", "B"],
            "pipeline_version": "test",
        },
    ),
    ("trip", trip("t1")),
    ("trip", trip("t2")),
    ("comparison", {"comparison_id": "c1", "old_feed_id": "old", "new_feed_id": "new", "pipeline_version": "test"}),
    ("coverage", coverage("l1", "present")),
    ("coverage", coverage("l2", "absent_voluntary")),
    (
        "municipality",
        {
            "bfs_nr": 1,
            "ref_date": dt.date(2028, 1, 1),
            "name": "Testwil",
            "canton": "ZH",
            "geom_wkb": b"\x00",
            **LINEAGE,
        },
    ),
]

CALL = {
    "feed_id": "old",
    "trip_uid": "t1",
    "seq": 0,
    "stop_uid": "A",
    "arr_s": 90_000,
    "dep_s": 90_060,
    "can_board": True,
    "can_alight": True,
    "on_request": False,
    **LINEAGE,
}
LINK = {
    "feed_id": "old",
    "from_trip_uid": "t1",
    "to_trip_uid": "t2",
    "at_stop_uid": "B",
    "service_uid": "s1",
    "kind": "through",
    **LINEAGE,
}
STOP_MATCH = {**MATCH, "method": "sloid"}
TRIP_MATCH = {**MATCH, "method": "assignment", "old_date": dt.date(2027, 3, 9), "new_date": dt.date(2028, 3, 7)}
EVENT = {
    "event_id": "e1",
    "comparison_id": "c1",
    "type": "trip_removed",
    "day_type": "weekday",
    "old_line_uid": "l1",
    "old_ref": "t1",
    "coverage_status": "present",
    "confidence": 1.0,
    "evidence_id": "ev1",
    "pipeline_version": "test",
}
METRIC = {
    "comparison_id": "c1",
    "bfs_nr": 1,
    "ref_date": dt.date(2028, 1, 1),
    "scope": "inside",
    "day_type": "weekday",
    "metric": "last_departure",
    "qualifier": "all",
    "old_state": "value",
    "old_value": 84_600.0,
    "new_state": "no_service",
    "comparable": True,
    "evidence_id": "ev1",
    "pipeline_version": "test",
}
WALK = {
    "feed_id": "old",
    "stop_uid": "A",
    "bfs_nr": 1,
    "ref_date": dt.date(2028, 1, 1),
    "relation": "walkable",
    "walk_s": 300,
    "pipeline_version": "test",
}

REJECTED = {
    "departure before arrival": ("call", CALL, {"dep_s": 89_999}),
    "boarding without a departure time": ("call", CALL, {"dep_s": None}),
    "alighting without an arrival time": ("call", CALL, {"arr_s": None}),
    "call at an unknown stop": ("call", CALL, {"stop_uid": "X"}),
    "call without a source row": ("call", CALL, {"source_row_ref": None}),
    "trip that continues as itself": ("trip_link", LINK, {"to_trip_uid": "t1"}),
    "closed stop that still has a successor": ("stop_match", STOP_MATCH, {"relation": "only_old"}),
    "same stop without a new stop": ("stop_match", STOP_MATCH, {"new_uid": None}),
    "unmatched method on a matched stop": ("stop_match", STOP_MATCH, {"method": "unmatched"}),
    "confidence above one": ("trip_match", TRIP_MATCH, {"confidence": 1.1}),
    "removed trip on a line the draft does not cover": ("change_event", EVENT, {"old_line_uid": "l2"}),
    "removed trip marked as not covered": ("change_event", EVENT, {"old_line_uid": "l2", "coverage_status": "absent_voluntary"}),
    "removed trip without its line": ("change_event", EVENT, {"old_line_uid": None}),
    "missing line reported as covered": ("change_event", EVENT, {"type": "not_in_draft"}),
    "event without evidence": ("change_event", EVENT, {"evidence_id": None}),
    "unknown value called comparable": ("municipality_metric", METRIC, {"new_state": "unknown"}),
    "not comparable without a reason": ("municipality_metric", METRIC, {"comparable": False}),
    "comparable with a reason against it": ("municipality_metric", METRIC, {"reason": "unstable_day"}),
    "no service with a value": ("municipality_metric", METRIC, {"new_value": 0.0}),
    "walkable stop without a walking time": ("stop_municipality", WALK, {"walk_s": None}),
}


def insert(con, table, row):
    columns = ", ".join(row)
    marks = ", ".join("?" for _ in row)
    con.execute(f"INSERT INTO {table} ({columns}) VALUES ({marks})", list(row.values()))


@pytest.fixture
def con():
    connection = duckdb.connect()
    for name in ORDER:
        connection.execute((CONTRACTS / f"{name}.sql").read_text(encoding="utf-8"))
    for table, row in ROWS:
        insert(connection, table, row)
    yield connection
    connection.close()


def test_every_contract_file_is_loaded():
    assert sorted(ORDER) == sorted(path.stem for path in CONTRACTS.glob("*.sql"))


@pytest.mark.parametrize("case", REJECTED)
def test_contract_accepts_the_true_row_and_rejects_the_false_one(con, case):
    table, row, change = REJECTED[case]
    with pytest.raises(duckdb.ConstraintException):
        insert(con, table, {**row, **change})
    insert(con, table, row)


def test_one_old_trip_cannot_match_two_new_trips_on_one_day(con):
    insert(con, "trip_match", TRIP_MATCH)
    with pytest.raises(duckdb.ConstraintException):
        insert(con, "trip_match", {**TRIP_MATCH, "new_uid": "B"})


def test_one_train_can_split_into_two(con):
    insert(con, "trip", trip("t3"))
    insert(con, "trip_link", {**LINK, "kind": "split"})
    insert(con, "trip_link", {**LINK, "kind": "split", "to_trip_uid": "t3"})
    assert con.execute("SELECT count(*) FROM trip_link WHERE from_trip_uid = 't1'").fetchone() == (2,)
