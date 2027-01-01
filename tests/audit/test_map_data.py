import argparse
import datetime as dt
import importlib.util
import io
import json
import shutil
import sqlite3
import zipfile
from pathlib import Path

import duckdb
import pytest
from preview_feeds import A1, A2, A3, B1, B2, C1, C2, D1, HOLIDAYS, NEW_DAYS, OLD_DAYS, PERIODS, change_time_file, trip, write_feed, write_store
from small_feeds import CORNER, multipolygon, square

SCRIPT = Path(__file__).parents[2] / "audit" / "map_data.py"
spec = importlib.util.spec_from_file_location("map_data", SCRIPT)
map_data = importlib.util.module_from_spec(spec)
spec.loader.exec_module(map_data)

ABROAD = 8000001
LANDING = 8500020
PLACES = {A1: 1, A2: 1, A3: 1, B1: 2, B2: 2, C1: 3, C2: 3, D1: 4, LANDING: 9001}
SIZE = 10000
WORKDAYS = [trip("9", "workday", start, [D1, C2]) for start in (7, 12, 17)]
QUIET = [*WORKDAYS, trip("9", "daily", 9, [D1, C2])]
DAY_TYPES = ("weekday", "saturday", "sunday")


def point(bfs, east=5000, north=5000):
    return CORNER[0] + (bfs - 1) * SIZE + east, CORNER[1] + north


POSITIONS = {
    A1: point(1),
    A2: point(1, 5080),
    A3: point(1, 8000),
    B1: point(2),
    B2: point(2, 8000),
    C1: point(3),
    C2: point(3, 8000),
    D1: point(4),
    LANDING: point(4, 8000, 15000),
    ABROAD: point(6),
}


def boundaries(path):
    con = sqlite3.connect(path)
    con.execute("CREATE TABLE tlm_hoheitsgebiet (bfs_nummer INT, name TEXT, objektart TEXT, icc TEXT, kantonsnummer INT, geom BLOB)")
    con.execute("CREATE TABLE tlm_kantonsgebiet (kantonsnummer INT, name TEXT, geom BLOB)")
    squares = [square((bfs - 1) * 10, size=SIZE) for bfs in range(1, 6)]
    hole = square(3, 3, size=4000)
    rows = [(bfs, name, "Gemeindegebiet", "CH", 1, multipolygon([outline, hole] if bfs == 1 else [outline])) for bfs, name, outline in zip(range(1, 6), ("Erstwil", "Zweitwil", "Drittwil", "Viertwil", "Leerwil"), squares)]
    rows.append((9001, "See", "Kantonsgebiet", "CH", 1, multipolygon([square(30, 10, size=SIZE)])))
    con.executemany("INSERT INTO tlm_hoheitsgebiet VALUES (?, ?, ?, ?, ?, ?)", rows)
    con.execute("INSERT INTO tlm_kantonsgebiet VALUES (1, 'Zürich', ?)", [multipolygon(*[[outline] for outline in squares])])
    con.commit()
    con.close()
    content = io.BytesIO()
    with zipfile.ZipFile(content, "w") as archive:
        archive.write(path, "boundaries.gpkg")
    return content.getvalue()


def published(folder, weekday=4):
    folder.mkdir()
    runs = {"weekday": weekday, "saturday": 1, "sunday": 1}
    rows = [
        {"stop_number": D1, "name": "Halt", "day_type": day_type, "old": {"value": runs[day_type] * OLD_DAYS[day_type]}, "new": {"value": runs[day_type] * NEW_DAYS[day_type]}}
        for day_type in DAY_TYPES
    ]
    (folder / "4.departures.json").write_text(json.dumps({"bfs_nr": 4, "by_stop": rows}), encoding="utf-8")


class Result:
    def __init__(self, target, output):
        self.target, self.output = target, output
        self.map, self.stops, self.search = (self.read(name) for name in ("map", "stops", "search"))
        self.listed = {row["stop_number"]: row for row in self.read("stops/ZH")["stops"]}

    def read(self, name):
        return json.loads((self.target / f"{name}.json").read_text(encoding="utf-8"))

    def column(self, name, stop, day_type="weekday"):
        return self.stops[name][day_type][self.listed[stop]["i"]]

    def normal(self, stop, day_type="weekday"):
        return tuple(self.column(name, stop, day_type) for name in ("old", "new", "moved"))

    def municipality(self, bfs):
        return next(row for row in self.map["municipalities"] if row["bfs_nr"] == bfs)

    def counts(self, bfs, day_type="weekday"):
        row = self.municipality(bfs)
        return row["fewer"][day_type], row["more"][day_type]

    def line(self, stop, name):
        return next(row for row in self.listed[stop]["lines"] if row["name"] == name)


class Place:
    def __init__(self, result, bfs):
        self.document = result.read(f"places/{bfs}")
        self.names = [row[1] for row in self.document["stops"]]

    def patterns(self, side="new", line=None):
        found = [row for row in self.document["patterns"] if row["side"] == side and line in (None, self.document["lines"][row["line"]]["name"])]
        return [{**row, "calls": [int(self.names[call].split()[1]) for call in row["calls"]]} for row in found]


@pytest.fixture
def make(tmp_path, capsys):
    def run(old, new, links=None, positions=None, interval=(), weekday=4, names=None, changes=None, standard="02", pairs=None):
        where = POSITIONS | (positions or {})
        for feed, trips in (("final2026", old), ("final2027", new)):
            write_feed(tmp_path / "work", feed, QUIET + trips, interval if feed == "final2027" else (), (names or {}).get(feed), places=where, positions=where)
        files = {map_data.BOUNDARY_FILE: boundaries(tmp_path / "boundaries.gpkg")}
        files |= {name: change_time_file((pairs or {}).get(feed, ()), standard) for feed, name in zip(("final2026", "final2027"), map_data.CHANGE_TIME_FILES)}
        trip_links = {feed: [(f"t{len(QUIET) + a}", f"t{len(QUIET) + b}") for a, b in pairs] for feed, pairs in (links or {}).items()}
        write_store(tmp_path / "raw", trip_links, PLACES, files, changes)
        published(tmp_path / "pages", weekday)
        map_data.run(argparse.Namespace(store=tmp_path / "raw", work=tmp_path / "work", pages=tmp_path / "pages", target=tmp_path / "data", memory="700MB", borders=False))
        return Result(tmp_path / "data", capsys.readouterr().out)

    def again(*feeds, **options):
        for path in ("raw", "work", "pages", "data"):
            shutil.rmtree(tmp_path / path)
        (tmp_path / "boundaries.gpkg").unlink()
        return run(*feeds, **options)

    run.again = again
    return run


def rides(line, starts, calls, service="workday", **options):
    return [trip(line, service, start, calls, **options) for start in starts]


def test_a_closure_on_few_dates_changes_no_normal_day(make):
    result = make(rides("5", (8, 9), [A1, B1]), rides("5", (8, 9), [A1, B1], "reopened"))
    assert result.normal(A1) == (2, 2, 0)
    assert result.counts(1) == (0, 0)
    assert Place(result, 1).document["days"]["weekday"] == {"old": "2025-12-29", "new": "2026-12-29"}
    assert Place(result, 1).patterns()[0]["departures"] == {"weekday": [485, 545], "saturday": [], "sunday": []}


def test_dates_without_a_departure_count_and_an_even_number_takes_the_lower_middle(make):
    result = make(rides("5", (8,), [A1, B1], "half"), rides("5", (8,), [A1, B1], "half"))
    assert OLD_DAYS["weekday"] % 2 == 1 and NEW_DAYS["weekday"] % 2 == 0
    assert result.normal(A1) == (0, 0, 0)


def test_a_season_of_half_a_year_is_uneven_and_no_change(make):
    result = make(rides("5", (8, 9, 10), [A1, B1], "half"), rides("5", (8, 9, 10), [A1, B1], "most"))
    assert result.normal(A1) == (0, 3, 0)
    assert (result.column("uneven", A1), result.column("uneven", A1, "sunday"), result.column("uneven", D1)) == (1, 0, 0)
    assert result.listed[A1]["year"] == {"weekday": [1.5, 1.5]} and "year" not in result.listed[D1]
    assert (result.counts(1), result.municipality(1)["uneven"]["weekday"], result.map["uneven"]["weekday"]) == ((0, 0), 1, 1)


