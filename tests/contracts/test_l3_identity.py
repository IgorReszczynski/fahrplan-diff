import datetime as dt

import duckdb
import pytest
from conftest import CONTRACTS, FILE_HASH, LINEAGE, ONE_THREAD, ORDER, feed, insert

CHECKS = CONTRACTS / "checks"
NEW_HASH = "b" * 64
DRAFT_HASH = "c" * 64
OLD_START = dt.date(2026, 12, 13)
NEW_START = dt.date(2027, 12, 12)
OLD_DATES = [OLD_START + dt.timedelta(days=n) for n in range(14)]
NEW_DATES = [NEW_START + dt.timedelta(days=n) for n in range(14)]
HOLIDAYS = {dt.date(2026, 12, 25), dt.date(2027, 12, 25)}
WEEKDAYS = {1, 2, 3, 4, 5}

STATIONS = {"A": 0, "B": 1_000, "C": 2_000, "M": 3_000, "Z": 4_000}
OLD_TRIPS = {
    "t1": ("bus", WEEKDAYS, [("A", 700), ("B", 710), ("C", 720)]),
    "t2": ("bus", {3, 5}, [("A", 900), ("B", 910), ("C", 920)]),
    "t3": ("bus", WEEKDAYS, [("A", 2300), ("B", 2310), ("C", 2320)]),
    "t4": ("bus", WEEKDAYS, [("A", 1000), ("B", 1010), ("C", 1020)]),
    "t5": ("bus", WEEKDAYS, [("A", 1100), ("B", 1110), ("C", 1120)]),
    "w1": ("west", WEEKDAYS, [("A", 800), ("M", 810)]),
    "e1": ("east", WEEKDAYS, [("M", 810), ("Z", 830)]),
}
NEW_TRIPS = {
    "n1": ("bus", {1, 2, 3, 4}, [("A", 700), ("B", 710), ("C", 720)]),
    "n1f": ("bus", {5}, [("A", 700), ("B", 710), ("C", 720)]),
    "n2": ("bus", {3, 5}, [("A", 900), ("B", 910), ("C", 920)]),
    "n4": ("bus", WEEKDAYS, [("A", 1005), ("B", 1015), ("C", 1025)]),
    "n5": ("bus", WEEKDAYS, [("A", 1100), ("C", 1120)]),
    "j1": ("through", WEEKDAYS, [("A", 800), ("M", 810), ("Z", 830)]),
}
SCOPES = {
    "bus": ({"bus"}, {"bus"}),
    "through": ({"west", "east"}, {"through"}),
}
PARTS = [
    ("t1", 0, 2, "n1", 0, 2, "same"),
    ("t1", 0, 2, "n1f", 0, 2, "same"),
    ("t2", 0, 2, "n2", 0, 2, "same"),
    ("t3", 0, 2, None, None, None, "only_old"),
    ("t4", 0, 2, "n4", 0, 2, "changed"),
    ("t5", 0, 2, "n5", 0, 1, "changed"),
    ("w1", 0, 1, "j1", 0, 1, "same"),
    ("e1", 0, 1, "j1", 1, 2, "same"),
]
RULE = {
    "moved_over_m": 50,
    "shift_limit_s": 3_600,
    "skipped_call_s": 300,
    "split_end_s": 60,
    "max_date_offset_weeks": 1,
    "min_line_overlap": 0.5,
    "min_line_margin": 0.1,
    "candidate_line_overlap": 0.2,
    "basis": "invented for the test",
}


def day_type(date):
    if date in HOLIDAYS:
        return "excluded"
    return {6: "saturday", 7: "sunday"}.get(date.isoweekday(), "weekday")


def seconds(clock):
    return clock // 100 * 3_600 + clock % 100 * 60


def timetable(con, feed_id, trips, suffix):
    for line in sorted({line for line, _, _ in trips.values()}):
        insert(con, "line", {"feed_id": feed_id, "line_uid": line, "operator_id": "o1", "public_name": line, "mode": "bus", **LINEAGE})
        insert(con, "line_route_key", {"feed_id": feed_id, "line_uid": line, "route_key": f"92-{line}", **LINEAGE})
    for name, metres in STATIONS.items():
        place = {"feed_id": feed_id, "name": name, "country": "CH", "e_lv95": 2_700_000.0 + metres, "n_lv95": 1_270_000.0, **LINEAGE}
        insert(con, "stop", {**place, "stop_uid": name + suffix, "level": "station", "stop_number": 8_500_000 + metres})
        insert(con, "stop", {**place, "stop_uid": f"{name}{suffix}:1", "level": "platform", "parent_uid": name + suffix})
    dates = OLD_DATES if feed_id == "old" else NEW_DATES
    for uid, (line, days, calls) in trips.items():
        insert(con, "pattern", {
            "feed_id": feed_id, "pattern_uid": uid, "line_uid": line, "direction": "0",
            "stop_sequence": [stop + suffix for stop, _ in calls], "pipeline_version": "test",
        })
        insert(con, "trip", {"feed_id": feed_id, "trip_uid": uid, "pattern_uid": uid, "service_uid": uid, **LINEAGE})
        for date in dates:
            if date.isoweekday() in days and date not in HOLIDAYS:
                insert(con, "service_day", {"feed_id": feed_id, "service_uid": uid, "date": date, **LINEAGE})
        for seq, (stop, clock) in enumerate(calls):
            insert(con, "call", {
                "feed_id": feed_id, "trip_uid": uid, "seq": seq, "stop_uid": stop + suffix,
                "arr_s": seconds(clock), "dep_s": seconds(clock), "can_board": True, "can_alight": True,
                "on_request": "unknown", **LINEAGE,
            })


def running(trips, lines, date):
    return tuple(uid for uid, (line, days, _) in trips.items() if line in lines and date.isoweekday() in days)


def pair_dates():
    free = [date for date in NEW_DATES if date not in HOLIDAYS]
    for old in OLD_DATES:
        same = [new for new in free if old not in HOLIDAYS and new.isoweekday() == old.isoweekday()]
        if same:
            free.remove(same[0])
        yield old, same[0] if same else None
    for new in free + sorted(HOLIDAYS & set(NEW_DATES)):
        yield None, new


