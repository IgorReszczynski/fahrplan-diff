import datetime as dt
import hashlib
import importlib.util
import io
import json
import zipfile
from pathlib import Path

import duckdb
from small_feeds import wgs84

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
SUMMER_TIME = {2026: dt.date(2026, 3, 29), 2027: dt.date(2027, 3, 28)}
A1, A2, A3, B1, B2, C1, C2, D1 = range(8500001, 8500009)
PLACES = {A1: 1, A2: 1, A3: 1, B1: 2, B2: 2, C1: 3, C2: 3, D1: 4}
NAMES = {1: "Erstwil", 2: "Zweitwil", 3: "Drittwil", 4: "Viertwil"}
OPERATORS = {"1": "Bus AG", "2": "Tram AG", "849": "Stadt AG", "3849": "Stadt AG Zusatz"}
OLD_DAYS = {"weekday": 251, "saturday": 51, "sunday": 52}
NEW_DAYS = {"weekday": 254, "saturday": 49, "sunday": 52}


def hour(value):
    return int(value * 3600)


def trip(line, service, start, stops, no_entry=(), no_exit=(), direction="0"):
    return {"line": line, "service": service, "start": hour(start), "stops": stops, "no_entry": no_entry, "no_exit": no_exit, "direction": direction}


ONE = [A1, A2, B1, B2, C1]
BASE = [trip("1", "workday", start, ONE) for start in (8, 9, 10)] + [trip("1", "daily", start, ONE) for start in (6, 20)]


def position(stop):
    return 2600000 + stop - A1, 1200000