def test_more_departures_on_less_than_half_of_the_dates_are_uneven(make):
    result = make([], rides("5", (8, 9, 10), [A1, B1], "last_months"))
    assert (result.normal(A1), result.column("uneven", A1), result.listed[A1]["year"]) == ((0, 0, 0), 1, {"weekday": [0.0, 1.0]})
    assert result.counts(1) == (0, 0)
    assert result.map["no_normal_day"] == {"weekday": 3, "saturday": 3, "sunday": 3}


@pytest.mark.parametrize("difference, yearly, stated", [(4, 2, True), (4, 1.9, False), (-4, -2, True), (-4, 3, False)])
def test_a_change_needs_the_mean_in_the_same_direction_and_half_the_size(difference, yearly, stated):
    assert map_data.confirmed(difference, yearly) == stated


def weekdays(feed):
    _, first, last = PERIODS[feed]
    dates = [first + dt.timedelta(days=n) for n in range((last - first).days + 1)]
    return [str(date) for date in dates if date.isoweekday() < 6 and str(date) not in HOLIDAYS]


def period(result, stop=A1):
    return result.listed[stop].get("period", {}).get("weekday")


ALWAYS, HOURS = rides("5", (8, 9, 10, 11), [A1, B1]), (8, 9, 10, 11)


@pytest.mark.parametrize(
    "services, held, dates",
    [
        (["autumn"], 132, {"from": None, "to": 131, "outside_until": None, "outside_from": 132}),
        (["first_weeks"], 214, {"from": 40, "to": None, "outside_until": 39, "outside_from": None}),
        (["first_weeks", "last_months"], 129, {"from": 40, "to": 168, "outside_until": 39, "outside_from": 169}),
        (["middle"], 134, {"pause": [60, 179], "holds_until": 59, "holds_from": 180}),
    ],
)
def test_a_loss_that_ends_or_begins_in_the_new_year_has_its_dates(make, services, held, dates):
    result = make(ALWAYS, [ride for service in services for ride in rides("5", HOURS, [A1, B1], service)])
    days = weekdays("final2027")
    named = {key: [days[n] for n in found] if key == "pause" else None if found is None else days[found] for key, found in dates.items()}
    assert result.normal(A1) == (4, 0, 0)
    assert period(result) == {"holds": [held, 254], "side": "new", **named, "outside": 4}


def test_a_gain_that_the_old_year_already_had_at_its_end_has_dates_of_the_old_year(make):
    result = make(rides("5", HOURS, [A1, B1], "autumn"), ALWAYS)
    assert result.normal(A1) == (0, 4, 0)
    found, days = period(result), weekdays("final2026")
    assert [found[key] for key in ("side", "from", "to", "outside_until", "outside_from", "outside")] == ["old", None, days[131], None, days[132], 4]
    assert found["holds"][1] == 254 and 125 <= found["holds"][0] <= 140


def test_a_change_on_all_dates_has_no_period(make):
    assert period(make(ALWAYS, rides("5", (8,), [A1, B1]))) is None


def test_a_change_on_some_weekdays_has_the_number_of_dates_and_no_period(make):
    result = make(rides("5", (8,), [A1, B1]), rides("5", (8,), [A1, B1]) + rides("5", (9,), [A1, B1], "from_wednesday"))
    found = period(result)
    from_wednesday = sum(dt.date.fromisoformat(date).isoweekday() >= 3 for date in weekdays("final2027"))
    assert found == {"holds": [from_wednesday, 254]}


def test_days_without_the_median_of_the_normal_day_stop_the_run(make, monkeypatch):
    monkeypatch.setattr(map_data, "lower_middle", max)
    with pytest.raises(SystemExit, match="do not have the median"):
        make(ALWAYS, rides("5", HOURS, [A1, B1], "autumn"))


def series(year, *parts):
    first = dt.date(2025, 12, 15) + dt.timedelta(days=364 * (year == "new"))
    numbers = [n for count, n in parts for _ in range(count)]
    return [(first + dt.timedelta(days=i), n) for i, n in enumerate(numbers)]


@pytest.mark.parametrize("length, found", [(map_data.OUTSIDE_DAYS - 1, False), (map_data.OUTSIDE_DAYS, True)])
def test_six_weeks_without_the_change_are_no_period(length, found):
    change = map_data.change_period(series("old", (300, 10)), series("new", (300 - length, 0), (length, 10)), 10, 0, 0)
    assert ("side" in change, change["holds"]) == (found, [300 - length, 300])


@pytest.mark.parametrize("wrong, found", [(4, True), (5, False)])
def test_a_period_may_have_two_dates_of_a_hundred_that_contradict(wrong, found):
    new = series("new", (70, 0), (wrong, 10), (126 - wrong - 50, 0), (54, 10))
    assert ("side" in map_data.change_period(series("old", (200, 10)), new, 10, 0, 0)) == found


def test_the_dates_beside_a_period_are_dates_with_the_other_number():
    new = series("new", (60, 10), (4, 3), (100, 0), (5, 3), (91, 10))
    old = series("old", (53, 10), (4, 3), (3, 10), (4, 3), (3, 10), (4, 3), (86, 10), (5, 3), (2, 10), (5, 3), (2, 10), (5, 3), (84, 10))
    holiday = {new[59][0], new[169][0]}
    change = map_data.change_period(old, [(date, n) for date, n in new if date not in holiday], 10, 0, 0)
    dates = [str(date) for date, _ in new]
    assert [change[key] for key in ("outside_until", "from", "to", "outside_from")] == [dates[58], dates[64], dates[163], dates[170]]


def test_a_part_outside_without_any_date_of_the_other_number_is_no_period():
    old, new = series("old", (4, 3), (3, 10), (4, 3), (249, 10)), series("new", (4, 3), (156, 0), (100, 10))
    assert map_data.change_period(old, new, 10, 0, 0) == {"holds": [156, 260]}


@pytest.mark.parametrize("held, all_dates, mentioned", [(249, 250, False), (245, 250, False), (244, 250, True), (50, 51, False), (49, 51, True)])
def test_a_change_that_misses_at_most_two_dates_of_a_hundred_has_no_entry(held, all_dates, mentioned):
    assert map_data.holds_nearly_always(held, all_dates) != mentioned


def test_an_entry_for_a_change_that_nearly_always_holds_breaks_the_contract(make, monkeypatch):
    def some_days(con, totals, net, change, lines_of):
        return {A1: {"weekday": {"holds": [249, 254]}}}

    monkeypatch.setattr(map_data, "change_periods", some_days)
    with pytest.raises(SystemExit, match="holds on nearly all dates"):
        make(ALWAYS, rides("5", (8,), [A1, B1]))


def test_a_few_days_without_the_change_are_counted_and_not_mentioned(make):
    result = make(ALWAYS, rides("5", (8,), [A1, B1]) + rides("5", (9, 10, 11), [A1, B1], "once"))
    assert period(result) is None
    assert "not mentioned because at most 2% of the dates differ 1" in result.output


@pytest.mark.parametrize("outside, found", [(5, False), (6, True), (14, True), (15, False)])
def test_outside_the_old_number_is_back_to_less_than_half_of_the_change(outside, found):
    change = map_data.change_period(series("old", (200, 10)), series("new", (120, 0), (80, outside)), 10, 0, 0)
    assert (change.get("side") == "new", change.get("outside") == outside) == (found, found)


def test_holidays_with_fewer_trips_in_both_years_do_not_end_a_gain():
    old, new = series("old", (120, 10), (50, 2), (100, 10)), series("new", (120, 14), (50, 6), (100, 14))
    assert map_data.change_period(old, new, 10, 14, 0) == {"holds": [270, 270]}


def test_a_date_near_the_old_normal_day_is_no_loss_although_the_old_year_had_more_in_that_week():
    old, new = series("old", (40, 10), (60, 16), (170, 10)), series("new", (100, 10), (170, 4))
    change = map_data.change_period(old, new, 10, 4, 0)
    assert change == {"holds": [170, 270], "side": "new", "from": "2027-03-24", "to": None, "outside_until": "2027-03-23", "outside_from": None, "outside": 10}