def identity(con, comparison_id):
    evidence = {"evidence_id": "ev1"}
    insert(con, "matching_rule", {"comparison_id": comparison_id, **RULE})
    for name in STATIONS:
        insert(con, "stop_match", {
            "comparison_id": comparison_id, "old_uid": name, "new_uid": name + "2", "relation": "same",
            "method": "stop_number", "confidence": 1.0, **evidence,
        })
    for old, new, relation, overlap, trips in (
        ("bus", "bus", "same", 2 / 3, 3), ("west", "through", "merged", 1 / 2, 0), ("east", "through", "merged", 1 / 2, 0),
    ):
        pair = {"comparison_id": comparison_id, "old_uid": old, "new_uid": new}
        insert(con, "line_candidate", {
            **pair, "segment_overlap": overlap, "shared_trips": trips, "same_route_key": old == new, "same_operator": True,
        })
        insert(con, "line_match", {**pair, "relation": relation, "method": "overlap", "certain": True, "confidence": 1.0, **evidence})
    for scope, (old_lines, new_lines) in SCOPES.items():
        insert(con, "match_scope", {"comparison_id": comparison_id, "scope_id": scope, "calendar_id": "TG"})
        for side, lines in (("old", old_lines), ("new", new_lines)):
            for line in sorted(lines):
                insert(con, "scope_line", {"comparison_id": comparison_id, "side": side, "line_uid": line, "scope_id": scope})
        groups = {}
        for old, new in pair_dates():
            row = {"comparison_id": comparison_id, "scope_id": scope, "old_date": old, "new_date": new}
            if old is None or new is None:
                excluded = (old or new) in HOLIDAYS
                insert(con, "date_pair", {**row, "unpaired_reason": "day_type_excluded" if excluded else "no_counterpart_date"})
                continue
            service = (day_type(old), running(OLD_TRIPS, old_lines, old), running(NEW_TRIPS, new_lines, new))
            if service not in groups:
                groups[service] = f"{scope}{len(groups)}"
                insert(con, "day_group", {
                    "comparison_id": comparison_id, "scope_id": scope, "day_group_id": groups[service], "day_type": service[0],
                })
            insert(con, "date_pair", {**row, "day_group_id": groups[service]})
        for (_, old_active, new_active), group in groups.items():
            for old, old_from, old_to, new, new_from, new_to, relation in PARTS:
                if old not in old_active or (new is not None and new not in new_active):
                    continue
                match_id = f"{group}/{old}/{old_from}"
                insert(con, "trip_match", {
                    "comparison_id": comparison_id, "match_id": match_id, "day_group_id": group,
                    "old_uid": old, "old_from_seq": old_from, "old_to_seq": old_to,
                    "new_uid": new, "new_from_seq": new_from, "new_to_seq": new_to, "relation": relation,
                    "method": "unmatched" if new is None else "assignment", "counterpart_certain": True, "confidence": 1.0, **evidence,
                })
                if old == "t5":
                    insert(con, "skipped_call", {"comparison_id": comparison_id, "match_id": match_id, "side": "old", "seq": 1})


def build_world(con):
    for name in ORDER:
        con.execute((CONTRACTS / f"{name}.sql").read_text(encoding="utf-8"))
    for file_hash in (FILE_HASH, NEW_HASH, DRAFT_HASH):
        insert(con, "raw_file", {"file_hash": file_hash, "size_bytes": 10, "media_type": "application/zip"})
    feeds = (
        ("old", 2027, "final", dt.date(2026, 12, 10), OLD_DATES, FILE_HASH, "final_at_change"),
        ("new", 2028, "final", dt.date(2027, 9, 9), NEW_DATES, NEW_HASH, "final_at_publication"),
        ("draft", 2028, "draft", dt.date(2027, 5, 22), NEW_DATES, DRAFT_HASH, "draft"),
    )
    for feed_id, year, kind, published, dates, file_hash, role in feeds:
        insert(con, "feed", {
            **feed(feed_id, year, kind), "published_on": published, "valid_from": dates[0], "valid_to": dates[-1],
            "source_file_hash": file_hash,
        })
        insert(con, "timetable_snapshot", {
            "timetable_year": year, "format": "gtfs", "role": role, "feed_id": feed_id,
            "definitive_on": dt.date(year - 1, 9, 9), "starts_on": dates[0],
        })
        insert(con, "operator", {"feed_id": feed_id, "operator_id": "o1", "name": "Test", **LINEAGE})
        for date in dates:
            insert(con, "day_type_member", {
                "feed_id": feed_id, "calendar_id": "TG", "date": date, "day_type": day_type(date),
                "exclusion": "public_holiday" if date in HOLIDAYS else None, "shown_as_example": False,
                "method": "test", "pipeline_version": "test",
            })
    insert(con, "calendar_canton", {"calendar_id": "TG", "canton": "TG"})
    for date in sorted(HOLIDAYS):
        insert(con, "public_holiday", {"canton": "TG", "date": date, "name": "Weihnachten", **LINEAGE})
    timetable(con, "old", OLD_TRIPS, "")
    timetable(con, "new", NEW_TRIPS, "2")
    for side, file_hash in (("old", FILE_HASH), ("new", NEW_HASH)):
        insert(con, "evidence", {"evidence_id": "ev1", "side": side, "source_file_hash": file_hash, "source_row_ref": "stop_times.txt:2"})
    insert(con, "comparison", {
        "comparison_id": "year", "old_feed_id": "old", "new_feed_id": "new", "purpose": "annual_change", "pipeline_version": "test",
    })
    identity(con, "year")


@pytest.fixture(scope="session")
def strict_world():
    connection = duckdb.connect(config=ONE_THREAD)
    connection.begin()
    build_world(connection)
    connection.commit()
    yield connection
    connection.close()


def without_constraints(strict, path):
    strict.execute(f"ATTACH '{path}' AS copy")
    for (table,) in strict.execute("SELECT table_name FROM duckdb_tables() WHERE database_name = 'memory' ORDER BY 1").fetchall():
        strict.execute(f"CREATE TABLE copy.{table} AS FROM {table}")
    views = strict.execute("SELECT sql FROM duckdb_views() WHERE NOT internal AND database_name = 'memory' ORDER BY view_oid").fetchall()
    strict.execute("DETACH copy")
    loose = duckdb.connect(path, config=ONE_THREAD)
    for (view,) in views:
        loose.execute(view)
    return loose


@pytest.fixture(scope="session")
def loose_world(strict_world, tmp_path_factory):
    connection = without_constraints(strict_world, tmp_path_factory.mktemp("world") / "world.duckdb")
    yield connection
    connection.close()


