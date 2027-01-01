import copy
import itertools
import json
import re

import duckdb
import pytest
from conftest import CONTRACTS, FILE_HASH, insert
from jsonschema import Draft202012Validator
from referencing import Registry, Resource
from test_l4_changes import EVENT, INCOMPLETE, TYPES, con, stops
from test_l5_municipal import DESTINATION as LINK_ROW
from test_l5_municipal import RESULTS, SETUP, TOTALS

SCHEMAS = {
    path.name.removesuffix(".schema.json"): json.loads(path.read_text(encoding="utf-8"))
    for path in (CONTRACTS / "publish").glob("*.schema.json")
}
REGISTRY = Registry().with_resources((schema["$id"], Resource.from_contents(schema)) for schema in SCHEMAS.values())
NOTICE = "Unabhängiges Projekt, kein Angebot von Bund, Kanton oder Transportunternehmen."
DELETE = object()

FEED = {"timetable_year": 2027, "kind": "final", "format": "hrdf", "published_on": "2026-12-01", "file_hash": FILE_HASH}
USAGE = {"answer": "allowed", "usable_from": "2027-05-24", "answered_on": "2027-02-01", "reference": "test"}
TIMETABLES = {
    "comparison_id": "c1",
    "purpose": "consultation",
    "old": FEED,
    "new": {**FEED, "timetable_year": 2028, "kind": "draft", "published_on": "2027-05-24"},
    "new_draft_usage": USAGE,
}
SOURCE = {
    "id": "opentransportdata.swiss",
    "attribution": "Quelle der Rohdaten: opentransportdata.swiss",
    "url": "https://opentransportdata.swiss",
    "terms_url": "https://opentransportdata.swiss/de/terms-of-use/",
}
ACCEPTS = {
    "status": "accepts",
    "opens_on": "2027-05-20",
    "closes_on": "2027-06-09",
    "channel_url": "https://www.oev-info.ch/de/fahrplan-entwurf/rueckmeldung-zum-fahrplanentwurf-erfassen",
    "source_url": "https://oev.tg.ch/fahrplan/fahrplanverfahren.html/16984",
    "checked_on": "2026-12-31",
}
BUS = {
    "line_id": "bus",
    "name": "999",
    "operator": "Testbus",
    "scope": "regional",
    "fahrplanfelder": ["80.999"],
    "coverage": {"status": "complete", "confirmation": {"by": "operator", "on": "2027-05-25"}, "evidence": "ev1"},
}
BUS_IN_FINAL = {**BUS, "coverage": {"status": "complete", "evidence": "ev1"}}
RAIL = {**BUS, "line_id": "rail", "name": "S99", "coverage": {"status": "trips_may_be_missing", "evidence": "ev2"}}
DEPARTURES = {
    "metric": "stop_departures",
    "scope": "inside",
    "day_type": "weekday",
    "old": {"state": "value", "value": 8500, "dates_total": 250},
    "new": {"state": "value", "value": 8000, "dates_total": 250},
    "comparable": True,
    "confirmation": "confirmed",
    "change": {"kind": "difference", "value": -2},
    "incomplete_lines": [],
    "evidence": "ev3",
}
UNCLEAR = {
    "metric": "last_departure",
    "scope": "inside",
    "day_type": "weekday",
    "old": {"state": "value", "value": 84600, "dates_holding": 240, "dates_total": 250},
    "new": {"state": "unknown"},
    "comparable": False,
    "confirmation": "not_confirmed",
    "reason": "trips_may_be_missing",
    "incomplete_lines": ["rail"],
    "evidence": "ev4",
}
CENTRE = {"kind": "municipality", "id": "bfs:2", "name": "Zentrum"}
WAIT = {
    **DEPARTURES,
    "metric": "mean_wait",
    "place": CENTRE,
    "direction": "to_place",
    "band": {"start_s": 25200, "end_s": 32400},
    "old": {"state": "value", "value": 900, "dates_holding": 240, "dates_total": 250},
    "new": {"state": "value", "value": 916, "dates_holding": 240, "dates_total": 250},
    "change": {"kind": "difference", "value": 16},
}
LIFT = {
    **UNCLEAR,
    "metric": "operating_end",
    "line_id": "lift",
    "new": {"state": "value", "value": 61200, "dates_holding": 240, "dates_total": 250},
    "reason": "interval_only_in_one_feed",
    "confirmation": "confirmed",
    "incomplete_lines": [],
}
DESTINATION = {
    "place": CENTRE,
    "scope": "inside",
    "day_type": "weekday",
    "old": {"dates_served": 250, "dates_total": 250, "trips": 4500, "linked_trips": 250},
    "new": {"dates_served": 0, "dates_total": 250, "trips": 0, "linked_trips": 0},
    "status": "lost",
    "confirmation": "confirmed",
    "incomplete_lines": [],
    "evidence": "ev5",
}
REMOVED = {
    "event_id": "e1",
    "type": "trip_removed",
    "day_type": "weekday",
    "dates_affected": 250,
    "dates_compared": 250,
    "line_id": "bus",
    "coverage_status": "complete",
    "stop_name": "Testwil, Post",
    "old_time_s": 81000,
    "magnitude": 1,
    "unit": "trips",
    "evidence": "ev6",
}
NOT_IN_DRAFT = {
    "event_id": "e2",
    "type": "not_in_draft",
    "day_type": "weekday",
    "dates_affected": 250,
    "dates_compared": 250,
    "line_id": "rail",
    "coverage_status": "trips_may_be_missing",
    "evidence": "ev7",
}
UNCLEAR_SHIFT = {**NOT_IN_DRAFT, "event_id": "e3", "type": "nearest_trip_differs", "old_time_s": 81000, "new_time_s": 82200}
NAMELESS_CLOSURE = {
    **{key: value for key, value in REMOVED.items() if key != "stop_name"},
    "type": "stop_closed",
    "stop_coverage_status": "complete",
}
CHANGED = {
    "schema_version": "1",
    "notice": NOTICE,
    "data_version": "v1",
    "published_on": "2027-05-26",
    "timetables": TIMETABLES,
    "municipality": {"bfs_nr": 1, "name": "Testwil", "canton": "TG", "status_date": "2027-01-01"},
    "headline": "changed",
    "lines": [BUS, RAIL],
    "metrics": [DEPARTURES, UNCLEAR, WAIT, LIFT],
    "direct_destinations": [DESTINATION],
    "changes": [REMOVED, NOT_IN_DRAFT],
    "unexplained": {"count": 1, "evidence": "ev8"},
    "comment_procedures": {"regional": ACCEPTS, "long_distance": {"status": "unchecked"}},
    "evidence_file": "data/c1/evidence/1.json",
    "sources": [SOURCE],
}
SAME = {**DEPARTURES, "new": DEPARTURES["old"], "change": {"kind": "difference", "value": 0}}
EVERY_DAY = [{**SAME, "day_type": day_type} for day_type in ("weekday", "saturday", "sunday")]
KEPT = {**DESTINATION, "new": DESTINATION["old"], "status": "kept"}
OPEN_DESTINATION = {
    **DESTINATION,
    "status": "not_comparable",
    "confirmation": "not_confirmed",
    "reason": "trips_may_be_missing",
    "incomplete_lines": ["rail"],
}
UNCHANGED = {
    **CHANGED,
    "headline": "unchanged",
    "lines": [BUS],
    "metrics": EVERY_DAY,
    "direct_destinations": [KEPT],
    "changes": [],
    "unexplained": None,
}
PARTLY = {**UNCHANGED, "headline": "unchanged_where_comparable", "lines": [BUS, RAIL], "metrics": [SAME, UNCLEAR]}
NOT_COMPARABLE = {
    **UNCHANGED,
    "headline": "not_comparable",
    "lines": [RAIL],
    "metrics": [UNCLEAR],
    "direct_destinations": [OPEN_DESTINATION],
    "changes": [NOT_IN_DRAFT, UNCLEAR_SHIFT],
}
NO_STOP = {**UNCHANGED, "headline": "no_stop", "lines": [], "metrics": [], "direct_destinations": []}
ANNUAL = {
    **{key: value for key, value in UNCHANGED.items() if key != "comment_procedures"},
    "timetables": {"comparison_id": "c2", "purpose": "annual_change", "old": FEED, "new": {**FEED, "timetable_year": 2028}},
    "lines": [BUS_IN_FINAL],
    "metrics": [{**row, "confirmation": "final"} for row in EVERY_DAY],
    "direct_destinations": [{**KEPT, "confirmation": "final"}],
}
INDEX = {
    "schema_version": "1",
    "notice": NOTICE,
    "data_version": "v1",
    "status_date": "2027-01-01",
    "municipalities": [
        {
            "bfs_nr": 1,
            "name": "Testwil",
            "canton": "TG",
            "former": [{"name": "Alt-Testwil", "bfs_nr": 3, "until": "2025-12-31", "relation": "merged_into"}],
        }
    ],
    "sources": [SOURCE],
}
EVIDENCE = {
    "schema_version": "1",
    "notice": NOTICE,
    "data_version": "v1",
    "timetables": TIMETABLES,
    "bfs_nr": 1,
    "files": [{"file_hash": FILE_HASH, "name": "test.zip", "url": "https://example.org/test.zip"}],
    "row_columns": ["file", "source_row_ref", "line", "stop", "time_s", "dates"],
    "rows": [[0, "FPLAN:120", "999", "Testwil, Post", 81000, 251]],
    "evidence": {"ev6": {"old": [0], "new": []}},
}
ONLY_A_NUMBER = {**PARTLY, "headline": "changed", "metrics": [DEPARTURES, UNCLEAR]}
ONLY_A_DESTINATION = {**PARTLY, "headline": "changed", "direct_destinations": [DESTINATION]}
ONLY_UNEXPLAINED_ROWS = {**PARTLY, "headline": "changed", "unexplained": {"count": 1, "evidence": "ev8"}}
ONE_LINK = {**DESTINATION, "status": "not_comparable", "reason": "link_only_in_one_feed"}
ONLY_OPEN_CHANGES = {**PARTLY, "changes": [NOT_IN_DRAFT, UNCLEAR_SHIFT]}
VALID = {
    "changed": ("municipality", CHANGED),
    "changed, and only a number shows it": ("municipality", ONLY_A_NUMBER),
    "changed, and only a destination shows it": ("municipality", ONLY_A_DESTINATION),
    "changed, and only unexplained rows show it": ("municipality", ONLY_UNEXPLAINED_ROWS),
    "a destination that only one file links": ("municipality", {**CHANGED, "direct_destinations": [ONE_LINK]}),
    "unchanged where comparable, with open changes": ("municipality", ONLY_OPEN_CHANGES),
    "unchanged": ("municipality", UNCHANGED),
    "unchanged where comparable": ("municipality", PARTLY),
    "not comparable": ("municipality", NOT_COMPARABLE),
    "no stop": ("municipality", NO_STOP),
    "two final timetables": ("municipality", ANNUAL),
    "index": ("municipality-index", INDEX),
    "evidence": ("evidence", EVIDENCE),
}