def test_departures_that_moved_to_a_stop_nearby_do_not_belong_to_the_period():
    change = map_data.change_period(series("old", (200, 10)), series("new", (120, 0), (80, 4)), 10, 0, -6)
    assert change == {"holds": [120, 200], "side": "new", "from": None, "to": "2027-04-12", "outside_until": None, "outside_from": "2027-04-13", "outside": 4}
    old, new = series("old", (120, 10), (60, 16), (90, 10)), series("new", (270, 20))
    assert map_data.change_period(old, new, 10, 20, 6)["holds"] == [224, 270]


def test_a_moved_stop_stays_moved_when_the_mean_is_compared(make):
    result = make(rides("5", (8, 9), [A1, B1]), rides("5", (8, 9), [A2, B1]))
    assert result.map["uneven"]["weekday"] == 0


def test_the_total_of_a_stop_is_the_median_of_the_days_and_not_the_sum_of_its_lines(make):
    early = [*rides("5", (8,), [A1, B1], "monday"), *rides("5", (8,), [A1, B1], "midweek")]
    late = rides("6", (8,), [A1, B1], "from_wednesday")
    result = make(early + late, early + late)
    assert [result.line(A1, name)["new"]["weekday"] for name in "56"] == [1, 1]
    assert result.normal(A1) == (1, 1, 0)
    assert result.listed[A1]["lines_differ"] == ["weekday"] and "lines_differ" not in result.listed[D1]
    assert result.map["lines_differ"] == {"weekday": 1, "saturday": 0, "sunday": 0}


def test_a_line_with_another_name_on_the_same_trips_is_one_line(make):
    old = rides("5", (8, 9, 10), [A1, B1, C1])
    result = make(old, [{**one, "name": "15", "operator": "2"} for one in old])
    assert [{name: line.get(name) for name in ("name", "name_old", "operator", "operator_old", "uncertain")} for line in result.listed[A1]["lines"]] == [
        {"name": "15", "name_old": "5", "operator": "Tram AG", "operator_old": "Bus AG", "uncertain": None}
    ]
    assert (result.line(A1, "15")["old"]["weekday"], result.line(A1, "15")["new"]["weekday"]) == (3, 3)
    assert Place(result, 1).document["lines"][0]["name_old"] == "5"


def test_a_new_name_that_fits_two_lines_is_marked_and_not_joined(make):
    old = rides("5", (8, 9, 10), [A1, B1, C1])
    result = make(old, rides("6", (8, 9, 10), [A1, B1, C1]) + rides("7", (8, 9, 10), [A1, B1, C1]))
    assert [(line["name"], line.get("uncertain"), line.get("name_old")) for line in result.listed[A1]["lines"]] == [("5", True, None), ("6", True, None), ("7", True, None)]


def test_an_operator_that_is_in_one_file_until_march_only_is_marked(make):
    trips = {service: [{**one, "operator": "2"} for one in rides("5", (8, 9), [A1, B1], service)] for service in ("until_march", "daily")}
    result = make(trips["until_march"], trips["daily"])
    assert result.map["incomplete_operators"] == [{"operator": "Tram AG", "side": "old", "first": "2025-12-14", "last": "2026-03-31"}]
    assert [result.stops["incomplete"][result.listed[stop]["i"]] for stop in (A1, D1)] == [1, 0]
    assert result.line(A1, "5")["incomplete"] == "old" and Place(result, 1).document["lines"][0]["incomplete"] == "old"
    assert result.normal(A1) == (0, 2, 0) and result.counts(1) == (0, 0)
    assert (result.municipality(1)["incomplete"], result.map["incomplete"]["weekday"], result.map["more"]["weekday"]) == ({"weekday": 1, "saturday": 1, "sunday": 1}, 1, 0)


def test_an_operator_with_the_same_season_in_both_files_is_complete(make):
    trips = [{**one, "operator": "2"} for one in rides("5", (8, 9), [A1, B1], "until_march")]
    assert make(trips, trips).map["incomplete_operators"] == []


def test_a_line_that_moved_to_a_stop_nearby_is_no_loss(make):
    result = make(rides("5", (8, 9), [A1, B1]), rides("5", (8, 9), [A2, B1]))
    assert (result.normal(A1), result.normal(A2)) == ((2, 0, -2), (0, 2, 2))
    assert result.counts(1) == (0, 0)
    there = {"metres": 80, "weekday": 2, "saturday": 0, "sunday": 0}
    assert result.line(A1, "5")["moved_to"] == [{"i": result.listed[A2]["i"], **there}]
    assert result.line(A2, "5")["moved_from"] == [{"i": result.listed[A1]["i"], **there}]


def test_a_destination_that_moved_is_linked_to_its_new_stop_where_the_line_goes_there(make):
    other = rides("6", (8, 9), [A3, A1]) + rides("5", (12,), [C2, D1])
    result = make(rides("5", (8, 9), [B1, A1, C1]) + other, rides("5", (8, 9), [B1, A2, C1]) + other)
    for kind, bfs in (("places", 2), ("arrivals", 1)):
        document = result.read(f"{kind}/{bfs}")
        names, lines = [int(row[1].split()[1]) for row in document["stops"]], [line["name"] for line in document["lines"]]
        assert [(names[a], names[b], [lines[line] for line in found], *rest) for a, b, found, *rest in document["moved"]] == [(A1, A2, ["5"], 80, 2, 0, 0)]
    assert [result.read(f"places/{bfs}")["moved"] for bfs in (3, 4)] == [[], []]
    assert "weekday: destinations of all places reached on the chosen date of one year only: gone 1, 1 of them because" in result.output


def test_a_tram_that_becomes_a_railway_has_one_move_with_both_entries_of_the_line(make):
    tram = [{**one, "type": 900} for one in rides("5", (8, 9), [B1, A1, C1])]
    document = make(tram, [{**one, "type": 100} for one in rides("5", (8, 9), [B1, A2, C1])]).read("places/2")
    assert [line["name"] for line in document["lines"]] == ["5", "5"]
    assert [(found, *rest) for _, _, found, *rest in document["moved"]] == [([0, 1], 80, 2, 0, 0)]


def test_two_lines_that_swap_their_stops_change_nothing(make):
    result = make(rides("5", (8, 9), [A1, B1]) + rides("6", (8,), [A2, B1]), rides("5", (8, 9), [A2, B1]) + rides("6", (8,), [A1, B1]))
    assert (result.normal(A1), result.normal(A2)) == ((2, 1, -1), (1, 2, 1))
    assert result.counts(1) == (0, 0)
    assert result.line(A1, "5")["moved_to"][0]["weekday"] == 2
    assert result.line(A1, "6")["moved_from"][0]["weekday"] == 1


def test_another_line_at_the_stop_nearby_is_a_loss_and_a_gain(make):
    result = make(rides("5", (8, 9), [A1, B1]), rides("6", (8, 9), [A2, B1]))
    assert (result.normal(A1), result.normal(A2)) == ((2, 0, 0), (0, 2, 0))
    assert result.counts(1) == (1, 1)


@pytest.mark.parametrize("metres, moved", [(map_data.NEAR_M, 2), (map_data.NEAR_M + 1, 0)])
def test_a_stop_beyond_the_limit_is_another_stop(make, metres, moved):
    result = make(rides("5", (8, 9), [A1, B1]), rides("5", (8, 9), [A2, B1]), positions={A2: point(1, 5000 + metres)})
    assert result.normal(A2) == (0, 2, moved)
    assert result.map["near_m"] == map_data.NEAR_M


def test_a_gain_of_the_line_within_500_m_is_mentioned_and_not_subtracted(make):
    far = {A2: point(1, 5500), A3: point(1, 5501)}
    result = make(rides("5", (8, 9), [A1, B1]), rides("5", (8,), [A2, B1]) + rides("5", (8, 9), [A3, B1]), positions=far)
    assert (result.normal(A1), result.normal(A2), result.counts(1)) == ((2, 0, 0), (0, 1, 0), (1, 2))
    assert result.line(A1, "5")["nearby"] == [[result.listed[A2]["i"], 500, 1, 0, 0]]
    assert "nearby" not in result.line(A2, "5")