def undone(connection):
    connection.begin()
    yield connection
    connection.rollback()


@pytest.fixture
def world(strict_world):
    yield from undone(strict_world)


@pytest.fixture
def loose(loose_world):
    yield from undone(loose_world)


def refused(connection, table, row):
    with pytest.raises(duckdb.ConstraintException):
        insert(connection, table, row)
    connection.rollback()
    connection.begin()


def broken(con, name):
    return con.execute((CHECKS / f"{name}.sql").read_text(encoding="utf-8")).fetchall()


def problems(con, name):
    return {value for row in broken(con, name) for value in row if isinstance(value, str)}


MATCH = {"comparison_id": "c1", "old_uid": "A", "new_uid": "A", "relation": "same", "confidence": 1.0, "evidence_id": "ev1"}
STOP_MATCH = {**MATCH, "method": "sloid"}
LINE_MATCH = {**MATCH, "method": "overlap", "certain": True}
CANDIDATE = {"comparison_id": "c1", "old_uid": "A", "new_uid": "A", "segment_overlap": 0.9, "shared_trips": 5, "same_operator": True}
CLOSED_STOP = {**STOP_MATCH, "new_uid": None, "relation": "only_old", "method": "unmatched"}
OPENED_STOP = {**STOP_MATCH, "old_uid": None, "relation": "only_new", "method": "unmatched"}
ENDED_LINE = {**LINE_MATCH, "new_uid": None, "relation": "only_old", "method": "unmatched"}
NEW_LINE = {**ENDED_LINE, "old_uid": None, "new_uid": "A", "relation": "only_new"}
DAY = {
    "feed_id": "old",
    "calendar_id": "TG",
    "date": dt.date(2027, 3, 9),
    "day_type": "weekday",
    "shown_as_example": True,
    "method": "test",
    "pipeline_version": "test",
}
COMPARISON = {
    "comparison_id": "c2",
    "old_feed_id": "new",
    "new_feed_id": "old",
    "purpose": "backtest",
    "pipeline_version": "test",
}
SNAPSHOT = {
    "timetable_year": 2027, "format": "gtfs", "role": "final_at_change", "feed_id": "old",
    "definitive_on": dt.date(2026, 9, 9), "starts_on": dt.date(2026, 12, 13),
}


@pytest.fixture
def con(con):
    insert(con, "line_candidate", CANDIDATE)
    return con


REJECTED = {
    "feed compared with itself": ("comparison", COMPARISON, {"new_feed_id": "new"}),
    "final timetable that is definitive after it starts": ("timetable_snapshot", SNAPSHOT, {"definitive_on": dt.date(2026, 12, 13)}),
    "run without a chosen shift limit": ("matching_rule", {"comparison_id": "c1", **RULE}, {"shift_limit_s": None}),
    "candidate line that needs more overlap than a match": ("matching_rule", {"comparison_id": "c1", **RULE}, {"candidate_line_overlap": 0.6}),
    "closed stop that still has a successor": ("stop_match", CLOSED_STOP, {"new_uid": "A"}),
    "opened stop that existed before": ("stop_match", OPENED_STOP, {"old_uid": "A"}),
    "unmatched method on a matched stop": ("stop_match", STOP_MATCH, {"method": "unmatched"}),
    "stop matched by its raw file identifier": ("stop_match", STOP_MATCH, {"method": "stop_id"}),
    "line matched by its public number": ("line_match", LINE_MATCH, {"method": "public_name"}),
    "line matched by its route key alone": ("line_match", LINE_MATCH, {"method": "route_key"}),
    "line match without a measured candidate": ("line_match", LINE_MATCH, {"old_uid": "B"}),
    "candidate line without a measured overlap": ("line_candidate", {**CANDIDATE, "old_uid": "B"}, {"segment_overlap": None}),
    "candidate line that hides a change of operator": ("line_candidate", {**CANDIDATE, "old_uid": "B"}, {"same_operator": None}),
    "line that ends and has a successor": ("line_match", ENDED_LINE, {"new_uid": "A"}),
    "new line that existed before": ("line_match", NEW_LINE, {"old_uid": "A"}),
    "ended line found by overlap": ("line_match", ENDED_LINE, {"method": "overlap"}),
    "excluded day without a reason": ("day_type_member", DAY, {"day_type": "excluded", "shown_as_example": False}),
    "excluded day shown as an example": (
        "day_type_member", {**DAY, "day_type": "excluded", "exclusion": "public_holiday", "shown_as_example": False}, {"shown_as_example": True},
    ),
    "Tuesday counted as a Saturday": ("day_type_member", DAY, {"day_type": "saturday"}),
    "Tuesday counted as a Sunday": ("day_type_member", DAY, {"day_type": "sunday"}),
    "Saturday counted as a weekday": ("day_type_member", DAY, {"date": dt.date(2027, 3, 13)}),
    "stop that follows itself": (
        "stop_successor",
        {"from_number": 1, "to_number": 2, "source_file_hash": FILE_HASH, "source_row_ref": "1", "pipeline_version": "test"},
        {"to_number": 1},
    ),
}


@pytest.mark.parametrize("case", REJECTED)
def test_rejects_the_false_row(rejects, case):
    rejects(*REJECTED[case])


def accepts(con, table, column, value):
    rules = con.execute(
        "SELECT expression FROM duckdb_constraints() WHERE constraint_type = 'CHECK' AND table_name = ? AND list_distinct(constraint_column_names) = [?]",
        [table, column],
    ).fetchall()
    return all(con.execute(f"SELECT {rule} FROM (SELECT ? AS {column})", [value]).fetchone()[0] for (rule,) in rules)


