import datetime as dt

import duckdb
import pytest
from conftest import CONTRACTS, FILE_HASH, LINEAGE, ONE_THREAD, ORDER, feed, insert
from test_l3_identity import CHECKS, accepts, broken, build_world, problems, undone, without_constraints

EVENT = {
    "event_id": "e1",
    "comparison_id": "c1",
    "type": "trip_removed",
    "day_type": "weekday",
    "dates_affected": 250,
    "dates_compared": 250,
    "old_line_uid": "bus",
    "coverage_status": "complete",
    "old_ref": "t1",
    "confidence": 1.0,
    "evidence_id": "ev1",
    "pipeline_version": "test",
}
INCOMPLETE = {
    "rail": "trips_may_be_missing", "gondola": "absent_voluntary", "renumbered": "line_match_uncertain",
    "asked": "unconfirmed", "ten": "replacement_not_in_draft",
}
CONFIRMATION = {
    "old_feed_id": "old", "old_line_uid": "bus", "draft_feed_id": "new", "confirmed_by": "operator", "confirmed_on": dt.date(2027, 6, 1),
    "operator_id": "o1", "answer": "as_drafted", "has_replacement": False, "evidence_id": "ev1",
}
REPLACEMENT_KEY = ("old_feed_id", "old_line_uid", "draft_feed_id", "confirmed_by", "confirmed_on")
OBSERVED = {
    "trip_added", "trip_extended", "call_added", "line_added", "line_renumbered", "through_running_added",
    "stop_opened", "stop_moved", "stop_renamed",
}
CAUTIOUS = {"not_in_draft", "nearest_trip_differs"}


def types(contract):
    connection = duckdb.connect()
    for name in ORDER[: ORDER.index("l4_changes")]:
        connection.execute((CONTRACTS / f"{name}.sql").read_text(encoding="utf-8"))
    connection.execute(contract)
    return connection.execute("SELECT unnest(enum_range(NULL::change_type))::TEXT").fetchall()


CONTRACT = (CONTRACTS / "l4_changes.sql").read_text(encoding="utf-8")
TYPES = [kind for (kind,) in types(CONTRACT)]
LOSSES = [kind for kind in TYPES if kind not in OBSERVED | CAUTIOUS]


@pytest.fixture
def con(con):
    for line in ("asked", "ten"):
        insert(con, "coverage", {
            "comparison_id": "c1", "old_line_uid": line, "operator_id": "o1", "status": INCOMPLETE[line], "basis": "test", "evidence_id": "ev1",
        })
    return con


@pytest.fixture
def stops(con):
    for uid, status in (("A", "complete"), ("B", "incomplete")):
        insert(con, "stop_coverage", {"comparison_id": "c1", "old_stop_uid": uid, "status": status, "evidence_id": "ev1"})
    return con


REJECTED = {
    "removed trip that claims coverage its line does not have": {"old_line_uid": "rail"},
    "removed trip without its line": {"old_line_uid": None, "coverage_status": None},
    "line without its coverage status": {"type": "trip_added", "coverage_status": None},
    "covered line reported as not in the draft": {"type": "not_in_draft"},
    "missing draft trip without its line": {"type": "not_in_draft", "old_line_uid": None, "coverage_status": None},
    "vague wording on a covered line": {"type": "nearest_trip_differs"},
    "any event on a line with an uncertain match": {
        "type": "trip_added", "old_line_uid": "renumbered", "coverage_status": "line_match_uncertain",
    },
    "event without evidence": {"evidence_id": None},
    "event about nothing": {"old_ref": None},
    "size without a unit": {"magnitude": 2.0},
    "change on more dates than were compared": {"dates_affected": 251},
    "change on no date": {"dates_affected": 0},
    "stop without its coverage status": {"old_stop_uid": "A"},
    "closed stop that claims coverage the stop does not have": {
        "type": "stop_closed", "old_stop_uid": "B", "stop_coverage_status": "complete",
    },
}


@pytest.mark.parametrize("case", REJECTED)
def test_rejects_the_false_row(rejects, stops, case):
    rejects("change_event", EVENT, REJECTED[case])


VALUES = {
    ("coverage_rule", "min_checked_departures"): (1, [0]),
    ("line_confirmation", "confirmed_by"): ("TG", ["Test Person", "canton", "tg"]),
    ("line_confirmation", "answer"): ("draft_incomplete", ["yes"]),
    ("coverage", "status"): ("complete", ["cut"]),
    ("stop_coverage", "status"): ("incomplete", ["cut"]),
    ("change_event", "day_type"): ("sunday", ["excluded"]),
    ("change_event", "magnitude_unit"): ("dates", ["percent"]),
    ("change_event", "confidence"): (1.0, [-0.1, 1.1]),
    ("residual", "reason"): ("no_rule", ["other"]),
    ("draft_outcome", "day_type"): ("sunday", ["excluded"]),
    ("draft_outcome", "departures"): (1, [0]),
}