def test_a_moved_departure_is_not_mentioned_a_second_time(make):
    near = {A2: point(1, 5100), A3: point(1, 5300)}
    result = make(rides("5", (8, 9, 10), [A1, B1]), rides("5", (8,), [A2, B1]) + rides("5", (8,), [A3, B1]), positions=near)
    line = result.line(A1, "5")
    assert ([row["i"] for row in line["moved_to"]], line["nearby"]) == ([result.listed[A2]["i"]], [[result.listed[A3]["i"], 300, 1, 0, 0]])


def test_a_loss_that_moved_as_a_whole_has_no_stop_nearby_to_mention(make):
    near = {A2: point(1, 5100), A3: point(1, 5300)}
    result = make(rides("5", (8,), [A1, B1]), rides("5", (8,), [A2, B1]) + rides("5", (8,), [A3, B1]), positions=near)
    assert "moved_to" in result.line(A1, "5") and "nearby" not in result.line(A1, "5")


def test_an_additional_stop_on_a_line_is_more_and_no_move(make):
    result = make(rides("5", (8, 9), [A1, B1]), rides("5", (8, 9), [A1, A2, B1]))
    assert (result.normal(A1), result.normal(A2)) == ((2, 2, 0), (0, 2, 0))
    assert result.counts(1) == (0, 1)
    assert result.line(A2, "5")["also_here"] is True and "also_here" not in result.line(A1, "5")


def test_a_line_that_goes_on_without_calling_is_marked(make):
    through = rides("5", (8, 9), [A1, B1, C1])
    result = make(through, rides("5", (8, 9), [A1, C1]))
    assert result.line(B1, "5")["passes"] is True and "passes" not in result.line(A1, "5")


def test_a_line_that_takes_another_way_or_ends_earlier_is_not_called_passing(make):
    old = rides("5", (8, 9), [A1, B1, C1]) + rides("6", (8, 9), [A1, B2, C1])
    result = make(old, rides("5", (8, 9), [A1, A3, C1]) + rides("6", (8, 9), [A1, C2]))
    assert "passes" not in result.line(B1, "5") and "passes" not in result.line(B2, "6")


def test_a_stop_added_while_the_line_loses_trips_is_not_called_additional(make):
    result = make(rides("5", (8, 9, 10), [A1, B1]), rides("5", (8, 9), [A1, A2, B1]), positions={A2: point(1, 6000)})
    assert "also_here" not in result.line(A2, "5")


def test_a_departure_moves_to_one_stop_only_and_to_the_nearest_first(make):
    near = {A2: point(1, 5100), A3: point(1, 4950)}
    result = make(rides("5", (8, 9, 10), [A1, B1]), rides("5", (8, 9), [A2, B1]) + rides("5", (8, 9), [A3, B1]), positions=near)
    assert (result.normal(A1), result.normal(A2), result.normal(A3)) == ((3, 0, -3), (0, 2, 1), (0, 2, 2))
    assert result.counts(1) == (0, 1)


def test_a_gain_takes_the_departures_of_one_lost_stop_only(make):
    near = {A2: point(1, 5100), A3: point(1, 5050)}
    result = make(rides("5", (8, 9), [A1, B1]) + rides("5", (8, 9), [A3, B1]), rides("5", (8, 9), [A2, B1]), positions=near)
    assert (result.normal(A1), result.normal(A3), result.normal(A2)) == ((2, 0, 0), (2, 0, -2), (0, 2, 2))
    assert result.counts(1) == (1, 0)
    assert "nearby" not in result.line(A1, "5")


def test_a_bus_with_intervals_and_a_cable_car_of_one_year_are_named_and_not_compared(make):
    old = cable("7", (8, 9), [A1, B1]) + rides("8", (8, 9, 10), [A2, B1]) + rides("5", (8,), [A3, B1])
    new = rides("8", (8,), [A2, B1]) + rides("5", (8,), [A3, B1])
    result = make(old, new, interval={f"t{len(QUIET)}": (600, 3600)})
    assert result.listed[A1]["not_compared"] == [{"mode": "cable", "old": True, "new": False, "reasons": ["one_year"]}]
    assert result.listed[A2]["not_compared"] == [{"mode": "bus", "old": True, "new": True, "reasons": ["interval"]}]
    assert "not_compared" not in result.listed[A3]
    assert [result.normal(stop) for stop in (A1, A2, A3)] == [(0, 0, 0), (0, 0, 0), (1, 1, 0)]
    assert [result.stops["not_compared"][result.listed[stop]["i"]] for stop in (A1, A2, A3)] == [1, 1, 0]
    assert (result.municipality(1)["not_compared"], result.municipality(4)["not_compared"], result.map["not_compared"]) == (2, 0, 2)
    assert result.map["no_normal_day"] == {"weekday": 2, "saturday": 3, "sunday": 3}
    assert result.counts(1) == (0, 0)
    assert [line["name"] for line in Place(result, 1).document["lines"]] == ["5"]


def cable(line, starts, calls, service="workday"):
    return [{**one, "type": 1300} for one in rides(line, starts, calls, service)]


def both_ways(line, starts, service="workday"):
    return cable(line, starts, [A1, B1], service) + cable(line, starts, [B1, A1], service)


def reasons(result, stop):
    return [found for row in result.listed[stop].get("not_compared", ()) for found in row["reasons"]]


def minutes(first, n, every):
    return [first + every * k / 60 for k in range(n)]


def test_a_cable_car_with_an_interval_is_compared_with_its_single_trips(make):
    up = {f"t{len(QUIET)}": (1200, 3600), f"t{len(QUIET) + 1}": (1200, 3600)}
    result = make(both_ways("7", minutes(8, 4, 20)), both_ways("8", (8.25,)), interval=up)
    assert (result.normal(A1), reasons(result, A1)) == ((4, 4, 0), [])
    line = result.listed[A1]["lines"][0]
    assert (line["name"], line["name_old"], line["new"]["weekday"]) == ("8", "7", 4)
    assert Place(result, 1).patterns()[0]["departures"]["weekday"] == [500, 520, 540, 560]


def test_two_intervals_that_meet_share_one_departure(make):
    trips = [*cable("7", (8, 9), [A1, B1]), *cable("7", (8,), [B1, A1])]
    spans = {f"t{len(QUIET)}": (1200, 3600), f"t{len(QUIET) + 1}": (1800, 3600), f"t{len(QUIET) + 2}": (1800, 3600)}
    bus = [{**one, "name": "7"} for one in rides("9", (8,), [A3, B1])]
    result = make(both_ways("7", (8, 9, 10)) + bus, trips + bus, interval=spans)
    assert (result.normal(A1), result.normal(A3), reasons(result, A3)) == ((3, 6, 0), (1, 1, 0), [])


def test_a_cable_car_every_minute_is_not_compared_with_a_timetable(make):
    result = make(both_ways("7", (8, 8.5, 9)), both_ways("7", minutes(8, 20, 1)))
    assert (result.normal(A1), reasons(result, A1)) == ((0, 0, 0), ["continuous"])
    always = both_ways("7", minutes(8, 20, 1))
    assert not reasons(make.again(always, always[:-4]), A1)


def test_a_cable_car_with_a_direction_or_a_stop_in_one_file_only_is_not_compared(make):
    assert reasons(make(both_ways("7", (8, 9)), cable("7", (8,), [A1, B1])), A1) == ["stops"]
    between = make.again(both_ways("7", (8, 9)), cable("7", (8, 9), [A1, A3, B1]) + cable("7", (8, 9), [B1, A3, A1]))
    assert (reasons(between, A1), reasons(between, A3), between.normal(A3)) == (["stops"], ["stops"], (0, 0, 0))
    lift = cable("7", (8, 9), [A1, B1])
    assert not reasons(make.again(lift, lift), A1)