def errors(schema, document):
    return list(Draft202012Validator(SCHEMAS[schema], registry=REGISTRY).iter_errors(document))


def changed(document, path, value):
    result = copy.deepcopy(document)
    target = result
    for key in path[:-1]:
        target = target[key]
    if value is DELETE:
        del target[path[-1]]
    else:
        target[path[-1]] = value
    return result


@pytest.mark.parametrize("name", SCHEMAS)
def test_schema_is_valid(name):
    Draft202012Validator.check_schema(SCHEMAS[name])


@pytest.mark.parametrize("case", VALID)
def test_accepts_the_true_page(case):
    assert errors(*VALID[case]) == []


NO_SERVICE = {"state": "no_service", "dates_total": 250}
NO_CLOCK = {**NO_SERVICE, "dates_holding": 240}
CLOSED = {
    "status": "does_not_accept",
    "next_window": "Frühling 2028",
    "source_url": "https://example.org",
    "checked_on": "2026-12-31",
}
REJECTED = {
    "change shown for a value that is not comparable": ("changed", ["metrics", 1, "change"], {"kind": "difference", "value": 0}),
    "value not comparable without a reason": ("changed", ["metrics", 1, "reason"], DELETE),
    "comparable value with a reason against it": ("changed", ["metrics", 0, "reason"], "source_missing"),
    "comparable value without its change": ("changed", ["metrics", 0, "change"], DELETE),
    "unknown new value called comparable": ("changed", ["metrics", 0, "new"], {"state": "unknown"}),
    "unknown old value called comparable": ("changed", ["metrics", 0, "old"], {"state": "unknown"}),
    "comparable number that rests on an incomplete line": ("changed", ["metrics", 0, "incomplete_lines"], ["rail"]),
    "no service with a number": ("changed", ["metrics", 1, "new"], {**NO_CLOCK, "value": 0}),
    "value without a number": ("changed", ["metrics", 0, "new"], {"state": "value", "dates_total": 250}),
    "unknown value with a number of dates": ("changed", ["metrics", 1, "new"], {"state": "unknown", "dates_total": 250}),
    "total of zero that is not called no service": ("changed", ["metrics", 0, "new", "value"], 0),
    "total that claims to hold on a share of the dates": ("changed", ["metrics", 0, "new", "dates_holding"], 250),
    "typical wait without the dates it holds on": ("changed", ["metrics", 2, "new", "dates_holding"], DELETE),
    "wait without its place": ("changed", ["metrics", 2, "place"], DELETE),
    "wait without its direction": ("changed", ["metrics", 2, "direction"], DELETE),
    "wait without its time band": ("changed", ["metrics", 2, "band"], DELETE),
    "total of the municipality with a place": ("changed", ["metrics", 0, "place"], CENTRE),
    "total of the municipality with a time band": ("changed", ["metrics", 0, "band"], WAIT["band"]),
    "total of the municipality with a line": ("changed", ["metrics", 0, "line_id"], "bus"),
    "lift without its line": ("changed", ["metrics", 3, "line_id"], DELETE),
    "departures with the reason of a link": ("changed", ["metrics", 1, "reason"], "link_only_in_one_feed"),
    "bus with the reason of a lift": ("changed", ["metrics", 1, "reason"], "interval_only_in_one_feed"),
    "comparable number that nobody confirmed": ("changed", ["metrics", 0, "confirmation"], "not_confirmed"),
    "number of a draft called final": ("changed", ["metrics", 0, "confirmation"], "final"),
    "confirmed number with an incomplete line": ("changed", ["metrics", 3, "incomplete_lines"], ["rail"]),
    "number of a final timetable called confirmed": ("two final timetables", ["metrics", 0, "confirmation"], "confirmed"),
    "destination of a draft called final": ("changed", ["direct_destinations", 0, "confirmation"], "final"),
    "destination of a final timetable called confirmed": (
        "two final timetables",
        ["direct_destinations", 0, "confirmation"],
        "confirmed",
    ),
    "confirmed destination with an incomplete line": (
        "not comparable",
        ["direct_destinations", 0, "confirmation"],
        "confirmed",
    ),
    "lost destination that nobody confirmed": ("changed", ["direct_destinations", 0, "confirmation"], "not_confirmed"),
    "lost destination that is still served": ("changed", ["direct_destinations", 0, "new"], {"dates_served": 1, "dates_total": 250, "trips": 1, "linked_trips": 0}),
    "lost destination that was never served": ("changed", ["direct_destinations", 0, "old"], DESTINATION["new"]),
    "lost destination with an unknown new year": ("changed", ["direct_destinations", 0, "new"], None),
    "kept destination that is no longer served": ("unchanged", ["direct_destinations", 0, "new"], DESTINATION["new"]),
    "destination without its number of trips": ("changed", ["direct_destinations", 0, "old", "trips"], DELETE),
    "destination without its trips over a link": ("changed", ["direct_destinations", 0, "old", "linked_trips"], DELETE),
    "negative number of trips over a link": ("changed", ["direct_destinations", 0, "old", "linked_trips"], -1),
    "trips over a link to a destination that is not served": ("changed", ["direct_destinations", 0, "new", "linked_trips"], 1),
    "served destination without a trip": ("changed", ["direct_destinations", 0, "old", "trips"], 0),
    "trips to a destination that is not served": ("changed", ["direct_destinations", 0, "new", "trips"], 1),
    "destination not comparable because it runs on few dates": (
        "not comparable",
        ["direct_destinations", 0, "reason"],
        "differs_between_dates",
    ),
    "gained destination that existed before": (
        "changed",
        ["direct_destinations", 0],
        {**KEPT, "status": "gained"},
    ),
    "municipality with a foreign id": ("changed", ["direct_destinations", 0, "place", "id"], "foreign:konstanz"),
    "foreign place with the id of a municipality": ("changed", ["direct_destinations", 0, "place", "kind"], "foreign"),
    "ended service shown as a difference": ("changed", ["metrics", 0, "new"], NO_SERVICE),
    "started service shown as a difference": ("changed", ["metrics", 0, "old"], NO_SERVICE),
    "ended last connection shown as a difference": ("changed", ["metrics", 2, "new"], NO_CLOCK),
    "difference shown as an ended service": ("changed", ["metrics", 0, "change"], {"kind": "service_ended"}),
    "lost destination on an incomplete line": ("changed", ["direct_destinations", 0, "incomplete_lines"], ["rail"]),
    "destination not comparable without a reason": ("changed", ["direct_destinations", 0, "status"], "not_comparable"),
    "missing line reported as not in the draft although complete": ("changed", ["changes", 1, "coverage_status"], "complete"),
    "gained destination with a reason against it": ("changed", ["direct_destinations", 0, "reason"], "source_missing"),
    "no service in both years shown as a difference": (
        "changed",
        ["metrics", 0],
        {**DEPARTURES, "old": NO_SERVICE, "new": NO_SERVICE},
    ),
    "difference without a value": ("changed", ["metrics", 0, "change"], {"kind": "difference"}),
    "size without a unit": ("changed", ["changes", 0, "unit"], DELETE),
    "metric without evidence": ("changed", ["metrics", 0, "evidence"], DELETE),
    "metric with empty evidence": ("changed", ["metrics", 0, "evidence"], ""),
    "destination without evidence": ("changed", ["direct_destinations", 0, "evidence"], DELETE),
    "change without evidence": ("changed", ["changes", 0, "evidence"], DELETE),
    "coverage without evidence": ("changed", ["lines", 0, "coverage", "evidence"], DELETE),
    "unexplained rows without evidence": ("changed", ["unexplained", "evidence"], DELETE),
    "number in a field the contract does not know": ("changed", ["departures"], 34),
    "page without coverage": ("changed", ["lines"], DELETE),
    "page without a data version": ("changed", ["data_version"], DELETE),
    "page without the source of the timetable": ("changed", ["sources", 0, "id"], "other"),
    "page without the independence notice": ("changed", ["notice"], DELETE),
    "page with another notice": ("changed", ["notice"], "Offizielles Angebot"),
    "change headline without a change": ("unchanged", ["headline"], "changed"),
    "change headline over unclear numbers": ("not comparable", ["headline"], "changed"),
    "nothing changed although a line is incomplete": ("unchanged", ["lines"], [RAIL]),
    "nothing changed although a line is new": ("unchanged", ["lines", 0, "coverage"], None),
    "nothing changed although a number differs": ("unchanged", ["metrics"], [*EVERY_DAY, DEPARTURES]),
    "nothing changed although a number is unclear": ("unchanged", ["metrics"], [*EVERY_DAY, UNCLEAR]),
    "nothing changed without any number": ("unchanged", ["metrics"], []),
    "nothing changed without a word about weekdays": ("unchanged", ["metrics"], EVERY_DAY[1:]),
    "nothing changed without a word about Saturdays": ("unchanged", ["metrics"], EVERY_DAY[::2]),
    "nothing changed without a word about Sundays": ("unchanged", ["metrics"], EVERY_DAY[:2]),
    "nothing changed on Sundays, shown by another number": (
        "unchanged", ["metrics"], [*EVERY_DAY[:2], {**WAIT, "day_type": "sunday", "new": WAIT["old"], "change": {"kind": "difference", "value": 0}}],
    ),
    "changed page without its lines": ("changed", ["lines"], []),
    "unchanged page without its lines": ("unchanged", ["lines"], []),
    "partly unchanged page without its lines": ("unchanged where comparable", ["lines"], []),
    "page that cannot compare and names no line": ("not comparable", ["lines"], []),
    "number for a wider scope that nothing delivers yet": ("changed", ["metrics", 0, "scope"], "reachable"),
    "destination for a wider scope that nothing delivers yet": ("changed", ["direct_destinations", 0, "scope"], "reachable"),
    "nothing changed although a destination is lost": ("unchanged", ["direct_destinations"], [DESTINATION]),
    "nothing changed although a trip is removed": ("unchanged", ["changes"], [REMOVED]),
    "nothing changed although rows are unexplained": ("unchanged", ["unexplained"], {"count": 1, "evidence": "ev8"}),
    "partly unchanged although a number differs": ("unchanged where comparable", ["metrics", 0], DEPARTURES),
    "partly unchanged without a comparable number": ("unchanged where comparable", ["metrics"], [UNCLEAR]),
    "partly unchanged although a destination is lost": (
        "unchanged where comparable",
        ["direct_destinations"],
        [DESTINATION],
    ),
    "partly unchanged although a trip is removed": ("unchanged where comparable", ["changes"], [REMOVED]),
    "partly unchanged although rows are unexplained": (
        "unchanged where comparable",
        ["unexplained"],
        {"count": 1, "evidence": "ev8"},
    ),
    "not comparable with a comparable number": ("not comparable", ["metrics"], [SAME]),
    "not comparable with a kept destination": ("not comparable", ["direct_destinations"], [KEPT]),
    "not comparable with a removed trip": ("not comparable", ["changes"], [REMOVED]),
    "no stop but a line": ("no stop", ["lines"], [BUS]),
    "no stop but a number": ("no stop", ["metrics"], [SAME]),
    "no stop but a destination": ("no stop", ["direct_destinations"], [KEPT]),
    "no stop but a change": ("no stop", ["changes"], [NOT_IN_DRAFT]),
    "page of another schema version": ("changed", ["schema_version"], "2"),
    "index of another schema version": ("index", ["schema_version"], "2"),
    "evidence of another schema version": ("evidence", ["schema_version"], "2"),
    "complete line of a draft without a confirmation": ("changed", ["lines", 0, "coverage", "confirmation"], DELETE),
    "confirmation by a person": ("changed", ["lines", 0, "coverage", "confirmation", "by"], "Test Person"),
    "confirmation without its day": ("changed", ["lines", 0, "coverage", "confirmation", "on"], DELETE),
    "confirmation of a final timetable": ("two final timetables", ["lines"], [BUS]),
    "closed stop without a name": ("changed", ["changes", 0], NAMELESS_CLOSURE),
    "changed although every change is open": ("unchanged where comparable, with open changes", ["headline"], "changed"),
    "changed because of unexplained rows, without a comparable number": (
        "changed, and only unexplained rows show it",
        ["metrics"],
        [UNCLEAR],
    ),
    "changed although nobody runs in either year": (
        "changed, and only a number shows it",
        ["metrics"],
        [{**DEPARTURES, "old": NO_SERVICE, "new": NO_SERVICE, "change": {"kind": "no_service_in_both"}}],
    ),
    "draft without permission": ("changed", ["timetables", "new_draft_usage"], DELETE),
    "draft with an open question": ("changed", ["timetables", "new_draft_usage", "answer"], "unanswered"),
    "draft on the old side without permission": ("changed", ["timetables", "old", "kind"], "draft"),
    "permission on a final timetable": ("two final timetables", ["timetables", "new_draft_usage"], USAGE),
    "consultation without a draft": (
        "changed",
        ["timetables"],
        {"comparison_id": "c1", "purpose": "consultation", "old": FEED, "new": FEED},
    ),
    "permission on a final old timetable": ("changed", ["timetables", "old_draft_usage"], USAGE),
    "consultation without the canton's procedure": ("changed", ["comment_procedures"], DELETE),
    "missing procedure for long distance": ("changed", ["comment_procedures", "long_distance"], DELETE),
    "comment procedure outside a consultation": (
        "two final timetables",
        ["comment_procedures"],
        CHANGED["comment_procedures"],
    ),
    "unchecked canton that offers a channel": (
        "changed",
        ["comment_procedures", "long_distance", "channel_url"],
        "https://example.org",
    ),
    "open procedure without a closing date": ("changed", ["comment_procedures", "regional", "closes_on"], DELETE),
    "closed procedure without the next chance": (
        "changed",
        ["comment_procedures", "regional"],
        {key: value for key, value in CLOSED.items() if key != "next_window"},
    ),
    "checked procedure without a source": ("changed", ["comment_procedures", "regional", "source_url"], DELETE),
    "closed procedure that offers a channel": (
        "changed",
        ["comment_procedures", "regional"],
        {**CLOSED, "channel_url": "https://example.org"},
    ),
    "unchecked canton with a source": (
        "changed",
        ["comment_procedures", "long_distance", "source_url"],
        "https://example.org",
    ),
    "open procedure with a later chance": ("changed", ["comment_procedures", "regional", "next_window"], "2028"),
    "day that does not exist": ("changed", ["published_on"], "2027-13-01"),
    "source link without encryption": ("changed", ["sources", 0, "url"], "http://example.org"),
    "shortened file hash": ("changed", ["timetables", "old", "file_hash"], "abc"),
    "evidence file on another host": ("changed", ["evidence_file"], "https://example.org/1.json"),
    "index without a municipality": ("index", ["municipalities"], []),
    "index without a source": ("index", ["sources"], []),
    "former name without its last day": ("index", ["municipalities", 0, "former", 0, "until"], DELETE),
    "municipality without its canton": ("index", ["municipalities", 0, "canton"], DELETE),
    "evidence of a draft without permission": ("evidence", ["timetables", "new_draft_usage"], DELETE),
    "evidence that cites no row": ("evidence", ["evidence", "ev6", "old"], []),
    "source row without its reference": ("evidence", ["rows", 0, 1], None),
    "source row with a missing column": ("evidence", ["rows", 0], [0, "FPLAN:120", "999", "Testwil, Post", 81000]),
    "source row with an extra column": (
        "evidence",
        ["rows", 0],
        [0, "FPLAN:120", "999", "Testwil, Post", 81000, 251, "x"],
    ),
    "source rows with swapped columns": ("evidence", ["row_columns"], ["source_row_ref", "file"]),
    "evidence that cites a row by name": ("evidence", ["evidence", "ev6", "old"], ["FPLAN:120"]),
    "new evidence that cites a row by name": ("evidence", ["evidence", "ev6", "new"], ["FPLAN:120"]),
    "evidence without a source file": ("evidence", ["files"], []),
}