@pytest.mark.parametrize("field", VALUES, ids=".".join)
def test_a_column_takes_only_its_own_values(con, field):
    good, bad = VALUES[field]
    assert accepts(con, *field, good)
    assert not any(accepts(con, *field, value) for value in bad)


ORPHANS = {
    "event without its comparison": ("change_event", {**EVENT, "event_id": "e9", "comparison_id": "nowhere", "old_line_uid": None, "coverage_status": None, "type": "trip_added"}),
    "match of an event that does not exist": ("event_match", {"comparison_id": "c1", "event_id": "nowhere", "match_id": "m1"}),
    "event about a match that does not exist": ("event_match", {"comparison_id": "c1", "event_id": "e1", "match_id": "nowhere"}),
    "residual of a match that does not exist": ("residual", {"comparison_id": "c1", "match_id": "nowhere", "reason": "no_rule"}),
    "confirmation of a line that does not exist": ("line_confirmation", {**CONFIRMATION, "old_line_uid": "nowhere"}),
    "confirmation of a draft that does not exist": ("line_confirmation", {**CONFIRMATION, "draft_feed_id": "nowhere"}),
    "replacement by a line that the draft does not contain": (
        "line_replacement",
        {**{name: CONFIRMATION[name] for name in REPLACEMENT_KEY}, "public_name": "15", "draft_line_uid": "nowhere"},
    ),
    "replacement without a confirmation": (
        "line_replacement",
        {**{name: CONFIRMATION[name] for name in REPLACEMENT_KEY}, "confirmed_by": "TG", "public_name": "15"},
    ),
    "outcome of a line without coverage": (
        "draft_outcome",
        {
            "claim_comparison_id": "c1", "truth_comparison_id": "c2", "old_line_uid": "nowhere", "day_type": "weekday",
            "in_draft": True, "in_final": True, "departures": 1,
        },
    ),
}


@pytest.fixture
def linked(con):
    insert(con, "comparison", {
        "comparison_id": "c2", "old_feed_id": "new", "new_feed_id": "old", "purpose": "backtest", "pipeline_version": "test",
    })
    insert(con, "match_scope", {"comparison_id": "c1", "scope_id": "s", "calendar_id": "TG"})
    insert(con, "day_group", {"comparison_id": "c1", "scope_id": "s", "day_group_id": "g", "day_type": "weekday"})
    insert(con, "trip_match", {
        "comparison_id": "c1", "match_id": "m1", "day_group_id": "g", "old_uid": "t1", "old_from_seq": 0, "old_to_seq": 1,
        "relation": "only_old", "method": "unmatched", "counterpart_certain": True, "confidence": 1.0, "evidence_id": "ev1",
    })
    insert(con, "change_event", EVENT)
    insert(con, "line_confirmation", CONFIRMATION)
    return con


@pytest.mark.parametrize("case", ORPHANS)
def test_rejects_a_row_without_its_parent(linked, case):
    with pytest.raises(duckdb.ConstraintException, match="foreign key"):
        insert(linked, *ORPHANS[case])


def test_the_contract_names_every_type_once():
    assert OBSERVED | CAUTIOUS < set(TYPES)
    assert {"trip_removed", "trip_replaced", "trip_dates_moved", "trip_shortened", "call_removed", "line_removed", "stop_closed", "through_running_removed"} <= set(LOSSES)


@pytest.mark.parametrize("loss", LOSSES)
def test_no_loss_without_complete_coverage(stops, loss):
    row = {**EVENT, "type": loss, "old_stop_uid": "A", "stop_coverage_status": "complete"}
    unsafe = [{"old_line_uid": line, "coverage_status": status} for line, status in INCOMPLETE.items()]
    unsafe.append({"old_line_uid": None, "coverage_status": None})
    for change in unsafe:
        if loss == "stop_closed":
            change = {**change, "old_stop_uid": "B", "stop_coverage_status": "incomplete"}
        with pytest.raises(duckdb.ConstraintException):
            insert(stops, "change_event", {**row, **change})
    insert(stops, "change_event", row)


@pytest.mark.parametrize("false_status", [{"old_stop_uid": "B"}, {"old_stop_uid": None, "stop_coverage_status": None}], ids=["wrong status", "no stop"])
def test_a_closed_stop_needs_the_real_status_of_the_stop(stops, false_status):
    row = {**EVENT, "type": "stop_closed", "old_stop_uid": "A", "stop_coverage_status": "complete"}
    with pytest.raises(duckdb.ConstraintException):
        insert(stops, "change_event", {**row, **false_status})
    insert(stops, "change_event", row)