VALUES = {
    ("comparison", "purpose"): ("backtest", ["other"]),
    ("timetable_snapshot", "format"): ("hrdf", ["other"]),
    ("timetable_snapshot", "role"): ("draft", ["final"]),
    ("matching_rule", "moved_over_m"): (1, [0]),
    ("matching_rule", "shift_limit_s"): (1, [0]),
    ("matching_rule", "skipped_call_s"): (1, [0]),
    ("matching_rule", "split_end_s"): (1, [0]),
    ("matching_rule", "max_date_offset_weeks"): (0, [-1]),
    ("matching_rule", "min_line_overlap"): (0.5, [0.0, 0.51]),
    ("matching_rule", "min_line_margin"): (1.0, [0.0, 1.1]),
    ("matching_rule", "candidate_line_overlap"): (0.1, [0.0]),
    ("day_type_member", "day_type"): ("sunday", ["holiday"]),
    ("day_type_member", "exclusion"): ("public_holiday", ["other"]),
    ("day_group", "day_type"): ("sunday", ["excluded"]),
    ("evidence", "side"): ("reference", ["other"]),
    ("stop_match", "relation"): ("split", ["closed"]),
    ("stop_match", "confidence"): (1.0, [-0.1, 1.1]),
    ("line_match", "relation"): ("split", ["other"]),
    ("line_route_key", "route_key"): ("96-188-5", ["96-188-5-j27-1"]),
    ("line_candidate", "segment_overlap"): (0.0, [-0.1, 1.1]),
    ("line_candidate", "shared_trips"): (0, [-1]),
    ("line_match", "confidence"): (1.0, [-0.1, 1.1]),
    ("scope_line", "side"): ("old", ["reference"]),
    ("date_pair", "unpaired_reason"): ("no_counterpart_date", ["other"]),
    ("trip_match", "relation"): ("same", ["other"]),
    ("trip_match", "method"): ("interval", ["guess"]),
    ("trip_match", "confidence"): (1.0, [-0.1, 1.1]),
    ("skipped_call", "side"): ("old", ["reference"]),
}


@pytest.mark.parametrize("field", VALUES, ids=".".join)
def test_a_column_takes_only_its_own_values(strict_world, field):
    good, bad = VALUES[field]
    assert accepts(strict_world, *field, good)
    assert not any(accepts(strict_world, *field, value) for value in bad)


PAIR = {"comparison_id": "year", "scope_id": "extra", "old_date": OLD_DATES[1], "new_date": NEW_DATES[1], "day_group_id": "x"}
FREE = {"comparison_id": "year", "scope_id": "extra", "old_date": OLD_DATES[1], "unpaired_reason": "no_counterpart_date"}
PART = {
    "comparison_id": "year", "match_id": "x1", "day_group_id": "x", "old_uid": "t1", "old_from_seq": 0, "old_to_seq": 2,
    "new_uid": "n1", "new_from_seq": 0, "new_to_seq": 2, "relation": "same", "method": "assignment",
    "counterpart_certain": True, "confidence": 1.0, "evidence_id": "ev1",
}
LOST_PART = {**PART, "new_uid": None, "new_from_seq": None, "new_to_seq": None, "relation": "only_old", "method": "unmatched"}
FOUND_PART = {**PART, "old_uid": None, "old_from_seq": None, "old_to_seq": None, "relation": "only_new", "method": "unmatched"}

REJECTED_IN_A_SCOPE = {
    "Monday paired with a Tuesday": ("date_pair", PAIR, {"new_date": NEW_DATES[2]}),
    "paired dates without a group": ("date_pair", PAIR, {"day_group_id": None}),
    "single date in a group": ("date_pair", FREE, {"day_group_id": "x", "unpaired_reason": None}),
    "single date without a reason": ("date_pair", FREE, {"unpaired_reason": None}),
    "paired dates with a reason against it": ("date_pair", PAIR, {"unpaired_reason": "no_counterpart_date"}),
    "pair without any date": ("date_pair", FREE, {"old_date": None}),
    "dates in a group of another scope": ("date_pair", PAIR, {"day_group_id": "bus0"}),
    "removed trip that has a counterpart": ("trip_match", LOST_PART, {"new_uid": "n1", "new_from_seq": 0, "new_to_seq": 2}),
    "added trip that existed before": ("trip_match", FOUND_PART, {"old_uid": "t1", "old_from_seq": 0, "old_to_seq": 2}),
    "old trip without its first call": ("trip_match", PART, {"old_from_seq": None}),
    "old trip without its last call": ("trip_match", PART, {"old_to_seq": None}),
    "new trip without its first call": ("trip_match", PART, {"new_from_seq": None}),
    "new trip without its last call": ("trip_match", PART, {"new_to_seq": None}),
    "old part that ends where it starts": ("trip_match", PART, {"old_to_seq": 0}),
    "new part that ends where it starts": ("trip_match", PART, {"new_to_seq": 0}),
    "removed trip found by assignment": ("trip_match", LOST_PART, {"method": "assignment"}),
    "matched trip called unmatched": ("trip_match", PART, {"method": "unmatched"}),
    "replaced trip called the same": ("trip_match", {**PART, "relation": "changed", "method": "replaced"}, {"relation": "same"}),
}


def open_scope(con):
    insert(con, "match_scope", {"comparison_id": "year", "scope_id": "extra", "calendar_id": "TG"})
    insert(con, "day_group", {"comparison_id": "year", "scope_id": "extra", "day_group_id": "x", "day_type": "weekday"})


@pytest.mark.parametrize("case", REJECTED_IN_A_SCOPE)
def test_rejects_the_false_row_in_a_scope(world, case):
    table, row, change = REJECTED_IN_A_SCOPE[case]
    open_scope(world)
    refused(world, table, {**row, **change})
    open_scope(world)
    insert(world, table, row)


ORPHANS = {
    "comparison without its old file": ("comparison", {**COMPARISON, "old_feed_id": "nowhere"}),
    "comparison without its new file": ("comparison", {**COMPARISON, "new_feed_id": "nowhere"}),
    "route key of a line that does not exist": (
        "line_route_key", {"feed_id": "old", "line_uid": "nowhere", "route_key": "92-9", **LINEAGE},
    ),
    "candidate without a comparison": ("line_candidate", {**CANDIDATE, "comparison_id": "nowhere"}),
    "scope without a comparison": ("match_scope", {"comparison_id": "nowhere", "scope_id": "x", "calendar_id": "TG"}),
    "line in a scope that does not exist": ("scope_line", {"comparison_id": "year", "side": "old", "line_uid": "tram", "scope_id": "nowhere"}),
    "group in a scope that does not exist": (
        "day_group", {"comparison_id": "year", "scope_id": "nowhere", "day_group_id": "y", "day_type": "weekday"},
    ),
    "date in a scope that does not exist": ("date_pair", {**FREE, "scope_id": "nowhere"}),
    "trip in a group that does not exist": ("trip_match", {**PART, "day_group_id": "nowhere"}),
    "skipped call of a match that does not exist": (
        "skipped_call", {"comparison_id": "year", "match_id": "nowhere", "side": "old", "seq": 1},
    ),
}


