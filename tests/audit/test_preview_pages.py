import copy
import datetime as dt
import hashlib
import importlib.util
import io
import json
import subprocess
import sys
import zipfile
from pathlib import Path

import duckdb
import pytest

SCRIPT = Path(__file__).parents[2] / "audit" / "preview_pages.py"
spec = importlib.util.spec_from_file_location("preview_pages", SCRIPT)
preview_pages = importlib.util.module_from_spec(spec)
spec.loader.exec_module(preview_pages)

PERIODS = {
    "final2026": ("20251210", dt.date(2025, 12, 14), dt.date(2026, 12, 12)),
    "draft2027": ("20260601", dt.date(2026, 12, 13), dt.date(2027, 12, 11)),
    "final2027": ("20261210", dt.date(2026, 12, 13), dt.date(2027, 12, 11)),
}
HOLIDAYS = [
    *("2025-12-25", "2025-12-26", "2026-01-01", "2026-01-02", "2026-04-03", "2026-04-06", "2026-05-01", "2026-05-14", "2026-05-25", "2026-08-01"),
    *("2026-12-25", "2026-12-26", "2027-01-01", "2027-01-02", "2027-03-26", "2027-03-29", "2027-05-01", "2027-05-06", "2027-05-17"),
]
A1, A2, A3, B1, B2, C1, C2, D1 = range(8500001, 8500009)
PLACES = {A1: 1, A2: 1, A3: 1, B1: 2, B2: 2, C1: 3, C2: 3, D1: 4}
NAMES = {1: "Erstwil", 2: "Zweitwil", 3: "Drittwil", 4: "Viertwil"}
OPERATORS = {"1": "Bus AG", "2": "Tram AG", "849": "Stadt AG", "3849": "Stadt AG Zusatz"}
OLD_DAYS = {"weekday": 251, "saturday": 51, "sunday": 52}
NEW_DAYS = {"weekday": 254, "saturday": 49, "sunday": 52}


def hour(value):
    return int(value * 3600)


def trip(line, service, start, stops, no_entry=(), no_exit=()):
    return {"line": line, "service": service, "start": hour(start), "stops": stops, "no_entry": no_entry, "no_exit": no_exit}


ONE = [A1, A2, B1, B2, C1]
BASE = [trip("1", "workday", start, ONE) for start in (8, 9, 10)] + [trip("1", "daily", start, ONE) for start in (6, 20)]


def write_feed(work, feed, trips, interval=(), names=None, platforms=None):
    folder = work / feed
    folder.mkdir(parents=True)
    con = duckdb.connect()
    version, first, last = PERIODS[feed]
    year = str(last.year)[2:]

    def table(name, columns, rows):
        con.execute(f"CREATE OR REPLACE TABLE t ({columns})")
        if rows:
            con.executemany(f"INSERT INTO t VALUES ({', '.join('?' * len(rows[0]))})", rows)
        con.execute(f"COPY t TO '{(folder / name).as_posix()}.parquet' (FORMAT parquet)")

    def route(line):
        return f"92-{line}-j{year}-1"

    table("agency", "agency_id TEXT, agency_name TEXT", [(number, OPERATORS[number]) for number in sorted({"1", *(t.get("operator", "1") for t in trips)})])
    table("routes", "route_id TEXT, agency_id TEXT, route_short_name TEXT, route_type INT", sorted({(route(t["line"]), t.get("operator", "1"), t.get("name", t["line"]), t.get("type", 700)) for t in trips}))
    table("trips", "trip_id TEXT, route_id TEXT, service_id TEXT", [(f"t{i}", route(t["line"]), t["service"]) for i, t in enumerate(trips)])
    table("stops", "stop_id TEXT, stop_name TEXT, stop_number INT", [(str(stop), (names or {}).get(stop, f"Halt {stop}"), stop) for stop in PLACES] + (platforms or []))
    calls = [
        (f"t{i}", n, str(stop), t["start"] + 300 * n, t["start"] + 300 * n, "1" if stop in t["no_entry"] else "0", "1" if stop in t["no_exit"] else "0")
        for i, t in enumerate(trips)
        for n, stop in enumerate(t["stops"], 1)
    ]
    table("stop_times", "trip_id TEXT, seq INT, stop_id TEXT, arr_s INT, dep_s INT, pickup_type TEXT, drop_off_type TEXT", calls)
    week = {"workday": [1, 1, 1, 1, 1, 0, 0], "daily": [1] * 7, "monday": [1, 0, 0, 0, 0, 0, 0], "midweek": [0, 1, 1, 0, 0, 0, 0], "sunday": [0, 0, 0, 0, 0, 0, 1], "once": [0] * 7}
    table("calendar", "service_id TEXT, start_date DATE, end_date DATE, runs INT[]", [(name, first, last, runs) for name, runs in week.items()])
    free = [dt.date.fromisoformat(date) for date in HOLIDAYS]
    exceptions = [("workday", date, 2) for date in free if first <= date <= last and date.isoweekday() < 6]
    table("calendar_dates", "service_id TEXT, date DATE, exception_type INT", [*exceptions, ("once", first + dt.timedelta(days=2), 1)])
    if interval:
        table("frequencies", "trip_id TEXT, headway_secs TEXT", [(trip_id, "600") for trip_id in interval])
    table("feed_info", "feed_version TEXT, feed_start_date TEXT, feed_end_date TEXT", [(version, f"{first:%Y%m%d}", f"{last:%Y%m%d}")])


