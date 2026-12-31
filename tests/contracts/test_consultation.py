import datetime as dt

import pytest
from conftest import FILE_HASH, feed, insert

THURGAU = {
    "canton": "TG",
    "timetable_year": 2028,
    "line_scope": "regional",
    "status": "accepts",
    "opens_on": dt.date(2027, 5, 20),
    "closes_on": dt.date(2027, 6, 9),
    "channel_url": "https://www.oev-info.ch/de/fahrplan-entwurf/rueckmeldung-zum-fahrplanentwurf-erfassen",
    "source_url": "https://oev.tg.ch/fahrplan/fahrplanverfahren.html/16984",
    "checked_on": dt.date(2026, 12, 31),
}
ZURICH = {
    "canton": "ZH",
    "timetable_year": 2028,
    "line_scope": "regional",
    "status": "does_not_accept",
    "next_window": "Frühling 2028",
    "source_url": "https://www.stadt-zuerich.ch/de/mobilitaet/oeffentlicher-verkehr/rvkz/das-fahrplanverfahren.html",
    "checked_on": dt.date(2026, 12, 31),
}
UNCHECKED = {"canton": "GR", "timetable_year": 2028, "line_scope": "regional", "status": "unchecked"}
ALLOWED = {
    "timetable_year": 2028,
    "answer": "allowed",
    "usable_from": dt.date(2027, 5, 24),
    "answered_on": dt.date(2027, 2, 1),
    "reference": "test",
}
UNANSWERED = {"timetable_year": 2028, "answer": "unanswered"}
RELEASED = {**ALLOWED, "answer": "officially_released", "usable_from": dt.date(2027, 6, 17)}
REFUSED = {**ALLOWED, "answer": "refused", "usable_from": None}

REJECTED = {
    "open procedure without an opening date": ("canton_procedure", THURGAU, {"opens_on": None}),
    "open procedure without a closing date": ("canton_procedure", THURGAU, {"closes_on": None}),
    "open procedure without a channel": ("canton_procedure", THURGAU, {"channel_url": None}),
    "procedure that closes before it opens": ("canton_procedure", THURGAU, {"closes_on": dt.date(2027, 5, 19)}),
    "procedure of another year": ("canton_procedure", THURGAU, {"opens_on": dt.date(2019, 5, 27), "closes_on": dt.date(2019, 6, 16)}),
    "procedure that closes in the year of the timetable": ("canton_procedure", THURGAU, {"closes_on": dt.date(2028, 6, 9)}),
    "procedure that opens a year too early": ("canton_procedure", THURGAU, {"opens_on": dt.date(2026, 5, 20)}),
    "procedure that was last checked years ago": ("canton_procedure", THURGAU, {"checked_on": dt.date(2025, 12, 31)}),
    "closed procedure without the next chance": ("canton_procedure", ZURICH, {"next_window": None}),
    "checked procedure without a source": ("canton_procedure", ZURICH, {"source_url": None}),
    "checked procedure without the day of the check": ("canton_procedure", ZURICH, {"checked_on": None}),
    "unchecked canton called open": ("canton_procedure", UNCHECKED, {"status": "accepts"}),
    "unchecked canton called closed": ("canton_procedure", UNCHECKED, {"status": "does_not_accept"}),
    "unchecked canton with a comment channel": ("canton_procedure", UNCHECKED, {"channel_url": "https://example.org"}),
    "canton that does not exist": ("canton_procedure", UNCHECKED, {"canton": "XX"}),
    "permission without its first day": ("draft_usage_answer", ALLOWED, {"usable_from": None}),
    "official release without its day": ("draft_usage_answer", RELEASED, {"usable_from": None}),
    "official release without a reference": ("draft_usage_answer", RELEASED, {"reference": None}),
    "permission without a reference": ("draft_usage_answer", ALLOWED, {"reference": None}),
    "permission without the day of the answer": ("draft_usage_answer", ALLOWED, {"answered_on": None}),
    "open question with a first day of use": ("draft_usage_answer", UNANSWERED, {"usable_from": dt.date(2027, 5, 24)}),
}


@pytest.mark.parametrize("case", REJECTED)
def test_rejects_the_false_row(rejects, case):
    rejects(*REJECTED[case])


def test_canton_zurich_takes_long_distance_but_no_regional_comments(con):
    insert(con, "canton_procedure", ZURICH)
    insert(con, "canton_procedure", {**THURGAU, "canton": "ZH", "line_scope": "long_distance"})
    rows = con.execute("SELECT line_scope, status FROM canton_procedure WHERE canton = 'ZH' ORDER BY line_scope")
    assert rows.fetchall() == [("long_distance", "accepts"), ("regional", "does_not_accept")]


def publishable(con, published_on):
    insert(con, "data_release", {"data_version": "v1", "published_on": published_on, "pipeline_version": "test"})
    return [row[0] for row in con.execute("SELECT comparison_id FROM publishable_comparison").fetchall()]


@pytest.mark.parametrize("answer", [None, UNANSWERED, REFUSED, {**ALLOWED, "timetable_year": 2027}])
def test_draft_comparison_is_held_without_permission_for_its_year(con, answer):
    if answer:
        insert(con, "draft_usage_answer", answer)
    assert publishable(con, dt.date(2027, 12, 31)) == []


@pytest.mark.parametrize("day, expected", [(dt.date(2027, 5, 23), []), (dt.date(2027, 5, 24), ["c1"])])
def test_draft_comparison_is_held_until_the_first_permitted_day(con, day, expected):
    insert(con, "draft_usage_answer", ALLOWED)
    assert publishable(con, day) == expected