@pytest.mark.parametrize("case", REJECTED)
def test_rejects_the_false_page(case):
    base, path, value = REJECTED[case]
    schema, document = VALID[base]
    assert errors(schema, changed(document, path, value))


def objects(node, path=()):
    if isinstance(node, dict):
        yield path, node
    for key, value in node.items() if isinstance(node, dict) else enumerate(node) if isinstance(node, list) else ():
        yield from objects(value, (*path, key))


OPTIONAL = {"stop_name", "old_time_s"}


@pytest.mark.parametrize("answer, accepted", [("allowed", True), ("officially_released", True), ("refused", False), ("unanswered", False)])
def test_a_draft_page_names_what_opened_the_draft(answer, accepted):
    page = changed(CHANGED, ["timetables", "new_draft_usage", "answer"], answer)
    assert (errors("municipality", page) == []) is accepted


@pytest.mark.parametrize("case", VALID)
def test_every_field_is_required_and_no_unknown_field_is_accepted(case):
    schema, document = VALID[case]
    wrongly_accepted = []
    for path, node in objects(document):
        if path != ("evidence",) and not errors(schema, changed(document, [*path, "unknown_field"], 1)):
            wrongly_accepted.append(("unknown field", path))
        for key in node:
            optional = key in OPTIONAL or path == ("evidence",)
            if not optional and not errors(schema, changed(document, [*path, key], DELETE)):
                wrongly_accepted.append(("missing", *path, key))
    assert wrongly_accepted == []


