import datetime as dt
import importlib.util

from small_feeds import AUDIT, WEST, audit, table

STOPS = {8500001: ("A", 2700100, 1250100), 8500002: ("B", 2700200, 1250100)}
MONDAY = dt.date(2027, 3, 8)
ALL = range(5)


def trip(line, days, clock="08:00", weeks=(0, 1)):
    return {"line": line, "dates": [str(MONDAY + dt.timedelta(7 * week + day)) for week in weeks for day in days], "calls": [(8500001, clock), (8500002, clock[:-1] + "9")]}


def measure(audit, trips):
    audit.register([(number, name, "CH", WEST, east, north) for number, (name, east, north) in STOPS.items()])
    audit.feed("final2027", trips, STOPS)
    audit.prepare("final2027")
    return audit.run("weekday_lines.py", audit.out, "final2027", "now")


def shares(report):
    return {row["equal"][2:]: row["lines"] for row in table(report, "in how many weeks")}


def definitions(report):
    return {row["definition"]: (row["in_no_week"], row["in_every_week"]) for row in table(report, "the same for bus")}


def test_a_trip_on_friday_only_breaks_the_week(audit):
    report = measure(audit, [trip("92-1", ALL), trip("92-2", ALL), trip("92-2", [4], "24:10"), trip("92-3", [0, 1, 2, 3])])
    assert shares(report) == {"in no week": 2, "in every week": 1}
    assert definitions(report)["Monday to Thursday only"] == (0, 3)
    assert {row["reason"][2:]: row["lines"] for row in table(report, "bus, rail and tram lines that are equal in no week")} == {"never on all five days": 1, "only Friday differs, every week": 1}


def test_the_number_of_trips_hides_another_time(audit):
    report = measure(audit, [trip("92-1", [0, 1, 2, 3], "08:00"), trip("92-1", [4], "08:10")])
    result = definitions(report)
    assert (result["same trips, stops and times"], result["same number of trips"]) == ((1, 0), (0, 1))


def test_a_repeated_row_is_no_second_trip(audit):
    report = measure(audit, [trip("92-1", ALL), trip("92-1", [4])])
    result = definitions(report)
    assert (result["same trips, stops and times"], result["same trips, repeated rows counted"]) == ((0, 1), (1, 0))
    repeated = table(report, "the same trip more than once")[0]
    assert (repeated["extra_trips"], repeated["on_fridays"]) == (2, 2)


def test_a_week_with_a_holiday_is_left_out(audit):
    report = measure(audit, [trip("92-1", ALL, weeks=(0,)), trip("92-1", [0, 1, 2, 3], weeks=(1, 2)), trip("92-2", ALL, weeks=(0, 1, 2))])
    assert (table(report, "weeks")[0]["weeks"], table(report, "weeks")[0]["without_a_holiday"]) == (3, 1)
    assert shares(report) == {"in every week": 2}


def test_holidays_that_move():
    spec = importlib.util.spec_from_file_location("weekday_lines", AUDIT / "weekday_lines.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert (module.easter(2026), module.easter(2027)) == (dt.date(2026, 4, 5), dt.date(2027, 3, 28))
    assert {dt.date(2027, 3, 26), dt.date(2027, 5, 6), dt.date(2027, 5, 17), dt.date(2027, 5, 27), dt.date(2027, 4, 1), dt.date(2027, 9, 9), dt.date(2027, 9, 20)} <= module.holidays(2027)
