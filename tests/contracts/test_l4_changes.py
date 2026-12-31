import pytest
from conftest import insert

EVENT = {
    "event_id": "e1",
    "comparison_id": "c1",
    "type": "trip_removed",
    "day_type": "weekday",
    "old_line_uid": "bus",
    "old_ref": "t1",
    "coverage_status": "complete",
    "confidence": 1.0,
    "evidence_id": "ev1",
    "pipeline_version": "test",
}
INCOMPLETE = {"rail": "trips_may_be_missing", "gondola": "absent_voluntary", "renumbered": "line_match_uncertain"}

REJECTED = {
    "removed trip that claims coverage its line does not have": {"old_line_uid": "rail"},
    "removed trip without its line": {"old_line_uid": None, "coverage_status": None},
    "covered line reported as not in the draft": {"type": "not_in_draft"},
    "event without evidence": {"evidence_id": None},
    "size without a unit": {"magnitude": 2.0},
}


@pytest.mark.parametrize("case", REJECTED)
def test_rejects_the_false_row(rejects, case):
    rejects("change_event", EVENT, REJECTED[case])


@pytest.mark.parametrize("line", INCOMPLETE)
@pytest.mark.parametrize("loss", ["trip_removed", "trip_shortened", "call_removed", "line_removed"])
def test_no_loss_on_an_incomplete_line(rejects, line, loss):
    row = {**EVENT, "old_line_uid": line, "coverage_status": INCOMPLETE[line], "type": "not_in_draft"}
    rejects("change_event", row, {"type": loss})


def test_new_line_needs_no_coverage(con):
    row = {**EVENT, "type": "line_added", "old_line_uid": None, "coverage_status": None, "old_ref": None, "new_ref": "x"}
    insert(con, "change_event", row)
    assert con.execute("SELECT type FROM change_event").fetchall() == [("line_added",)]