def test_a_cable_car_with_many_departures_does_not_choose_the_dates(make):
    buses, gondola = rides("5", (8, 9), [A2, B1], "autumn"), both_ways("7", minutes(8, 20, 1), "first_weeks")
    days = make(buses, buses).map["days"]["weekday"]
    assert days["new"] < weekdays("final2027")[40]
    assert make.again(buses + gondola, buses + gondola).map["days"]["weekday"] == days


def test_a_cable_car_without_a_quarter_of_the_year_in_one_file_is_not_compared(make):
    assert reasons(make(both_ways("7", (8, 9)), both_ways("7", (8, 9), "from_january")), A1) == ["season"]
    assert not reasons(make.again(both_ways("7", (8, 9)), both_ways("7", (8, 9), "reopened")), A1)


def test_a_cable_car_apart_does_not_hide_the_other_cable_car_of_its_operator(make):
    other = cable("7", (8, 9), [A2, C1]) + cable("7", (8, 9), [C1, A2])
    result = make(other, [{**one, "line": "7x"} for one in other] + both_ways("8", (8,)))
    assert (reasons(result, A1), reasons(result, A2), result.normal(A2)) == (["one_year"], [], (2, 2, 0))


def test_a_line_on_a_compared_cable_car_and_on_another_one_stops_the_run(make):
    with pytest.raises(SystemExit, match="compared and on one that is not"):
        make(both_ways("7", (8,)), both_ways("7", (8,)) + cable("7", (8,), [A2, C1]))


def test_an_interval_that_does_not_start_with_its_trip_stops_the_run(make, monkeypatch):
    monkeypatch.setattr(map_data.pages, "expand_cable_intervals", late_intervals(map_data.pages.expand_cable_intervals))
    with pytest.raises(SystemExit, match="do not start with the times"):
        make([], both_ways("7", (8,)), interval={f"t{len(QUIET)}": (600, 3600)})


def late_intervals(kept):
    def expand(con, work, feed):
        con.execute(f"UPDATE {feed}.call SET dep_s = dep_s + 60")
        kept(con, work, feed)

    return expand


def test_a_bus_on_demand_is_listed_and_in_no_number(make):
    def on_demand(starts):
        return [{**one, "type": 715} for start in starts for one in (trip("70", "workday", start, [A1, B1]), trip("71", "workday", start, [A2, B1]))]

    bus = rides("5", (8,), [A1, B1])
    result = make(bus + on_demand([8]), bus + on_demand([8, 9, 10])[:-1])
    one, two, three, none = ({"weekday": n, "saturday": 0, "sunday": 0} for n in (1, 2, 3, 0))
    assert result.listed[A1]["on_demand"] == [{"name": "70", "operator": "Bus AG", "old": one, "new": three}]
    assert result.listed[A2]["on_demand"] == [{"name": "71", "operator": "Bus AG", "old": one, "new": two}]
    assert (result.normal(A1), result.normal(A2), result.counts(1)) == ((1, 1, 0), (0, 0, 0), (0, 0))
    assert [line["name"] for line in result.listed[A1]["lines"]] == ["5"] and result.listed[A2]["lines"] == []
    assert (result.municipality(1)["on_demand"], result.map["on_demand"]) == (2, 2)
    assert {row["line"] for row in arrivals(result, 2)} == {"5"}
    assert [line["name"] for line in Place(result, 1).document["lines"]] == ["5"]


def test_a_ride_ends_where_the_bus_goes_on_as_a_bus_on_demand(make):
    trips = [trip("5", "workday", 8, [A1, B1]), {**trip("70", "workday", 8.25, [B1, C1]), "type": 715}, trip("6", "workday", 8.5, [C1, D1])]
    result = make(trips, trips, links={"final2027": [(0, 1), (1, 2)]})
    assert [(row["calls"], "linked_from" in row) for row in Place(result, 1).patterns()] == [([A1, B1], False)]
    assert [row["calls"] for row in arrivals(result, 4) if row["line"] == "6"] == [[C1, D1]]


def test_a_stop_file_that_breaks_its_contract_stops_the_run(make, monkeypatch):
    kept = map_data.left_out
    monkeypatch.setattr(map_data, "left_out", lambda *arguments: {**kept(*arguments), "not_compared": {D1: [{"mode": "cable"}]}})
    with pytest.raises(SystemExit, match="does not follow its contract"):
        make([], [])


def test_a_stop_that_differs_from_the_municipality_page_stops_the_run(make, tmp_path):
    with pytest.raises(SystemExit, match="does not agree with the municipality pages"):
        make([], [], weekday=5)
    assert not (tmp_path / "data").exists()


def test_stops_abroad_and_landings_are_left_out_of_the_map_and_kept_as_destinations(make):
    line = rides("5", (8,), [A1, LANDING, ABROAD])
    result = make(line, line)
    assert set(result.listed) == {A1, C2, D1}
    assert "abroad and left out 1, in Switzerland without a municipality and left out 1" in result.output
    rows = {row[1]: row for row in Place(result, 1).document["stops"]}
    assert rows[f"Halt {A1}"] == [result.listed[A1]["i"], f"Halt {A1}", 1]
    assert rows[f"Halt {ABROAD}"][:3] == [None, f"Halt {ABROAD}", None]
    assert all(abs(a - b) <= 1 for a, b in zip(rows[f"Halt {ABROAD}"][3:], POSITIONS[ABROAD]))


def test_every_municipality_is_listed_with_a_point_inside(make):
    result = make(rides("5", (8,), [A1, B1]), rides("5", (8,), [A1, B1]))
    assert [row["bfs_nr"] for row in result.map["municipalities"]] == [1, 2, 3, 4, 5]
    assert [row["stops"] for row in result.map["municipalities"]] == [1, 1, 1, 1, 0]
    assert [source["id"] for source in result.map["sources"]] == ["opentransportdata.swiss", "bfs-municipality-register", "swisstopo"]
    assert result.map["timetables"]["old"] == {"timetable_year": 2026, "published_on": "2025-12-10", "file_hash": result.map["timetables"]["old"]["file_hash"]}
    first = result.municipality(1)
    assert first["bbox"] == [CORNER[0], CORNER[1], CORNER[0] + SIZE, CORNER[1] + SIZE]
    east, north = first["at"][0] - CORNER[0], first["at"][1] - CORNER[1]
    assert 0 < east < SIZE and 0 < north < SIZE and not (3000 <= east <= 7000 and 3000 <= north <= 7000)
    assert not (result.target / "places/5.json").exists() and (result.target / "places/1.json").exists()


def test_a_former_name_and_a_joined_operator_are_one_stop_and_one_line(make):
    old = [{**one, "operator": "3849"} for one in rides("5", (8, 9), [A1, B1])]
    new = [{**one, "operator": "849"} for one in rides("5", (8, 9), [A1, B1])]
    result = make(old, new, names={"final2026": {A1: "Alt"}, "final2027": {A1: "Neu"}})
    assert (result.listed[A1]["name"], result.listed[A1]["name_old"], "name_old" in result.listed[B1]) == ("Neu", "Alt", False)
    assert [(line["name"], line["operator"], line["old"]["weekday"], line["new"]["weekday"]) for line in result.listed[A1]["lines"]] == [("5", "Stadt AG", 2, 2)]
    assert ["Neu", result.listed[A1]["i"]] in result.search and result.search == sorted(result.search)


def test_a_pattern_starts_at_the_first_boarding_inside_the_municipality(make):
    line = rides("5", (8, 9), [B1, A1, A2, C1], no_entry=[A1])
    result = make(line, line)
    pattern = Place(result, 1).patterns()
    assert pattern == [{"side": "new", "line": 0, "calls": [A2, C1], "minutes": [0, 5], "board": [0], "departures": {"weekday": [495, 555], "saturday": [], "sunday": []}}]
    whole = Place(result, 2).patterns()[0]
    assert (whole["calls"], whole["minutes"], whole["board"]) == ([B1, A1, A2, C1], [0, 5, 10, 15], [0])


def test_a_call_where_nobody_can_get_off_is_marked_and_the_end_after_the_last_exit_is_cut(make):
    line = rides("5", (8,), [A1, B1, C1, C2], no_exit=[B1, C2])
    result = make(line, line)
    pattern = Place(result, 1).patterns()[0]
    assert (pattern["calls"], pattern["no_alight"]) == ([A1, B1, C1], [1])
    assert not Place(result, 3).patterns(line="5")