def archive(name, text, encoding="utf-8"):
    content = io.BytesIO()
    with zipfile.ZipFile(content, "w") as file:
        file.writestr(name, text.encode(encoding))
    return content.getvalue()


def write_store(store, links):
    head = "number;fsoNumber;municipalityName;cantonAbbreviation;isoCountryCode;validFrom;validTo"
    places = [f"{stop};{bfs};{NAMES[bfs]};ZH;CH;2020-01-01;2099-12-31" for stop, bfs in PLACES.items()]
    register = ["\t".join(["", "", "ZH", str(bfs), name, "", "", "", str(1000 + bfs), "", "01.01.1960", "", "", ""]) for bfs, name in NAMES.items()]
    contents = {
        "full-swiss-service-point.csv": "\n".join([head, *places, ""]).encode(),
        "dz-b-00.04-hgv-01.zip": archive("GDEHist_GDE.txt", "\r\n".join(register), "latin-1"),
    }
    for feed, name in preview_pages.FILES.items():
        lines = [f"{a},{b},4" for a, b in links.get(feed, [])]
        contents[name] = archive("transfers.txt", "\n".join(["from_trip_id,to_trip_id,transfer_type", *lines, ""]))
    manifest = []
    for name, content in contents.items():
        file_hash = hashlib.sha256(name.encode() + content).hexdigest()
        path = store / file_hash[:2] / file_hash
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)
        manifest.append(json.dumps({"name": name, "file_hash": file_hash, "url": f"https://example.org/{name}"}))
    (store / "manifest.jsonl").write_text("\n".join(manifest) + "\n", encoding="utf-8")


@pytest.fixture
def start(tmp_path):
    def run(old, draft, final, links=None, municipalities=(1,), quiet=None, interval=None, names=None, platforms=None):
        for feed, trips in zip(PERIODS, (old, draft, final)):
            write_feed(tmp_path / "work", feed, trips, (interval or {}).get(feed, ()), (names or {}).get(feed), (platforms or {}).get(feed))
        write_store(tmp_path / "raw", links or {})
        command = [sys.executable, "-I", str(SCRIPT), str(tmp_path / "raw"), str(tmp_path / "work"), str(tmp_path / "out"), *map(str, municipalities)]
        command += ["--quiet", quiet] if quiet else []
        return subprocess.run(command, capture_output=True, encoding="utf-8")

    return run


class Pages:
    def __init__(self, target):
        self.target = target

    def read(self, kind, bfs=1):
        comparison = {"draft": "final2026-draft2027", "final": "final2026-final2027"}[kind]
        return json.loads((self.target / "pages/data" / comparison / f"{bfs}.json").read_text(encoding="utf-8"))


@pytest.fixture
def make(start, tmp_path):
    def run(*arguments, **options):
        done = start(*arguments, **options)
        assert done.returncode == 0, done.stderr
        return Pages(tmp_path / "out")

    return run


def metric(page, name, day_type="weekday"):
    return next(row for row in page["metrics"] if (row["metric"], row["day_type"]) == (name, day_type))


def destinations(page, day_type="weekday"):
    return {row["place"]["name"]: row for row in page["direct_destinations"] if row["day_type"] == day_type}


def events(page):
    return {(row["type"], row["line_id"], row["day_type"]): (row["dates_affected"], row["dates_compared"]) for row in page["changes"]}


def test_a_timetable_that_stays_is_unchanged(make):
    page = make(BASE, BASE, BASE).read("final")
    assert page["headline"] == "unchanged"
    assert page["unexplained"] is None
    for day_type, runs in (("weekday", 5), ("saturday", 2), ("sunday", 2)):
        row = metric(page, "stop_departures", day_type)
        assert row["old"] == {"state": "value", "value": 2 * runs * OLD_DAYS[day_type], "dates_total": OLD_DAYS[day_type]}
        assert row["new"] == {"state": "value", "value": 2 * runs * NEW_DAYS[day_type], "dates_total": NEW_DAYS[day_type]}
        assert row["change"] == {"kind": "difference", "value": 0}
    assert {name: row["status"] for name, row in destinations(page).items()} == {"Zweitwil": "kept", "Drittwil": "kept"}


