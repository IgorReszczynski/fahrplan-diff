import datetime as dt
import hashlib
from collections import Counter, defaultdict

import duckdb
from conftest import CONTRACTS, ONE_THREAD, ORDER

CHECKS = CONTRACTS / "checks"
SIDES = ("old", "new")
FEED = {"old": "f27", "new": "f28"}
YEAR = {
    "old": (dt.date(2026, 12, 13), dt.date(2027, 12, 11)),
    "new": (dt.date(2027, 12, 12), dt.date(2028, 12, 9)),
}
NATIONAL_DAYS = frozenset({dt.date(2027, 8, 1), dt.date(2028, 8, 1)})
EDITION = dt.date(2027, 1, 1)
PUBLISHED = {"draft": dt.date(2027, 5, 20), "final": dt.date(2027, 11, 24)}
RUNS = {"daily": range(1, 8), "weekdays": range(1, 6), "saturdays": [6], "sundays": [7]}
DAY_TYPES = ("weekday", "saturday", "sunday")
DAY_CUT_S = 14_400
MIN_DATE_SHARE = 0.8
MADE = {"pipeline_version": "test"}
MUNICIPALITIES = {1: "Musterwil", 2: "Zentrum", 3: "Nachbardorf"}
TABLES = [
    "raw_file", "feed", "timetable_snapshot", "calendar_canton", "public_holiday", "day_type_member", "evidence", "operator",
    "stop", "line", "pattern", "trip", "trip_frequency", "trip_link", "call", "service_day", "comparison", "matching_rule",
    "coverage_rule", "stop_match", "line_candidate", "line_match", "match_scope", "scope_line", "day_group", "date_pair",
    "trip_match", "skipped_call", "line_confirmation", "line_replacement", "coverage", "stop_coverage", "change_event",
    "event_match", "residual", "municipality", "municipal_status", "place", "stop_place", "municipality_line",
    "municipality_metric", "interval_service", "direct_destination", "canton_procedure", "data_release",
]
REASON = {
    "trips_may_be_missing": "trips_may_be_missing",
    "absent_unexplained": "outside_draft_coverage",
    "line_match_uncertain": "low_match_confidence",
}


def file_hash(name):
    return hashlib.sha256(name.encode()).hexdigest()


def seconds(clock):
    hours, minutes = clock.split(":")
    return int(hours) * 3_600 + int(minutes) * 60


def dates(side):
    first, last = YEAR[side]
    return [first + dt.timedelta(days=n) for n in range((last - first).days + 1)]


def typical(values):
    counted = Counter(values)
    value, holding = max(counted.items(), key=lambda item: item[1])
    return value, holding, len(values)