def test_a_type_added_later_is_blocked_until_somebody_allows_it():
    connection = duckdb.connect()
    for name in ORDER[: ORDER.index("l4_changes")]:
        connection.execute((CONTRACTS / f"{name}.sql").read_text(encoding="utf-8"))
    connection.execute(CONTRACT.replace("'trip_removed', 'trip_replaced',", "'trip_removed', 'last_trip_lost', 'trip_replaced',", 1))
    insert(connection, "raw_file", {"file_hash": FILE_HASH, "size_bytes": 10, "media_type": "application/zip"})
    insert(connection, "feed", feed("old", 2027, "final"))
    insert(connection, "feed", feed("new", 2028, "draft"))
    insert(connection, "comparison", {
        "comparison_id": "c1", "old_feed_id": "old", "new_feed_id": "new", "purpose": "consultation", "pipeline_version": "test",
    })
    for line, status in (("bus", "complete"), ("rail", "trips_may_be_missing")):
        insert(connection, "coverage", {
            "comparison_id": "c1", "old_line_uid": line, "operator_id": "o1", "status": status, "basis": "test", "evidence_id": "ev1",
        })
    row = {**EVENT, "type": "last_trip_lost"}
    with pytest.raises(duckdb.ConstraintException):
        insert(connection, "change_event", {**row, "old_line_uid": "rail", "coverage_status": "trips_may_be_missing"})
    insert(connection, "change_event", row)


@pytest.mark.parametrize("kind", sorted(OBSERVED))
def test_a_new_service_needs_no_coverage(con, kind):
    insert(con, "change_event", {**EVENT, "type": kind, "old_line_uid": None, "coverage_status": None, "old_ref": None, "new_ref": "x"})


def test_a_draft_with_gaps_can_still_be_described(con):
    for line in ("rail", "asked", "ten"):
        unsure = {**EVENT, "old_line_uid": line, "coverage_status": INCOMPLETE[line]}
        insert(con, "change_event", {**unsure, "event_id": f"{line}1", "type": "not_in_draft"})
        insert(con, "change_event", {**unsure, "event_id": f"{line}2", "type": "nearest_trip_differs", "new_ref": "x"})


REJECTED_IN_OTHER_TABLES = {
    "confirmation without an organisation": ("line_confirmation", CONFIRMATION, {"confirmed_by": None}),
    "confirmation by an operator that is not named": ("line_confirmation", CONFIRMATION, {"operator_id": None}),
    "confirmation by an operator that the old file does not have": ("line_confirmation", CONFIRMATION, {"operator_id": "nobody"}),
    "confirmation by a canton in the name of an operator": ("line_confirmation", CONFIRMATION, {"confirmed_by": "TG"}),
    "confirmation without a date": ("line_confirmation", CONFIRMATION, {"confirmed_on": None}),
    "confirmation without a document": ("line_confirmation", CONFIRMATION, {"evidence_id": None}),
    "confirmation that leaves out the replacement": ("line_confirmation", CONFIRMATION, {"has_replacement": None}),
    "absence rule from a single year": (
        "coverage_rule",
        {"comparison_id": "c1", "min_absent_years": 2, "min_checked_departures": 1, "max_missing_share": 0.0, "basis": "test"},
        {"min_absent_years": 1},
    ),
    "rule that accepts a line with no trip left": (
        "coverage_rule",
        {"comparison_id": "c1", "min_absent_years": 2, "min_checked_departures": 1, "max_missing_share": 0.0, "basis": "test"},
        {"max_missing_share": 1.0},
    ),
    "operator that is in no file": (
        "draft_presence",
        {"timetable_year": 2027, "operator_key": "o1", "in_draft": False, "in_final": True, "evidence_id": "ev1"},
        {"in_final": False},
    ),
}


@pytest.mark.parametrize("case", REJECTED_IN_OTHER_TABLES)
def test_rejects_the_false_rule_or_observation(rejects, case):
    rejects(*REJECTED_IN_OTHER_TABLES[case])


def test_a_claim_is_not_its_own_proof(con):
    row = {
        "claim_comparison_id": "c1", "truth_comparison_id": "c1", "old_line_uid": "bus", "day_type": "weekday",
        "in_draft": False, "in_final": True, "departures": 5,
    }
    with pytest.raises(duckdb.ConstraintException, match="CHECK"):
        insert(con, "draft_outcome", row)


def test_false_cuts_are_counted_with_and_without_the_mask(con):
    insert(con, "comparison", {
        "comparison_id": "truth", "old_feed_id": "new", "new_feed_id": "old", "purpose": "annual_change", "pipeline_version": "test",
    })
    for line, in_draft, in_final, departures in (
        ("bus", False, True, 5), ("bus", False, False, 20), ("bus", True, True, 900), ("bus", True, False, 3),
        ("rail", False, True, 70), ("rail", False, False, 8),
    ):
        insert(con, "draft_outcome", {
            "claim_comparison_id": "c1", "truth_comparison_id": "truth", "old_line_uid": line, "day_type": "weekday",
            "in_draft": in_draft, "in_final": in_final, "departures": departures,
        })
    counted = con.execute(
        "SELECT stated_cuts, false_cuts, cuts_without_mask, false_cuts_without_mask, missed_cuts FROM draft_cut_count"
    ).fetchall()
    assert counted == [(25, 5, 103, 75, 11)]