def test_only_a_stop_where_a_ride_can_begin_has_a_departure(make):
    back = trip("2", "workday", 12, [C1, B1, A3, A2, A1])
    no_entry = trip("3", "workday", 13, [A1, A2, A3, D1], no_entry=[A2])
    nobody_leaves = trip("4", "workday", 14, [A1, A2, A3, D1], no_exit=[A3, D1])
    page = make(BASE + [back, no_entry, nobody_leaves], BASE, BASE).read("final")
    assert metric(page, "stop_departures")["old"]["value"] == (10 + 2 + 2 + 1) * OLD_DAYS["weekday"]


def test_a_departure_after_midnight_belongs_to_the_day_before(make):
    late = [trip("1", "daily", 25, ONE), trip("1", "daily", 4, ONE)]
    trips = BASE + late
    page = make(trips, trips, trips).read("final")
    assert metric(page, "first_departure")["old"]["value"] == hour(6) + 300
    assert metric(page, "last_departure")["old"] == {"state": "value", "value": hour(28) + 600, "dates_holding": 251, "dates_total": 251}
    assert metric(page, "stop_departures", "saturday")["old"]["value"] == 8 * OLD_DAYS["saturday"] - 2


def test_the_draft_is_never_comparable_or_confirmed(make):
    page = make(BASE, BASE, BASE).read("draft")
    assert page["headline"] == "not_comparable"
    for row in page["metrics"] + page["direct_destinations"]:
        assert row["confirmation"] == "not_confirmed"
        assert row["reason"] == "trips_may_be_missing"
        assert "change" not in row and row.get("status", "not_comparable") == "not_comparable"
    assert metric(page, "stop_departures")["new"]["value"] == 10 * NEW_DAYS["weekday"]
    assert page["timetables"]["purpose"] == "backtest"


def test_a_line_missing_in_the_draft_is_no_loss(make):
    other = trip("2", "daily", 11, [A1, A3, D1, C2])
    pages = make(BASE + [other], BASE, BASE + [other])
    draft = pages.read("draft")
    assert {line["line_id"]: line["coverage"]["status"] for line in draft["lines"]} == {"92-1": "trips_may_be_missing", "92-2": "absent_unexplained"}
    assert metric(draft, "stop_departures")["reason"] == "outside_draft_coverage"
    assert events(draft) == {("not_in_draft", "92-2", day_type): (n, n) for day_type, n in OLD_DAYS.items()}
    assert destinations(draft)["Viertwil"]["new"] is None
    assert pages.read("final")["headline"] == "unchanged"


def test_zero_departures_are_unknown_only_when_a_line_is_absent(make):
    other = trip("2", "daily", 11, [D1, C2, A3, C1])
    away = trip("1", "daily", 6, [D1, B1, B2, C1])
    page = make(BASE + [other], [away], BASE).read("draft")
    assert metric(page, "stop_departures")["new"] == {"state": "unknown"}


def test_a_line_that_ends_is_named_and_a_new_one_too(make):
    ends = trip("2", "workday", 11, [A1, A3, D1, C2])
    comes = trip("3", "sunday", 12, [A2, D1, A3, B2])
    page = make(BASE + [ends], BASE, BASE + [comes]).read("final")
    assert page["headline"] == "changed"
    assert events(page) == {("line_removed", "92-2", "weekday"): (251, 251), ("line_added", "92-3", "sunday"): (52, 52)}
    assert metric(page, "stop_departures")["change"] == {"kind": "difference", "value": -2}
    assert metric(page, "stop_departures", "sunday")["change"] == {"kind": "difference", "value": 2}
    assert destinations(page)["Viertwil"]["status"] == "lost"
    assert page["unexplained"] is None


def test_other_numbers_without_a_named_event_are_a_change(make):
    page = make(BASE, BASE, BASE[1:]).read("final")
    assert page["headline"] == "changed"
    assert page["changes"] == []
    assert page["unexplained"]["count"] == 2
    assert metric(page, "stop_departures")["change"] == {"kind": "difference", "value": -2}


def test_a_departure_at_another_time_is_a_change_although_every_number_stays(make):
    noon, one = trip("1", "daily", 12, ONE), trip("1", "daily", 13, ONE)
    page = make(BASE + [noon], BASE, BASE + [one]).read("final")
    assert all(row["change"] == {"kind": "difference", "value": 0} for row in page["metrics"])
    assert page["headline"] == "changed"
    assert page["changes"] == []
    stops, times, day_types = 2, 2, 3
    assert page["unexplained"]["count"] == stops * times * day_types