@pytest.mark.parametrize("day, expected", [(dt.date(2027, 6, 16), []), (dt.date(2027, 6, 17), ["c1"])])
def test_official_release_opens_the_draft_on_its_day(con, day, expected):
    insert(con, "draft_usage_answer", RELEASED)
    assert publishable(con, day) == expected


@pytest.mark.parametrize("day, expected", [(dt.date(2027, 5, 23), []), (dt.date(2027, 5, 24), ["c2"])])
def test_draft_on_the_old_side_is_held_too(con, day, expected):
    con.execute("DELETE FROM coverage")
    con.execute("DELETE FROM comparison")
    insert(con, "draft_usage_answer", ALLOWED)
    insert(con, "feed", feed("final28", 2028, "final"))
    comparison = {"old_feed_id": "new", "new_feed_id": "final28", "purpose": "backtest", "pipeline_version": "test"}
    insert(con, "comparison", {"comparison_id": "c2", **comparison})
    assert publishable(con, day) == expected


DRAFT_URL = "https://example.org/draft-2028.zip"
NEW_HASH = "b" * 64


def newer_draft(con, published_on=dt.date(2027, 6, 3), **change):
    insert(con, "feed", {**feed("new2", 2028, "draft"), "published_on": published_on, **change})


def fetched(con, number, file_hash, day):
    if number == 0:
        insert(con, "raw_file", {"file_hash": NEW_HASH, "size_bytes": 10, "media_type": "application/zip"})
        insert(con, "source", {
            "source_id": "test", "publisher": "test", "dataset_page": "https://example.org", "attribution": "test", "read_on": day,
        })
        insert(con, "terms_copy", {"terms_id": "t", "url": "https://example.org/terms", "retrieved_at": dt.datetime(2027, 6, 1), "file_hash": FILE_HASH})
    insert(con, "retrieval", {
        "retrieval_id": str(number), "source_id": "test", "url": DRAFT_URL, "retrieved_at": dt.datetime.combine(day, dt.time(9)),
        "outcome": "stored", "http_status": 200, "expected_bytes": 10, "received_bytes": 10, "file_hash": file_hash, "licence": "test", "terms_id": "t",
    })


@pytest.mark.parametrize("day, expected", [(dt.date(2027, 6, 2), ["c1"]), (dt.date(2027, 6, 3), [])])
def test_a_newer_draft_stops_the_page_of_the_older_one(con, day, expected):
    insert(con, "draft_usage_answer", ALLOWED)
    newer_draft(con)
    assert publishable(con, day) == expected


@pytest.mark.parametrize(
    "change", [{"timetable_year": 2029}, {"kind": "final"}, {"format": "hrdf"}, {"published_on": dt.date(2027, 5, 20)}], ids=str
)
def test_only_a_newer_draft_of_the_same_kind_stops_the_page(con, change):
    insert(con, "draft_usage_answer", ALLOWED)
    newer_draft(con, **change)
    assert publishable(con, dt.date(2027, 6, 30)) == ["c1"]


@pytest.mark.parametrize("day, expected", [(dt.date(2027, 6, 3), ["c1"]), (dt.date(2027, 6, 4), [])])
def test_another_file_at_the_same_address_stops_the_page(con, day, expected):
    insert(con, "draft_usage_answer", ALLOWED)
    fetched(con, 0, FILE_HASH, dt.date(2027, 6, 2))
    fetched(con, 1, NEW_HASH, dt.date(2027, 6, 4))
    assert publishable(con, day) == expected


def test_the_same_file_fetched_again_does_not_stop_the_page(con):
    insert(con, "draft_usage_answer", ALLOWED)
    fetched(con, 0, NEW_HASH, dt.date(2027, 6, 2))
    fetched(con, 1, FILE_HASH, dt.date(2027, 6, 3))
    fetched(con, 2, FILE_HASH, dt.date(2027, 6, 4))
    assert publishable(con, dt.date(2027, 6, 5)) == ["c1"]


def test_the_draft_of_the_next_year_at_the_same_address_does_not_stop_the_page(con):
    insert(con, "draft_usage_answer", ALLOWED)
    fetched(con, 0, FILE_HASH, dt.date(2027, 6, 2))
    fetched(con, 1, NEW_HASH, dt.date(2028, 5, 22))
    assert publishable(con, dt.date(2028, 5, 23)) == []
    insert(con, "feed", {**feed("next", 2029, "draft"), "source_file_hash": NEW_HASH})
    assert con.execute("SELECT comparison_id FROM publishable_comparison").fetchall() == [("c1",)]


def test_an_older_draft_can_still_be_compared_with_the_final_timetable(con):
    con.execute("DELETE FROM coverage")
    con.execute("DELETE FROM comparison")
    insert(con, "draft_usage_answer", ALLOWED)
    insert(con, "feed", feed("final28", 2028, "final"))
    newer_draft(con)
    comparison = {"old_feed_id": "new", "new_feed_id": "final28", "purpose": "backtest", "pipeline_version": "test"}
    insert(con, "comparison", {"comparison_id": "c2", **comparison})
    assert publishable(con, dt.date(2027, 6, 30)) == ["c2"]


def test_two_final_timetables_need_no_permission(con):
    insert(con, "feed", feed("final28", 2028, "final"))
    comparison = {"old_feed_id": "old", "new_feed_id": "final28", "purpose": "annual_change", "pipeline_version": "test"}
    insert(con, "comparison", {"comparison_id": "c2", **comparison})
    assert publishable(con, dt.date(2027, 9, 10)) == ["c2"]