def test_page_and_table_accept_the_same_changes(stops):
    gone = {"comparison_id": "c1", "old_line_uid": "gone", "operator_id": "o1", "status": "absent_unexplained"}
    insert(stops, "coverage", {**gone, "basis": "test", "evidence_id": "ev1"})
    lines = {**{status: line for line, status in INCOMPLETE.items()}, "absent_unexplained": "gone", "complete": "bus"}
    assert set(lines) == set(SCHEMAS["municipality"]["$defs"]["coverage_status"]["enum"])
    places = [(None, None), ("A", "complete"), ("B", "incomplete")]
    accepted, different = set(), []
    for number, (kind, status, place) in enumerate(itertools.product(TYPES, [None, *lines], places)):
        stop_uid, stop_status = place
        shared = {"type": kind, "coverage_status": status, "stop_coverage_status": stop_status}
        row = {**EVENT, **shared, "event_id": str(number), "old_line_uid": lines.get(status), "old_stop_uid": stop_uid}
        try:
            insert(stops, "change_event", row)
            table_accepts = True
        except duckdb.ConstraintException:
            table_accepts = False
        event = {**REMOVED, **shared, "event_id": str(number), "line_id": lines.get(status), "new_time_s": 82200}
        event = {key: value for key, value in event.items() if value is not None}
        if (errors("municipality", changed(CHANGED, ["changes"], [REMOVED, event])) == []) != table_accepts:
            different.append((kind, status, stop_status, table_accepts))
        accepted.add(table_accepts)
    assert different == []
    assert accepted == {True, False}