EVENTS = {
    "t3": {"type": "trip_removed", "old_ref": "t3", "magnitude": 1.0, "magnitude_unit": "trips"},
    "t4": {"type": "trip_shifted", "old_ref": "t4", "new_ref": "n4", "magnitude": 300.0, "magnitude_unit": "seconds"},
    "t5": {"type": "call_removed", "old_ref": "t5", "new_ref": "n5", "magnitude": 1.0, "magnitude_unit": "calls"},
}


def changes(con):
    for line in ("bus", "west", "east"):
        insert(con, "coverage", {
            "comparison_id": "year", "old_line_uid": line, "operator_id": "o1", "status": "complete",
            "basis": "final_timetable", "evidence_id": "ev1",
        })
    for uid in "ABCMZ":
        insert(con, "stop_coverage", {"comparison_id": "year", "old_stop_uid": uid, "status": "complete", "evidence_id": "ev1"})
    for trip, event in EVENTS.items():
        insert(con, "change_event", {
            **EVENT, **event, "event_id": f"e-{trip}", "comparison_id": "year", "dates_affected": 9, "dates_compared": 9,
        })
        con.execute(f"INSERT INTO event_match SELECT comparison_id, 'e-{trip}', match_id FROM trip_match WHERE old_uid = '{trip}'")


@pytest.fixture(scope="session")
def loose_changes(tmp_path_factory):
    strict = duckdb.connect(config=ONE_THREAD)
    strict.begin()
    build_world(strict)
    changes(strict)
    strict.commit()
    connection = without_constraints(strict, tmp_path_factory.mktemp("changes") / "changes.duckdb")
    strict.close()
    yield connection
    connection.close()


@pytest.fixture
def loose(loose_changes):
    yield from undone(loose_changes)


@pytest.mark.parametrize("name", sorted(path.stem for path in CHECKS.glob("l[34]_*.sql")))
def test_correct_changes_break_no_rule(loose, name):
    assert broken(loose, name) == []