def test_a_clock_time_that_holds_on_few_dates_is_not_compared(make):
    mixed = BASE + [trip("1", "monday", 5, ONE), trip("1", "midweek", 5.25, ONE), trip("1", "daily", 5.5, ONE)]
    page = make(mixed, BASE, mixed).read("final")
    row = metric(page, "first_departure")
    assert row["old"] == {"state": "value", "value": hour(5.25) + 300, "dates_holding": 104, "dates_total": 251}
    assert (row["comparable"], row["reason"]) == (False, "differs_between_dates")
    assert "change" not in row
    assert metric(page, "first_departure", "sunday")["change"] == {"kind": "difference", "value": 0}
    assert page["unexplained"] is None
    assert preview_pages.typical([1, 1, 2, 3]) == {"state": "value", "value": 1, "dates_holding": 2, "dates_total": 4}
    assert preview_pages.unstable({"dates_holding": 59, "dates_total": 100}) and not preview_pages.unstable({"dates_holding": 60, "dates_total": 100})


@pytest.mark.parametrize("new, status", [([], "lost"), ([trip("1", "once", 12, [*ONE, D1])], "kept")])
def test_a_destination_served_on_one_date_counts_with_its_trips(make, new, status):
    rare = [trip("1", "once", start, [*ONE, D1]) for start in (12, 13)]
    row = destinations(make(BASE + rare, BASE, BASE + new).read("final"))["Viertwil"]
    assert (row["status"], "reason" in row) == (status, False)
    assert row["old"] == {"dates_served": 1, "dates_total": 251, "trips": 2, "linked_trips": 0}
    assert row["new"] == {"dates_served": len(new), "dates_total": 254, "trips": len(new), "linked_trips": 0}


def test_a_trip_that_continues_reaches_its_next_places(make):
    onward = trip("2", "workday", 9, [C1, C2, D1])
    trips = BASE + [onward]
    links = {feed: [("t0", f"t{len(BASE)}")] for feed in ("final2026", "final2027")}
    pages = make(trips, trips, trips, links=links)
    assert destinations(pages.read("final"))["Viertwil"]["old"]["dates_served"] == 251
    assert metric(pages.read("final"), "stop_departures")["old"]["value"] == 10 * OLD_DAYS["weekday"]


def times_of(pages, kind, bfs=1):
    comparison = {"draft": "final2026-draft2027", "final": "final2026-final2027"}[kind]
    return json.loads((pages.target / "pages/data" / comparison / f"{bfs}.departures.json").read_text(encoding="utf-8"))


def by_name(pages, kind, day_type="weekday"):
    return {(row["operator"], row["name"]): (row["old"]["value"], row["new"]["value"]) for row in times_of(pages, kind)["by_name"] if row["day_type"] == day_type}


ONWARD = trip("2", "daily", 9, [C1, C2, D1])
FROM_ONE_TO_TWO = [("t0", f"t{len(BASE)}")]


def test_a_line_without_a_stop_here_is_not_listed_and_has_no_event(make):
    pages = make(BASE + [ONWARD], BASE, BASE + [{**ONWARD, "line": "3", "stops": [C1, D1, C2]}], links={"final2026": FROM_ONE_TO_TWO, "final2027": FROM_ONE_TO_TWO})
    for kind in ("draft", "final"):
        page = pages.read(kind)
        assert [line["line_id"] for line in page["lines"]] == ["92-1"]
        assert page["changes"] == []
    assert destinations(pages.read("final"))["Viertwil"]["status"] == "kept"


def test_a_line_behind_a_link_is_listed_if_it_blocks_the_destinations(make):
    onward = {**ONWARD, "operator": "2"}
    page = make(BASE + [onward], BASE, BASE, links={"final2026": FROM_ONE_TO_TWO}).read("final")
    assert {line["line_id"]: line["coverage"]["status"] for line in page["lines"]} == {"92-1": "complete", "92-2": "absent_unexplained"}
    assert {(row["reason"], *row["incomplete_lines"]) for row in page["direct_destinations"]} == {("outside_draft_coverage", "92-2")}
    assert all(row["comparable"] and row["incomplete_lines"] == [] for row in page["metrics"])
    assert page["changes"] == []


def test_an_event_counts_only_dates_with_a_call_here(make):
    elsewhere = trip("2", "daily", 11, [D1, C2, C1, B2])
    here = trip("2", "midweek", 12, [A1, A3, D1, C2])
    pages = make(BASE + [elsewhere, here], BASE, BASE, municipalities=(1, 2))
    assert events(pages.read("final")) == {("line_removed", "92-2", "weekday"): (104, 251)}
    assert events(pages.read("final", bfs=2)) == {("line_removed", "92-2", day_type): (n, n) for day_type, n in OLD_DAYS.items()}
    assert events(pages.read("draft")) == {("not_in_draft", "92-2", "weekday"): (104, 251)}


def test_an_event_of_a_line_in_the_draft_counts_only_dates_with_a_call_here(make):
    elsewhere = trip("1", "daily", 11, [D1, *ONE[2:]])
    page = make(BASE, [elsewhere, *BASE[:3]], BASE).read("draft")
    assert events(page) == {("not_in_draft", "92-1", "saturday"): (49, 49), ("not_in_draft", "92-1", "sunday"): (52, 52)}