def side(row, name):
    fields = {"state": f"{name}_state", "value": f"{name}_value"}
    fields |= {f"dates_{part}": f"{name}_dates_{part}" for part in ("holding", "total")}
    return {key: row[column] for key, column in fields.items() if row[column] is not None}


def shown(row):
    result = {key: row[key] for key in ("scope", "day_type", "comparable", "confirmation")}
    result |= {"metric": row.get("metric", "mean_wait"), "old": side(row, "old"), "new": side(row, "new")}
    result |= {"incomplete_lines": [], "evidence": row["evidence_id"]}
    if row["reason"]:
        result["reason"] = row["reason"]
    if "place_id" in row:
        result |= {"place": CENTRE, "direction": row["direction"]}
    if "band" in row:
        result["band"] = WAIT["band"]
    if "line_uid" in row:
        result["line_id"] = row["line_uid"]
    if row["comparable"]:
        states = row["old_state"], row["new_state"]
        kinds = {("value", "no_service"): "service_ended", ("no_service", "value"): "service_started"}
        kinds[("no_service", "no_service")] = "no_service_in_both"
        result["change"] = {"kind": kinds[states]} if states in kinds else {"kind": "difference", "value": 0}
    return result


def sides():
    yield {"state": "unknown", "value": None, "dates_holding": None, "dates_total": None}
    for state, value, total in itertools.product(["value", "no_service"], [None, 0, 900], [None, 250]):
        for holding in (None, 240):
            yield {"state": state, "value": value, "dates_holding": holding, "dates_total": total}