@pytest.mark.parametrize("case", ORPHANS)
def test_rejects_a_row_without_its_parent(world, case):
    open_scope(world)
    refused(world, *ORPHANS[case])


@pytest.mark.parametrize(
    ("table", "first", "second"),
    [
        ("date_pair", PAIR, {"new_date": NEW_DATES[8]}),
        ("date_pair", PAIR, {"old_date": OLD_DATES[8]}),
        ("trip_match", PART, {"match_id": "x2", "new_uid": "n4"}),
        ("trip_match", PART, {"match_id": "x2", "old_uid": "t4"}),
        ("trip_match", LOST_PART, {"match_id": "x2"}),
        ("trip_match", FOUND_PART, {"match_id": "x2"}),
        ("scope_line", {"comparison_id": "year", "side": "old", "line_uid": "tram", "scope_id": "bus"}, {"scope_id": "extra"}),
        ("stop_match", {**STOP_MATCH, "comparison_id": "year"}, {"method": "stop_number"}),
        ("line_match", {**LINE_MATCH, "comparison_id": "year"}, {"method": "manual"}),
        ("line_route_key", {"feed_id": "draft", "line_uid": "A", "route_key": "92-9", **LINEAGE}, {"line_uid": "B"}),
        ("comparison", {**COMPARISON, "old_feed_id": "old", "new_feed_id": "draft"}, {"comparison_id": "c3"}),
    ],
    ids=["old date", "new date", "old trip", "new trip", "removed trip", "added trip", "line", "stop match", "line match", "route key", "comparison"],
)
def test_nothing_is_used_twice(world, table, first, second):
    open_scope(world)
    insert(world, "line_candidate", {**CANDIDATE, "comparison_id": "year"})
    for line in ("A", "B"):
        insert(world, "line", {"feed_id": "draft", "line_uid": line, "operator_id": "o1", "public_name": "9", "mode": "bus", **LINEAGE})
    insert(world, table, first)
    refused(world, table, {**first, **second})


L3_CHECKS = sorted(path.stem for path in CHECKS.glob("l3_*.sql"))


@pytest.mark.parametrize("name", L3_CHECKS)
def test_a_correct_comparison_breaks_no_rule(world, name):
    assert broken(world, name) == []


def test_the_correct_comparison_holds_the_hard_cases(world):
    split = world.execute("SELECT DISTINCT new_uid FROM trip_match WHERE old_uid = 't1' ORDER BY 1").fetchall()
    joined = world.execute("SELECT DISTINCT old_uid, relation FROM trip_match WHERE new_uid = 'j1' ORDER BY 1").fetchall()
    unpaired = world.execute("SELECT count(*) FROM date_pair WHERE unpaired_reason = 'no_counterpart_date'").fetchone()
    assert split == [("n1",), ("n1f",)]
    assert joined == [("e1", "same"), ("w1", "same")]
    assert unpaired == (4,)


