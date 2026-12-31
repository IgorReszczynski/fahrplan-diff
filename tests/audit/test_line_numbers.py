from small_feeds import WEST, audit, table

STOPS = {8500001 + i: (f"S{i}", 2700050 + 40 * i, 1250100) for i in range(8)}
NUMBERS = list(STOPS)
FIRST = "operator and number, stops"


def line(key, stops, number="1", agency="Bus AG", day="2026-03-10"):
    return {"line": key, "number": number, "agency": agency, "dates": [day], "calls": [(NUMBERS[stop], f"08:{i:02}") for i, stop in enumerate(stops)]}


def compare(audit, old, new):
    audit.register([(number, name, "CH", WEST, east, north) for number, (name, east, north) in STOPS.items()])
    audit.feed("final2026", [line(*args) for args in old], STOPS)
    audit.feed("final2027", [line(*args, day="2027-03-09") for args in new], STOPS)
    audit.prepare("final2026", "final2027")
    return audit.run("line_numbers.py", audit.out, "final2026", "final2027", "now")


def test_the_same_number_can_have_the_same_or_other_stops(audit):
    old = [("92-1", [0, 1, 2], "1"), ("92-2", [0, 1, 2], "2"), ("92-3", [0, 1], "3")]
    new = [("92-1", [2, 1, 0], "1"), ("92-2", [5, 6, 7], "2"), ("92-9", [0, 1], "9")]
    report = compare(audit, old, new)
    result = next(row for row in table(report, "the same question") if row["definition"] == FIRST)
    assert (result["n"], result["the_same"], result["nothing_shared"], result["no_such_line"], result["no_such_line_but_another_with_half"]) == (3, 1, 1, 1, 1)
    assert [(row["old_key"], row["best_key"]) for row in table(report, "ten lines whose stops")] == [("92-3", "92-9")]


def test_the_operator_separates_two_lines_with_one_number(audit):
    old = [("92-1-A", [0, 1], "1", "North"), ("92-1-B", [4, 5], "1", "South")]
    new = [("92-1-A", [4, 5], "1", "North"), ("92-1-B", [0, 1], "1", "South")]
    report = compare(audit, old, new)
    rows = {row["definition"]: row for row in table(report, "the same question")}
    assert (rows[FIRST]["the_same"], rows[FIRST]["nothing_shared"], rows[FIRST]["another_line_fits_better"]) == (0, 2, 2)
    assert rows["number and mode without operator, stops"]["the_same"] == 2


def test_segments_see_a_skipped_stop_order(audit):
    report = compare(audit, [("92-1", [0, 1, 2, 3])], [("92-1", [0, 2, 1, 3])])
    rows = {row["definition"]: row for row in table(report, "the same question")}
    assert (rows[FIRST]["the_same"], rows["operator and number, segments"]["the_same"]) == (1, 0)


def test_lines_with_one_name_are_counted_in_one_file(audit):
    report = compare(audit, [("92-1-A", [0, 1]), ("92-1-B", [1, 2]), ("92-1-C", [5, 6])], [("92-1-A", [0, 1])])
    names = table(report, "old file: is operator")[0]
    assert (names["lines"], names["names"], names["names_with_several"], names["lines_behind_them"]) == (3, 1, 1, 3)
    pairs = table(report, "old file: pairs")[0]
    assert (pairs["pairs"], pairs["no_common_stop"], pairs["one_common_stop"]) == (3, 2, 1)


def test_a_longer_line_is_not_the_same_line(audit):
    report = compare(audit, [("92-1", [0, 1])], [("92-1", [0, 1, 2, 3, 4])])
    assert [(row["stops"], row["switzerland"]) for row in table(report, "old lines: overlap")] == [("3 0.25 to 0.5", 1)]