@pytest.mark.parametrize("table, row", [*RESULTS.items(), *TOTALS.items()], ids=lambda item: item if isinstance(item, str) else "")
def test_page_and_table_accept_the_same_numbers(con, table, row):
    for name, content in SETUP:
        insert(con, name, content)
    validator = Draft202012Validator({"$ref": SCHEMAS["municipality"]["$id"] + "#/$defs/metric"}, registry=REGISTRY)
    good_side = {key: row[f"old_{key}"] for key in ("state", "value", "dates_holding", "dates_total")}
    judged = [(True, None), (False, None), (True, "unconfirmed"), (False, "unconfirmed"), (False, "interval_only_in_one_feed")]
    pairs = [pair for one in sides() for pair in ((one, good_side), (good_side, one), (one, one))]
    accepted, different = set(), []
    for (old, new), (comparable, reason), confirmation in itertools.product(pairs, judged, ["final", "confirmed", "not_confirmed"]):
        values = {f"old_{key}": value for key, value in old.items()} | {f"new_{key}": value for key, value in new.items()}
        full = {**row, **values, "comparable": comparable, "reason": reason, "confirmation": confirmation}
        try:
            insert(con, table, full)
            con.execute(f"DELETE FROM {table}")
            table_accepts = True
        except duckdb.ConstraintException:
            table_accepts = False
        if validator.is_valid(shown(full)) != table_accepts:
            different.append((old, new, comparable, reason, confirmation, table_accepts))
        accepted.add(table_accepts)
    assert different == []
    assert accepted == {True, False}