def test_an_event_after_midnight_belongs_to_the_day_before_and_explains_its_rows(make):
    night = trip("2", "monday", 2.5, [A1, A3, D1, C2])
    pages = make(BASE + [night], BASE, BASE)
    assert events(pages.read("final")) == {("line_removed", "92-2", "sunday"): (52, 52)}
    assert events(pages.read("draft")) == {("not_in_draft", "92-2", "sunday"): (52, 52)}
    assert pages.read("final")["unexplained"] is None and pages.read("draft")["unexplained"] is None


def test_departures_are_counted_for_each_operator_and_line_number(make):
    tram = {**trip("2", "workday", 11, [A1, A3, D1]), "operator": "2", "name": "1", "type": 900}
    second = {**trip("4", "workday", 12, [A3, C2, D1]), "name": "1"}
    comes = trip("3", "sunday", 12, [A2, D1, A3, B2])
    pages = make(BASE + [tram, second], BASE, BASE + [tram, comes])
    assert by_name(pages, "final") == {("Bus AG", "1"): (11 * 251, 10 * 254), ("Bus AG", "3"): (0, 0), ("Tram AG", "1"): (2 * 251, 2 * 254)}
    assert by_name(pages, "final", "sunday")["Bus AG", "3"] == (0, 2 * 52)
    assert by_name(pages, "draft")["Tram AG", "1"] == (2 * 251, 0)
    first = times_of(pages, "draft")["by_name"][-3]
    assert first == {"operator": "Tram AG", "name": "1", "day_type": "weekday", "mode": "tram", "old": {"value": 502, "dates_total": 251}, "new": {"value": 0, "dates_total": 254}}
    page, times = pages.read("final"), times_of(pages, "final")
    assert preview_pages.wrong_times(page, times) == []
    times["by_name"][0]["old"]["value"] -= 1
    assert preview_pages.wrong_times(page, times) == ["weekday old: the line names do not add up to the total"]


def test_one_line_name_with_two_modes_stops_the_run(start):
    ship = {**trip("2", "daily", 11, [A1, A3, D1]), "name": "1", "type": 1000}
    done = start(BASE + [ship], BASE, BASE)
    assert done.returncode != 0 and "one line name with several modes" in done.stderr


def test_a_destination_that_only_one_file_links_is_neither_gained_nor_lost(make):
    trips = BASE + [ONWARD]
    gained = make(trips, trips, trips, links={"final2027": FROM_ONE_TO_TWO}).read("final")
    row = destinations(gained)["Viertwil"]
    assert (row["status"], row["reason"], row["old"]["dates_served"], row["new"]["dates_served"]) == ("not_comparable", "link_only_in_one_feed", 0, 254)
    assert gained["headline"] == "unchanged_where_comparable"


def test_a_destination_with_one_direct_trip_is_gained_although_others_are_linked(make):
    trips = BASE + [ONWARD]
    direct = trip("1", "midweek", 12, [*ONE, D1])
    row = destinations(make(trips, trips, trips + [direct], links={"final2027": FROM_ONE_TO_TWO}).read("final"))["Viertwil"]
    assert (row["status"], row["new"]["dates_served"]) == ("gained", 254)


RIDES = {
    "two stops here and two stops there": ([], [], {"Zweitwil": (5, 0), "Drittwil": (5, 0)}),
    "a link counts the ride once": ([ONWARD], [("t0", "t5")], {"Zweitwil": (5, 0), "Drittwil": (5, 0), "Viertwil": (1, 1)}),
    "a place in the same trip and again behind a link": (
        [trip("2", "daily", 12, [A1, B1]), trip("3", "daily", 12.2, [B1, B2])], [("t5", "t6")], {"Zweitwil": (6, 0), "Drittwil": (5, 0)},
    ),
    "a trip that the file holds twice, and one copy reaches the place only over a link": (
        [trip("2", "daily", 12, [A1, B1, C1], no_exit=[B1]), trip("2", "daily", 12, [A1, B1, C1]), trip("3", "daily", 12.5, [C1, B2])],
        [("t5", "t7")],
        {"Zweitwil": (6, 0), "Drittwil": (6, 0)},
    ),
    "the trip number changes inside the municipality": (
        [trip("2", "daily", 12, [A1, A2]), trip("3", "daily", 12.1, [A2, A3, B1, D1])], [("t5", "t6")], {"Zweitwil": (6, 0), "Drittwil": (5, 0), "Viertwil": (1, 0)},
    ),
    "a link that splits": (
        [trip("2", "daily", 12, [A1, B1]), trip("3", "daily", 12.2, [B1, C1, D1]), trip("4", "daily", 12.2, [B1, C2, D1])],
        [("t5", "t6"), ("t5", "t7")],
        {"Zweitwil": (6, 0), "Drittwil": (6, 1), "Viertwil": (1, 1)},
    ),
    "a bus that comes back and leaves again": (
        [trip("2", "daily", 12, [A1, B1]), trip("2", "daily", 12.2, [B1, A3, B2]), trip("2", "daily", 12.4, [B2, D1])],
        [("t5", "t6"), ("t6", "t7")],
        {"Zweitwil": (7, 0), "Drittwil": (5, 0), "Viertwil": (1, 1)},
    ),
    "a place before the bus comes back": (
        [trip("2", "daily", 12, [A1, C1]), trip("2", "daily", 12.2, [C1, D1, A2, B1])], [("t5", "t6")], {"Zweitwil": (6, 0), "Drittwil": (6, 0), "Viertwil": (1, 1)},
    ),
    "a trip that can be boarded on two operating days": (
        [trip("2", "daily", 4.3, [A1, A2, A3, D1])], [], {"Zweitwil": (5, 0), "Drittwil": (5, 0), "Viertwil": (2, 0)},
    ),
    "a trip that the file holds twice": (
        [trip("1", "daily", 8, ONE), trip("1", "daily", 6, ONE), {**ONWARD, "start": hour(6.5)}], [("t3", "t7"), ("t6", "t7")],
        {"Zweitwil": (5, 0), "Drittwil": (5, 0), "Viertwil": (1, 1)},
    ),
}