def test_a_departure_after_midnight_counts_in_the_day_before(make):
    late = rides("5", (25, 4), [A1, B1], "daily")
    result = make(late, late)
    assert Place(result, 1).patterns()[0]["departures"]["weekday"] == [1505, 1685]


def test_copies_of_a_trip_on_the_same_date_are_one_departure(make):
    line = rides("5", (8, 8), [A1, B1])
    result = make(line, line)
    assert result.normal(A1) == (1, 1, 0)
    assert Place(result, 1).patterns()[0]["departures"]["weekday"] == [485]


def departures(patterns):
    return sorted(minute for row in patterns for minute in row["departures"]["weekday"])


@pytest.mark.parametrize("other", [{"name": "5"}, {"name": "5", "operator": "2"}])
def test_a_trip_under_a_second_route_or_operator_is_one_departure(make, other):
    once = rides("5", (8,), [A1, B1, C1])
    result = make(once, once + [{**trip("5x", "workday", 8, [A1, B1, C1]), **other}])
    assert [result.normal(stop) for stop in (A1, B1)] == [(1, 1, 0)] * 2
    assert departures(Place(result, 1).patterns()) == [485]
    assert departures(row for row in arrivals(result, 3) if row["line"] == "5") == [485]
    assert result.counts(1) == (0, 0)


def test_two_trips_that_share_only_the_end_of_their_way_are_one_departure_there(make):
    both = [trip("5", "workday", 8, [A1, B1, C1, C2]), trip("5", "workday", 8, [A3, B1, C1, C2])]
    result = make(both, both)
    assert [result.normal(stop)[1] for stop in (A1, A3, B1, C1)] == [1, 1, 1, 1]
    assert departures(Place(result, 1).patterns()) == [485, 485]
    assert departures(Place(result, 2).patterns()) == [490]
    found = [row for row in arrivals(result, 3) if row["line"] == "5"]
    assert sorted((row["calls"][0], row.get("no_board")) for row in found) == [(A1, None), (A3, [1, 2])]


def test_a_shorter_copy_that_begins_later_in_the_municipality_is_no_second_ride(make):
    both = [trip("5", "workday", 8, [A1, A2, A3, B1]), {**trip("5", "workday", 8, [A3, B1]), "start": 8 * 3600 + 600}]
    result = make(both, both)
    assert result.normal(A3) == (1, 1, 0)
    assert [(row["calls"], row["departures"]["weekday"]) for row in Place(result, 1).patterns()] == [([A1, A2, A3, B1], [485])]


def test_two_trips_that_meet_inside_the_municipality_can_be_boarded_once_from_there(make):
    both = [trip("5", "workday", 8, [A1, A3, B1]), trip("5", "workday", 8, [A2, A3, B1])]
    result = make(both, both)
    assert result.normal(A3) == (1, 1, 0)
    assert sorted((row["calls"], row["board"]) for row in Place(result, 1).patterns()) == [([A1, A3, B1], [0, 1]), ([A2, A3, B1], [0])]


@pytest.mark.parametrize("line, calls, start", [("6", [A1, B1], 8), ("5", [A1, B2], 8), ("5", [A1, B1, C1], 8), ("5", [A1, B1], 8.05)])
def test_another_name_way_or_time_is_another_departure(make, line, calls, start):
    both = [trip("5", "workday", 8, [A1, B1]), trip(line, "workday", start, calls)]
    assert make(both, both).normal(A1) == (2, 2, 0)


def test_two_copies_that_can_be_boarded_at_different_stops_are_one_trip_with_both(make):
    both = [trip("5", "workday", 8, [A1, A3, B1], no_entry=[A3]), trip("5", "workday", 8, [A1, A3, B1], no_entry=[A1])]
    result = make(both, both)
    assert [result.normal(stop) for stop in (A1, A3)] == [(1, 1, 0)] * 2
    assert [(row["calls"], row["board"]) for row in Place(result, 1).patterns()] == [([A1, A3, B1], [0, 1])]


def test_a_copy_on_some_of_the_dates_gives_no_right_for_the_others(make):
    both = [trip("5", "workday", 8, [A1, A3, B1], no_entry=[A3]), trip("5", "until_march", 8, [A1, A3, B1])]
    result = make(both, both)
    assert result.normal(A3) == (0, 0, 0)
    assert "with a copy on some of the dates only and kept apart 1" in result.output


def test_a_trip_linked_to_two_copies_goes_on_once(make):
    trips = [trip("5", "workday", 8, [A1, B1]), trip("6", "workday", 8.25, [B1, C1]), trip("6", "workday", 8.25, [B1, C1])]
    result = make(trips, trips, links={"final2027": [(0, 1), (0, 2)]})
    assert departures(Place(result, 1).patterns(line="5")) == [485]
    assert departures(row for row in arrivals(result, 3) if row["line"] == "6" and row["calls"][0] == A1) == [485]


def test_a_journey_over_a_link_goes_on_and_ends_where_the_vehicle_comes_back(make):
    first, second = trip("5", "workday", 8, [A1, B1]), trip("6", "workday", 8.25, [B1, C1, A2, B2])
    result = make([first, second], [first, second], links={"final2027": [(0, 1)]})
    place = Place(result, 1)
    over = place.patterns(line="5")[0]
    assert (over["calls"], over["linked_from"], over["minutes"]) == ([A1, B1, C1], 1, [0, 5, 20])
    assert "linked_from" not in place.patterns("old", "5")[0]
    assert place.patterns(line="6")[0]["calls"] == [A2, B2]


def test_a_link_to_a_trip_that_starts_before_the_first_one_ends_is_not_followed(make):
    first, second = trip("5", "workday", 23.9, [A1, B1]), trip("6", "workday", 0.1, [B1, C1])
    result = make([first, second], [first, second], links={"final2027": [(0, 1)]})
    assert result.map["links_left_out"] == {"old": 0, "new": 1}
    pattern = Place(result, 1).patterns(line="5")[0]
    assert (pattern["calls"], "linked_from" in pattern, pattern["departures"]["weekday"]) == ([A1, B1], False, [1439])
    assert Place(result, 2).patterns(line="6")[0]["calls"] == [B1, C1]


def test_times_that_run_backwards_stop_the_run(make, monkeypatch):
    line = rides("5", (8,), [A1, B1, C1])
    kept = map_data.finish
    monkeypatch.setattr(map_data, "finish", lambda *arguments: (found := kept(*arguments)) and (found[0], (0, 9, 5)[: len(found[1])], *found[2:]))
    with pytest.raises(SystemExit, match="run backwards"):
        make(line, line)


def test_the_two_dates_of_a_place_lie_in_the_same_season(make):
    old = rides("5", (8,), [A1, B1]) + rides("6", (8,), [A1, B1], "spring") + rides("7", (8,), [A1, B1], "autumn")
    new = rides("5", (8,), [A1, B1], "reopened") + rides("6", (8,), [A1, B1], "spring") + rides("7", (8,), [A1, B1], "last_months")
    days = Place(make(old, new), 1).document["days"]["weekday"]
    places = [dt.date.fromisoformat(days[side]).timetuple().tm_yday for side in ("old", "new")]
    assert abs(places[0] - places[1]) <= map_data.SEASON_GAP


def test_a_sunday_on_which_the_clocks_change_is_not_chosen(make):
    trips = rides("5", (8, 9), [A1, B1], "sunday") + rides("6", (8, 9), [A1, B1], "before_summer_time")
    assert make(trips, trips).map["days"]["sunday"] == {"old": "2026-04-05", "new": "2027-04-04"}


def test_a_chosen_sunday_on_which_the_clocks_change_stops_the_run(make, monkeypatch):
    monkeypatch.setattr(map_data, "clock_changes", lambda years: [dt.date(1900, 1, 1)])
    trips = rides("5", (8, 9), [A1, B1], "sunday") + rides("6", (8, 9), [A1, B1], "before_summer_time")
    with pytest.raises(SystemExit, match=r"the clocks change on the chosen date \['2026-03-29', '2027-03-28'\]"):
        make(trips, trips)