def test_page_and_table_accept_the_same_destinations(con):
    for name, content in SETUP:
        insert(con, name, content)
    validator = Draft202012Validator({"$ref": SCHEMAS["municipality"]["$id"] + "#/$defs/destination"}, registry=REGISTRY)
    statuses, reasons = ["gained", "lost", "kept", "not_comparable"], [None, "unconfirmed", "link_only_in_one_feed", "differs_between_dates"]
    accepted, different = set(), []
    sides = [None, (0, 0, 0), (50, 60, 0), (50, 60, 60), (50, 0, 0), (0, 60, 0), (0, 0, 1)]
    for old, new, status, reason, confirmation in itertools.product(sides, sides, statuses, reasons, ["final", "confirmed", "not_confirmed"]):
        served = {"old": old, "new": new}
        row = {**LINK_ROW, "status": status, "reason": reason, "confirmation": confirmation}
        row |= {f"{name}_dates_served": value and value[0] for name, value in served.items()}
        row |= {f"{name}_trips": value and value[1] for name, value in served.items()}
        row |= {f"{name}_linked_trips": value and value[2] for name, value in served.items()}
        row |= {f"{name}_dates_total": None if value is None else 250 for name, value in served.items()}
        page = {**DESTINATION, "status": status, "confirmation": confirmation}
        page |= {name: None if value is None else {"dates_served": value[0], "dates_total": 250, "trips": value[1], "linked_trips": value[2]} for name, value in served.items()}
        page |= {"reason": reason} if reason else {}
        try:
            insert(con, "direct_destination", row)
            con.execute("DELETE FROM direct_destination")
            table_accepts = True
        except duckdb.ConstraintException:
            table_accepts = False
        if validator.is_valid(page) != table_accepts:
            different.append((old, new, status, reason, confirmation, table_accepts))
        accepted.add(table_accepts)
    assert different == []
    assert accepted == {True, False}