@pytest.mark.parametrize("name", RIDES)
def test_direct_trips_count_each_ride_once(make, name):
    more, links, expected = RIDES[name]
    trips = BASE + more
    page = make(trips, trips, trips, links={"final2026": links, "final2027": links}).read("final")
    rows = destinations(page)
    for side, dates in (("old", 251), ("new", 254)):
        assert {place: (row[side]["trips"] / dates, row[side]["linked_trips"] / dates) for place, row in rows.items()} == expected


def by_stop(pages, kind, day_type="weekday"):
    return {row["stop_number"]: (row["old"]["value"], row["new"]["value"]) for row in times_of(pages, kind)["by_stop"] if row["day_type"] == day_type}


def test_departures_are_counted_for_each_stop(make):
    pages = make(BASE + [trip("2", "sunday", 12, [A3, D1])], BASE, BASE[1:], names={"final2026": {A2: "Halt alt"}})
    assert by_stop(pages, "final") == {A1: (5 * 251, 4 * 254), A2: (5 * 251, 4 * 254), A3: (0, 0)}
    assert by_stop(pages, "final", "sunday")[A3] == (52, 0)
    rows = times_of(pages, "final")["by_stop"]
    assert rows[3] == {
        "stop_number": A2, "name": f"Halt {A2}", "day_type": "weekday", "name_old": "Halt alt",
        "old": {"value": 1255, "dates_total": 251}, "new": {"value": 1016, "dates_total": 254},
    }
    assert [row["stop_number"] for row in rows if "name_old" in row] == [A2] * 3
    assert {row["name"] for row in rows if row["stop_number"] == A3} == {f"Halt {A3}"}
    page, times = pages.read("final"), times_of(pages, "final")
    assert preview_pages.wrong_times(page, times) == []
    times["by_stop"][0]["old"]["value"] -= 1
    assert preview_pages.wrong_times(page, times) == ["weekday old: the stops do not add up to the total"]


def test_one_stop_number_with_two_names_stops_the_run(start):
    done = start(BASE, BASE, BASE, platforms={"final2027": [(f"{A2}:1", "Halt anders", A2)]})
    assert done.returncode != 0 and "one stop number with several names" in done.stderr


def test_a_first_departure_from_the_night_before_is_marked(make):
    night = trip("2", "sunday", 4.3, [D1, C1, A1, B1])
    begins_here = {**trip("3", "sunday", 4, [A1, C1]), "start": night["start"] + 600}
    after_midnight = trip("2", "daily", 28.3, [D1, C1, A1, B1])
    pages = make(BASE + [night], BASE + [after_midnight], BASE + [night, begins_here])
    no, yes = {"old": False, "new": False}, {"old": True, "new": True}
    assert metric(pages.read("final"), "first_departure", "sunday")["old"]["value"] == night["start"] + 900
    assert times_of(pages, "final")["first_from_night"] == {"weekday": no, "saturday": no, "sunday": {"old": True, "new": False}}
    assert times_of(pages, "draft")["first_from_night"] == {"weekday": {"old": False, "new": True}, "saturday": {"old": False, "new": True}, "sunday": yes}