STATION = "INSERT INTO stop_match VALUES ('year', 'A', NULL, 'only_old', 'unmatched', 1, 'ev1'); "
BROKEN = {
    "change without an event": ("l4_changes_accounted", "DELETE FROM event_match WHERE event_id = 'e-t4'", "change_without_event_or_residual"),
    "change both explained and unexplained": (
        "l4_changes_accounted",
        "INSERT INTO residual SELECT comparison_id, match_id, 'no_rule' FROM trip_match WHERE old_uid = 't4'",
        "explained_and_unexplained",
    ),
    "event about an unchanged trip": (
        "l4_changes_accounted",
        "INSERT INTO event_match SELECT comparison_id, 'e-t4', match_id FROM trip_match WHERE old_uid = 't1'",
        "event_without_a_change",
    ),
    "shifted trip called removed": (
        "l4_event_type", "UPDATE change_event SET type = 'trip_removed' WHERE event_id = 'e-t4'", "type_contradicts_match",
    ),
    "removed trip called shortened": (
        "l4_event_type", "UPDATE change_event SET type = 'trip_shortened' WHERE event_id = 'e-t3'", "type_contradicts_match",
    ),
    "shortened trip called removed": (
        "l4_event_type", "UPDATE trip_match SET old_from_seq = 1 WHERE old_uid = 't3'", "type_contradicts_match",
    ),
    "replaced trip called shifted": (
        "l4_event_type", "UPDATE trip_match SET method = 'replaced' WHERE old_uid = 't4'", "type_contradicts_match",
    ),
    "skipped stop that is served": ("l4_event_type", "DELETE FROM skipped_call", "type_contradicts_match"),
    "loss from an interval that only one file has": (
        "l4_event_type", "UPDATE trip_match SET method = 'interval_in_one_feed' WHERE old_uid = 't3'", "type_contradicts_match",
    ),
    "removed trip without its match": ("l4_event_type", "DELETE FROM event_match WHERE event_id = 'e-t3'", "trip_event_without_a_match"),
    "loss booked on another line": (
        "l4_event_type", "UPDATE change_event SET old_line_uid = 'west' WHERE event_id = 'e-t3'", "other_line_or_day_type",
    ),
    "loss booked on another day type": (
        "l4_event_type", "UPDATE change_event SET day_type = 'sunday' WHERE event_id = 'e-t3'", "other_line_or_day_type",
    ),
    "named trip although only the count is known": (
        "l4_event_type", "UPDATE trip_match SET counterpart_certain = false WHERE old_uid = 't3'", "names_a_trip_that_is_not_certain",
    ),
    "closed stop that is matched": (
        "l4_event_type", "UPDATE change_event SET type = 'stop_closed', old_stop_uid = 'A' WHERE event_id = 'e-t3'", "register_contradicts_event",
    ),
    "ended line that continues": (
        "l4_event_type", "UPDATE change_event SET type = 'line_removed' WHERE event_id = 'e-t3'", "register_contradicts_event",
    ),
    "change on fewer dates than stated": ("l4_event_dates", "UPDATE change_event SET dates_affected = 8 WHERE event_id = 'e-t3'", "e-t3"),
    "stop left out that no event names": (
        "l4_every_part_of_a_change", "UPDATE change_event SET type = 'trip_faster' WHERE event_id = 'e-t5'", "skipped_stop_that_no_event_names",
    ),
    "new stop that no event names": (
        "l4_every_part_of_a_change", "UPDATE skipped_call SET side = 'new'", "added_stop_that_no_event_names",
    ),
    "other times that no event names": (
        "l4_every_part_of_a_change", "UPDATE change_event SET type = 'call_use_changed' WHERE event_id = 'e-t4'", "other_times_that_no_event_names",
    ),
    "other use that no event names": (
        "l4_every_part_of_a_change",
        "UPDATE call SET on_request = 'no' WHERE trip_uid = 't4'; UPDATE call SET on_request = 'yes' WHERE trip_uid = 'n4'",
        "other_use_that_no_event_names",
    ),
    "change of use that no call shows": (
        "l4_event_type", "UPDATE change_event SET type = 'call_use_changed' WHERE event_id = 'e-t4'", "type_contradicts_match",
    ),
    "shift that no call shows": (
        "l4_event_type",
        "UPDATE call SET arr_s = arr_s - 300, dep_s = dep_s - 300 WHERE trip_uid = 'n4'",
        "type_contradicts_match",
    ),
    "change in a scope with an uncertain line": (
        "l4_event_type", "UPDATE line_match SET certain = false WHERE old_uid = 'bus'", "line_match_in_this_scope_is_uncertain",
    ),
    "through service without its link": (
        "l4_event_type",
        "UPDATE change_event SET type = 'through_running_removed' WHERE event_id = 'e-t3'",
        "through_service_without_its_link",
    ),
    "new through service without its link": (
        "l4_event_type",
        "INSERT INTO trip_link SELECT 'old', 'n4', 't1', 'C', 't1', 'through', source_file_hash, 'x', 'test' FROM feed WHERE feed_id = 'old'; "
        "UPDATE change_event SET type = 'through_running_added' WHERE event_id = 'e-t4'",
        "through_service_without_its_link",
    ),
    "share of the wrong number of dates": ("l4_event_dates", "UPDATE change_event SET dates_compared = 14 WHERE event_id = 'e-t3'", "e-t3"),
    "loss without a row of the old file": ("l4_event_evidence", "DELETE FROM evidence WHERE side = 'old'", "e-t3"),
    "evidence from another file": ("l4_event_evidence", f"UPDATE evidence SET source_file_hash = '{FILE_HASH}' WHERE side = 'new'", "e-t4"),
    "stop called complete although a line is not": (
        "l4_stop_coverage", "UPDATE coverage SET status = 'trips_may_be_missing' WHERE old_line_uid = 'east'", "Z",
    ),
    "trip on other dates called moved without its other half": (
        "l4_moved_dates", "UPDATE change_event SET type = 'trip_dates_moved' WHERE event_id = 'e-t3'", "moved_dates_without_both_sides",
    ),
    "line without a coverage row": ("l4_coverage_rule", "DELETE FROM coverage WHERE old_line_uid = 'bus'", "bus"),
}


@pytest.mark.parametrize("case", BROKEN)
def test_the_check_finds_the_broken_rule(loose, case):
    name, change, problem = BROKEN[case]
    assert problem not in problems(loose, name)
    loose.execute(change)
    assert problem in problems(loose, name)


def test_a_truly_closed_stop_passes(loose):
    loose.execute("DELETE FROM stop_match WHERE old_uid = 'A'; " + STATION)
    loose.execute("UPDATE change_event SET type = 'stop_closed', old_stop_uid = 'A', stop_coverage_status = 'complete' WHERE event_id = 'e-t3'")
    assert "register_contradicts_event" not in problems(loose, "l4_event_type")