ENUMS = {
    "reason": ("interval_service", "reason", ["reason"]),
    "confirmation": ("municipality_metric", "confirmation", ["confirmation"]),
    "place kind": ("place", "kind", ["place", "properties", "kind"]),
    "direction": ("place_metric", "direction", ["metric", "properties", "direction"]),
    "value state": ("municipality_metric", "old_state", ["state_value", "properties", "state"]),
    "destination status": ("direct_destination", "status", ["destination", "properties", "status"]),
    "coverage status": ("coverage", "status", ["coverage_status"]),
    "change type": ("change_event", "type", ["change_event", "properties", "type"]),
    "procedure status": ("canton_procedure", "status", ["procedure", "properties", "status"]),
}


@pytest.mark.parametrize("name", ENUMS)
def test_page_knows_the_same_codes_as_the_table(con, name):
    table, column, path = ENUMS[name]
    node = SCHEMAS["municipality"]["$defs"]
    for key in path:
        node = node[key]
    if name == "change type":
        assert sorted(node["enum"]) == sorted(TYPES)
        return
    checks = con.execute(
        "SELECT constraint_text FROM duckdb_constraints() WHERE table_name = ? AND constraint_type = 'CHECK'", [table]
    ).fetchall()
    lists = [text for (text,) in checks if re.match(rf'CHECK\(\(+"?{column}"? IN \(', text)]
    assert len(lists) == 1
    assert sorted(node["enum"]) == sorted(re.findall(r"'([^']*)'", lists[0]))


def test_page_knows_every_metric_of_the_tables(con):
    checks = con.execute(
        "SELECT constraint_text FROM duckdb_constraints() WHERE table_name IN ('municipality_metric', 'place_metric', 'interval_service')"
    ).fetchall()
    lists = [text for (text,) in checks if re.match(r'CHECK\(\(+"?metric"? IN \(', text)]
    assert len(lists) == 3
    known = SCHEMAS["municipality"]["$defs"]["metric"]["properties"]["metric"]["enum"]
    assert sorted(known) == sorted(["mean_wait", *re.findall(r"'([^']*)'", " ".join(lists))])