APART = (
    "INSERT INTO stop_match VALUES ('year', NULL, 'A2', 'only_new', 'unmatched', 1, 'ev1'); "
    "UPDATE stop_match SET new_uid = NULL, relation = 'only_old', method = 'unmatched' WHERE old_uid = 'A'; "
)
BUS_GROUP = "(SELECT day_group_id FROM trip_match WHERE old_uid = 't2' LIMIT 1)"
BROKEN = {
    "departure that nobody lists": (
        "l3_departures_accounted", "DELETE FROM trip_match WHERE old_uid = 't1' AND new_uid = 'n1f'", "departure_not_listed",
    ),
    "second line of a joined line forgotten": (
        "l3_departures_accounted", "DELETE FROM trip_match WHERE old_uid = 'e1'", "e1",
    ),
    "departure counted in two parts": (
        "l3_departures_accounted",
        "INSERT INTO trip_match SELECT * REPLACE (match_id || 'b' AS match_id, 1 AS old_from_seq) FROM trip_match WHERE old_uid = 't3'",
        "departure_counted_twice",
    ),
    "trip matched on days without it": (
        "l3_departures_accounted",
        "INSERT INTO trip_match SELECT * REPLACE (match_id || 'b' AS match_id, 'saturday' AS day_group_id) FROM trip_match WHERE old_uid = 't3' LIMIT 1",
        "trip_does_not_run_then",
    ),
    "group that hides a day with another service": (
        "l3_day_group_service",
        f"UPDATE date_pair SET day_group_id = {BUS_GROUP} WHERE scope_id = 'bus' AND old_date = DATE '2026-12-14'",
        "bus",
    ),
    "date that nobody lists": ("l3_dates_accounted", "DELETE FROM date_pair WHERE old_date = DATE '2026-12-14'", "not_listed"),
    "service on a date outside the feed": (
        "l3_dates_accounted", "UPDATE service_day SET date = DATE '2027-01-05' WHERE service_uid = 't2' AND date = DATE '2026-12-16'", "not_listed",
    ),
    "date without a day type": ("l3_dates_accounted", "DELETE FROM day_type_member WHERE date = DATE '2026-12-14'", "day_type_unknown"),
    "holiday compared as a normal day": (
        "l3_dates_accounted",
        "UPDATE day_type_member SET day_type = 'excluded', exclusion = 'public_holiday' WHERE date = DATE '2026-12-14'",
        "day_type_contradicts_pair",
    ),
    "normal day left out as a holiday": (
        "l3_dates_accounted",
        "UPDATE date_pair SET unpaired_reason = 'day_type_excluded' WHERE unpaired_reason = 'no_counterpart_date'",
        "day_type_contradicts_pair",
    ),
    "listed date that no feed has": (
        "l3_dates_accounted",
        "INSERT INTO date_pair VALUES ('year', 'bus', DATE '2027-06-01', NULL, NULL, 'no_counterpart_date')",
        "date_of_no_feed",
    ),
    "dates paired across the season": (
        "l3_dates_accounted", "UPDATE matching_rule SET max_date_offset_weeks = 0; "
        "UPDATE date_pair SET new_date = DATE '2028-01-03' WHERE old_date = DATE '2026-12-14'", "dates_too_far_apart",
    ),
    "comparison without its rules": ("l3_dates_accounted", "DELETE FROM matching_rule", "dates_too_far_apart"),
    "two free dates that fit each other": (
        "l3_dates_accounted",
        "INSERT INTO date_pair SELECT comparison_id, scope_id, NULL, new_date, NULL, 'no_counterpart_date' FROM date_pair WHERE old_date = DATE '2026-12-14'; "
        "UPDATE date_pair SET new_date = NULL, day_group_id = NULL, unpaired_reason = 'no_counterpart_date' WHERE old_date = DATE '2026-12-14'",
        "counterpart_was_left_over",
    ),
    "calls facing each other at different stations": (
        "l3_alignment", "UPDATE call SET stop_uid = 'Z2' WHERE feed_id = 'new' AND trip_uid = 'n1' AND seq = 1", "facing_calls_at_different_stations",
    ),
    "skipped call that is not listed": ("l3_alignment", "DELETE FROM skipped_call", "facing_calls_at_different_stations"),
    "shifted trip called the same": (
        "l3_alignment", "UPDATE trip_match SET relation = 'same' WHERE old_uid = 't4'", "relation_contradicts_calls",
    ),
    "unchanged trip called changed": (
        "l3_alignment", "UPDATE trip_match SET relation = 'changed' WHERE old_uid = 't1'", "relation_contradicts_calls",
    ),
    "skipped call outside the matched part": (
        "l3_alignment", "INSERT INTO skipped_call SELECT comparison_id, match_id, 'old', 7 FROM trip_match WHERE old_uid = 't1'", "skipped_call_outside_its_part",
    ),
    "part that ends at a call that does not exist": (
        "l3_alignment", "UPDATE trip_match SET old_to_seq = 9 WHERE old_uid = 't1'", "part_does_not_start_and_end_at_a_kept_call",
    ),
    "served station that nobody lists": ("l3_stops_accounted", "DELETE FROM stop_match WHERE old_uid = 'M'", "not_listed"),
    "platform listed as a stop": (
        "l3_stops_accounted",
        "INSERT INTO stop_match VALUES ('year', 'A:1', NULL, 'only_old', 'unmatched', 1, 'ev1')",
        "not_a_station",
    ),
    "station both matched and closed": (
        "l3_stops_accounted", "INSERT INTO stop_match VALUES ('year', 'A', NULL, 'only_old', 'unmatched', 1, 'ev1')", "matched_and_unmatched",
    ),
    "split into one stop": (
        "l3_stops_accounted", "UPDATE stop_match SET relation = 'split' WHERE old_uid = 'A'", "relation_contradicts_count",
    ),
    "merger of one stop": (
        "l3_stops_accounted", "UPDATE stop_match SET relation = 'merged' WHERE old_uid = 'A'", "relation_contradicts_count",
    ),
    "one old stop that is the same as two new ones": (
        "l3_stops_accounted", "INSERT INTO stop_match VALUES ('year', 'A', 'B2', 'same', 'manual', 1, 'ev1')", "relation_contradicts_count",
    ),
    "new name called the same": (
        "l3_stops_accounted", "UPDATE stop SET name = 'Other' WHERE stop_uid = 'A2'", "relation_contradicts_register",
    ),
    "unchanged name called renamed": (
        "l3_stops_accounted", "UPDATE stop_match SET relation = 'renamed' WHERE old_uid = 'A'", "relation_contradicts_register",
    ),
    "moved stop called the same": (
        "l3_stops_accounted", "UPDATE stop SET n_lv95 = n_lv95 + 51 WHERE stop_uid = 'A2'", "relation_contradicts_register",
    ),
    "stop number that differs": (
        "l3_stops_accounted", "UPDATE stop SET stop_number = 1 WHERE stop_uid = 'A2'", "relation_contradicts_register",
    ),
    "match by a SLOID that is not there": (
        "l3_stops_accounted", "UPDATE stop_match SET method = 'sloid' WHERE old_uid = 'A'", "relation_contradicts_register",
    ),
    "successor that the register does not know": (
        "l3_stops_accounted", "UPDATE stop_match SET method = 'atlas_successor' WHERE old_uid = 'A'", "relation_contradicts_register",
    ),
    "line that nobody lists": ("l3_lines_accounted", "DELETE FROM line_match WHERE old_uid = 'bus'", "not_listed"),
    "line without a scope": ("l3_lines_accounted", "DELETE FROM scope_line WHERE side = 'old' AND line_uid = 'bus'", "in_no_scope"),
    "line both matched and ended": (
        "l3_lines_accounted",
        "INSERT INTO line_match VALUES ('year', 'bus', NULL, 'only_old', 'unmatched', false, 0, 'ev1')",
        "matched_and_unmatched",
    ),
    "candidate lines compared apart": (
        "l3_lines_accounted", "UPDATE scope_line SET scope_id = 'bus' WHERE line_uid = 'west'", "candidates_in_two_scopes",
    ),
    "through service compared apart": (
        "l3_lines_accounted",
        "INSERT INTO trip_link SELECT 'old', 'w1', 't1', 'M', 'w1', 'through', source_file_hash, 'x', 'test' FROM feed WHERE feed_id = 'old'",
        "linked_lines_in_two_scopes",
    ),
    "likely line that nobody measured": ("l3_line_candidates", "DELETE FROM line_candidate WHERE old_uid = 'west'", "candidate_not_listed"),
    "line whose key lives on elsewhere left out": (
        "l3_line_candidates",
        "UPDATE line_route_key SET route_key = '92-east' WHERE feed_id = 'new' AND line_uid = 'bus'",
        "candidate_not_listed",
    ),
    "overlap that the timetable does not show": (
        "l3_line_candidates", "UPDATE line_candidate SET segment_overlap = 1 WHERE old_uid = 'bus'", "measurement_differs",
    ),
    "shared trips that the timetable does not show": (
        "l3_line_candidates", "UPDATE line_candidate SET shared_trips = 9 WHERE old_uid = 'bus'", "measurement_differs",
    ),
    "equal route keys that differ": (
        "l3_line_candidates", "UPDATE line_candidate SET same_route_key = true WHERE old_uid = 'west'", "measurement_differs",
    ),
    "unknown route key called different": (
        "l3_line_candidates", "DELETE FROM line_route_key WHERE feed_id = 'old' AND line_uid = 'west'", "measurement_differs",
    ),
    "change of operator that is not shown": (
        "l3_line_candidates", "UPDATE operator SET operator_id = 'o2' WHERE feed_id = 'new'; UPDATE line SET operator_id = 'o2' WHERE feed_id = 'new'",
        "measurement_differs",
    ),
    "certain line with too little overlap": (
        "l3_line_certain", "UPDATE line_candidate SET segment_overlap = 0.4 WHERE old_uid = 'bus'", "too_little_overlap",
    ),
    "certain line with a close second": (
        "l3_line_certain", "INSERT INTO line_candidate VALUES ('year', 'bus', 'other', 0.6, 9, false, true)", "close_second_line",
    ),
    "second old line close to the same new one": (
        "l3_line_certain", "INSERT INTO line_candidate VALUES ('year', 'other', 'bus', 0.6, 9, false, true)", "close_second_line",
    ),
    "close second that has more of the trips": (
        "l3_line_certain",
        "UPDATE line_match SET method = 'route_key_and_trips' WHERE old_uid = 'bus'; "
        "INSERT INTO line_candidate VALUES ('year', 'bus', 'other', 0.6, 9, false, true)",
        "close_second_line",
    ),
    "close second settled without a route key": (
        "l3_line_certain",
        "UPDATE line_match SET method = 'route_key_and_trips' WHERE old_uid = 'bus'; UPDATE line_candidate SET same_route_key = NULL",
        "close_second_line",
    ),
    "route key that points to another line": (
        "l3_line_certain",
        "UPDATE line_candidate SET same_route_key = false; INSERT INTO line_candidate VALUES ('year', 'bus', 'other', 0.1, 0, true, true)",
        "route_key_points_to_another_line",
    ),
    "ended line with a likely successor": (
        "l3_line_certain",
        "UPDATE line_match SET new_uid = NULL, relation = 'only_old', method = 'unmatched' WHERE old_uid = 'bus'; "
        "UPDATE line_candidate SET same_route_key = NULL",
        "ended_or_new_with_a_likely_counterpart",
    ),
    "ended line whose route key lives on": (
        "l3_line_certain",
        "UPDATE line_match SET new_uid = NULL, relation = 'only_old', method = 'unmatched' WHERE old_uid = 'bus'; "
        "UPDATE line_candidate SET segment_overlap = 0 WHERE old_uid = 'bus'",
        "ended_or_new_with_a_likely_counterpart",
    ),
    "merger of one line": (
        "l3_line_certain", "UPDATE line_match SET relation = 'merged' WHERE old_uid = 'bus'", "relation_contradicts_count",
    ),
    "split into one line": (
        "l3_line_certain", "UPDATE line_match SET relation = 'split' WHERE old_uid = 'bus'", "relation_contradicts_count",
    ),
    "two old lines that are the same new one": (
        "l3_line_certain", "UPDATE line_match SET relation = 'same', method = 'manual' WHERE new_uid = 'through'", "relation_contradicts_count",
    ),
    "lost trip that runs on a line nobody compared": (
        "l3_same_trip_elsewhere",
        "INSERT INTO trip SELECT * REPLACE ('new' AS feed_id, 'n3' AS trip_uid) FROM trip WHERE trip_uid = 't3'; "
        "INSERT INTO call SELECT * REPLACE ('new' AS feed_id, 'n3' AS trip_uid, stop_uid || '2' AS stop_uid) FROM call WHERE trip_uid = 't3'; "
        "INSERT INTO trip_match SELECT * REPLACE ('found' AS match_id, NULL AS old_uid, NULL AS old_from_seq, NULL AS old_to_seq, 'n3' AS new_uid, "
        "0 AS new_from_seq, 2 AS new_to_seq, 'only_new' AS relation, "
        "(SELECT min(day_group_id) FROM day_group WHERE scope_id = 'through' AND day_type = 'weekday') AS day_group_id) "
        "FROM trip_match WHERE old_uid = 't3' LIMIT 1",
        "n3",
    ),
    "closed and opened stop with one number": ("l3_unmatched_stop_pair", APART, "same_stop_number"),
    "closed and opened stop with one SLOID": (
        "l3_unmatched_stop_pair",
        APART + "UPDATE stop SET stop_number = 1 WHERE stop_uid = 'A2'; UPDATE stop SET station_sloid = 'ch:1:sloid:7' WHERE stop_uid IN ('A', 'A2')",
        "same_sloid",
    ),
    "closed and opened stop with one name in one place": (
        "l3_unmatched_stop_pair", APART + "UPDATE stop SET stop_number = 1 WHERE stop_uid = 'A2'", "same_name_nearby",
    ),
    "closed stop whose successor is listed": (
        "l3_unmatched_stop_pair",
        APART + "UPDATE stop SET stop_number = 1, name = 'Other' WHERE stop_uid = 'A2'; "
        "INSERT INTO stop_successor VALUES (8500000, 1, 'x', 'x', 'test')",
        "listed_successor",
    ),
    "lost and found trip on the same way": (
        "l3_unmatched_trip_pair",
        "INSERT INTO trip_match SELECT * REPLACE ('found' AS match_id, NULL AS old_uid, NULL AS old_from_seq, NULL AS old_to_seq, "
        "'only_new' AS relation, 'unmatched' AS method) FROM trip_match WHERE old_uid = 't4' LIMIT 1; "
        "UPDATE trip_match SET new_uid = NULL, new_from_seq = NULL, new_to_seq = NULL, relation = 'only_old', method = 'unmatched' "
        "WHERE old_uid = 't4'",
        "both_unmatched_on_the_same_way",
    ),
    "interval compared like one trip": (
        "l3_interval_trip",
        "INSERT INTO trip_frequency SELECT 'new', 'n4', 36300, 40000, 900, true, 'x', 'x', 'test' FROM feed WHERE feed_id = 'new'",
        "interval_matched_like_a_single_trip",
    ),
    "single trip inside the interval of the other file": (
        "l3_interval_trip",
        "INSERT INTO trip_frequency SELECT 'new', 'n4', 80000, 90000, 900, true, 'x', 'x', 'test' FROM feed WHERE feed_id = 'new'",
        "single_trip_that_the_other_file_writes_as_an_interval",
    ),
    "trip called the same although it needs a booking now": (
        "l3_alignment",
        "UPDATE call SET on_request = 'no' WHERE trip_uid = 't1'; UPDATE call SET on_request = 'booking_required' WHERE trip_uid = 'n1'",
        "relation_contradicts_calls",
    ),
    "trip called the same although nobody can get on": (
        "l3_alignment", "UPDATE call SET can_board = false WHERE trip_uid = 'n1' AND seq = 1", "relation_contradicts_calls",
    ),
    "trip called the same although nobody can get off": (
        "l3_alignment", "UPDATE call SET can_alight = false WHERE trip_uid = 'n1' AND seq = 1", "relation_contradicts_calls",
    ),
    "holiday compared like a normal day": (
        "l3_public_holiday", "INSERT INTO public_holiday VALUES ('TG', DATE '2026-12-14', 'x', 'x', 'x', 'test')", "holiday_compared_like_a_normal_day",
    ),
    "holiday that no list names": ("l3_public_holiday", "DELETE FROM public_holiday", "excluded_as_a_holiday_that_no_list_names"),
    "holiday of another canton": (
        "l3_public_holiday", "UPDATE public_holiday SET canton = 'GE'", "excluded_as_a_holiday_that_no_list_names",
    ),
    "list without the national day": (
        "l3_public_holiday",
        "INSERT INTO day_type_member SELECT * REPLACE (DATE '2028-08-01' AS date) FROM day_type_member WHERE date = DATE '2027-12-14' LIMIT 1",
        "list_without_the_national_day",
    ),
    "June file taken as the final timetable": (
        "l3_snapshot_date", "UPDATE feed SET published_on = DATE '2027-06-17' WHERE feed_id = 'new'", "final_at_publication",
    ),
    "final timetable of a year that already runs": (
        "l3_snapshot_date", "UPDATE feed SET published_on = DATE '2027-12-19' WHERE feed_id = 'new'", "final_at_publication",
    ),
    "draft with the role of a final": (
        "l3_snapshot_date", "UPDATE timetable_snapshot SET role = 'final_at_change' WHERE feed_id = 'draft'", "draft",
    ),
    "draft compared as a yearly change": (
        "l3_comparison_role", "UPDATE comparison SET new_feed_id = 'draft'", "annual_change",
    ),
    "file without a role": ("l3_comparison_role", "DELETE FROM timetable_snapshot WHERE feed_id = 'new'", "annual_change"),
}