class World:
    def __init__(self, new="draft", holidays=NATIONAL_DAYS, listed=NATIONAL_DAYS):
        self.new = new
        self.holidays = holidays
        self.listed = listed
        self.rows = defaultdict(list)
        self.trips = {"old": {}, "new": {}}
        self.lines = {"old": {}, "new": {}}
        self.places = {"old": {}, "new": {}}
        self.links = {"old": {}, "new": {}}
        self.follows = {}
        self.intervals = {"old": set(), "new": set()}
        self.confirmed = set()
        self.status = {}
        self.after = []
        self.frame()

    def add(self, table, **row):
        self.rows[table].append(row)

    def frame(self):
        for name in ("old", "new", "letter", "boundaries"):
            self.add("raw_file", file_hash=file_hash(name), size_bytes=10, media_type="application/zip")
        self.feed("f27", 2027, "final", "old", dt.date(2026, 11, 25), "final_at_publication")
        self.feed("f28", 2028, self.new, "new", PUBLISHED[self.new], "draft" if self.new == "draft" else "final_at_publication")
        self.add("calendar_canton", calendar_id="TG", canton="TG")
        for side in SIDES:
            self.add("evidence", evidence_id="rows", side=side, source_file_hash=file_hash(side), source_row_ref="stop_times.txt:2")
            self.add("operator", feed_id=FEED[side], operator_id="801", name="Testbus", **self.source(side))
        self.add("evidence", evidence_id="letter", side="reference", source_file_hash=file_hash("letter"), source_row_ref="page 1")
        purpose = "consultation" if self.new == "draft" else "annual_change"
        self.add("comparison", comparison_id="c", old_feed_id="f27", new_feed_id="f28", purpose=purpose, **MADE)
        self.add(
            "matching_rule", comparison_id="c", moved_over_m=100, shift_limit_s=1_800, skipped_call_s=300, split_end_s=300,
            max_date_offset_weeks=0, min_line_overlap=0.5, min_line_margin=0.2, candidate_line_overlap=0.1, basis="invented",
        )
        self.add(
            "coverage_rule", comparison_id="c", min_absent_years=2, min_checked_departures=1_000, max_missing_share=0.01, basis="invented",
        )
        self.add(
            "municipal_status", comparison_id="c", ref_date=EDITION, as_of=dt.date(2027, 5, 25), boundary_file_hash=file_hash("boundaries"),
            joint_stop_shift_m=50, day_cut_s=DAY_CUT_S, min_date_share=MIN_DATE_SHARE, **MADE,
        )
        for number, name in MUNICIPALITIES.items():
            self.add("municipality", bfs_nr=number, ref_date=EDITION, name=name, canton="TG", geom_wkb=b"\x00", **self.source("boundaries"))
            self.add(
                "place", ref_date=EDITION, place_id=f"bfs:{number}", kind="municipality", bfs_nr=number, name=name, country="CH",
                **self.source("boundaries"),
            )
        for scope in ("regional", "long_distance"):
            self.add("canton_procedure", canton="TG", timetable_year=2028, line_scope=scope, status="unchecked")
        self.add("data_release", data_version="v1", published_on=PUBLISHED[self.new] + dt.timedelta(days=6), **MADE)

    def source(self, name):
        return {"source_file_hash": file_hash(name), "source_row_ref": "2", **MADE}

    def feed(self, feed_id, year, kind, name, published_on, role):
        side = "old" if year == 2027 else "new"
        self.add(
            "feed", feed_id=feed_id, timetable_year=year, kind=kind, format="gtfs", format_version="test", schema_date=published_on,
            published_on=published_on, valid_from=YEAR[side][0], valid_to=YEAR[side][1], source_file_hash=file_hash(name), **MADE,
        )
        self.add(
            "timetable_snapshot", timetable_year=year, format="gtfs", role=role, feed_id=feed_id,
            definitive_on=dt.date(year - 1, 11, 20), starts_on=YEAR[side][0],
        )

    def stop(self, uid, number, name, east, north, place, sides=SIDES):
        for side in sides:
            self.add(
                "stop", feed_id=FEED[side], stop_uid=uid, level="station", stop_number=number, name=name, country="CH",
                e_lv95=2_700_000.0 + east, n_lv95=1_270_000.0 + north, **self.source(side),
            )
            self.places[side][uid] = place

    def match_stop(self, old, new, relation="same", method="stop_number"):
        self.add(
            "stop_match", comparison_id="c", old_uid=old, new_uid=new, relation=relation, method=method, confidence=1.0, evidence_id="rows",
        )
        if old and new:
            self.follows[old] = new

    def line(self, uid, scope, sides=SIDES, operator="801"):
        for side in sides:
            self.add(
                "line", feed_id=FEED[side], line_uid=uid, operator_id=operator, public_name=uid, mode="bus", **self.source(side),
            )
            self.add("scope_line", comparison_id="c", side=side, line_uid=uid, scope_id=scope)
            self.lines[side][uid] = {"scope": scope, "operator": operator}

    def match_line(self, old, new, relation="same", certain=True):
        method = "overlap" if old and new else "unmatched"
        self.add(
            "line_match", comparison_id="c", old_uid=old, new_uid=new, relation=relation, method=method, certain=certain, confidence=1.0,
            evidence_id="rows",
        )

    def trip(self, side, uid, line, runs, calls, on_request="no"):
        calls = [(stop, seconds(clock)) for stop, clock in calls]
        stops = [stop for stop, _ in calls]
        self.add(
            "pattern", feed_id=FEED[side], pattern_uid=uid, line_uid=line, direction="0", stop_sequence=stops, **MADE,
        )
        self.add("trip", feed_id=FEED[side], trip_uid=uid, pattern_uid=uid, service_uid=runs, **self.source(side))
        for seq, (stop, clock) in enumerate(calls):
            self.add(
                "call", feed_id=FEED[side], trip_uid=uid, seq=seq, stop_uid=stop, arr_s=clock, dep_s=clock,
                can_board=seq < len(calls) - 1, can_alight=seq > 0, on_request=on_request, **self.source(side),
            )
        self.trips[side][uid] = {"line": line, "runs": runs, "calls": calls}

    def both(self, old, new, line, runs, old_calls, new_calls=None):
        self.trip("old", old, line, runs, old_calls)
        self.trip("new", new, line, runs, new_calls or old_calls)

    def every(self, side, uid, headway_s, first, last):
        self.add(
            "trip_frequency", feed_id=FEED[side], trip_uid=uid, start_s=seconds(first), end_s=seconds(last), headway_s=headway_s, exact=True,
            **self.source(side),
        )
        self.intervals[side].add(self.trips[side][uid]["line"])

    def link(self, side, first, second, stop, kind="through"):
        self.add(
            "trip_link", feed_id=FEED[side], from_trip_uid=first, to_trip_uid=second, at_stop_uid=stop,
            service_uid=self.trips[side][first]["runs"], kind=kind, **self.source(side),
        )
        self.links[side].setdefault(first, []).append(second)

    def confirm(self, line, by="operator", on=dt.date(2027, 5, 24), replacement=None):
        key = {"old_feed_id": "f27", "old_line_uid": line, "draft_feed_id": "f28", "confirmed_by": by, "confirmed_on": on}
        self.add(
            "line_confirmation", **key, operator_id=self.lines["old"][line]["operator"] if by == "operator" else None,
            answer="as_drafted", has_replacement=replacement is not None, evidence_id="letter",
        )
        if replacement:
            self.add("line_replacement", **key, public_name=replacement, draft_line_uid=replacement)
        self.confirmed.add(line)

    def pair(self, old, new, *events, residual=None, method=None, skipped=(), **size):
        side, uid = ("old", old) if old else ("new", new)
        trip = self.trips[side][uid]
        relation = "only_old" if new is None else "only_new" if old is None else "changed" if events or residual else "same"
        for day_type in DAY_TYPES:
            if not any(self.day_type(date) == day_type for date in self.running(side, uid)):
                continue
            match_id = f"{old}>{new}/{day_type}"
            part = {"comparison_id": "c", "match_id": match_id}
            row = {f"{name}_{edge}": None for name in SIDES for edge in ("uid", "from_seq", "to_seq")}
            for name, trip_uid in (("old", old), ("new", new)):
                if trip_uid:
                    row |= {
                        f"{name}_uid": trip_uid, f"{name}_from_seq": 0, f"{name}_to_seq": len(self.trips[name][trip_uid]["calls"]) - 1,
                    }
            self.add(
                "trip_match", **part, **row, day_group_id=f"{self.lines[side][trip['line']]['scope']}/{day_type}", relation=relation,
                method=method or ("assignment" if old and new else "unmatched"), counterpart_certain=True, confidence=1.0, evidence_id="rows",
            )
            for name, seq in skipped:
                self.add("skipped_call", **part, side=name, seq=seq)
            if residual:
                self.add("residual", **part, reason=residual)
            for event in events:
                event_id = f"{event}:{match_id}"
                new_ref = trip["line"] if event == "line_added" else new
                self.event(event_id, event, day_type, line=trip["line"] if old else None, old_ref=old, new_ref=new_ref, **size)
                self.add("event_match", comparison_id="c", event_id=event_id, match_id=match_id)

    def event(self, event_id, kind, day_type="weekday", line=None, stop=None, old_ref=None, new_ref=None, **size):
        compared = self.compared(day_type)
        self.add(
            "change_event", event_id=event_id, comparison_id="c", type=kind, day_type=day_type, dates_affected=compared,
            dates_compared=compared, old_line_uid=line, old_stop_uid=stop, old_ref=old_ref, new_ref=new_ref, confidence=1.0,
            evidence_id="rows", **size, **MADE,
        )

    def day_type(self, date):
        if date in self.holidays and date.isoweekday() != 7:
            return "excluded"
        return {6: "saturday", 7: "sunday"}.get(date.isoweekday(), "weekday")

    def running(self, side, uid):
        return [date for date in dates(side) if date.isoweekday() in RUNS[self.trips[side][uid]["runs"]]]

    def date_pairs(self):
        for old, new in zip(dates("old"), dates("new")):
            if self.day_type(old) == self.day_type(new):
                yield old, new, self.day_type(old), None
                continue
            for pair in ((old, None), (None, new)):
                excluded = self.day_type(pair[0] or pair[1]) == "excluded"
                yield *pair, None, "day_type_excluded" if excluded else "no_counterpart_date"

    def compared(self, day_type):
        return sum(kind == day_type for _, _, kind, _ in self.date_pairs())

    def line_status(self, line):
        if line in self.status:
            return self.status[line]
        return "complete" if self.new == "final" or line in self.confirmed else "trips_may_be_missing"

    def is_interval(self, side, line):
        if line in self.intervals[side]:
            return True
        this, other = ("old_uid", "new_uid") if side == "old" else ("new_uid", "old_uid")
        partners = [row[other] for row in self.rows["line_match"] if row[this] == line]
        return any(partner in self.intervals["new" if side == "old" else "old"] for partner in partners)

    def chain(self, side, uid):
        for part in self.links[side].get(uid, []):
            yield part
            yield from self.chain(side, part)

    def serving(self, side):
        served = defaultdict(set)
        for uid, trip in self.trips[side].items():
            for part in (uid, *self.chain(side, uid)):
                for stop, _ in self.trips[side][part]["calls"]:
                    served[self.places[side][stop]].add(trip["line"])
                for stop, _ in trip["calls"]:
                    served[self.places[side][stop]].add(self.trips[side][part]["line"])
        return served

    def reached(self, side, uid, place, later, on_board=None):
        goals = set()
        calls = self.trips[side][uid]["calls"]
        for seq, (stop, clock) in enumerate(calls):
            here = self.places[side][stop]
            if here == place and seq < len(calls) - 1 and (clock - DAY_CUT_S) // 86_400 == later:
                if on_board and uid != on_board:
                    return goals
                on_board = uid
            elif on_board and seq > 0 and here != place:
                goals.add(here)
        for part in self.links[side].get(uid, []):
            goals |= self.reached(side, part, place, later, on_board)
        return goals

    def departures(self, side):
        found = defaultdict(list)
        rides, linked = Counter(), Counter()
        for uid, trip in self.trips[side].items():
            if self.is_interval(side, trip["line"]):
                continue
            starts = set()
            for stop, clock in trip["calls"][:-1]:
                place = self.places[side][stop]
                later = (clock - DAY_CUT_S) // 86_400
                starts.add((place, later))
                for date in self.running(side, uid):
                    day = date + dt.timedelta(days=later)
                    found[place, day].append(clock - 86_400 * later)
            for place, later in starts:
                first = next(n for n, (stop, clock) in enumerate(trip["calls"]) if self.places[side][stop] == place and (clock - DAY_CUT_S) // 86_400 == later)
                same_trip = {self.places[side][stop] for stop, _ in trip["calls"][first + 1:]}
                for goal in self.reached(side, uid, place, later):
                    ride = [(place, date + dt.timedelta(days=later), goal) for date in self.running(side, uid)]
                    rides.update(ride)
                    linked.update(ride if goal not in same_trip else [])
        return found, rides, linked

    def has_unclear_lift(self, place):
        lifts = {(side, line) for side in SIDES for line in self.serving(side)[place] if self.is_interval(side, line)}
        return any((side, row[f"{side}_uid"]) in lifts for row in self.rows["line_match"] if not row["certain"] for side in SIDES)

    def judged(self, place, unstable):
        old_lines = {line for line in self.serving("old")[place] if not self.is_interval("old", line)}
        harmless = {"complete", "line_match_uncertain"} if self.new == "final" else {"complete"}
        waiting = sorted({self.line_status(line) for line in old_lines} - harmless)
        if self.has_unclear_lift(place):
            waiting = waiting or ["line_match_uncertain"]
        if self.new == "final":
            confirmation = "final"
        else:
            confirmation = "confirmed" if old_lines and not waiting else "not_confirmed"
        if waiting:
            return confirmation, REASON[waiting[0]]
        if confirmation == "not_confirmed":
            return confirmation, "unconfirmed"
        return confirmation, "differs_between_dates" if unstable else None

    def results(self):
        found = {side: self.departures(side) for side in SIDES}
        members = {(side, kind): [d for d in dates(side) if self.day_type(d) == kind] for side in SIDES for kind in DAY_TYPES}
        serving = {side: self.serving(side) for side in SIDES}
        for number in MUNICIPALITIES:
            place = f"bfs:{number}"
            key = {"comparison_id": "c", "ref_date": EDITION, "bfs_nr": number, "scope": "inside"}
            for side in SIDES:
                for line in sorted(serving[side][place]):
                    self.add("municipality_line", **key, line_side=side, line_uid=line, **MADE)
                    if self.is_interval(side, line) and not (side == "new" and line in serving["old"][place]):
                        self.lift(key, side, line)
            if any(not self.is_interval(side, line) for side in SIDES for line in serving[side][place]):
                for kind in DAY_TYPES:
                    days = {side: members[side, kind] for side in SIDES}
                    self.metrics({**key, "day_type": kind}, place, found, days)
                    self.destinations({**key, "day_type": kind}, place, found, days)

    def metrics(self, key, place, found, days):
        for metric in ("stop_departures", "first_departure", "last_departure"):
            row = {}
            unstable = False
            for side in SIDES:
                clocks = [found[side][0].get((place, day), []) for day in days[side]]
                if metric == "stop_departures":
                    value, holding, total = sum(map(len, clocks)) or None, None, len(clocks)
                else:
                    pick = min if metric == "first_departure" else max
                    value, holding, total = typical([pick(day) if day else None for day in clocks])
                    unstable |= holding / total < MIN_DATE_SHARE
                row |= {
                    f"{side}_state": "no_service" if value is None else "value", f"{side}_value": value,
                    f"{side}_dates_holding": holding, f"{side}_dates_total": total,
                }
            confirmation, reason = self.judged(place, unstable)
            self.add(
                "municipality_metric", **key, metric=metric, **row, comparable=reason is None, reason=reason, confirmation=confirmation,
                evidence_id="rows", **MADE,
            )

    def destinations(self, key, place, found, days):
        for number in MUNICIPALITIES:
            goal = f"bfs:{number}"
            trips = {side: [found[side][1][place, day, goal] for day in days[side]] for side in SIDES}
            old, new = (sum(map(bool, trips[side])) for side in SIDES)
            over_a_link = {f"{side}_linked_trips": sum(found[side][2][place, day, goal] for day in days[side]) for side in SIDES}
            if not old and not new:
                continue
            confirmation, reason = self.judged(place, False)
            status = "not_comparable" if reason else "kept" if old and new else "lost" if old else "gained"
            self.add(
                "direct_destination", **key, place_id=goal, old_dates_served=old, old_dates_total=len(days["old"]), new_dates_served=new,
                new_dates_total=len(days["new"]), old_trips=sum(trips["old"]), new_trips=sum(trips["new"]), **over_a_link, status=status, reason=reason, confirmation=confirmation, evidence_id="rows", **MADE,
            )

    def lift(self, key, side, line):
        if self.new == "final":
            confirmation = "final"
        else:
            confirmation = "confirmed" if side == "old" and self.line_status(line) == "complete" else "not_confirmed"
        for kind in DAY_TYPES:
            for metric, value in (("operating_start", 28_800), ("operating_end", 64_800), ("interval", 900)):
                values = {f"{name}_{column}": item for name in SIDES for column, item in (
                    ("state", "value"), ("value", value), ("dates_holding", 52), ("dates_total", 52),
                )}
                self.add(
                    "interval_service", **key, day_type=kind, line_side=side, line_uid=line, metric=metric, **values, comparable=False,
                    reason="interval_only_in_one_feed", confirmation=confirmation, evidence_id="rows", **MADE,
                )

    def candidates(self):
        shape = {side: defaultdict(set) for side in SIDES}
        ends = {side: defaultdict(set) for side in SIDES}
        for side in SIDES:
            for trip in self.trips[side].values():
                stops = [self.follows.get(stop) if side == "old" else stop for stop, _ in trip["calls"]]
                named = [stop or f"gone:{old}" for stop, (old, _) in zip(stops, trip["calls"])]
                shape[side][trip["line"]] |= {frozenset(hop) for hop in zip(named, named[1:])}
                ends[side][trip["line"]].add((named[0], trip["calls"][0][1], named[-1], trip["calls"][-1][1]))
        for old in shape["old"]:
            for new in shape["new"]:
                shared = shape["old"][old] & shape["new"][new]
                overlap = len(shared) / len(shape["old"][old] | shape["new"][new])
                if overlap >= 0.1:
                    self.add(
                        "line_candidate", comparison_id="c", old_uid=old, new_uid=new, segment_overlap=overlap,
                        shared_trips=len(ends["old"][old] & ends["new"][new]),
                        same_operator=self.lines["old"][old]["operator"] == self.lines["new"][new]["operator"],
                    )

    def calendar(self):
        for date in sorted(self.listed):
            self.add("public_holiday", canton="TG", date=date, name="Bundesfeier", **self.source("letter"))
        for side in SIDES:
            for date in dates(side):
                kind = self.day_type(date)
                self.add(
                    "day_type_member", feed_id=FEED[side], calendar_id="TG", date=date, day_type=kind,
                    exclusion="public_holiday" if kind == "excluded" else None, shown_as_example=False, method="test", **MADE,
                )
            for runs in sorted({trip["runs"] for trip in self.trips[side].values()}):
                for date in dates(side):
                    if date.isoweekday() in RUNS[runs]:
                        self.add("service_day", feed_id=FEED[side], service_uid=runs, date=date, **self.source(side))
        for scope in sorted({line["scope"] for side in SIDES for line in self.lines[side].values()}):
            self.add("match_scope", comparison_id="c", scope_id=scope, calendar_id="TG")
            for kind in DAY_TYPES:
                self.add("day_group", comparison_id="c", scope_id=scope, day_group_id=f"{scope}/{kind}", day_type=kind)
            for old, new, kind, reason in self.date_pairs():
                self.add(
                    "date_pair", comparison_id="c", scope_id=scope, old_date=old, new_date=new,
                    day_group_id=f"{scope}/{kind}" if kind else None, unpaired_reason=reason,
                )

    def coverage(self):
        for line in sorted({trip["line"] for trip in self.trips["old"].values()} | self.status.keys()):
            status = self.line_status(line)
            letter = self.new == "draft" and status == "complete"
            self.add(
                "coverage", comparison_id="c", old_line_uid=line, operator_id=self.lines["old"][line]["operator"], status=status,
                basis="test", evidence_id="letter" if letter else "rows",
            )
        lines = defaultdict(set)
        for trip in self.trips["old"].values():
            for stop, _ in trip["calls"]:
                lines[stop].add(trip["line"])
        complete = {stop: all(self.line_status(line) == "complete" for line in served) for stop, served in lines.items()}
        for stop, whole in complete.items():
            self.add(
                "stop_coverage", comparison_id="c", old_stop_uid=stop, status="complete" if whole else "incomplete", evidence_id="rows",
            )
        for event in self.rows["change_event"]:
            event["coverage_status"] = self.line_status(event["old_line_uid"]) if event["old_line_uid"] else None
            stop = event["old_stop_uid"]
            event["stop_coverage_status"] = ("complete" if complete[stop] else "incomplete") if stop else None

    def build(self):
        self.calendar()
        self.candidates()
        self.coverage()
        for side in SIDES:
            for stop, place in self.places[side].items():
                self.add(
                    "stop_place", comparison_id="c", ref_date=EDITION, feed_id=FEED[side], stop_uid=stop, place_id=place,
                    basis="inside_polygon", **MADE,
                )
        self.results()
        for change in self.after:
            change(self.rows)
        assert self.rows.keys() <= set(TABLES)
        con = duckdb.connect(config=ONE_THREAD)
        for name in ORDER:
            con.execute((CONTRACTS / f"{name}.sql").read_text(encoding="utf-8"))
        for table in TABLES:
            fill(con, table, self.rows[table])
        return con


def fill(con, table, rows):
    by_columns = defaultdict(list)
    for row in rows:
        by_columns[tuple(row)].append(row.values())
    for columns, rows in by_columns.items():
        marks = f"({', '.join('?' for _ in columns)})"
        for start in range(0, len(rows), 200):
            part = rows[start:start + 200]
            values = [value for row in part for value in row]
            con.execute(f"INSERT INTO {table} ({', '.join(columns)}) VALUES {', '.join([marks] * len(part))}", values)


def broken(con):
    found = {}
    for path in sorted(CHECKS.glob("*.sql")):
        rows = con.execute(path.read_text(encoding="utf-8")).fetchall()
        if rows:
            found[path.stem] = rows
    return found


def honest(new="draft", confirmed=("10", "G"), **calendar):
    world = World(new, **calendar)
    world.stop("post", 8570001, "Musterwil, Post", 0, 0, "bfs:1")
    world.stop("dorf", 8570002, "Musterwil, Dorf", 500, 0, "bfs:1")
    world.stop("bahnhof", 8570003, "Zentrum, Bahnhof", 5_000, 0, "bfs:2")
    world.stop("tal", 8570004, "Musterwil, Talstation", 0, 900, "bfs:1")
    world.stop("berg", 8570005, "Nachbardorf, Bergstation", 0, 2_500, "bfs:3")
    for uid in ("post", "dorf", "bahnhof", "tal", "berg"):
        world.match_stop(uid, uid)
    for uid in ("10", "G"):
        world.line(uid, scope=f"scope {uid}")
        world.match_line(uid, uid)
        if new == "draft" and uid in confirmed:
            world.confirm(uid)
    world.both(
        "o1", "n1", "10", "daily", [("post", "7:00"), ("dorf", "7:05"), ("bahnhof", "7:20")],
        [("post", "7:01"), ("dorf", "7:06"), ("bahnhof", "7:21")],
    )
    if world.line_status("10") == "complete":
        world.pair("o1", "n1", "trip_shifted", magnitude=60, magnitude_unit="seconds")
    else:
        world.pair("o1", "n1", "nearest_trip_differs")
    world.both("g1", "g1", "G", "sundays", [("tal", "8:00"), ("berg", "8:10")])
    for side in SIDES:
        world.every(side, "g1", 900, "8:00", "18:00")
    world.pair("g1", "g1", method="interval")
    return world