def test_a_trip_that_only_changes_its_dates_is_no_loss(loose):
    loose.execute("INSERT INTO trip SELECT * REPLACE ('new' AS feed_id, 'n3' AS trip_uid) FROM trip WHERE trip_uid = 't3'")
    loose.execute("INSERT INTO call SELECT * REPLACE ('new' AS feed_id, 'n3' AS trip_uid, stop_uid || '2' AS stop_uid) FROM call WHERE trip_uid = 't3'")
    loose.execute(
        "INSERT INTO trip_match SELECT * REPLACE (match_id || 'new' AS match_id, NULL AS old_uid, NULL AS old_from_seq, NULL AS old_to_seq, "
        "'n3' AS new_uid, 0 AS new_from_seq, 2 AS new_to_seq, 'only_new' AS relation) FROM trip_match WHERE old_uid = 't3' LIMIT 1"
    )
    assert "moved_dates_called_a_loss_or_gain" in problems(loose, "l4_moved_dates")
    loose.execute("UPDATE change_event SET type = 'trip_dates_moved' WHERE event_id = 'e-t3'")
    assert broken(loose, "l4_moved_dates") == []


def past_year(con, year, departures, missing, mode="bus"):
    insert(con, "feed", {**feed(f"base{year}", year - 1, "final"), "source_file_hash": FILE_HASH})
    insert(con, "feed", {**feed(f"draft{year}", year, "draft"), "source_file_hash": FILE_HASH})
    insert(con, "operator", {"feed_id": f"base{year}", "operator_id": "o1", "name": "Test", **LINEAGE})
    insert(con, "line", {"feed_id": f"base{year}", "line_uid": "bus", "operator_id": "o1", "public_name": "1", "mode": mode, **LINEAGE})
    con.execute(f"INSERT INTO pattern SELECT * REPLACE ('base{year}' AS feed_id) FROM pattern WHERE feed_id = 'old' AND pattern_uid = 't1'")
    con.execute(f"INSERT INTO trip SELECT * REPLACE ('base{year}' AS feed_id) FROM trip WHERE feed_id = 'old' AND trip_uid = 't1'")
    insert(con, "comparison", {
        "comparison_id": f"claim{year}", "old_feed_id": f"base{year}", "new_feed_id": f"draft{year}",
        "purpose": "consultation", "pipeline_version": "test",
    })
    for in_draft, count in ((True, departures - missing), (False, missing)):
        insert(con, "draft_outcome", {
            "claim_comparison_id": f"claim{year}", "truth_comparison_id": "truth", "old_line_uid": "bus", "day_type": "weekday",
            "in_draft": in_draft, "in_final": True, "departures": count,
        })


def confirm(con, by="operator", day=1, answer="as_drafted", replacements=None, line="bus"):
    key = {
        "old_feed_id": "old", "old_line_uid": line, "draft_feed_id": "draft", "confirmed_by": by, "confirmed_on": dt.date(2027, 6, day),
    }
    insert(con, "line_confirmation", {
        **key, "operator_id": "o1" if by == "operator" else None, "answer": answer, "has_replacement": bool(replacements), "evidence_id": "letter",
    })
    for name, draft_line in (replacements or {}).items():
        insert(con, "line_replacement", {**key, "public_name": name, "draft_line_uid": draft_line})


def absent(con, *years, in_draft=False):
    for year in years:
        insert(con, "draft_presence", {
            "timetable_year": year, "operator_key": "o1", "in_draft": in_draft, "in_final": True, "evidence_id": "ev1",
        })


