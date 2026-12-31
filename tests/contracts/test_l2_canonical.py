import pytest
from conftest import LINEAGE, insert, stop, trip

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

REJECTED = {
    "departure before arrival": ("call", CALL, {"dep_s": 89_999}),
    "boarding without a departure time": ("call", CALL, {"dep_s": None}),
    "alighting without an arrival time": ("call", CALL, {"arr_s": None}),
    "call at an unknown stop": ("call", CALL, {"stop_uid": "X"}),
    "call without a source row": ("call", CALL, {"source_row_ref": None}),
    "placeholder instead of a stop identifier": (
        "stop",
        {**stop("C"), "sloid": "ch:1:sloid:3000"},
        {"sloid": "missingSLOID_8302589"},
    ),
    "trip that continues as itself": ("trip_link", LINK, {"to_trip_uid": "t1"}),
    "operation that ends before it starts": ("trip_frequency", FREQUENCY, {"end_s": 30_600}),
}


@pytest.mark.parametrize("case", REJECTED)
def test_rejects_the_false_row(rejects, case):
    rejects(*REJECTED[case])


def test_one_train_can_split_into_two(con):
    insert(con, "trip", trip("t3"))
    insert(con, "trip_link", LINK)
    insert(con, "trip_link", {**LINK, "to_trip_uid": "t3"})
    assert con.execute("SELECT count(*) FROM trip_link WHERE from_trip_uid = 't1'").fetchone() == (2,)