def write_feed(work, feed, trips, interval=(), names=None, platforms=None, places=PLACES, positions=None):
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
    table("routes", "route_id TEXT, agency_id TEXT, route_short_name TEXT, route_desc TEXT, route_type INT", sorted({(route(t["line"]), t.get("operator", "1"), t.get("name", t["line"]), t.get("category", "B"), t.get("type", 700)) for t in trips}))
    table("trips", "trip_id TEXT, route_id TEXT, service_id TEXT, direction_id TEXT", [(f"t{i}", route(t["line"]), t["service"], t["direction"]) for i, t in enumerate(trips)])
    points = {stop: wgs84(*((positions or {}).get(stop) or position(stop))) for stop in places}
    rows = [(str(stop), (names or {}).get(stop, f"Halt {stop}"), stop, *points[stop]) for stop in places]
    table("stops", "stop_id TEXT, stop_name TEXT, stop_number INT, lat DOUBLE, lon DOUBLE", rows + [(*platform, 47.0, 8.0) for platform in platforms or []])
    calls = [
        (f"t{i}", n, str(stop), t["start"] + 300 * n, t["start"] + 300 * n, "1" if stop in t["no_entry"] else "0", "1" if stop in t["no_exit"] else "0")
        for i, t in enumerate(trips)
        for n, stop in enumerate(t["stops"], 1)
    ]
    table("stop_times", "trip_id TEXT, seq INT, stop_id TEXT, arr_s INT, dep_s INT, pickup_type TEXT, drop_off_type TEXT", calls)
    week = {"workday": [1, 1, 1, 1, 1, 0, 0], "daily": [1] * 7, "monday": [1, 0, 0, 0, 0, 0, 0], "midweek": [0, 1, 1, 0, 0, 0, 0], "sunday": [0, 0, 0, 0, 0, 0, 1], "once": [0] * 7}
    week |= {"from_wednesday": [0, 0, 1, 1, 1, 0, 0], "reopened": [1, 1, 1, 1, 1, 0, 0], "half": [0] * 7, "most": [0] * 7, "last_months": [0] * 7, "from_january": [0] * 7, "spring": [0] * 7, "autumn": [0] * 7, "until_march": [0] * 7, "before_summer_time": [0] * 7, "first_weeks": [0] * 7, "middle": [0] * 7}
    table("calendar", "service_id TEXT, start_date DATE, end_date DATE, runs INT[]", [(name, first, last, runs) for name, runs in week.items()])
    free = [dt.date.fromisoformat(date) for date in HOLIDAYS]
    exceptions = [("workday", date, 2) for date in free if first <= date <= last and date.isoweekday() < 6]
    exceptions += [("once", first + dt.timedelta(days=2), 1)]
    dates = [first + dt.timedelta(days=n) for n in range((last - first).days + 1)]
    weekdays = [date for date in dates if date.isoweekday() < 6 and date not in free]
    exceptions += [("half", date, 1) for date in weekdays[: len(weekdays) // 2]] + [("most", date, 1) for date in weekdays[: len(weekdays) // 2 + 1]]
    exceptions += [("last_months", date, 1) for date in weekdays[-len(weekdays) // 3 :]] + [("from_january", date, 1) for date in weekdays[11:150]]
    exceptions += [("spring", date, 1) for date in weekdays[10:132]] + [("autumn", date, 1) for date in weekdays[132:]] + [("until_march", date, 1) for date in dates if date < dt.date(last.year, 4, 1)]
    exceptions += [("first_weeks", date, 1) for date in weekdays[:40]] + [("middle", date, 1) for date in weekdays[60:180]]
    exceptions += [("before_summer_time", date, 1) for date in dates if date < SUMMER_TIME[last.year]]
    exceptions += [("reopened", date, 2) for date in [*weekdays[:10], *free]]
    table("calendar_dates", "service_id TEXT, date DATE, exception_type INT", exceptions)
    if interval:
        leaves = {f"t{i}": t["start"] + 300 for i, t in enumerate(trips)}
        clock = lambda seconds: f"{seconds // 3600:02}:{seconds % 3600 // 60:02}:00"
        rows = [(trip_id, clock(leaves[trip_id]), clock(leaves[trip_id] + length), str(every), "0") for trip_id, (every, length) in dict(interval).items()]
        table("frequencies", "trip_id TEXT, start_time TEXT, end_time TEXT, headway_secs TEXT, exact_times TEXT", rows)
    table("feed_info", "feed_version TEXT, feed_start_date TEXT, feed_end_date TEXT", [(version, f"{first:%Y%m%d}", f"{last:%Y%m%d}")])


def archive(name, text, encoding="utf-8", **more):
    content = io.BytesIO()
    with zipfile.ZipFile(content, "w") as file:
        for member, lines in ({name: text} | more).items():
            file.writestr(member, lines.encode(encoding))
    return content.getvalue()


def change_time_file(pairs=(), standard="02"):
    rows = []
    for stop, one, other, minutes in (*pairs, (8000001, ("abroad", "B", "1", "*"), ("abroad", "B", "2", "*"), 3)):
        sides = [f"{operator:0>6} {category:3} {line:8} {direction}" for operator, category, line, direction in (one, other)]
        rows.append(f"{stop} {sides[0]} {sides[1]} {minutes:03}  Halt {stop}\n")
    return archive("UMSTEIGB", f"9999999 {standard} {standard} STANDARD\n", UMSTEIGL="".join(rows), LINIE="0000036 K ch:1:x\n0000036 N T 7\n")


def write_store(store, links, places=PLACES, files=None, changes=None):
    head = "number;fsoNumber;municipalityName;cantonAbbreviation;isoCountryCode;validFrom;validTo;lv95East;lv95North"
    rows = [f"{stop};{bfs};{NAMES.get(bfs, 'See')};ZH;CH;2020-01-01;2099-12-31;{2600000 + stop - A1};1200000" for stop, bfs in places.items()]
    register = ["\t".join(["", "", "ZH", str(bfs), name, "", "", "", str(1000 + bfs), "", "01.01.1960", "", "", ""]) for bfs, name in NAMES.items()]
    contents = {
        "full-swiss-service-point.csv": "\n".join([head, *rows, ""]).encode(),
        "dz-b-00.04-hgv-01.zip": archive("GDEHist_GDE.txt", "\r\n".join(register), "latin-1"),
    }
    contents |= files or {}
    for feed, name in preview_pages.FILES.items():
        lines = [f",,,{a},{b},4," for a, b in links.get(feed, [])] + [f"{a},{b},,,,2,{seconds}" for a, b, seconds in (changes or {}).get(feed, [])]
        contents[name] = archive("transfers.txt", "\n".join(["from_stop_id,to_stop_id,from_route_id,from_trip_id,to_trip_id,transfer_type,min_transfer_time", *lines, ""]))
    manifest = []
    for name, content in contents.items():
        file_hash = hashlib.sha256(name.encode() + content).hexdigest()
        path = store / file_hash[:2] / file_hash
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)
        manifest.append(json.dumps({"name": name, "file_hash": file_hash, "url": f"https://example.org/{name}"}))
    (store / "manifest.jsonl").write_text("\n".join(manifest) + "\n", encoding="utf-8")