UNMATCHED = "UPDATE line_match SET new_uid = NULL, relation = 'only_old' WHERE comparison_id = 'claim' AND old_uid = 'bus'"
NO_LINE_IN_DRAFT = "DELETE FROM trip WHERE feed_id = 'draft'"
RAIL = "UPDATE line SET mode = 'rail' WHERE line_uid = 'bus'"
DEFINITIVE = "UPDATE comparison SET new_feed_id = 'new' WHERE comparison_id = 'claim'"
STATUS = {
    "line in a draft that was never checked": ([], "trips_may_be_missing"),
    "line whose operator was checked in an earlier year": ([lambda c: past_year(c, 2027, 1_000, 10)], "unconfirmed"),
    "line confirmed by its operator": ([confirm], "complete"),
    "line confirmed by a canton": ([lambda c: confirm(c, by="TG")], "complete"),
    "confirmed railway": ([confirm, RAIL], "complete"),
    "confirmed line in a scope with one that is not": ([confirm, "UPDATE line SET mode = 'rail' WHERE line_uid = 'west'"], "complete"),
    "line whose operator says that trips are missing": (
        [lambda c: past_year(c, 2027, 1_000, 10), lambda c: confirm(c, answer="draft_incomplete")], "trips_may_be_missing",
    ),
    "operator and canton that disagree": ([confirm, lambda c: confirm(c, by="TG", answer="draft_incomplete")], "trips_may_be_missing"),
    "operator that corrects its answer": ([confirm, lambda c: confirm(c, day=9, answer="draft_incomplete")], "trips_may_be_missing"),
    "old correction that no longer holds": ([lambda c: confirm(c, answer="draft_incomplete"), lambda c: confirm(c, day=9)], "complete"),
    "confirmed cut with a new line that the draft lacks": ([lambda c: confirm(c, replacements={"15": None})], "replacement_not_in_draft"),
    "confirmed cut with a new line in the draft": ([lambda c: confirm(c, replacements={"15": "through"})], "complete"),
    "two new lines, one of them not in the draft": (
        [lambda c: confirm(c, replacements={"15": None, "16": "through"})], "replacement_not_in_draft",
    ),
    "new line that the draft lacked in an answer since corrected": (
        [lambda c: confirm(c, replacements={"15": None}), lambda c: confirm(c, day=9)], "complete",
    ),
    "new line that only the canton names": (
        [confirm, lambda c: confirm(c, by="TG", replacements={"15": None})], "replacement_not_in_draft",
    ),
    "confirmation of another line": ([lambda c: confirm(c, line="west")], "trips_may_be_missing"),
    "confirmation of another draft": ([confirm, "UPDATE line_confirmation SET draft_feed_id = 'new'"], "trips_may_be_missing"),
    "confirmed line that the draft does not contain": ([UNMATCHED, confirm], "absent_unexplained"),
    "confirmed line with an uncertain match": (
        [confirm, "UPDATE line_match SET certain = false WHERE comparison_id = 'claim'"], "line_match_uncertain",
    ),
    "operator that left out too many departures": ([lambda c: past_year(c, 2027, 1_000, 11)], "trips_may_be_missing"),
    "operator checked on too few departures": ([lambda c: past_year(c, 2027, 999, 1)], "trips_may_be_missing"),
    "check that uses the year it should predict": ([lambda c: past_year(c, 2028, 1_000, 10)], "trips_may_be_missing"),
    "railway, even with a perfect record": ([lambda c: past_year(c, 2027, 100_000, 1, "rail"), RAIL], "trips_may_be_missing"),
    "unknown kind of vehicle": (
        [lambda c: past_year(c, 2027, 100_000, 1, "hovercraft"), "UPDATE line SET mode = 'hovercraft'"], "trips_may_be_missing",
    ),
    "operator absent from the draft every year": ([UNMATCHED, NO_LINE_IN_DRAFT, lambda c: absent(c, 2026, 2027)], "absent_voluntary"),
    "operator absent for the second time, not yet known": ([UNMATCHED, NO_LINE_IN_DRAFT, lambda c: absent(c, 2027)], "absent_unexplained"),
    "absence known only from the same year": ([UNMATCHED, NO_LINE_IN_DRAFT, lambda c: absent(c, 2027, 2028)], "absent_unexplained"),
    "operator that was in one earlier draft": (
        [UNMATCHED, NO_LINE_IN_DRAFT, lambda c: absent(c, 2025, 2026), lambda c: absent(c, 2027, in_draft=True)], "absent_unexplained",
    ),
    "missing line of an operator that is in the draft": ([UNMATCHED, lambda c: absent(c, 2026, 2027)], "absent_unexplained"),
    "line with an uncertain match": (
        [lambda c: past_year(c, 2027, 1_000, 10), "UPDATE line_match SET certain = false WHERE comparison_id = 'claim'"], "line_match_uncertain",
    ),
    "line without any match row": (["DELETE FROM line_match WHERE comparison_id = 'claim'"], "line_match_uncertain"),
    "complete line tied to an uncertain one": (
        [confirm, "UPDATE line_match SET certain = false WHERE comparison_id = 'claim' AND old_uid = 'west'"],
        "line_match_uncertain",
    ),
    "definitive timetable": ([DEFINITIVE], "complete"),
    "line that ends in the definitive timetable of its operator": ([DEFINITIVE, UNMATCHED], "complete"),
    "definitive timetable without any trip of the operator": (
        [DEFINITIVE, UNMATCHED, "DELETE FROM trip WHERE feed_id = 'new'"], "absent_unexplained",
    ),
    "file whose role nobody has settled": (
        ["UPDATE comparison SET new_feed_id = 'new' WHERE comparison_id = 'claim'", "DELETE FROM timetable_snapshot WHERE feed_id = 'new'"],
        "trips_may_be_missing",
    ),
}


def claim(loose):
    insert(loose, "comparison", {
        "comparison_id": "claim", "old_feed_id": "old", "new_feed_id": "draft", "purpose": "consultation", "pipeline_version": "test",
    })
    insert(loose, "coverage_rule", {
        "comparison_id": "claim", "min_absent_years": 2, "min_checked_departures": 1_000, "max_missing_share": 0.01, "basis": "invented for the test",
    })
    for table in ("line", "pattern", "trip", "service_day"):
        loose.execute(f"INSERT INTO {table} SELECT * REPLACE ('draft' AS feed_id) FROM {table} WHERE feed_id = 'new'")
    loose.execute("INSERT INTO line_match SELECT * REPLACE ('claim' AS comparison_id) FROM line_match")
    for line in ("bus", "west"):
        insert(loose, "scope_line", {"comparison_id": "claim", "side": "old", "line_uid": line, "scope_id": "all"})


