import datetime as dt

import pytest
from conftest import insert

MATCH = {
    "comparison_id": "c1",
    "old_uid": "A",
    "new_uid": "A",
    "relation": "same",
    "confidence": 1.0,
    "evidence_id": "ev1",
}
STOP_MATCH = {**MATCH, "method": "sloid"}
TRIP_MATCH = {**MATCH, "method": "assignment", "old_date": dt.date(2027, 3, 9), "new_date": dt.date(2028, 3, 7)}
DAY = {
    "feed_id": "old",
    "canton": "TG",
    "date": dt.date(2027, 3, 9),
    "day_type": "weekday",
    "shown_as_example": True,
    "method": "test",
    "pipeline_version": "test",
}
COMPARISON = {
    "comparison_id": "c2",
    "old_feed_id": "new",
    "new_feed_id": "old",
    "purpose": "backtest",
    "pipeline_version": "test",
}

REJECTED = {
    "feed compared with itself": ("comparison", COMPARISON, {"new_feed_id": "new"}),
    "closed stop that still has a successor": ("stop_match", STOP_MATCH, {"relation": "only_old"}),
    "same stop without a new stop": ("stop_match", STOP_MATCH, {"new_uid": None}),
    "unmatched method on a matched stop": ("stop_match", STOP_MATCH, {"method": "unmatched"}),
    "confidence above one": ("trip_match", TRIP_MATCH, {"confidence": 1.1}),
    "excluded day without a reason": ("day_type_member", DAY, {"day_type": "excluded", "shown_as_example": False}),
}


@pytest.mark.parametrize("case", REJECTED)
def test_rejects_the_false_row(rejects, case):
    rejects(*REJECTED[case])


def test_one_old_trip_cannot_match_two_new_trips_on_one_day(rejects, con):
    insert(con, "trip_match", {**TRIP_MATCH, "old_uid": "Z"})
    rejects("trip_match", {**TRIP_MATCH, "new_uid": "B"}, {"old_uid": "Z"})