@pytest.mark.parametrize("case", BROKEN)
def test_the_check_finds_the_broken_rule(loose, case):
    name, change, problem = BROKEN[case]
    if "'saturday' AS day_group_id" in change:
        group = loose.execute("SELECT day_group_id FROM day_group WHERE scope_id = 'bus' AND day_type = 'saturday'").fetchone()[0]
        change = change.replace("'saturday' AS", f"'{group}' AS")
    assert broken(loose, name) == []
    loose.execute(change)
    assert problem in problems(loose, name)


def test_a_successor_counts_in_both_directions(loose):
    loose.execute("UPDATE stop SET stop_number = 1 WHERE stop_uid = 'A2'; UPDATE stop_match SET method = 'atlas_successor' WHERE old_uid = 'A'")
    loose.execute("INSERT INTO stop_successor VALUES (8500000, 1, 'x', 'x', 'test')")
    assert broken(loose, "l3_stops_accounted") == []
    loose.execute("UPDATE stop_successor SET from_number = 1, to_number = 8500000")
    assert broken(loose, "l3_stops_accounted") == []


def test_a_closed_stop_and_a_new_one_elsewhere_are_two_stops(loose):
    loose.execute(APART + "UPDATE stop SET stop_number = 1, e_lv95 = e_lv95 + 51 WHERE stop_uid = 'A2'")
    assert broken(loose, "l3_unmatched_stop_pair") == []