@pytest.mark.parametrize("case", STATUS)
def test_coverage_status_follows_from_data(loose, case):
    steps, expected = STATUS[case]
    claim(loose)
    for step in steps:
        step(loose) if callable(step) else loose.execute(step)
    by_rule = {row[1]: row[2] for row in broken(loose, "l4_coverage_rule") if row[0] == "claim"}
    assert by_rule["bus"] == expected


CONFIRMED = "INSERT INTO coverage SELECT * REPLACE ('claim' AS comparison_id, 'letter' AS evidence_id) FROM coverage WHERE old_line_uid = 'bus'"
FALSE_CONFIRMATION = {
    "yearly file confirmed like a draft": ("UPDATE line_confirmation SET draft_feed_id = 'new'", "not_about_a_draft"),
    "file whose role nobody has settled": ("DELETE FROM timetable_snapshot WHERE feed_id = 'draft'", "not_about_a_draft"),
    "letter about an earlier draft": ("UPDATE line_confirmation SET confirmed_on = DATE '2027-05-21'", "older_than_the_draft"),
    "confirmation that nobody can read again": ("DELETE FROM evidence WHERE evidence_id = 'letter'", "no_reference_document"),
    "draft used as its own confirmation": ("UPDATE evidence SET side = 'new' WHERE evidence_id = 'letter'", "no_reference_document"),
    "announced replacement that is not listed": (
        "UPDATE line_confirmation SET has_replacement = true; DELETE FROM line_replacement", "replacement_contradicts_the_answer",
    ),
    "listed replacement that is denied": ("UPDATE line_confirmation SET has_replacement = false", "replacement_contradicts_the_answer"),
    "replacement whose trips are compared apart": (
        "UPDATE scope_line SET scope_id = 'other' WHERE side = 'new' AND comparison_id = 'claim'", "replacement_in_another_scope",
    ),
    "replacement that has no trip in the draft": (
        "DELETE FROM service_day WHERE feed_id = 'draft' AND service_uid = 'j1'", "replacement_without_a_trip",
    ),
    "operator that answers for the line of another": (
        "UPDATE line_confirmation SET operator_id = 'o2'", "operator_of_another_line",
    ),
    "complete line without any confirmation": (
        "DELETE FROM line_replacement; DELETE FROM line_confirmation", "complete_without_its_confirmation",
    ),
    "complete line that points to other evidence": (
        "UPDATE coverage SET evidence_id = 'ev1' WHERE comparison_id = 'claim'", "complete_without_its_confirmation",
    ),
}


@pytest.mark.parametrize("case", FALSE_CONFIRMATION)
def test_a_confirmation_must_fit_its_draft(loose, case):
    change, problem = FALSE_CONFIRMATION[case]
    claim(loose)
    insert(loose, "scope_line", {"comparison_id": "claim", "side": "new", "line_uid": "through", "scope_id": "all"})
    insert(loose, "evidence", {"evidence_id": "letter", "side": "reference", "source_file_hash": FILE_HASH, "source_row_ref": "page 1"})
    confirm(loose, replacements={"15": "through"})
    loose.execute(CONFIRMED)
    assert broken(loose, "l4_confirmation") == []
    loose.execute(change)
    assert problem in problems(loose, "l4_confirmation")


@pytest.mark.parametrize(
    "change",
    [
        "UPDATE comparison SET old_feed_id = 'draft' WHERE comparison_id = 'claim'",
        "UPDATE comparison SET new_feed_id = 'draft' WHERE comparison_id = 'year'",
        "UPDATE comparison SET purpose = 'backtest' WHERE comparison_id = 'claim'",
        "UPDATE timetable_snapshot SET timetable_year = 2029 WHERE feed_id = 'draft'",
        "UPDATE comparison SET purpose = 'backtest' WHERE comparison_id = 'year'",
    ],
    ids=["other base year", "draft as truth", "claim that nobody made", "another year", "truth without the yearly change"],
)
def test_claim_and_truth_start_from_the_same_timetable(loose, change):
    insert(loose, "comparison", {
        "comparison_id": "claim", "old_feed_id": "old", "new_feed_id": "draft", "purpose": "consultation", "pipeline_version": "test",
    })
    insert(loose, "draft_outcome", {
        "claim_comparison_id": "claim", "truth_comparison_id": "year", "old_line_uid": "bus", "day_type": "weekday",
        "in_draft": False, "in_final": True, "departures": 5,
    })
    assert broken(loose, "l4_draft_outcome") == []
    loose.execute(change)
    assert broken(loose, "l4_draft_outcome") == [("claim", "year", "bus")]