def test_the_clocks_change_on_the_last_sunday_of_march_and_october():
    expected = ["2025-03-30", "2025-10-26", "2026-03-29", "2026-10-25", "2027-03-28", "2027-10-31"]
    assert [str(date) for date in map_data.clock_changes((2025, 2026, 2027))] == expected
    days = [dt.date(2025, 1, 1) + dt.timedelta(days=n) for n in range(3 * 365)]
    assert [str(date) for date in days if map_data.is_clock_change(date)] == expected


def test_the_turn_of_the_year_does_not_part_two_dates(make):
    result = make(rides("5", (8,), [A1, B1], "from_january"), rides("5", (8,), [A1, B1]) + rides("6", (8,), [A1, B1], "spring") + rides("7", (8,), [A1, B1], "autumn"))
    assert Place(result, 1).document["days"]["weekday"] == {"old": "2026-01-05", "new": "2026-12-28"}


def test_a_boat_of_the_summer_is_not_gone_when_the_other_date_has_none(make):
    always = rides("5", (8, 9), [A1, B1])
    boat = [trip("6", "most", 10, [A1, C1]), trip("6", "workday", 10, [A1, B1, C2])]
    result = make(always + boat, always + [{**boat[0], "service": "half"}])
    place = Place(result, 1)
    other = {(int(place.names[stop].split()[1]), day_type): (old, new) for stop, day_type, old, new in place.document["other_dates"]}
    assert other == {(C1, "weekday"): (126, 127)}
    assert "gone 2, 0 of them because a line moved to a stop nearby, on other dates and not called gone 1" in result.output


def test_a_destination_over_a_link_counts_on_other_dates_too(make):
    first, second = trip("5", "workday", 8, [A1, B1]), trip("6", "most", 8.25, [B1, C1])
    old = [first, second, trip("8", "most", 9, [A1, B1])]
    result = make(old, [first, *({**one, "service": "half"} for one in old[1:])], links={"final2026": [(0, 1)], "final2027": [(0, 1)]})
    place = Place(result, 1)
    assert [(place.names[stop], day_type, old, new) for stop, day_type, old, new in place.document["other_dates"]] == [(f"Halt {C1}", "weekday", 126, 127)]


def test_a_train_that_splits_reaches_every_stop_once(make):
    trips = [trip("5", "workday", 8, [A1, B1]), trip("5", "workday", 8.25, [B1, B2, C1]), trip("5", "workday", 8.5, [B1, B2, C2])]
    result = make(trips, trips, links={"final2027": [(0, 1), (0, 2)]})
    found = [row for row in Place(result, 1).patterns() if "linked_from" in row]
    assert sorted((row["calls"], row.get("no_alight")) for row in found) == [([A1, B1, B2, C1], None), ([A1, B1, B2, C2], [1, 2])]
    assert map_data.trips_from_patterns(Place(result, 1).document)["new", "weekday", 3] == (1, 1)


def test_patterns_that_lose_a_trip_stop_the_run(make, monkeypatch):
    kept = map_data.finish
    monkeypatch.setattr(map_data, "finish", lambda found, board, linked_from, closed: None if found[0][0] == D1 and len(found) == 3 else kept(found, board, linked_from, closed))
    via = [trip("5", "sunday", 10, [D1, B1, C1])]
    with pytest.raises(SystemExit, match="does not agree|do not give the direct trips"):
        make(via, via)


def test_the_former_result_comes_back_when_the_new_one_cannot_take_its_place(tmp_path, monkeypatch):
    target, staging = tmp_path / "data", tmp_path / "data-staging"
    target.mkdir()
    (target / "map.json").write_text("former", encoding="utf-8")
    monkeypatch.setattr(map_data, "RENAME_ATTEMPTS", 2)
    with pytest.raises(FileNotFoundError):
        map_data.replace_folder(target, staging)
    assert (target / "map.json").read_text(encoding="utf-8") == "former"
    staging.mkdir()
    (staging / "map.json").write_text("new", encoding="utf-8")
    map_data.replace_folder(target, staging)
    assert (target / "map.json").read_text(encoding="utf-8") == "new"
    assert sorted(path.name for path in tmp_path.iterdir()) == ["data"]


def arrivals(result, bfs, side="new"):
    document = result.read(f"arrivals/{bfs}")
    names = [int(row[1].split()[1]) for row in document["stops"]]
    return [{**row, "line": document["lines"][row["line"]]["name"], "calls": [names[call] for call in row["calls"]]} for row in document["patterns"] if row["side"] == side]


def test_arrivals_end_at_the_last_exit_in_the_municipality_and_begin_at_the_first_boarding(make):
    line = rides("5", (8, 9), [B1, A1, A2, C1, C2, D1], no_entry=[B1, A2], no_exit=[C2])
    result = make(line, line)
    assert sorted(arrivals(result, 3), key=lambda row: row["line"]) == [
        {"side": "new", "line": "5", "calls": [A1, A2, C1], "minutes": [0, 5, 10], "alight": [2], "no_board": [1], "departures": {"weekday": [490, 550], "saturday": [], "sunday": []}},
        {"side": "new", "line": "9", "calls": [D1, C2], "minutes": [0, 5], "alight": [1], "departures": {"weekday": [425, 545, 725, 1025], "saturday": [545], "sunday": [545]}},
    ]
    assert [row["calls"] for row in arrivals(result, 1)] == [[A1, A2]]


def test_arrivals_name_the_line_of_each_part_of_a_linked_ride(make):
    first, second = trip("5", "workday", 8, [A1, B1]), trip("6", "workday", 8.25, [B1, C1])
    result = make([first, second], [first, second], links={"final2027": [(0, 1)]})
    linked = next(row for row in arrivals(result, 3) if row["line"] == "6")
    names = [line["name"] for line in result.read("arrivals/3")["lines"]]
    assert (linked["calls"], linked["minutes"], linked["linked_from"], linked["alight"]) == ([A1, B1, C1], [0, 5, 20], 1, [2])
    assert [[position, names[line]] for position, line in linked["line_at"]] == [[0, "5"], [1, "6"]]
    assert linked["wait"] == [[1, 10]]
    assert next(row for row in arrivals(result, 3, "old") if row["line"] == "6")["calls"] == [B1, C1]


def test_two_parts_of_a_train_that_join_bring_the_shared_ride_once(make):
    trips = [trip("5", "workday", 8, [A1, B1]), trip("5", "workday", 8, [A3, B1]), trip("5", "workday", 8.25, [B1, B2, C1])]
    result = make(trips, trips, links={"final2027": [(0, 2), (1, 2)]})
    found = [row for row in arrivals(result, 3) if row["line"] == "5"]
    assert sorted((row["calls"][0], row.get("no_board")) for row in found) == [(A1, None), (A3, [1, 2])]


def test_a_ride_that_places_and_arrivals_do_not_share_stops_the_run(make, monkeypatch):
    kept = map_data.finish_arrival
    monkeypatch.setattr(map_data, "finish_arrival", lambda path, home, *rest: None if D1 in home else kept(path, home, *rest))
    line = [trip("5", "sunday", 10, [A1, D1])]
    with pytest.raises(SystemExit, match="differ between places and arrivals"):
        make(line, line)


def test_the_time_to_change_is_the_one_of_the_file_or_the_documented_standard(make):
    line = rides("5", (8,), [A1, B1, ABROAD])
    times = {"final2026": [(A1, A1, 300), (B1, B2, 180), (D1, D1, 120)], "final2027": [(A1, A1, 240), (ABROAD, ABROAD, 60)]}
    result = make(line + rides("5", (8,), [B2, B1]), line + rides("5", (8,), [B2, B1]), changes=times)
    changes, index = result.read("changes"), {stop: row["i"] for stop, row in result.listed.items()}
    assert (changes["default"], changes["default_source"]) == (120, map_data.CHANGE_TIME_SOURCE)
    assert changes["stops"] == [[index[A1], 300, 240], [len(result.listed), 120, 60]]
    assert changes["walks"] == [[index[B1], index[B2], 180, None]]
    assert [row[0] for row in changes["elsewhere"]] == [f"Halt {ABROAD}"]