def test_an_operator_that_a_person_joined_is_no_absent_operator(make):
    ends = {**trip("2", "daily", 11, [A1, A3, D1, C2]), "operator": "3849"}
    stays = {**trip("3", "daily", 12, [A2, D1, A3, B2]), "operator": "3849"}
    pages = make(BASE + [ends, stays], BASE, BASE + [{**stays, "operator": "849"}])
    final, draft = pages.read("final"), pages.read("draft")
    assert {line["line_id"]: (line["operator"], line["coverage"]["status"]) for line in final["lines"]} == {
        "92-1": ("Bus AG", "complete"),
        "92-2": ("Stadt AG", "complete"),
        "92-3": ("Stadt AG", "complete"),
    }
    assert ("line_removed", "92-2", "weekday") in events(final)
    assert by_name(pages, "final") == {("Bus AG", "1"): (2510, 2540), ("Stadt AG", "2"): (502, 0), ("Stadt AG", "3"): (502, 508)}
    assert by_name(pages, "draft")["Stadt AG Zusatz", "3"] == (502, 0)
    assert {line["coverage"]["status"] for line in draft["lines"] if line["operator"] == "Stadt AG Zusatz"} == {"absent_unexplained"}


def test_a_joined_operator_must_be_in_the_new_file(start):
    done = start(BASE + [{**trip("2", "daily", 11, [A1, A3, D1, C2]), "operator": "3849"}], BASE, BASE)
    assert done.returncode != 0 and "does not show that these operators were joined" in done.stderr


def test_a_repeated_trip_counts_once_on_each_date(make):
    copy_on_some_dates = trip("1", "midweek", 6, ONE)
    copy_on_more_dates = trip("1", "daily", 8, ONE)
    same_time_on_another_line = trip("2", "daily", 9, [A1, A3, D1])
    copy_on_one_tuesday = [trip("1", "once", 12, ONE), trip("1", "daily", 12, ONE)]
    pages = make(BASE + [copy_on_some_dates, copy_on_more_dates, same_time_on_another_line, *copy_on_one_tuesday], BASE, BASE)
    old = {day_type: metric(pages.read("final"), "stop_departures", day_type)["old"]["value"] for day_type in OLD_DAYS}
    assert old == {"weekday": (10 + 2 + 2) * 251, "saturday": (4 + 2 + 2 + 2) * 51, "sunday": (4 + 2 + 2 + 2) * 52}
    assert by_name(pages, "final")["Bus AG", "1"][0] == 12 * 251
    departures = dict(times_of(pages, "final")["day_types"]["weekday"]["old"]["departures"])
    assert departures[hour(6) + 300] == departures[hour(8) + 300] == departures[hour(12) + 300] == 251


def test_the_list_of_departures_adds_up_to_the_page(make):
    pages = make(BASE, BASE, BASE)
    page = pages.read("final")
    times = json.loads((pages.target / "pages/data/final2026-final2027/1.departures.json").read_text(encoding="utf-8"))
    weekday = times["day_types"]["weekday"]["old"]
    assert weekday["dates_total"] == 251
    assert weekday["departures"] == [[hour(start) + 300 * n, 251] for start in (6, 8, 9, 10, 20) for n in (1, 2)]
    assert preview_pages.wrong_times(page, times) == []
    weekday["departures"].pop()
    assert len(preview_pages.wrong_times(page, times)) == 1


def test_a_broken_file_is_noticed(make):
    pages = make(BASE, BASE, BASE)
    page = pages.read("final")
    proof = json.loads((pages.target / "pages" / page["evidence_file"]).read_text(encoding="utf-8"))
    check = preview_pages.validators()
    assert preview_pages.problems(check["municipality"], page) == [] and preview_pages.broken_references(page, proof) == []
    invalid = copy.deepcopy(page)
    metric(invalid, "stop_departures")["confirmation"] = "maybe"
    assert preview_pages.problems(check["municipality"], invalid)
    without_trips = copy.deepcopy(page)
    destinations(without_trips)["Zweitwil"]["old"]["trips"] = 0
    assert preview_pages.broken_references(without_trips, proof) == ["Zweitwil weekday old: 0 trips on 251 dates"]
    too_many_links = copy.deepcopy(page)
    destinations(too_many_links)["Zweitwil"]["old"]["linked_trips"] = 1256
    assert preview_pages.broken_references(too_many_links, proof) == ["Zweitwil weekday old: 1256 of 1255 trips over a link"]
    fewer = copy.deepcopy(proof)
    fewer["evidence"]["stop_departures:weekday"]["old"].pop()
    assert preview_pages.broken_references(page, fewer) == ["weekday old: the evidence rows do not add up to the total"]


def test_holidays_that_do_not_fit_the_service_stop_the_run(start, tmp_path):
    on_holidays = [{**one, "service": "daily"} for one in BASE]
    done = start(on_holidays, BASE, BASE)
    assert done.returncode != 0 and "holidays do not fit" in done.stderr
    assert not (tmp_path / "out" / "pages").exists()


