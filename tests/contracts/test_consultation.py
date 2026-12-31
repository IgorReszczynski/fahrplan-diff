import datetime as dt

import pytest

OPEN = {
    "canton": "TG",
    "timetable_year": 2028,
    "line_scope": "regional",
    "accepts_comments": True,
    "opens_on": dt.date(2027, 5, 20),
    "closes_on": dt.date(2027, 6, 9),
    "channel_url": "https://www.oev-info.ch/de/fahrplan-entwurf/rueckmeldung-zum-fahrplanentwurf-erfassen",
    "source_url": "https://oev.tg.ch/fahrplan/fahrplanverfahren.html/16984",
    "checked_on": dt.date(2026, 12, 31),
}
CLOSED = {
    "canton": "ZH",
    "timetable_year": 2028,
    "line_scope": "regional",
    "accepts_comments": False,
    "next_window": "spring 2028",
    "source_url": "https://www.stadt-zuerich.ch/de/mobilitaet/oeffentlicher-verkehr/rvkz/das-fahrplanverfahren.html",
    "checked_on": dt.date(2026, 12, 31),
}

REJECTED = {
    "open procedure without a closing date": (OPEN, {"closes_on": None}),
    "open procedure without a channel": (OPEN, {"channel_url": None}),
    "closed procedure without the next chance": (CLOSED, {"next_window": None}),
}


@pytest.mark.parametrize("case", REJECTED)
def test_rejects_the_false_row(rejects, case):
    row, change = REJECTED[case]
    rejects("canton_procedure", row, change)