def test_an_unknown_booking_rule_is_no_change(loose):
    loose.execute("UPDATE call SET on_request = 'no' WHERE trip_uid = 't1'")
    assert broken(loose, "l3_alignment") == []


def test_the_way_back_is_another_trip(loose):
    loose.execute(BROKEN["lost and found trip on the same way"][1])
    loose.execute("UPDATE call SET seq = 2 - seq WHERE feed_id = 'new' AND trip_uid = 'n4'")
    assert broken(loose, "l3_unmatched_trip_pair") == []


def test_lines_match_without_any_route_key(loose):
    loose.execute("DELETE FROM line_route_key; UPDATE line_candidate SET same_route_key = NULL")
    assert broken(loose, "l3_line_candidates") == []
    assert broken(loose, "l3_line_certain") == []


def test_a_route_key_settles_a_close_second_only_with_the_trips(loose):
    loose.execute("INSERT INTO line_candidate VALUES ('year', 'bus', 'other', 0.6, 1, false, true)")
    assert broken(loose, "l3_line_certain") == [("year", "bus", "bus", "close_second_line")]
    loose.execute("UPDATE line_match SET method = 'route_key_and_trips' WHERE old_uid = 'bus'")
    assert broken(loose, "l3_line_certain") == []


def test_an_uncertain_line_needs_no_proof(loose):
    loose.execute("UPDATE line_candidate SET segment_overlap = 0.1 WHERE old_uid = 'bus'")
    assert broken(loose, "l3_line_certain") == [("year", "bus", "bus", "too_little_overlap")]
    loose.execute("UPDATE line_match SET certain = false WHERE old_uid = 'bus'")
    assert broken(loose, "l3_line_certain") == []


def test_the_overlap_ignores_the_direction(loose):
    loose.execute("UPDATE pattern SET stop_sequence = list_reverse(stop_sequence) WHERE feed_id = 'new' AND pattern_uid = 'n2'")
    assert broken(loose, "l3_line_candidates") == []


def test_equal_operator_and_number_make_no_candidate(loose):
    loose.execute("UPDATE line SET public_name = '520'")
    assert broken(loose, "l3_line_candidates") == []
    loose.execute("INSERT INTO line_candidate VALUES ('year', 'bus', 'through', 0.5, 0, false, true)")
    assert broken(loose, "l3_line_candidates") == [("year", "bus", "through", "measurement_differs")]


def test_a_lower_candidate_leaves_the_best_line_certain(loose):
    loose.execute("INSERT INTO line_candidate VALUES ('year', 'bus', 'through', 0.3, 0, false, true)")
    assert broken(loose, "l3_line_certain") == []


def test_every_table_with_an_evidence_id_is_checked(loose):
    users = {
        table for (table,) in loose.execute(
            "SELECT table_name FROM duckdb_columns() WHERE column_name = 'evidence_id' AND table_name <> 'evidence'"
        ).fetchall()
    }
    assert {"stop_match", "line_match", "trip_match", "coverage", "stop_coverage", "change_event", "municipality_metric"} <= users
    for table in users:
        loose.execute(f"INSERT INTO {table} (evidence_id) VALUES ('nowhere')")
    assert {(table, "nowhere") for table in users} == set(broken(loose, "l3_evidence_missing"))
