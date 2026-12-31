from small_feeds import VALLEY, WEST, audit, table

A, B, C, LI = 8500001, 8500002, 8500003, 8500004
STOPS = {A: ("A", 2700100, 1250100), B: ("B", 2700200, 1250100), C: ("C", 2700300, 1250100), LI: ("L", 2702500, 1250500)}
DAY, NEXT = "2027-03-09", "2027-03-10"


def trip(clock, line="92-1", start=A, end=B, date=DAY, number="1"):
    hour, minute = clock.split(":")
    return {"line": line, "number": number, "dates": [date], "calls": [(start, clock), (end, f"{hour}:{int(minute) + 4:02}")]}


def compare(audit, draft, final, *options, frequencies=()):
    audit.register([(number, name, "LI" if name == "L" else "CH", VALLEY if name == "L" else WEST, east, north) for number, (name, east, north) in STOPS.items()])
    audit.feed("draft2027", draft, STOPS)
    audit.feed("final2027", final, STOPS, frequencies)
    audit.prepare("draft2027", "final2027")
    return audit.run("missing_by_hour.py", audit.work, audit.out, "now", f"draft2027:final2027:{DAY}", *options)


def total(report):
    row = table(report, "all dates together")[0]
    return tuple(row[name] for name in ("departures", "other_minute", "over_5", "over_15", "over_15_any_line", "fewer_in_the_hour"))


def test_two_ways_to_write_a_time_after_midnight(audit):
    draft, final = [trip("08:00"), trip("00:15", date=NEXT)], [trip("08:00"), trip("24:15")]
    report = compare(audit, draft, final)
    assert total(report) == (2, 0, 0, 0, 0, 0)
    assert [row["hour"] for row in table(report, "by hour")] == [8, 24]
    as_written = audit.run("missing_by_hour.py", audit.work, audit.out, "now", f"draft2027:final2027:{DAY}", "--file-day")
    assert total(as_written) == (2, 1, 1, 1, 1, 1)


def test_a_shifted_departure_is_not_a_missing_one(audit):
    draft = [trip("08:00"), trip("10:00"), trip("12:00")]
    final = [trip("08:00"), trip("10:10"), trip("12:40")]
    assert total(compare(audit, draft, final)) == (3, 2, 2, 1, 1, 0)


def test_another_line_to_the_same_stop_is_counted_apart(audit):
    draft = [trip("08:00"), trip("14:00", line="92-2", number="2")]
    final = [trip("08:00"), trip("14:00")]
    assert total(compare(audit, draft, final)) == (2, 1, 1, 1, 0, 1)


def test_only_lines_of_the_draft_count(audit):
    draft = [trip("08:00")]
    final = [trip("08:00"), trip("09:00", line="92-7", number="7")]
    report = compare(audit, draft, final)
    assert total(report) == (1, 0, 0, 0, 0, 0)
    assert table(report, "first and last departure") == []


def test_repeated_rows_and_intervals_do_not_count(audit):
    final = [trip("08:00"), trip("08:00"), trip("09:00")]
    report = compare(audit, [trip("08:00")], final, frequencies=[("t2", "09:00:00", "10:00:00", "600", "0")])
    assert total(report) == (1, 0, 0, 0, 0, 0)


def test_the_last_departure_of_a_stop(audit):
    draft = [trip("08:00"), trip("20:00"), trip("08:00", start=C), trip("21:00", start=C)]
    final = [trip("08:00"), trip("22:00"), trip("08:00", start=C), trip("21:10", start=C)]
    row = table(compare(audit, draft, final), "first and last departure")[0]
    assert (row["stops"], row["last_too_early"], row["over_15"], row["over_60"], row["first_too_late"]) == (2, 2, 1, 1, 0)


def test_liechtenstein_is_counted_apart(audit):
    final = [trip("08:00"), trip("09:00", start=LI, end=A)]
    report = compare(audit, [trip("08:00")], final)
    assert total(report)[0] == 1
    assert [(row["place"], row["n"], row["fewer"]) for row in table(report, "fewer departures")] == [("liechtenstein", 1, 1), ("switzerland", 1, 0)]
