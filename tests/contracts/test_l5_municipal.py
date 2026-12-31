import pytest
from conftest import REF_DATE

METRIC = {
    "comparison_id": "c1",
    "bfs_nr": 1,
    "ref_date": REF_DATE,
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
    "ref_date": REF_DATE,
    "relation": "walkable",
    "walk_s": 300,
    "pipeline_version": "test",
}
CENTRE = {"bfs_nr": 1, "centre_bfs_nr": 2, "ref_date": REF_DATE, "list_version": "test", "basis": "test"}

REJECTED = {
    "unknown value called comparable": ("municipality_metric", METRIC, {"new_state": "unknown"}),
    "not comparable without a reason": ("municipality_metric", METRIC, {"comparable": False}),
    "comparable with a reason against it": ("municipality_metric", METRIC, {"reason": "differs_between_dates"}),
    "no service with a value": ("municipality_metric", METRIC, {"new_value": 0.0}),
    "walkable stop without a walking time": ("stop_municipality", WALK, {"walk_s": None}),
    "regional centre that is not a municipality": ("regional_centre", CENTRE, {"centre_bfs_nr": 99}),
}


@pytest.mark.parametrize("case", REJECTED)
def test_rejects_the_false_row(rejects, case):
    rejects(*REJECTED[case])