def test_the_quiet_municipality_has_the_smallest_share_of_changes(make):
    calm = [trip("5", "daily", start, [D1, C2, D1, C1]) for start in (7, 15)]
    pages = make(BASE + calm, BASE + calm, BASE[1:] + calm, quiet="ZH")
    index = json.loads((pages.target / "pages/data/municipality-index.json").read_text(encoding="utf-8"))
    assert [row["name"] for row in index["municipalities"]] == ["Erstwil", "Viertwil"]


def test_an_uncertain_line_blocks_the_numbers_of_a_draft_only(make):
    long, short = trip("2", "daily", 11, [A3, D1, A1, C2, C1, B2]), trip("2", "daily", 11, [A3, D1, A1])
    comes = trip("3", "sunday", 12, [A2, C2, A3, B1])
    pages = make(BASE + [long], BASE + [short], BASE + [short, comes])
    draft, final = pages.read("draft"), pages.read("final")
    for page in (draft, final):
        assert {line["line_id"]: line["coverage"] and line["coverage"]["status"] for line in page["lines"]}["92-2"] == "line_match_uncertain"
        assert "92-2" not in {row["line_id"] for row in page["changes"]}
    for row in draft["metrics"] + draft["direct_destinations"]:
        assert row["incomplete_lines"] == ["92-1", "92-2"] and "change" not in row and row.get("status", "not_comparable") == "not_comparable"
    for row in final["metrics"] + final["direct_destinations"]:
        assert row["incomplete_lines"] == [] and "reason" not in row and row["confirmation"] == "final"
    assert metric(final, "stop_departures")["change"] == {"kind": "difference", "value": -1}
    assert final["headline"] == "changed"
    assert final["unexplained"]["count"] == 3


def test_equal_numbers_with_an_uncertain_line_are_not_called_unchanged(make):
    long, short = trip("2", "daily", 11, [A3, D1, C1, C2, B2, B1]), trip("2", "daily", 11, [A3, D1, C1])
    page = make(BASE + [long], BASE, BASE + [short]).read("final")
    assert page["headline"] == "unchanged_where_comparable"
    assert all(row["comparable"] for row in page["metrics"])


def test_an_absent_line_of_an_unknown_operator_blocks_a_final_total(make):
    other = {**trip("2", "daily", 11, [A1, A3, D1, C2]), "operator": "2"}
    page = make(BASE + [other], BASE, BASE).read("final")
    assert page["headline"] == "not_comparable"
    assert {(row["reason"], *row["incomplete_lines"]) for row in page["metrics"]} == {("outside_draft_coverage", "92-2")}
    assert page["changes"] == []


def test_a_line_with_intervals_stops_the_run(start, tmp_path):
    lift = trip("2", "daily", 11, [A1, A3, D1])
    done = start(BASE + [lift], BASE, BASE + [lift], interval={"final2027": [f"t{len(BASE)}"]})
    assert done.returncode != 0 and "interval service" in done.stderr
    assert not (tmp_path / "out" / "pages").exists()


def test_a_run_that_fails_leaves_the_old_files(start, make, tmp_path):
    pages = make(BASE, BASE, BASE)
    before = {path: path.read_bytes() for path in pages.target.rglob("*.json")}
    (tmp_path / "work").rename(tmp_path / "first")
    done = start([{**one, "service": "daily"} for one in BASE], BASE, BASE)
    assert done.returncode != 0
    assert {path: path.read_bytes() for path in pages.target.rglob("*.json")} == before and len(before) == 7


def test_a_line_with_two_good_candidates_is_not_matched():
    clear = preview_pages.judge_lines(["a"], ["b", "c"], {("a", "b"): (0.9, 5), ("a", "c"): (0.7, 5)})
    close = preview_pages.judge_lines(["a"], ["b", "c"], {("a", "b"): (0.9, 5), ("a", "c"): (0.85, 5)})
    weak = preview_pages.judge_lines(["a"], ["b"], {("a", "b"): (0.45, 5)})
    same_key = preview_pages.judge_lines(["a"], ["a"], {("a", "a"): (0.45, 5)})
    assert clear == ({"a": "b"}, set(), set())
    assert close == ({}, set(), set())
    assert weak == ({}, {"a"}, {"b"})
    assert same_key == ({}, set(), set())


def test_former_names_follow_a_merger():
    row = lambda bfs, name, from_nr, to_nr, to: {"canton": "ZH", "bfs": bfs, "name": name, "from_nr": from_nr, "from": dt.date(1960, 1, 1), "to_nr": to_nr, "to": to}
    end = dt.date(1994, 12, 31)
    now = row(1, "Erstwil", "9", None, None)
    register = [row(1, "Altwil", "1", "9", end), row(7, "Neuwil", "2", "9", end), row(8, "Fernwil", "3", "4", end), now]
    assert preview_pages.former_names(register, now) == [
        {"name": "Altwil", "bfs_nr": 1, "until": "1994-12-31", "relation": "merged_into"},
        {"name": "Neuwil", "bfs_nr": 7, "until": "1994-12-31", "relation": "merged_into"},
    ]
