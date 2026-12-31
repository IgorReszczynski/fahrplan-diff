from small_feeds import WEST, audit, table

KEPT, MOVED, GONE, FRESH, RENAMED = 8500001, 8500002, 8500003, 8500004, 8500005


def match(audit, old, new, register):
    dates = {"final2026": "2026-03-10", "final2027": "2027-03-09"}
    for feed, stops in (("final2026", old), ("final2027", new)):
        audit.feed(feed, [{"line": "92-1", "dates": [dates[feed]], "calls": [(stop, f"08:0{i}") for i, stop in enumerate(stops)]}], stops)
    audit.register(register)
    audit.prepare("final2026", "final2027")
    return audit.run("stop_matching.py", audit.store, audit.work, audit.out, "final2026:2026-01-01", "final2027:2027-01-01", "now")


def test_numbers_match_and_the_rest_is_counted(audit):
    old = {KEPT: ("Kept", 2700100, 1250100), MOVED: ("Moved", 2700200, 1250100), GONE: ("Gone", 2700100, 1250800), RENAMED: ("Before", 2700300, 1250100)}
    new = {KEPT: ("Kept", 2700100, 1250100), MOVED: ("Moved", 2700230, 1250100), FRESH: ("Gone Dorf", 2700160, 1250800), RENAMED: ("After", 2700300, 1250100)}
    register = [(KEPT, "Kept", "CH", WEST, 2700100, 1250100), (GONE, "Gone", "CH", WEST, 2700100, 1250800, "2020-01-01", "2026-06-30")]
    report = match(audit, old, new, register)
    swiss = next(row for row in table(report, "stations with a call") if row["place"] == "municipality")
    assert (swiss["old"], swiss["new"], swiss["same_number"], swiss["only_old"], swiss["only_new"]) == (4, 4, 3, 1, 1)
    assert [(row["stop_number"], row["metres"]) for row in table(report, "the ten largest moves")][0] == (MOVED, 30)
    limits = {row["limit_m"]: row["moved"] for row in table(report, "how many matched stations")}
    assert (limits[25], limits[40]) == (1, 0)
    assert [(row["kind"], row["n"], row["still_valid"]) for row in table(report, "stations only in the old file: does")] == [("municipality", 1, 0)]


def test_similarity_needs_a_station_that_is_new(audit):
    old = {KEPT: ("Kept", 2700110, 1250800), GONE: ("Gone", 2700100, 1250800), MOVED: ("End", 2700300, 1250100)}
    new = {KEPT: ("Kept", 2700110, 1250800), FRESH: ("Gone", 2700160, 1250800), MOVED: ("End", 2700300, 1250100)}
    report = match(audit, old, new, [(KEPT, "Kept", "CH", WEST, 2700110, 1250800)])
    closest = {row["limit_m"]: row for row in table(report, "stations only in the old file: closest") if row["kind"] == "municipality"}
    assert (closest[25]["any_station"], closest[25]["only_new_station"]) == (1, 0)
    assert (closest[100]["only_new_station"], closest[100]["same_name"], closest[100]["shared_line"]) == (1, 1, 1)
