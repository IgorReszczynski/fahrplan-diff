from small_feeds import VALLEY, WEST, audit, table

A, B, C, LI, LI2 = 8500001, 8500002, 8500003, 8500004, 8500005
STOPS = {A: ("A", 2700100, 1250100), B: ("B", 2700200, 1250100), C: ("C", 2700300, 1250100), LI: ("L", 2702500, 1250500), LI2: ("M", 2702600, 1250500)}


def trip(sjyid, start, end, clock, line="92-1", day="2026-03-10"):
    hour, minute = clock.split(":")
    return {"line": line, "sjyid": sjyid, "dates": [day], "calls": [(start, clock), (end, f"{hour}:{int(minute) + 5:02}")]}


def compare(audit, old, new):
    audit.register([(number, name, "LI" if name in "LM" else "CH", VALLEY if name in "LM" else WEST, east, north) for number, (name, east, north) in STOPS.items()])
    audit.feed("final2026", [trip(*args) for args in old], STOPS)
    audit.feed("final2027", [trip(*args, day="2027-03-09") for args in new], STOPS)
    audit.prepare("final2026", "final2027")
    return audit.run("journey_ids.py", audit.out, "final2026", "final2027", "now")


def test_unchanged_journeys_and_shared_ids_are_two_questions(audit):
    old = [("keeps", A, B, "08:00"), ("before", A, B, "09:00"), ("moves", A, B, "10:00"), ("jumps", A, B, "11:00"), ("", A, B, "12:00")]
    new = [("keeps", A, B, "08:00"), ("after", A, B, "09:00"), ("moves", A, B, "10:08"), ("jumps", C, B, "11:00"), ("late", A, B, "12:00")]
    report = compare(audit, old, new)
    kept = table(report, "lines in Switzerland: journeys that did not change")[0]
    assert (kept["unchanged"], kept["id_in_both"], kept["same_id"]) == (3, 2, 1)
    shared = table(report, "lines in Switzerland: SJYIDs")[0]
    assert (shared["shared"], shared["same_journey"], shared["same_ends"], shared["same_ends_10_min"]) == (3, 1, 2, 2)


def test_ten_minutes_is_the_limit_for_the_same_journey(audit):
    report = compare(audit, [("ten", A, B, "08:00"), ("eleven", A, B, "09:00")], [("ten", A, B, "08:10"), ("eleven", A, B, "09:11")])
    assert table(report, "lines in Switzerland: SJYIDs")[0]["same_ends_10_min"] == 1


def test_lines_in_liechtenstein_are_counted_apart(audit):
    trips = [("one", A, B, "08:00", "92-1"), ("two", LI, LI2, "08:00", "92-2"), ("three", LI, A, "08:00", "92-3")]
    report = compare(audit, trips, trips)
    assert table(report, "lines in Switzerland: journeys")[0]["unchanged"] == 2
    assert [(row["mode"], row["unchanged"]) for row in table(report, "lines in Liechtenstein only, and abroad: journeys") if row["mode"] != "all"] == [("liechtenstein", 1)]


def test_one_id_for_two_journeys_is_seen(audit):
    report = compare(audit, [("twice", A, B, "08:00"), ("twice", B, C, "09:00")], [("twice", A, B, "08:00")])
    row = table(report, "old file")[0]
    assert (row["ids"], row["several_journeys"], row["several_ends"], row["several_lines"]) == (1, 1, 1, 0)


def test_an_operator_is_named_from_a_hundred_unchanged_journeys(audit):
    def day_of(year, day):
        return [
            {"line": line, "agency": agency, "sjyid": f"{line}-{number}" if stable else f"{line}-{year}-{number}", "dates": [day], "calls": [(A, f"{5 + number // 50:02}:{number % 50:02}"), (B, f"{5 + number // 50:02}:{number % 50 + 5:02}")]}
            for line, agency, count, stable in (("92-1", "Large", 100, True), ("92-2", "Small", 99, True), ("92-3", "Changing", 100, False))
            for number in range(count)
        ]

    audit.register([(number, name, "CH", WEST, east, north) for number, (name, east, north) in STOPS.items()])
    audit.feed("final2026", day_of(2026, "2026-03-10"), STOPS)
    audit.feed("final2027", day_of(2027, "2027-03-09"), STOPS)
    audit.prepare("final2026", "final2027")
    rows = table(audit.run("journey_ids.py", audit.out, "final2026", "final2027", "now"), "operators by the share")
    assert [(row["keep_the_id"], row["operators"], row["unchanged"], row["names_100_or_more"]) for row in rows] == [("0 none", 1, 100, "Changing"), ("5 all", 2, 199, "Large")]


def test_other_definitions_of_an_unchanged_journey(audit):
    old = [("keeps", A, B, "08:00"), ("moved", A, B, "09:00", "92-1")]
    new = [("keeps", A, B, "08:00"), ("moved", A, B, "09:00", "92-2")]
    rows = table(compare(audit, old, new), "lines in Switzerland, the first question")
    assert {row["definition"]: (row["unchanged"], row["same_id"]) for row in rows if "trip number" not in row["definition"]} == {
        "same line, stops and times": (1, 1),
        "same stops and times, on any line": (2, 2),
        "same line, first and last stop, start and end": (1, 1),
    }