def line_pairs(result):
    changes, number = result.read("changes"), {row["i"]: stop for stop, row in result.listed.items()}
    rows = []
    for row in changes["line_pairs"]:
        ends = [changes["pair_lines"][row[side]][0] for side in ("from", "to")]
        rows.append((number[row["stop"]], *ends, row["old"], row["new"], *([number[i] for i in row[word]] if word in row else None for word in ("coming_from", "going_to")), row.get("assumed")))
    return rows


def bus(line, direction="*", operator="1"):
    return operator, "B", line, direction


def test_two_lines_have_their_own_time_to_change_at_a_stop(make):
    line = [*rides("5", (8,), [A1, B1, C1]), *rides("6", (9,), [A3, B1, B2]), *rides("7", (9,), [A3, B1, B2])]
    shared = [(B1, bus("5"), bus("6"), 4), (B1, bus("6"), bus("5"), 2)]
    rows = {"final2026": [*shared, (B1, bus("7"), bus("6"), 9)], "final2027": [*shared, (B1, bus("5"), bus("#0000036"), 1), (B1, bus("5"), bus("8"), 9)]}
    result = make(line, line, pairs=rows)
    assert line_pairs(result) == [(B1, "5", "6", 240, 240, None, None, None), (B1, "5", "7", 60, 60, None, None, "old"), (B1, "7", "6", 540, None, None, None, None)]
    assert "4 rows of the new file with a time to change between two lines at a stop of the map, 1 of them for lines that do not call there" in result.output


def test_the_time_of_a_line_goes_before_the_time_of_all_lines_of_its_operator(make):
    line = [*rides("5", (8,), [A1, B1, C1]), *rides("6", (9,), [A3, B1, B2])]
    rows = [(B1, bus("5"), bus("6"), 4), (B1, bus("5"), bus("*"), 7)]
    found = line_pairs(make(line, line, pairs={"final2026": rows, "final2027": rows}))
    assert [row[1:5] for row in found] == [("5", "5", 420, 420), ("5", "6", 240, 240)]


def test_a_time_to_change_for_one_direction_names_the_stops_before_and_after(make):
    line = [trip("5", "workday", 8, [A1, B1, C1]), trip("5", "workday", 9, [C1, B1, A1], direction="1"), trip("6", "workday", 9, [A3, B1, B2]), trip("6", "workday", 10, [B2, B1, A3], direction="1")]
    rows = [(B1, bus("5", "H"), bus("6", "R"), 4)]
    assert line_pairs(make(line, line, pairs={"final2026": rows, "final2027": rows})) == [(B1, "5", "6", 240, 240, [A1], [A3], None)]


def test_two_times_to_change_for_the_same_lines_stop_the_run(make):
    line = [*rides("5", (8,), [A1, B1, C1]), *rides("6", (9,), [A3, B1, B2])]
    with pytest.raises(SystemExit, match="several times to change for the same lines"):
        make(line, line, pairs={"final2026": [(B1, bus("5"), bus("6"), 4), (B1, bus("5"), bus("6"), 5)]})


def test_directions_that_the_neighbours_do_not_tell_apart_stop_the_run(make):
    line = [trip("5", "workday", 8, [A1, B1, C1]), trip("5", "workday", 9, [A1, B1, B2], direction="1"), trip("5", "workday", 10, [C1, B1, B2], direction="1"), *rides("6", (9,), [A3, B1, B2])]
    with pytest.raises(SystemExit, match="do not tell the directions apart"):
        make(line, line, pairs={"final2026": [(B1, bus("5", "H"), bus("6"), 4), (B1, bus("5", "R"), bus("6"), 5)]})


def test_a_row_of_another_form_in_the_times_to_change_stops_the_run(make):
    with pytest.raises(SystemExit, match="row of another form"):
        make([], [], pairs={"final2026": [(B1, bus("5", "X"), bus("6"), 4)]})


def test_a_place_names_the_line_on_which_a_stop_is_reached_after_a_link(make):
    trips = [trip("5", "workday", 8, [A1, B1]), trip("6", "workday", 8.25, [B1, B2, C1])]
    place = Place(make(trips, trips, links={"final2027": [(0, 1)]}), 1)
    linked = next(row for row in place.patterns() if "linked_from" in row)
    assert (linked["calls"], linked["linked_from"]) == ([A1, B1, B2, C1], 1)
    assert [(position, place.document["lines"][line]["name"]) for position, line in linked["line_at"]] == [(0, "5"), (2, "6")]
    assert not any("line_at" in row for row in place.patterns("old"))


def test_another_standard_time_to_change_stops_the_run(make):
    with pytest.raises(SystemExit, match="standard time to change"):
        make([], [], standard="05")


def test_a_municipality_far_from_its_normal_day_is_marked(make):
    large = [*rides("5", range(8, 14), [A1, A2], "spring"), *rides("6", range(8, 14), [A1, A2], "from_january")]
    trips = large + rides("7", (8, 9), [B1, B2], "most") + rides("8", range(6, 20), [C1, C2])
    result = make(trips, trips)
    assert (result.normal(A1), result.normal(B1)) == ((6, 6, 0), (2, 2, 0))
    places = {bfs: Place(result, bfs).document for bfs in (1, 2, 4)}
    assert places[1]["days"] == places[2]["days"] == places[4]["days"] == result.map["days"]
    assert [places[bfs].get("unusual") for bfs in places] == [None, {"weekday": True}, None]
    assert result.map["unusual"] == {"weekday": 1, "saturday": 0, "sunday": 0}


@pytest.mark.parametrize("code", ["ZH", 'ZH" || true || "', "../ZH", "zh", "ZH\n"])
def test_only_two_capital_letters_are_the_code_of_a_canton(tmp_path, code):
    boundaries(tmp_path / "boundaries.gpkg")
    with duckdb.connect() as con:
        con.execute("CREATE TABLE place AS SELECT unnest([1, 2, 3, 4, 5]) AS bfs, 'municipality' AS kind, ? AS canton", [code])
        if code == "ZH":
            assert [canton["code"] for canton in map_data.load_areas(con, tmp_path / "boundaries.gpkg")[0]] == ["ZH"]
        else:
            with pytest.raises(SystemExit, match="not codes of a canton"):
                map_data.load_areas(con, tmp_path / "boundaries.gpkg")


def topology(arcs, ids=(1, 2)):
    shapes = [{"type": "Polygon", "id": bfs, "arcs": [found]} for bfs, found in zip(ids, arcs)]
    return {"objects": {"municipalities": {"geometries": shapes}, "cantons": {"geometries": [{"type": "Polygon", "id": "ZH", "arcs": [[0, 1]]}]}}}


def test_borders_need_every_municipality_one_shared_line_and_a_small_file():
    assert map_data.check_borders("CH", topology([[0, 2], [1, ~2]]), [1, 2], ["ZH"], 1000)[1] == 1
    for arguments, problem in (
        ((topology([[0, 2], [1, ~2]]), [1, 2, 3], ["ZH"], 1000), "municipalities differ"),
        ((topology([[0, 2], [1, 3]]), [1, 2], ["ZH"], 1000), "0 arcs are shared"),
        ((topology([[0, 2], [1, ~2]]), [1, 2], ["ZH"], 10), "the limit is 10"),
        ((topology([[0, 2], [1, ~2]]), [1, 2], ["BE"], 1000), "cantons"),
    ):
        with pytest.raises(SystemExit, match=problem):
            map_data.check_borders("CH", *arguments)


def test_the_pairs_of_lines_are_not_read_from_an_archive_that_unpacks_to_too_much(tmp_path):
    name = "pairs.zip"
    abroad = (8000001, ("abroad", "B", "1", "*"), ("abroad", "B", "2", "*"), 3)
    for rows, fits in ((1000, True), (6000, False)):
        (tmp_path / name).write_bytes(change_time_file([abroad] * rows))
        read = lambda: map_data.pair_rows({name: {"path": tmp_path / name}}, name)
        if fits:
            assert len(read()) == 2 * (rows + 1)
        else:
            with pytest.raises(SystemExit, match="LINIE, UMSTEIGL would unpack to"):
                read()
