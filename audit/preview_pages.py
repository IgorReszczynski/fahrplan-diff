import argparse
import datetime as dt
import json
import sys
import time
import zipfile
from collections import defaultdict
from pathlib import Path

import duckdb
from jsonschema import Draft202012Validator
from referencing import Registry, Resource

sys.path.insert(0, str(Path(__file__).parent))
from draft_coverage import LINE_KEY, MODE
from raw_store import MB, checked_members, quoted, stored_path

CONTRACTS = Path(__file__).parents[1] / "contracts" / "publish"
NOTICE = "Unabhängiges Projekt, kein Angebot von Bund, Kanton oder Transportunternehmen."
FILES = {
    "final2026": "GTFS_FP2026_20251210.zip",
    "draft2027": "GTFS_FP2027_2026-06-01.zip",
    "final2027": "GTFS_FP2027_20261210.zip",
}
COMPARISONS = {
    "final2026-draft2027": ("final2026", "draft2027", "backtest"),
    "final2026-final2027": ("final2026", "final2027", "annual_change"),
}
OPERATORS_ASSUMED_JOINED = {("final2026", "final2027"): {"3849": "849"}}
STOP_REGISTER = "full-swiss-service-point.csv"
MUNICIPALITY_REGISTER = "dz-b-00.04-hgv-01.zip"
DRAFT_USAGE = {
    "answer": "officially_released",
    "usable_from": "2026-06-17",
    "answered_on": "2025-08-19",
    "reference": "https://www.bav.admin.ch/dam/de/sd-web/Da29ADouvNS2/termine-und-fristen-2026.pdf",
}
SOURCES = [
    {
        "id": "opentransportdata.swiss",
        "attribution": "Quelle / Bezugsort der Rohdaten: opentransportdata.swiss",
        "url": "https://opentransportdata.swiss",
        "terms_url": "https://opentransportdata.swiss/de/terms-of-use/",
    },
    {
        "id": "bfs-municipality-register",
        "attribution": "Quelle: Bundesamt für Statistik (BFS), Historisiertes Gemeindeverzeichnis der Schweiz",
        "url": "https://www.agvchapp.bfs.admin.ch",
        "terms_url": "https://opendata.swiss/de/terms-of-use",
    },
]
PUBLISHED_ON = "2026-12-31"
DATA_VERSION = "preview-2026-12-31"
STATUS_DATE = "2026-01-01"

DAY_CUT_S = 4 * 3600 + 29 * 60
ON_DEMAND = 715
MIN_DATE_SHARE = 0.6
MIN_LINE_OVERLAP = 0.5
MIN_LINE_MARGIN = 0.1
CANDIDATE_OVERLAP = 0.3
SUNDAY_LIKE = 0.5

EASTER = {2026: dt.date(2026, 4, 5), 2027: dt.date(2027, 3, 28)}
FIXED = {
    "new_year": (1, 1),
    "berchtold": (1, 2),
    "epiphany": (1, 6),
    "republic_day": (3, 1),
    "st_joseph": (3, 19),
    "labour_day": (5, 1),
    "peter_and_paul": (6, 29),
    "national_day": (8, 1),
    "assumption": (8, 15),
    "all_saints": (11, 1),
    "immaculate_conception": (12, 8),
    "christmas": (12, 25),
    "st_stephen": (12, 26),
}
MOVING = {"good_friday": -2, "easter_monday": 1, "ascension": 39, "whit_monday": 50, "corpus_christi": 60}
AFTER_SEPTEMBER_SUNDAY = {"geneva_fast": (1, 4), "fast_monday": (3, 1)}
EVERYWHERE = {"new_year", "good_friday", "easter_monday", "ascension", "whit_monday", "national_day", "christmas", "st_stephen"}
CATHOLIC = {"corpus_christi", "assumption", "all_saints", "immaculate_conception"}
HOLIDAYS = {
    "AG": EVERYWHERE | {"berchtold"},
    "AI": EVERYWHERE | {"assumption", "all_saints"},
    "AR": EVERYWHERE,
    "BE": EVERYWHERE | {"berchtold"},
    "BL": EVERYWHERE | {"labour_day"},
    "BS": EVERYWHERE | {"labour_day"},
    "FR": EVERYWHERE | {"berchtold"},
    "GE": EVERYWHERE - {"st_stephen"} | {"geneva_fast"},
    "GL": EVERYWHERE,
    "GR": EVERYWHERE,
    "JU": EVERYWHERE | {"berchtold"},
    "LU": EVERYWHERE | CATHOLIC | {"berchtold"},
    "NE": EVERYWHERE | {"berchtold", "republic_day", "labour_day", "fast_monday"},
    "NW": EVERYWHERE | CATHOLIC | {"berchtold"},
    "OW": EVERYWHERE | {"berchtold", "corpus_christi", "assumption"},
    "SG": EVERYWHERE | {"all_saints"},
    "SH": EVERYWHERE | {"berchtold", "labour_day"},
    "SO": EVERYWHERE | {"berchtold"},
    "SZ": EVERYWHERE,
    "TG": EVERYWHERE | {"berchtold", "labour_day"},
    "TI": EVERYWHERE - {"good_friday"} | CATHOLIC | {"epiphany", "st_joseph", "labour_day", "peter_and_paul"},
    "UR": EVERYWHERE | {"berchtold"},
    "VD": EVERYWHERE | {"berchtold", "fast_monday"},
    "VS": EVERYWHERE - {"good_friday"} | CATHOLIC | {"berchtold", "st_joseph"},
    "ZG": EVERYWHERE | CATHOLIC | {"berchtold"},
    "ZH": EVERYWHERE | {"berchtold", "labour_day"},
}
SEASON_ENDS = {"OW": {dt.date(2026, 10, 26), dt.date(2026, 10, 27), dt.date(2026, 10, 28), dt.date(2027, 10, 25), dt.date(2027, 10, 26), dt.date(2027, 10, 27)}}
SEASON_DAYS = 21

DAY_TYPES = ("weekday", "saturday", "sunday")
ABSENT = {"absent_voluntary", "absent_unexplained"}
REASONS = ("outside_draft_coverage", "trips_may_be_missing", "low_match_confidence")


def raw_files(store):
    entries = [json.loads(line) for line in (store / "manifest.jsonl").read_text(encoding="utf-8").splitlines()]
    return {entry["name"]: {**entry, "path": stored_path(store, entry)} for entry in entries}


def holidays(canton, first, last):
    dates = {}
    for year in range(first.year, last.year + 1):
        for name in HOLIDAYS[canton]:
            if name in FIXED:
                dates[dt.date(year, *FIXED[name])] = name
            elif name in AFTER_SEPTEMBER_SUNDAY:
                sunday, days = AFTER_SEPTEMBER_SUNDAY[name]
                first_sunday = dt.date(year, 9, 7 - dt.date(year, 9, 7).isoweekday() % 7)
                dates[first_sunday + dt.timedelta(days=7 * (sunday - 1) + days)] = name
            elif year in EASTER:
                dates[EASTER[year] + dt.timedelta(days=MOVING[name])] = name
            else:
                date_is_outside = year < min(EASTER) and first > dt.date(year, 6, 30)
                if not date_is_outside:
                    raise SystemExit(f"no Easter date for {year}")
    return {date: name for date, name in dates.items() if first <= date <= last}


def load_places(con, files):
    register = files[STOP_REGISTER]["path"].as_posix()
    con.execute(
        f"""
        CREATE TABLE place AS
        SELECT number::INT AS stop_number, fsoNumber::INT AS bfs, municipalityName AS name, cantonAbbreviation AS canton,
               lv95East::DOUBLE AS east, lv95North::DOUBLE AS north,
               CASE WHEN isoCountryCode = 'LI' OR fsoNumber::INT BETWEEN 7000 AND 7099 THEN 'foreign' ELSE 'municipality' END AS kind,
               CASE WHEN isoCountryCode = 'LI' OR fsoNumber::INT BETWEEN 7000 AND 7099 THEN 'li:' ELSE 'bfs:' END || fsoNumber AS place_id
        FROM read_csv(?, all_varchar = true, header = true, delim = ';')
        WHERE fsoNumber IS NOT NULL
        QUALIFY row_number() OVER (
          PARTITION BY number
          ORDER BY validFrom <= '{PUBLISHED_ON}' DESC, CASE WHEN validFrom <= '{PUBLISHED_ON}' THEN validFrom END DESC, validFrom
        ) = 1
        """,
        [register],
    )


def load_feed(con, work, files, feed, spill):
    base = quoted(work / feed)
    con.execute(f"CREATE SCHEMA {feed}")
    con.execute(f"CREATE TABLE {feed}.stop AS SELECT stop_id, stop_name, stop_number FROM '{base}/stops.parquet'")
    con.execute(
        f"CREATE TABLE {feed}.trip AS SELECT row_number() OVER (ORDER BY trip_id) AS t, trip_id, service_id, route_id, {LINE_KEY} AS line "
        f"FROM '{base}/trips.parquet'"
    )
    con.execute(
        f"""
        CREATE TABLE {feed}.line AS
        SELECT {LINE_KEY} AS line, min(route_id) AS route_id, min(route_short_name) AS name, min(agency_id) AS agency_id, min(agency_name) AS operator, min({MODE}) AS mode, bool_and(route_type = {ON_DEMAND}) AS on_demand
        FROM '{base}/routes.parquet' JOIN '{base}/agency.parquet' USING (agency_id)
        WHERE {LINE_KEY} IN (SELECT line FROM {feed}.trip)
        GROUP BY 1
        """
    )
    frequencies = work / feed / "frequencies.parquet"
    con.execute(
        f"CREATE TABLE {feed}.interval_line AS "
        + (
            f"SELECT DISTINCT line FROM {feed}.trip SEMI JOIN '{quoted(frequencies)}' USING (trip_id)"
            if frequencies.exists()
            else "SELECT NULL::VARCHAR AS line WHERE false"
        )
    )
    con.execute(
        f"""
        CREATE TABLE {feed}.service_date AS
        WITH planned AS (
          SELECT service_id, unnest(range(start_date::TIMESTAMP, end_date::TIMESTAMP + INTERVAL 1 DAY, INTERVAL 1 DAY))::DATE AS date, runs
          FROM '{base}/calendar.parquet'
        )
        SELECT service_id, date FROM planned WHERE runs[isodow(date)] = 1
        EXCEPT SELECT service_id, date FROM '{base}/calendar_dates.parquet' WHERE exception_type = 2
        UNION SELECT service_id, date FROM '{base}/calendar_dates.parquet' WHERE exception_type = 1
        """
    )
    con.execute(
        f"""
        CREATE TABLE {feed}.path AS
        SELECT t, list(stop_number ORDER BY seq) AS stops, arg_min(dep_s, seq) AS dep_s, arg_max(arr_s, seq) AS arr_s
        FROM '{base}/stop_times.parquet' JOIN {feed}.trip USING (trip_id) JOIN {feed}.stop USING (stop_id)
        GROUP BY t
        """
    )
    con.execute(
        f"""
        CREATE TABLE {feed}.segment AS
        SELECT DISTINCT line, least(a, b) AS a, greatest(a, b) AS b
        FROM (
          SELECT line, unnest(stops[:-2]) AS a, unnest(stops[2:]) AS b
          FROM (SELECT DISTINCT line, stops FROM {feed}.path JOIN {feed}.trip USING (t))
        )
        WHERE a <> b
        """
    )
    con.execute(
        f"CREATE TABLE {feed}.ends AS SELECT DISTINCT line, stops[1] AS first_stop, dep_s, stops[-1] AS last_stop, arr_s "
        f"FROM {feed}.path JOIN {feed}.trip USING (t)"
    )
    con.execute(f"CREATE TABLE {feed}.span AS SELECT t, dep_s, arr_s FROM {feed}.path")
    con.execute(f"DROP TABLE {feed}.path")
    folder = spill / feed
    folder.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(files[FILES[feed]]["path"]) as archive:
        transfers = archive.extract(*checked_members(archive, ["transfers.txt"], 1000 * MB), folder)
    source = f"read_csv('{quoted(Path(transfers))}', all_varchar = true, header = true, delim = ',', quote = '\"', escape = '\"')"
    columns = {row[0] for row in con.execute(f"DESCRIBE SELECT * FROM {source}").fetchall()}
    service = "nullif(x.service_id, '')" if "service_id" in columns else "NULL::VARCHAR"
    con.execute(
        f"""
        CREATE TABLE {feed}.link AS
        SELECT DISTINCT a.t AS from_t, b.t AS to_t, a.line AS from_line, b.line AS to_line, {service} AS service_id
        FROM {source} x
        JOIN {feed}.trip a ON a.trip_id = x.from_trip_id
        JOIN {feed}.trip b ON b.trip_id = x.to_trip_id
        WHERE x.transfer_type = '4' AND a.t <> b.t
        """
    )
    backwards = con.execute(
        f"DELETE FROM {feed}.link USING {feed}.span a, {feed}.span b WHERE a.t = from_t AND b.t = to_t AND b.dep_s < a.arr_s"
    ).fetchone()[0]
    print(f"{feed}: {backwards} links left out, because the second trip starts before the first one ends")
    Path(transfers).unlink()
    folder.rmdir()
    version, first, last = con.execute(
        "SELECT strptime(feed_version, '%Y%m%d')::DATE, strptime(feed_start_date, '%Y%m%d')::DATE, strptime(feed_end_date, '%Y%m%d')::DATE "
        f"FROM '{base}/feed_info.parquet'"
    ).fetchone()
    return {"published_on": version, "first": first, "last": last, "links_left_out": backwards}


def load_days(con, feed, info):
    con.execute(f"CREATE TABLE {feed}.day (canton TEXT, date DATE, day_type TEXT, dow INT)")
    excluded = {}
    for canton in HOLIDAYS:
        free = holidays(canton, info["first"], info["last"])
        rows = []
        for offset in range((info["last"] - info["first"]).days + 1):
            date = info["first"] + dt.timedelta(days=offset)
            dow = date.isoweekday()
            if date in free and dow < 7:
                continue
            rows.append((canton, date, "sunday" if dow == 7 else "saturday" if dow == 6 else "weekday", dow))
        con.execute(f"INSERT INTO {feed}.day SELECT unnest(?), unnest(?), unnest(?), unnest(?)", [list(column) for column in zip(*rows)])
        excluded[canton] = sorted(date for date in free if date.isoweekday() < 7)
    return excluded


def check_holidays(con, work, feed, info, cantons):
    base = quoted(work / feed)
    found = con.execute(
        f"""
        WITH per_service AS (
          SELECT canton, service_id, count(*) AS n
          FROM '{base}/stop_times.parquet' JOIN {feed}.stop USING (stop_id) JOIN place USING (stop_number) JOIN {feed}.trip USING (trip_id) JOIN {feed}.line USING (line)
          WHERE kind = 'municipality' AND mode IN ('rail', 'bus', 'tram') GROUP BY ALL
        ),
        per_date AS (SELECT canton, date, sum(n) AS n FROM per_service JOIN {feed}.service_date USING (service_id) GROUP BY ALL),
        usual AS (
          SELECT a.canton, a.date, a.n, median(b.n) FILTER (isodow(b.date) < 6) AS weekday, median(b.n) FILTER (isodow(b.date) = 7) AS sunday
          FROM per_date a JOIN per_date b ON b.canton = a.canton AND b.date BETWEEN a.date - {SEASON_DAYS} AND a.date + {SEASON_DAYS}
          WHERE isodow(a.date) < 6 AND a.date BETWEEN ? AND ? GROUP BY ALL
        )
        SELECT canton, date FROM usual WHERE n - sunday < {SUNDAY_LIKE} * (weekday - sunday) ORDER BY ALL
        """,
        [info["first"], info["last"]],
    ).fetchall()
    wrong = []
    for canton in cantons:
        listed = {date for date in holidays(canton, info["first"], info["last"]) if date.isoweekday() < 6}
        like_sunday = {date for place_canton, date in found if place_canton == canton} - SEASON_ENDS.get(canton, set())
        if listed != like_sunday:
            wrong.append(f"{feed} {canton}: list {sorted(map(str, listed))}, Sunday service {sorted(map(str, like_sunday))}")
    if wrong:
        raise SystemExit("holidays do not fit the timetable\n" + "\n".join(wrong))


def judge_lines(old_lines, new_lines, candidates):
    by_old, by_new = defaultdict(list), defaultdict(list)
    for pair, measured in candidates.items():
        by_old[pair[0]].append((pair, measured))
        by_new[pair[1]].append((pair, measured))
    matched = {}
    for pair, (overlap, trips) in candidates.items():
        others = [(other, value) for other, value in by_old[pair[0]] + by_new[pair[1]] if other != pair]
        same_key = pair[0] == pair[1]
        key_elsewhere = any(other[0] == other[1] for other, _ in others)
        lead = overlap - max((value[0] for _, value in others), default=0)
        most_trips = trips > max((value[1] for _, value in others), default=0)
        by_overlap = lead >= MIN_LINE_MARGIN - 1e-9 and (same_key or not key_elsewhere)
        if overlap >= MIN_LINE_OVERLAP and (by_overlap or (same_key and most_trips)):
            matched[pair[0]] = pair[1]

    def alone(line, pairs):
        return all(value[0] < MIN_LINE_OVERLAP and pair[0] != pair[1] for pair, value in pairs)

    ended = {line for line in old_lines if line not in matched and alone(line, by_old[line])}
    added = {line for line in new_lines if line not in set(matched.values()) and alone(line, by_new[line])}
    return matched, ended, added


def scopes(edges):
    parent = {}

    def root(node):
        while parent.setdefault(node, node) != node:
            parent[node] = parent[parent[node]]
            node = parent[node]
        return node

    for first, second in edges:
        parent[root(first)] = root(second)
    return root


def joined_operators(con, old, new):
    present = {feed: {row[0] for row in con.execute(f"SELECT DISTINCT agency_id FROM {feed}.line").fetchall()} for feed in (old, new)}
    joined = {a: b for a, b in OPERATORS_ASSUMED_JOINED.get((old, new), {}).items() if a in present[old]}
    lost = {a: b for a, b in joined.items() if a in present[new] or b not in present[new]}
    if lost:
        raise SystemExit(f"{new} does not show that these operators were joined: {lost}")
    return joined


def operator_names(con, old, new):
    names = {
        side: dict(con.execute(f"SELECT agency_id, min(operator) FROM {feed}.line GROUP BY 1").fetchall()) for side, feed in (("old", old), ("new", new))
    }
    names["old"] |= {a: names["new"][b] for a, b in joined_operators(con, old, new).items()}
    return names


def match_lines(con, old, new, kind):
    old_lines = {row[0]: row[1:] for row in con.execute(f"SELECT line, name, agency_id FROM {old}.line").fetchall()}
    new_lines = {row[0]: row[1:] for row in con.execute(f"SELECT line, name, agency_id FROM {new}.line").fetchall()}
    twins = dict(
        ((a, b), n)
        for a, b, n in con.execute(
            f"SELECT o.line, n.line, count(*) FROM {old}.ends o JOIN {new}.ends n USING (first_stop, dep_s, last_stop, arr_s) GROUP BY ALL"
        ).fetchall()
    )
    measured = con.execute(
        f"""
        WITH shared AS (SELECT o.line AS a, n.line AS b, count(*) AS n FROM {old}.segment o JOIN {new}.segment n USING (a, b) GROUP BY ALL),
        size_a AS (SELECT line AS a, count(*) AS size_a FROM {old}.segment GROUP BY 1),
        size_b AS (SELECT line AS b, count(*) AS size_b FROM {new}.segment GROUP BY 1)
        SELECT a, b, n / (size_a + size_b - n) FROM shared JOIN size_a USING (a) JOIN size_b USING (b)
        """
    ).fetchall()
    overlap = {(a, b): share for a, b, share in measured}
    pairs = {pair for pair, share in overlap.items() if share >= CANDIDATE_OVERLAP} | {(key, key) for key in old_lines.keys() & new_lines.keys()}
    candidates = {pair: (overlap.get(pair, 0), twins.get(pair, 0)) for pair in pairs}
    matched, ended, added = judge_lines(old_lines, new_lines, candidates)
    edges = [(("old", a), ("new", b)) for a, b in {*pairs, *twins}]
    for side, feed in (("old", old), ("new", new)):
        edges += [((side, a), (side, b)) for a, b in con.execute(f"SELECT DISTINCT from_line, to_line FROM {feed}.link").fetchall()]
    root = scopes(edges)
    certain_new = set(matched.values()) | added
    open_scopes = {root(("old", line)) for line in old_lines if line not in matched and line not in ended}
    open_scopes |= {root(("new", line)) for line in new_lines if line not in certain_new}
    operators = {agency for _, agency in new_lines.values()}
    joined = joined_operators(con, old, new)
    status = {}
    for line, (_, agency) in old_lines.items():
        agency = joined.get(agency, agency)
        if line not in matched and line not in ended:
            status[line] = "line_match_uncertain"
        elif line in ended and (kind == "draft" or agency not in operators):
            status[line] = "absent_unexplained"
        elif kind == "draft":
            status[line] = "trips_may_be_missing"
        else:
            status[line] = "line_match_uncertain" if root(("old", line)) in open_scopes else "complete"
    line_id = {new_line: old_line for old_line, new_line in matched.items()}
    con.execute(f"CREATE TABLE {new}.line_id (line TEXT, line_id TEXT)")
    con.executemany(f"INSERT INTO {new}.line_id VALUES (?, ?)", [(line, line_id.get(line, line)) for line in new_lines])
    return {
        "status": status,
        "renumbered": {a: b for a, b in matched.items() if old_lines[a][0] != new_lines[b][0]},
        "added": {line for line in added if root(("new", line)) not in open_scopes},
        "removed": ended,
        "own": {"uncertain": sum(line not in matched and line not in ended for line in old_lines), "lines": len(old_lines)},
    }


def load_calls(con, work, feed, wanted):
    base = quoted(work / feed)
    con.execute(f"CREATE TABLE {feed}.wanted_stop AS SELECT stop_number, bfs, canton FROM place WHERE kind = 'municipality' AND bfs IN ({wanted})")
    con.execute(
        f"CREATE TABLE {feed}.used AS SELECT DISTINCT t FROM '{base}/stop_times.parquet' JOIN {feed}.trip USING (trip_id) "
        f"JOIN {feed}.stop USING (stop_id) SEMI JOIN {feed}.wanted_stop USING (stop_number)"
    )
    while con.execute(
        f"""
        INSERT INTO {feed}.used
        SELECT DISTINCT other FROM (
          SELECT to_t AS other FROM {feed}.link JOIN {feed}.used ON t = from_t
          UNION SELECT from_t FROM {feed}.link JOIN {feed}.used ON t = to_t
        ) ANTI JOIN {feed}.used ON t = other
        """
    ).fetchone()[0]:
        pass
    con.execute(
        f"""
        CREATE TABLE {feed}.call AS
        SELECT t, seq, stop_number, stop_name, arr_s, dep_s, coalesce(pickup_type, '0') <> '1' AS can_board, coalesce(drop_off_type, '0') <> '1' AS can_alight
        FROM '{base}/stop_times.parquet' JOIN {feed}.trip USING (trip_id) SEMI JOIN {feed}.used USING (t) JOIN {feed}.stop USING (stop_id)
        """
    )
    share_rights(con, feed)


def expand_cable_intervals(con, work, feed):
    frequencies = work / feed / "frequencies.parquet"
    if not frequencies.exists():
        return
    seconds = lambda column: f"(split_part({column}, ':', 1)::INT * 3600 + split_part({column}, ':', 2)::INT * 60 + split_part({column}, ':', 3)::INT)"
    con.execute(
        f"""
        CREATE TEMP TABLE run AS
        SELECT t, k * every AS later, (SELECT max(t) FROM {feed}.trip) + row_number() OVER (ORDER BY t, k) AS new_t
        FROM (
          SELECT t, headway_secs::INT AS every, unnest(range(1, ({seconds("end_time")} - {seconds("start_time")}) // headway_secs::INT + 1)) AS k
          FROM '{frequencies.as_posix()}' JOIN {feed}.trip USING (trip_id) SEMI JOIN (FROM {feed}.line WHERE mode = 'cable') USING (line)
        )
        """
    )
    wrong = con.execute(
        f"SELECT trip_id FROM '{frequencies.as_posix()}' f JOIN {feed}.trip USING (trip_id) JOIN {feed}.call USING (t) GROUP BY trip_id, start_time HAVING min(dep_s) <> {seconds('start_time')} LIMIT 5"
    ).fetchall()
    if wrong:
        raise SystemExit(f"{feed}: intervals that do not start with the times of their trip: {wrong}")
    con.execute(f"INSERT INTO {feed}.trip BY NAME SELECT new_t AS t, trip_id || '#' || later AS trip_id, service_id, route_id, line FROM run JOIN {feed}.trip USING (t)")
    con.execute(f"INSERT INTO {feed}.call BY NAME SELECT new_t AS t, seq, stop_number, stop_name, arr_s + later AS arr_s, dep_s + later AS dep_s, can_board, can_alight FROM run JOIN {feed}.call USING (t)")
    print(f"{feed}: {con.execute('SELECT count(DISTINCT t) FROM run').fetchone()[0]} trips of cable cars with an interval written out as {con.execute('SELECT count(*) FROM run').fetchone()[0]} more")
    con.execute("DROP TABLE run")


def load_departures(con, feed):
    con.execute(
        f"""
        CREATE TABLE {feed}.departure AS
        SELECT bfs, canton, t, seq, stop_number, stop_name, trip.line, service_id, dep_s,
               CAST(floor((dep_s - {DAY_CUT_S}) / 86400) AS INT) AS shift
        FROM {feed}.call
        JOIN (SELECT t, max(seq) AS last_exit FROM {feed}.call WHERE can_alight GROUP BY t) USING (t)
        JOIN {feed}.trip USING (t)
        JOIN {feed}.wanted_stop USING (stop_number)
        WHERE can_board AND seq < last_exit
        """
    )


def same_ways(feed, rights):
    here, ahead = (", can_board", ", can_board, can_alight") if rights else ("", "")
    return f"""
        WITH ahead AS (
          SELECT t, seq, stop_number, dep_s, can_board, can_alight, sum(hash(stop_number, arr_s{ahead})) OVER following AS content, count(*) OVER following AS calls
          FROM {feed}.call WINDOW following AS (PARTITION BY t ORDER BY seq ROWS BETWEEN 1 FOLLOWING AND UNBOUNDED FOLLOWING)
        )
        SELECT t, seq, service_id, can_board, can_alight, CASE WHEN calls > 0 THEN hash(name, stop_number, dep_s{here}, content, calls) END AS way
        FROM ahead JOIN {feed}.trip USING (t) JOIN {feed}.line USING (line)
    """


def share_rights(con, feed):
    first, days = con.execute(f"SELECT min(date), date_diff('day', min(date), max(date)) FROM {feed}.service_date").fetchone()
    con.execute(
        f"CREATE TEMP TABLE runs AS SELECT service_id, bitstring_agg(date_diff('day', DATE '{first}', date), 0, {days}) AS dates FROM {feed}.service_date GROUP BY 1"
    )
    con.execute(f"CREATE TEMP TABLE way_of AS SELECT *, lag(way) OVER (PARTITION BY t ORDER BY seq) AS came FROM ({same_ways(feed, False)})")
    shared = {}
    for right, way in (("can_board", "way"), ("can_alight", "came")):
        con.execute(
            f"""
            CREATE TEMP TABLE lacking AS
            WITH mixed AS (SELECT {way} FROM way_of WHERE {way} IS NOT NULL GROUP BY 1 HAVING bool_or({right}) AND NOT bool_and({right})),
            giving AS (SELECT {way}, bit_or(dates) AS given FROM way_of SEMI JOIN mixed USING ({way}) JOIN runs USING (service_id) WHERE {right} GROUP BY 1)
            SELECT t, seq, bit_count(dates & given) AS covered, bit_count(dates) AS dates FROM way_of JOIN giving USING ({way}) JOIN runs USING (service_id) WHERE NOT {right}
            """
        )
        con.execute(f"UPDATE {feed}.call SET {right} = true FROM lacking l WHERE call.t = l.t AND call.seq = l.seq AND covered = l.dates")
        shared[right] = con.execute("SELECT count(*) FILTER (covered = dates), count(*) FILTER (covered > 0 AND covered < dates) FROM lacking").fetchone()
        con.execute("DROP TABLE lacking")
    con.execute("DROP TABLE way_of")
    con.execute("DROP TABLE runs")
    for right, (whole, part) in shared.items():
        print(f"{feed}: calls that take {right} from a copy of the trip {whole}, with a copy on some of the dates only and kept apart {part}")


def load_repeated(con, feed):
    first, days = con.execute(f"SELECT min(date), date_diff('day', min(date), max(date)) FROM {feed}.service_date").fetchone()
    con.execute(f"CREATE TEMP TABLE same_way AS SELECT t, seq, way FROM ({same_ways(feed, True)}) WHERE way IS NOT NULL QUALIFY count(*) OVER (PARTITION BY way) > 1")
    con.execute(
        f"""
        CREATE TEMP TABLE same_time AS
        WITH runs AS (
          SELECT service_id, bitstring_agg(date_diff('day', DATE '{first}', date), 0, {days}) AS dates FROM {feed}.service_date GROUP BY 1
        )
        SELECT way FROM same_way JOIN {feed}.trip USING (t) JOIN runs USING (service_id) GROUP BY way HAVING sum(bit_count(dates)) > bit_count(bit_or(dates))
        """
    )
    con.execute(
        f"""
        CREATE TABLE {feed}.copied AS
        WITH ranked AS (
          SELECT t, first_seq, row_number() OVER (ORDER BY goes_on DESC, t) AS place
          FROM (SELECT t, min(seq) AS first_seq FROM {feed}.call GROUP BY t)
          JOIN (SELECT t, t IN (SELECT from_t FROM {feed}.link) AS goes_on FROM {feed}.trip) USING (t)
        )
        SELECT t, date, min(seq) AS from_seq, arg_min(kept_t, seq) AS kept_t, min(seq) = min(first_seq) AS whole
        FROM (
          SELECT t, date, seq, first_seq, first_value(t) OVER (PARTITION BY way, date ORDER BY place) AS kept_t FROM same_way SEMI JOIN same_time USING (way) JOIN ranked USING (t) JOIN {feed}.trip USING (t) JOIN {feed}.service_date USING (service_id)
          QUALIFY row_number() OVER (PARTITION BY way, date ORDER BY place) > 1
        )
        GROUP BY t, date
        """
    )
    con.execute("DROP TABLE same_way")
    con.execute("DROP TABLE same_time")
    con.execute(
        f"""
        CREATE TABLE {feed}.repeated AS
        SELECT bfs, canton, t, seq, stop_number, line, date + shift AS date
        FROM {feed}.departure JOIN {feed}.copied USING (t) WHERE seq >= from_seq
        """
    )


def load_municipalities(con, work, feed, wanted):
    load_calls(con, work, feed, wanted)
    load_departures(con, feed)
    load_repeated(con, feed)
    con.execute(
        f"""
        CREATE TABLE {feed}.line_day AS
        SELECT DISTINCT bfs, canton, line, date + shift AS date
        FROM (
          SELECT DISTINCT bfs, canton, line, service_id, CAST(floor((dep_s - {DAY_CUT_S}) / 86400) AS INT) AS shift
          FROM {feed}.call JOIN {feed}.wanted_stop USING (stop_number) JOIN {feed}.trip USING (t)
        )
        JOIN {feed}.service_date USING (service_id)
        """
    )
    con.execute(
        f"""
        CREATE TABLE {feed}.per_date AS
        SELECT bfs, date, n - coalesce(copies, 0) AS n, first_s, last_s
        FROM (
          SELECT bfs, date + shift AS date, sum(n)::BIGINT AS n, min(first_s) AS first_s, max(last_s) AS last_s
          FROM (
            SELECT bfs, service_id, shift, count(*) AS n, min(dep_s - 86400 * shift) AS first_s, max(dep_s - 86400 * shift) AS last_s
            FROM {feed}.departure GROUP BY ALL
          )
          JOIN {feed}.service_date USING (service_id)
          GROUP BY ALL
        )
        LEFT JOIN (SELECT bfs, date, count(*) AS copies FROM {feed}.repeated GROUP BY ALL) USING (bfs, date)
        """
    )
    con.execute(
        f"""
        CREATE TABLE {feed}.counted AS
        WITH used_service AS (SELECT DISTINCT canton, service_id, shift FROM {feed}.departure),
        dates AS (
          SELECT u.canton, u.service_id, u.shift, d.day_type, d.dow, count(*) AS n
          FROM used_service u
          JOIN {feed}.service_date s USING (service_id)
          JOIN {feed}.day d ON d.canton = u.canton AND d.date = s.date + u.shift
          GROUP BY ALL
        ),
        copies AS (
          SELECT bfs, t, seq, day_type, dow, count(*) AS copies FROM {feed}.repeated JOIN {feed}.day USING (canton, date) GROUP BY ALL
        )
        SELECT bfs, t, seq, line, stop_number, stop_name, dep_s - 86400 * shift AS time_s, day_type, dow, dates.n - coalesce(copies, 0) AS n
        FROM {feed}.departure JOIN dates USING (canton, service_id, shift)
        LEFT JOIN copies USING (bfs, t, seq, day_type, dow)
        WHERE dates.n > coalesce(copies, 0)
        """
    )
    con.execute(
        f"""
        CREATE TABLE {feed}.serving AS
        SELECT DISTINCT bfs, t FROM {feed}.call JOIN {feed}.wanted_stop USING (stop_number)
        """
    )
    while con.execute(
        f"""
        INSERT INTO {feed}.serving
        SELECT DISTINCT bfs, other FROM (
          SELECT bfs, to_t AS other FROM {feed}.link JOIN {feed}.serving ON t = from_t
          UNION SELECT bfs, from_t FROM {feed}.link JOIN {feed}.serving ON t = to_t
        ) x ANTI JOIN {feed}.serving s ON s.bfs = x.bfs AND s.t = x.other
        """
    ).fetchone()[0]:
        pass


def load_entries(con, feed, chosen):
    con.execute(
        f"""
        CREATE TABLE {feed}.entry AS
        SELECT bfs, canton, t, service_id, CAST(floor((dep_s - {DAY_CUT_S}) / 86400) AS INT) AS shift, min(seq) AS seq
        FROM {feed}.call JOIN {feed}.wanted_stop USING (stop_number) JOIN {feed}.trip USING (t)
        WHERE can_board AND bfs IN ({chosen}) GROUP BY ALL
        """
    )


def load_linked(con, feed):
    con.execute(
        f"""
        CREATE TABLE {feed}.linked AS
        WITH RECURSIVE near AS (
          SELECT DISTINCT t FROM {feed}.entry
          UNION
          SELECT to_t FROM near JOIN {feed}.link ON from_t = near.t
        ),
        pair AS (SELECT * FROM {feed}.link WHERE from_t IN (FROM near))
        SELECT DISTINCT from_t, to_t, a.date
        FROM pair
        JOIN {feed}.trip x ON x.t = from_t JOIN {feed}.service_date a ON a.service_id = x.service_id
        JOIN {feed}.trip y ON y.t = to_t JOIN {feed}.service_date b ON b.service_id = y.service_id AND b.date = a.date
        WHERE pair.service_id IS NULL OR EXISTS (FROM {feed}.service_date c WHERE c.service_id = pair.service_id AND c.date = a.date)
        """
    )
    con.execute(
        f"""
        DELETE FROM {feed}.linked USING {feed}.copied c
        WHERE c.t = to_t AND c.date = linked.date AND c.whole
          AND EXISTS (FROM {feed}.linked other WHERE other.from_t = linked.from_t AND other.date = linked.date AND other.to_t = c.kept_t)
        """
    )


def load_destinations(con, feed, chosen):
    load_entries(con, feed, chosen)
    load_linked(con, feed)
    con.execute(
        f"CREATE TABLE {feed}.leaving AS SELECT t, place_id, min(seq) AS first_seq, max(seq) AS seq FROM {feed}.call JOIN place USING (stop_number) WHERE can_alight GROUP BY ALL"
    )
    con.execute(
        f"""
        CREATE TABLE {feed}.onward AS
        WITH RECURSIVE ride AS (
          SELECT e.bfs, e.t AS first_t, e.shift, l.to_t AS t, l.date
          FROM {feed}.entry e JOIN {feed}.linked l ON l.from_t = e.t
          UNION
          SELECT ride.bfs, ride.first_t, ride.shift, l.to_t, ride.date
          FROM ride
          JOIN {feed}.linked l ON l.from_t = ride.t AND l.date = ride.date
          ANTI JOIN {feed}.entry again ON again.bfs = ride.bfs AND again.t = ride.t AND again.shift = ride.shift
        )
        FROM ride
        """
    )
    con.execute(
        f"""
        CREATE TABLE {feed}.direct AS
        SELECT e.bfs, e.canton, l.place_id, e.t, e.seq, e.service_id, e.shift
        FROM {feed}.entry e JOIN {feed}.leaving l ON l.t = e.t AND l.seq > e.seq AND l.place_id <> 'bfs:' || e.bfs
        """
    )
    con.execute(
        f"""
        CREATE TABLE {feed}.through AS
        SELECT DISTINCT e.bfs, l.place_id, e.t, e.seq, e.shift, d.day_type, d.date
        FROM {feed}.entry e
        JOIN {feed}.onward o ON o.bfs = e.bfs AND o.first_t = e.t AND o.shift = e.shift
        LEFT JOIN {feed}.entry again ON again.bfs = o.bfs AND again.t = o.t AND again.shift = o.shift
        JOIN {feed}.leaving l ON l.t = o.t AND l.place_id <> 'bfs:' || e.bfs AND (again.seq IS NULL OR l.first_seq < again.seq)
        JOIN {feed}.day d ON d.canton = e.canton AND d.date = o.date + e.shift
        """
    )
    con.execute(
        f"""
        CREATE TABLE {feed}.served AS
        SELECT bfs, place_id, day_type, date, bool_or(direct) AS direct
        FROM (
        SELECT bfs, place_id, day_type, d.date, true AS direct
        FROM (SELECT DISTINCT bfs, canton, place_id, service_id, shift FROM {feed}.direct) x
        JOIN {feed}.service_date s USING (service_id)
        JOIN {feed}.day d ON d.canton = x.canton AND d.date = s.date + x.shift
        UNION ALL
        SELECT bfs, place_id, day_type, date, false FROM {feed}.through
        )
        GROUP BY ALL
        """
    )
    load_direct_trips(con, feed)


def load_direct_trips(con, feed):
    con.execute(
        f"""
        CREATE TABLE {feed}.direct_trips AS
        WITH ride AS (
          SELECT bfs, place_id, day_type, count(*) AS n, false AS linked
          FROM {feed}.direct x JOIN {feed}.service_date s USING (service_id) JOIN {feed}.day d ON d.canton = x.canton AND d.date = s.date + shift
          GROUP BY ALL
          UNION ALL
          SELECT bfs, place_id, day_type, -count(*), false
          FROM {feed}.direct x JOIN {feed}.copied c ON c.t = x.t AND c.from_seq <= x.seq JOIN {feed}.day d ON d.canton = x.canton AND d.date = c.date + shift
          GROUP BY ALL
          UNION ALL
          SELECT bfs, place_id, day_type, count(*), true
          FROM (SELECT DISTINCT bfs, place_id, t, shift, seq, day_type, date FROM {feed}.through) x
          ANTI JOIN {feed}.direct USING (bfs, place_id, t, shift)
          ANTI JOIN {feed}.copied c ON c.t = x.t AND c.from_seq <= x.seq AND c.date = x.date - x.shift
          GROUP BY ALL
        )
        SELECT bfs, place_id, day_type, sum(n)::BIGINT AS trips, coalesce(sum(n) FILTER (linked), 0)::BIGINT AS linked_trips
        FROM ride GROUP BY ALL HAVING sum(n) > 0
        """
    )


def metrics(con, feed, bfs, canton):
    result = {}
    rows = con.execute(
        f"SELECT day_type, n, first_s, last_s FROM {feed}.day d LEFT JOIN {feed}.per_date p ON p.bfs = ? AND p.date = d.date WHERE d.canton = ?",
        [bfs, canton],
    ).fetchall()
    for day_type in DAY_TYPES:
        days = [row[1:] for row in rows if row[0] == day_type]
        total = sum(row[0] or 0 for row in days)
        result["stop_departures", day_type] = (
            {"state": "value", "value": total, "dates_total": len(days)} if total else {"state": "no_service", "dates_total": len(days)}
        )
        for metric, column in (("first_departure", 1), ("last_departure", 2)):
            result[metric, day_type] = typical([row[column] for row in days])
    return result


def typical(values):
    counts = defaultdict(int)
    for value in values:
        counts[value] += 1
    value, holding = min(counts.items(), key=lambda item: (-item[1], item[0] is None, item[0] or 0))
    shares = {"dates_holding": holding, "dates_total": len(values)}
    return {"state": "no_service", **shares} if value is None else {"state": "value", "value": value, **shares}


def difference(metric, old, new):
    if (old["state"], new["state"]) == ("no_service", "no_service"):
        return {"kind": "no_service_in_both"}
    if old["state"] == "no_service":
        return {"kind": "service_started"}
    if new["state"] == "no_service":
        return {"kind": "service_ended"}
    if metric == "stop_departures":
        if old["value"] * new["dates_total"] == new["value"] * old["dates_total"]:
            return {"kind": "difference", "value": 0}
        return {"kind": "difference", "value": round(new["value"] / new["dates_total"] - old["value"] / old["dates_total"], 6)}
    return {"kind": "difference", "value": new["value"] - old["value"]}


def unstable(side):
    return "dates_holding" in side and side["dates_holding"] < MIN_DATE_SHARE * side["dates_total"]


def line_dates(con, feed, bfs, line):
    return {
        (day_type, dow): n
        for day_type, dow, n in con.execute(
            f"SELECT day_type, dow, count(*) FROM {feed}.line_day JOIN {feed}.day USING (canton, date) WHERE bfs = ? AND line = ? GROUP BY ALL",
            [bfs, line],
        ).fetchall()
    }


def all_dates(con, feed, canton):
    return {(a, b): n for a, b, n in con.execute(f"SELECT day_type, dow, count(*) FROM {feed}.day WHERE canton = ? GROUP BY ALL", [canton]).fetchall()}


def by_type(counts, day_type):
    return sum(n for (kind, _), n in counts.items() if kind == day_type)


def differing_rows(con, old, new, bfs, canton, silent, gaps):
    old_days, new_days = all_dates(con, old, canton), all_dates(con, new, canton)
    sides = []
    for feed, column in ((old, "c.line"), (new, "coalesce(i.line_id, c.line)")):
        join = f"LEFT JOIN {new}.line_id i ON i.line = c.line" if feed == new else ""
        rows = con.execute(
            f"SELECT {column}, stop_number, time_s, day_type, dow, sum(n)::INT FROM {feed}.counted c {join} WHERE bfs = ? GROUP BY ALL", [bfs]
        ).fetchall()
        side = defaultdict(dict)
        for line, stop, time_s, day_type, dow, n in rows:
            if (line, day_type) not in silent:
                side[line, stop, time_s, day_type][dow] = n
        sides.append(side)
    before, after = sides
    result = set()
    for key in before.keys() | after.keys():
        line, _, _, day_type = key
        for dow in range(1, 8):
            if (day_type, dow) not in old_days:
                continue
            available = new_days[day_type, dow] - gaps.get((line, day_type, dow), 0)
            if before[key].get(dow, 0) * available != after[key].get(dow, 0) * old_days[day_type, dow]:
                result.add(key)
                break
    return result, len(before.keys() | after.keys())


class Evidence:
    def __init__(self, con, bfs, old, new, files):
        self.con, self.bfs, self.feeds = con, bfs, {"old": old, "new": new}
        self.files = [{"file_hash": files[FILES[feed]]["file_hash"], "name": FILES[feed], "url": files[FILES[feed]]["url"]} for feed in (old, new)]
        self.rows, self.entries, self.position, self.calls = [], {}, {}, {}
        for number, (side, feed) in enumerate(self.feeds.items()):
            line = "coalesce(i.line_id, c.line)" if side == "new" else "c.line"
            join = f"LEFT JOIN {new}.line_id i ON i.line = c.line" if side == "new" else ""
            self.calls[side] = []
            for t, seq, trip_id, line_id, name, stop, stop_name, time_s, day_type, n in con.execute(
                f"""
                SELECT c.t, c.seq, trip_id, {line}, l.name, c.stop_number, c.stop_name, c.time_s, c.day_type, sum(c.n)::INT
                FROM {feed}.counted c JOIN {feed}.trip USING (t) JOIN {feed}.line l ON l.line = c.line {join}
                WHERE c.bfs = ? GROUP BY ALL ORDER BY c.day_type, c.time_s, trip_id, c.seq
                """,
                [bfs],
            ).fetchall():
                self.position[side, t, seq, day_type] = len(self.rows)
                self.calls[side].append((len(self.rows), line_id, stop, time_s, day_type))
                self.rows.append([number, f"stop_times.txt:trip_id={trip_id},stop_sequence={seq}", name, stop_name, time_s, n])

    def route(self, side, line, dates=None):
        key = ("route", side, line, dates)
        if key not in self.position:
            feed = self.feeds[side]
            route_id, name = self.con.execute(f"SELECT route_id, name FROM {feed}.line WHERE line = ?", [line]).fetchone()
            self.position[key] = len(self.rows)
            self.rows.append([list(self.feeds).index(side), f"routes.txt:route_id={route_id}", name, None, None, dates])
        return self.position[key]

    def add(self, name, old, new):
        if not old and not new:
            raise SystemExit(f"{self.bfs}: no evidence for {name}")
        self.entries[name] = {"old": sorted(set(old)), "new": sorted(set(new))}
        return name

    def select(self, side, test):
        return [row[0] for row in self.calls[side] if test(*row[1:])]


def serving_lines(con, feed, bfs):
    return {row[0] for row in con.execute(f"SELECT DISTINCT line FROM {feed}.serving JOIN {feed}.trip USING (t) WHERE bfs = ?", [bfs]).fetchall()}


def calling_lines(con, feed, bfs):
    return {row[0] for row in con.execute(f"SELECT DISTINCT line FROM {feed}.line_day WHERE bfs = ?", [bfs]).fetchall()}


def make_page(con, files, infos, matches, comparison, bfs, name, canton):
    old, new, purpose = COMPARISONS[comparison]
    match, is_draft = matches[comparison], new.startswith("draft")
    evidence = Evidence(con, bfs, old, new, files)
    to_id = dict(con.execute(f"SELECT line, line_id FROM {new}.line_id").fetchall())
    from_id = {line_id: line for line, line_id in to_id.items()}
    old_lines = calling_lines(con, old, bfs)
    new_lines = {to_id[line] for line in calling_lines(con, new, bfs)}
    old_serving = serving_lines(con, old, bfs)
    serving = old_serving | {to_id[line] for line in serving_lines(con, new, bfs)}
    intervals = {row[0] for row in con.execute(f"SELECT line FROM {old}.interval_line UNION SELECT line_id FROM {new}.interval_line JOIN {new}.line_id USING (line)").fetchall()}
    if intervals & serving:
        raise SystemExit(f"{name}: interval service is not part of the preview: {sorted(intervals & serving)}")

    behind_a_link = set() if is_draft else {line for line in old_serving - old_lines if match["status"][line] in ABSENT}
    operators = operator_names(con, old, new)
    lines = []
    for line in sorted(old_lines | new_lines | behind_a_link):
        side = "old" if line in match["status"] else "new"
        source = line if side == "old" else from_id[line]
        public, agency = con.execute(f"SELECT name, agency_id FROM {old if side == 'old' else new}.line WHERE line = ?", [source]).fetchone()
        coverage = None
        if side == "old":
            routes = [evidence.route("old", line)], [evidence.route("new", from_id[line])] if line in from_id else []
            coverage = {"status": match["status"][line], "evidence": evidence.add(f"line:{line}", *routes)}
        lines.append({"line_id": line, "name": public, "operator": operators[side][agency], "scope": "unknown", "fahrplanfelder": [], "coverage": coverage})

    harmless = {"complete"} if is_draft else {"complete", "line_match_uncertain"}
    incomplete = sorted(line for line in old_lines if match["status"][line] not in harmless)
    found = {match["status"][line] for line in incomplete}
    reasons = {"outside_draft_coverage" if status in ABSENT else "low_match_confidence" if status == "line_match_uncertain" else status for status in found}
    blocked = next((reason for reason in REASONS if reason in reasons), None)
    if incomplete and not blocked:
        raise SystemExit(f"{name}: no reason for {found}")
    some_absent = bool(found & ABSENT)
    confirmation = "not_confirmed" if is_draft else "final"

    before, after = metrics(con, old, bfs, canton), metrics(con, new, bfs, canton)
    shown = []
    for (metric, day_type), old_side in before.items():
        new_side = after[metric, day_type]
        if is_draft and some_absent and new_side["state"] == "no_service":
            new_side = {"state": "unknown"}
        rows = {}
        for side, value in (("old", old_side), ("new", new_side)):
            wanted = None if metric == "stop_departures" else value.get("value")
            rows[side] = (
                evidence.select(side, lambda line, stop, time_s, kind: kind == day_type and wanted in (None, time_s))
                if value["state"] == "value"
                else []
            )
        if not rows["old"] and not rows["new"]:
            rows = {"old": [evidence.route("old", line) for line in old_lines], "new": [evidence.route("new", from_id[line]) for line in new_lines]}
        row = {"metric": metric, "scope": "inside", "day_type": day_type, "old": old_side, "new": new_side}
        reason = blocked or ("differs_between_dates" if unstable(old_side) or unstable(new_side) else None)
        row |= {"comparable": reason is None, "confirmation": confirmation, "incomplete_lines": incomplete}
        row |= {"reason": reason} if reason else {"change": difference(metric, old_side, new_side)}
        row["evidence"] = evidence.add(f"{metric}:{day_type}", rows["old"], rows["new"])
        shown.append(row)

    unclear = sorted({*incomplete, *behind_a_link})
    absent_means_unknown = is_draft and any(match["status"][line] in ABSENT for line in old_serving)
    cause = "outside_draft_coverage" if behind_a_link else blocked
    destinations = make_destinations(con, evidence, old, new, bfs, canton, cause, unclear, confirmation, absent_means_unknown)

    old_days, new_days = all_dates(con, old, canton), all_dates(con, new, canton)
    changes, gaps, silent, unnamed = [], {}, set(), []

    def event(kind, line, day_type, affected, compared, old_rows, new_rows, whole_line=False):
        if not affected:
            return
        row = {"event_id": f"{comparison}:{kind}:{line}:{day_type}", "type": kind, "day_type": day_type, "dates_affected": affected, "dates_compared": compared, "line_id": line}
        if line in match["status"]:
            row["coverage_status"] = match["status"][line]
        row["evidence"] = evidence.add(row["event_id"], old_rows, new_rows)
        changes.append(row)
        if whole_line:
            silent.add((line, day_type))

    for line in sorted(old_lines | new_lines):
        status = match["status"].get(line)
        if status in ABSENT or (status == "complete" and line in match["removed"]):
            kind = "line_removed" if status == "complete" else "not_in_draft" if is_draft else None
            if kind is None:
                unnamed.append(line)
                continue
            ran = line_dates(con, old, bfs, line)
            for day_type in DAY_TYPES:
                n = by_type(ran, day_type)
                event(kind, line, day_type, n, by_type(old_days, day_type), [evidence.route("old", line, n)] if n else [], [], whole_line=True)
        elif status is None and line in match["added"]:
            if is_draft:
                silent |= {(line, day_type) for day_type in DAY_TYPES}
                unnamed.append(line)
                continue
            ran = line_dates(con, new, bfs, from_id[line])
            for day_type in DAY_TYPES:
                n = by_type(ran, day_type)
                event("line_added", line, day_type, n, by_type(new_days, day_type), [], [evidence.route("new", from_id[line], n)] if n else [], whole_line=True)
        elif status == "complete" and line in match["renumbered"]:
            ran = line_dates(con, old, bfs, line)
            for day_type in DAY_TYPES:
                n = by_type(ran, day_type)
                event("line_renumbered", line, day_type, n, by_type(old_days, day_type), [evidence.route("old", line, n)] if n else [], [evidence.route("new", from_id[line])])
        elif status == "trips_may_be_missing":
            ran, runs = line_dates(con, old, bfs, line), line_dates(con, new, bfs, from_id[line])
            for day_type in DAY_TYPES:
                if by_type(ran, day_type) < by_type(old_days, day_type):
                    continue
                missing = {key: n - runs.get(key, 0) for key, n in new_days.items() if key[0] == day_type}
                gaps |= {(line, *key): n for key, n in missing.items()}
                kept = by_type(runs, day_type)
                event("not_in_draft", line, day_type, sum(missing.values()), by_type(new_days, day_type), [evidence.route("old", line, by_type(ran, day_type))], [evidence.route("new", from_id[line], kept)] if kept else [])

    differing, compared = differing_rows(con, old, new, bfs, canton, silent, gaps)
    unexplained = None
    if differing:
        cited = [evidence.select(side, lambda *key: key in differing) for side in ("old", "new")]
        unexplained = {"count": len(differing), "evidence": evidence.add("unexplained", *cited)}

    comparable = [row for row in shown if row["comparable"]]
    still = all(row["change"] in ({"kind": "difference", "value": 0}, {"kind": "no_service_in_both"}) for row in comparable)
    kept = all(row["status"] in ("kept", "not_comparable") for row in destinations)
    named = [row for row in changes if row["type"] != "not_in_draft"]
    if not comparable and all(row["status"] == "not_comparable" for row in destinations) and not named:
        headline = "not_comparable"
    elif named or unexplained or not still or not kept:
        headline = "changed"
    else:
        complete = all(row["coverage"] and row["coverage"]["status"] == "complete" for row in lines) and len(comparable) == len(shown) and all(row["status"] == "kept" for row in destinations)
        headline = "unchanged" if complete else "unchanged_where_comparable"

    feeds = {
        side: {
            "timetable_year": infos[feed]["last"].year,
            "kind": "draft" if feed.startswith("draft") else "final",
            "format": "gtfs",
            "published_on": str(infos[feed]["published_on"]),
            "file_hash": files[FILES[feed]]["file_hash"],
        }
        for side, feed in (("old", old), ("new", new))
    }
    timetables = {"comparison_id": comparison, "purpose": purpose, **feeds}
    if is_draft:
        timetables["new_draft_usage"] = DRAFT_USAGE
    head = {"schema_version": "1", "notice": NOTICE, "data_version": DATA_VERSION, "timetables": timetables}
    page = {
        **head,
        "published_on": PUBLISHED_ON,
        "municipality": {"bfs_nr": bfs, "name": name, "canton": canton, "status_date": STATUS_DATE},
        "headline": headline,
        "lines": lines,
        "metrics": shown,
        "direct_destinations": destinations,
        "changes": changes,
        "unexplained": unexplained,
        "evidence_file": f"data/{comparison}/evidence/{bfs}.json",
        "sources": SOURCES,
    }
    columns = ["file", "source_row_ref", "line", "stop", "time_s", "dates"]
    proof = {**head, "bfs_nr": bfs, "files": evidence.files, "row_columns": columns, "rows": evidence.rows, "evidence": evidence.entries}
    return page, proof, {"rows_compared": compared, "unnamed_lines": unnamed}


def make_destinations(con, evidence, old, new, bfs, canton, blocked, incomplete, confirmation, absent_means_unknown):
    names = {row[0]: row[1:] for row in con.execute("SELECT place_id, any_value(kind), min(name) FROM place GROUP BY 1").fetchall()}
    totals = {side: {t: by_type(all_dates(con, feed, canton), t) for t in DAY_TYPES} for side, feed in (("old", old), ("new", new))}
    served, direct, entries = defaultdict(int), defaultdict(int), defaultdict(list)
    trips = defaultdict(lambda: (0, 0))
    for side, feed in (("old", old), ("new", new)):
        for place, day_type, n, without_a_link in con.execute(
            f"SELECT place_id, day_type, count(*), count(*) FILTER (direct) FROM {feed}.served WHERE bfs = ? GROUP BY ALL", [bfs]
        ).fetchall():
            served[side, place, day_type] = n
            direct[side, place, day_type] = without_a_link
        for place, day_type, *counted in con.execute(f"SELECT place_id, day_type, trips, linked_trips FROM {feed}.direct_trips WHERE bfs = ?", [bfs]).fetchall():
            trips[side, place, day_type] = tuple(counted)
        for place, day_type, t, seq in con.execute(
            f"SELECT place_id, day_type, t, seq FROM {feed}.direct, (SELECT unnest({list(DAY_TYPES)}) AS day_type) WHERE bfs = $1 "
            f"UNION SELECT place_id, day_type, t, seq FROM {feed}.through WHERE bfs = $1",
            [bfs],
        ).fetchall():
            if (side, t, seq, day_type) in evidence.position:
                entries[side, place, day_type].append(evidence.position[side, t, seq, day_type])
    result = []
    for place, day_type in sorted({key[1:] for key in served}, key=lambda key: (key[0], DAY_TYPES.index(key[1]))):
        counts = {side: served[side, place, day_type] for side in ("old", "new")}
        one_sided = (counts["old"] > 0) != (counts["new"] > 0)
        only_a_link = one_sided and not any(direct[side, place, day_type] for side in counts)
        reason = blocked or ("link_only_in_one_feed" if only_a_link else None)
        status = "not_comparable" if reason else {(True, True): "kept", (True, False): "lost", (False, True): "gained"}[counts["old"] > 0, counts["new"] > 0]
        sides = {
            side: {"dates_served": counts[side], "dates_total": totals[side][day_type], **dict(zip(("trips", "linked_trips"), trips[side, place, day_type]))}
            for side in counts
        }
        if absent_means_unknown and not counts["new"]:
            sides["new"] = None
        kind, name = names[place]
        row = {"place": {"kind": kind, "id": place, "name": name}, "scope": "inside", "day_type": day_type, **sides, "status": status, "confirmation": confirmation}
        row |= {"reason": reason} if reason else {}
        row |= {"incomplete_lines": incomplete, "evidence": evidence.add(f"to:{place}:{day_type}", entries["old", place, day_type], entries["new", place, day_type])}
        result.append(row)
    return result


def register_rows(files):
    with zipfile.ZipFile(files[MUNICIPALITY_REGISTER]["path"]) as archive:
        [member] = checked_members(archive, [next(name for name in archive.namelist() if name.endswith("GDEHist_GDE.txt"))], 10 * MB)
        text = archive.read(member).decode("latin-1")
    rows = [line.split("\t") for line in text.splitlines()]
    return [
        {"canton": r[2], "bfs": int(r[3]), "name": r[4], "from_nr": r[8], "from": day(r[10]), "to_nr": r[11] or None, "to": day(r[13]) if r[13] else None}
        for r in rows
    ]


def day(text):
    return dt.datetime.strptime(text, "%d.%m.%Y").date()


def former_names(register, current):
    result, open_rows, seen = {}, [current], set()
    while open_rows:
        row = open_rows.pop()
        if row["from_nr"] in seen:
            continue
        seen.add(row["from_nr"])
        before = [r for r in register if r["to_nr"] == row["from_nr"]]
        after = [r for r in register if r["from_nr"] == row["from_nr"]]
        for old in before:
            if old["bfs"] == row["bfs"] and old["name"] == row["name"]:
                open_rows.append(old)
                continue
            if any(r["bfs"] == old["bfs"] and r["name"] == old["name"] for r in after):
                continue
            relation = "split_into" if len(after) > 1 else "merged_into" if len(before) > 1 else "renumbered" if old["bfs"] != row["bfs"] else "renamed"
            result[old["name"], old["bfs"]] = {"name": old["name"], "bfs_nr": old["bfs"], "until": str(old["to"]), "relation": relation}
            open_rows.append(old)
    return sorted(result.values(), key=lambda entry: (entry["until"], entry["name"]))


def validators():
    schemas = {path.name.removesuffix(".schema.json"): json.loads(path.read_text(encoding="utf-8")) for path in CONTRACTS.glob("*.schema.json")}
    registry = Registry().with_resources((schema["$id"], Resource.from_contents(schema)) for schema in schemas.values())
    return {name: Draft202012Validator(schema, registry=registry) for name, schema in schemas.items()}


def problems(validator, document):
    return [f"{'/'.join(map(str, error.absolute_path))}: {error.message[:300]}" for error in validator.iter_errors(document)]


def departures_by_name(con, comparison, bfs, dates_total):
    old, new, _ = COMPARISONS[comparison]
    operators = operator_names(con, old, new)
    values, modes = defaultdict(int), defaultdict(set)
    for side, feed in (("old", old), ("new", new)):
        for agency, name, mode, day_type, n in con.execute(
            f"SELECT agency_id, name, mode, day_type, sum(n)::BIGINT FROM {feed}.counted JOIN {feed}.line USING (line) WHERE bfs = ? GROUP BY ALL", [bfs]
        ).fetchall():
            values[operators[side][agency], name, day_type, side] += n
            modes[operators[side][agency], name].add(mode)
    mixed = {key: found for key, found in modes.items() if len(found) > 1}
    if mixed:
        raise SystemExit(f"{bfs}: one line name with several modes: {mixed}")
    return [
        {
            "operator": operator,
            "name": name,
            "day_type": day_type,
            "mode": min(modes[operator, name]),
            **{side: {"value": values[operator, name, day_type, side], "dates_total": dates_total[day_type, side]} for side in ("old", "new")},
        }
        for operator, name in sorted(modes)
        for day_type in DAY_TYPES
    ]


def departures_by_stop(con, comparison, bfs, dates_total):
    values, names = defaultdict(int), {}
    for side, feed in zip(("old", "new"), COMPARISONS[comparison][:2]):
        for stop, day_type, n in con.execute(
            f"SELECT stop_number, day_type, sum(n)::BIGINT FROM {feed}.counted WHERE bfs = ? GROUP BY ALL", [bfs]
        ).fetchall():
            values[stop, day_type, side] = n
        names[side] = {
            stop: found
            for stop, found in con.execute(
                f"SELECT stop_number, list(DISTINCT stop_name) FROM {feed}.stop JOIN {feed}.wanted_stop USING (stop_number) WHERE bfs = ? GROUP BY 1", [bfs]
            ).fetchall()
        }
        several = {stop: found for stop, found in names[side].items() if len(found) > 1}
        if several:
            raise SystemExit(f"{feed}: one stop number with several names: {several}")
    result = []
    for stop in sorted({key[0] for key in values}):
        old, new = (names[side].get(stop, [None])[0] for side in ("old", "new"))
        for day_type in DAY_TYPES:
            row = {"stop_number": stop, "name": new or old, "day_type": day_type}
            row |= {"name_old": old} if old and new and old != new else {}
            row |= {side: {"value": values[stop, day_type, side], "dates_total": dates_total[day_type, side]} for side in ("old", "new")}
            result.append(row)
    return result


def first_from_night(con, page):
    bfs, comparison = page["municipality"]["bfs_nr"], page["timetables"]["comparison_id"]
    result = {day_type: {} for day_type in DAY_TYPES}
    for row in page["metrics"]:
        if row["metric"] != "first_departure":
            continue
        for side, feed in zip(("old", "new"), COMPARISONS[comparison][:2]):
            began_before = con.execute(
                f"""
                WITH began AS (SELECT t, min(dep_s) AS began_s FROM {feed}.call GROUP BY t)
                SELECT bool_and(began_s - (dep_s - time_s) < {DAY_CUT_S})
                FROM (
                  SELECT DISTINCT c.t, c.time_s, k.dep_s FROM {feed}.counted c JOIN {feed}.call k USING (t, seq)
                  WHERE bfs = ? AND day_type = ? AND time_s = ?
                )
                JOIN began USING (t)
                """,
                [bfs, row["day_type"], row[side].get("value")],
            ).fetchone()[0]
            result[row["day_type"]][side] = bool(began_before)
    return result


def departure_times(con, page):
    bfs, comparison = page["municipality"]["bfs_nr"], page["timetables"]["comparison_id"]
    totals = {row["day_type"]: row for row in page["metrics"] if row["metric"] == "stop_departures"}
    day_types = {}
    for day_type, row in totals.items():
        day_types[day_type] = {}
        for side, feed in zip(("old", "new"), COMPARISONS[comparison][:2]):
            if row[side]["state"] == "unknown":
                day_types[day_type][side] = None
                continue
            times = con.execute(
                f"SELECT time_s, sum(n)::INT FROM {feed}.counted WHERE bfs = ? AND day_type = ? GROUP BY 1 ORDER BY 1", [bfs, day_type]
            ).fetchall()
            day_types[day_type][side] = {"dates_total": row[side]["dates_total"], "departures": [list(pair) for pair in times]}
    hashes = {side: page["timetables"][side]["file_hash"] for side in ("old", "new")}
    dates = {(day_type, side): by_type(all_dates(con, feed, page["municipality"]["canton"]), day_type) for day_type in DAY_TYPES for side, feed in zip(("old", "new"), COMPARISONS[comparison][:2])}
    by_name = departures_by_name(con, comparison, bfs, dates)
    by_stop = departures_by_stop(con, comparison, bfs, dates)
    head = {"comparison_id": comparison, "bfs_nr": bfs, "file_hash": hashes}
    return {**head, "day_types": day_types, "first_from_night": first_from_night(con, page), "by_name": by_name, "by_stop": by_stop}


def wrong_times(page, times):
    wrong = []
    for row in page["metrics"]:
        if row["metric"] != "stop_departures":
            continue
        for side in ("old", "new"):
            listed = times["day_types"][row["day_type"]][side]
            if (listed is None) != (row[side]["state"] == "unknown"):
                wrong.append(f"{row['day_type']} {side}: unknown in one file only")
            elif listed and sum(dates for _, dates in listed["departures"]) != row[side].get("value", 0):
                wrong.append(f"{row['day_type']} {side}: the list of departures does not add up to the total")
            for key, label in (("by_name", "line names"), ("by_stop", "stops")):
                parts = [entry[side] for entry in times[key] if entry["day_type"] == row["day_type"]]
                if sum(part["value"] for part in parts) != row[side].get("value", 0):
                    wrong.append(f"{row['day_type']} {side}: the {label} do not add up to the total")
                if row[side]["state"] != "unknown" and {part["dates_total"] for part in parts} - {row[side]["dates_total"]}:
                    wrong.append(f"{row['day_type']} {side}: the {label} count other dates than the total")
    return wrong


def broken_references(page, proof):
    entries, wrong = proof["evidence"], []
    lines = {line["line_id"] for line in page["lines"]}
    cited = [row["evidence"] for row in page["metrics"] + page["direct_destinations"] + page["changes"]]
    cited += [line["coverage"]["evidence"] for line in page["lines"] if line["coverage"]]
    cited += [page["unexplained"]["evidence"]] if page["unexplained"] else []
    wrong += [f"no evidence {name}" for name in cited if name not in entries]
    wrong += [f"evidence nobody cites: {name}" for name in entries.keys() - set(cited)]
    for name, entry in entries.items():
        for number, side in enumerate(("old", "new")):
            if any(position >= len(proof["rows"]) or proof["rows"][position][0] != number for position in entry[side]):
                wrong.append(f"{name} cites a row of another file")
    for row in page["direct_destinations"]:
        for side in ("old", "new"):
            found = row[side]
            if found and (found["trips"] < found["dates_served"] or (found["trips"] == 0) != (found["dates_served"] == 0)):
                wrong.append(f"{row['place']['name']} {row['day_type']} {side}: {found['trips']} trips on {found['dates_served']} dates")
            if found and not 0 <= found["linked_trips"] <= found["trips"]:
                wrong.append(f"{row['place']['name']} {row['day_type']} {side}: {found['linked_trips']} of {found['trips']} trips over a link")
    for row in page["metrics"] + page["direct_destinations"]:
        wrong += [f"unknown line {line}" for line in row["incomplete_lines"] if line not in lines]
    wrong += [f"unknown line {row['line_id']}" for row in page["changes"] if row["line_id"] not in lines]
    for row in page["metrics"]:
        if row["metric"] == "stop_departures":
            for side in ("old", "new"):
                if row[side]["state"] == "value" and sum(proof["rows"][i][5] for i in entries[row["evidence"]][side]) != row[side]["value"]:
                    wrong.append(f"{row['day_type']} {side}: the evidence rows do not add up to the total")
    return wrong


def quiet_ranking(con, matches, bfs_names, canton):
    comparison = "final2026-final2027"
    old, new, _ = COMPARISONS[comparison]
    to_id = dict(con.execute(f"SELECT line, line_id FROM {new}.line_id").fetchall())
    ranking = []
    for bfs, (name, place_canton) in bfs_names.items():
        old_lines = calling_lines(con, old, bfs)
        if place_canton != canton or not old_lines:
            continue
        new_lines = {to_id[line] for line in calling_lines(con, new, bfs)}
        status = matches[comparison]["status"]
        differing, compared = differing_rows(con, old, new, bfs, canton, set(), {})
        ranking.append((len(differing) / compared, -compared, bfs, name, old_lines == new_lines, all(status[line] == "complete" for line in old_lines)))
    return sorted(ranking)


def write(path, document):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(document, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")


def run(arguments):
    started = time.perf_counter()
    files = raw_files(arguments.store)
    pages = arguments.target / "pages"
    spill = arguments.target / "spill"
    spill.mkdir(parents=True, exist_ok=True)
    con = duckdb.connect(config={"memory_limit": "700MB", "threads": 3, "temp_directory": str(spill)})
    con.execute("SET preserve_insertion_order = false")
    load_places(con, files)
    register = register_rows(files)
    in_force = {row["bfs"]: row for row in register if str(row["from"]) <= PUBLISHED_ON and (row["to"] is None or str(row["to"]) >= PUBLISHED_ON)}
    chosen = list(arguments.municipalities)
    candidates = chosen + sorted(bfs for bfs, row in in_force.items() if row["canton"] == arguments.quiet and bfs < 7000 and bfs not in chosen)
    unknown = [bfs for bfs in chosen if bfs not in in_force]
    if unknown:
        raise SystemExit(f"not in the municipality register: {unknown}")
    names = {bfs: (in_force[bfs]["name"], in_force[bfs]["canton"]) for bfs in candidates}
    cantons = sorted({canton for _, canton in names.values()})
    infos, excluded = {}, {}
    sides = {"final2026": "old", "draft2027": "draft", "final2027": "final"}
    for feed in FILES:
        infos[feed] = load_feed(con, arguments.work, files, feed, spill)
        excluded[feed] = load_days(con, feed, infos[feed])
        if feed.startswith("final"):
            check_holidays(con, arguments.work, feed, infos[feed], cantons)
        load_municipalities(con, arguments.work, feed, ", ".join(map(str, candidates)))
        print(f"{feed} loaded after {time.perf_counter() - started:.0f} s", flush=True)
    for feed in ("final2026", "final2027"):
        print(feed, "excluded dates:", {canton: [str(date) for date in excluded[feed][canton]] for canton in cantons})
    matches = {}
    for comparison, (old, new, _) in COMPARISONS.items():
        matches[comparison] = match_lines(con, old, new, "draft" if new.startswith("draft") else "final")
        counts = defaultdict(int)
        for status in matches[comparison]["status"].values():
            counts[status] += 1
        print(comparison, "lines", matches[comparison]["own"], dict(counts), flush=True)
    if arguments.quiet:
        ranking = quiet_ranking(con, matches, names, arguments.quiet)
        print("fewest changed departure rows (share, -rows, number, name, same lines, all lines complete):")
        for row in ranking[:12]:
            print("  ", row)
        quiet = next((row[2] for row in ranking if row[2] not in chosen and row[4] and row[5]), None)
        if quiet is None:
            raise SystemExit(f"no municipality in {arguments.quiet} keeps its lines")
        chosen.append(quiet)
    for feed in FILES:
        load_destinations(con, feed, ", ".join(map(str, chosen)))
        missing = con.execute(
            f"SELECT stop_number, any_value(stop_name) FROM {feed}.call SEMI JOIN {feed}.entry USING (t) ANTI JOIN place USING (stop_number) GROUP BY 1 ORDER BY 1"
        ).fetchall()
        print(feed, "stations without a place, left out as destinations:", missing)
    check = validators()
    summary = []
    documents = {}
    for comparison in COMPARISONS:
        for bfs in chosen:
            page, proof, notes = make_page(con, files, infos, matches, comparison, bfs, *names[bfs])
            times = departure_times(con, page)
            wrong = broken_references(page, proof) + wrong_times(page, times) + problems(check["evidence"], proof) + problems(check["municipality"], page)
            documents[pages / "data" / comparison / f"{bfs}.json"] = page
            documents[pages / "data" / comparison / f"{bfs}.departures.json"] = times
            documents[pages / page["evidence_file"]] = proof
            if wrong:
                raise SystemExit(f"{comparison} {bfs}: invalid\n" + "\n".join(wrong[:20]))
            summary.append((comparison, bfs, page, times, notes))
    index = {
        "schema_version": "1",
        "notice": NOTICE,
        "data_version": DATA_VERSION,
        "status_date": STATUS_DATE,
        "municipalities": [
            {"bfs_nr": bfs, "name": names[bfs][0], "canton": names[bfs][1], "former": former_names(register, in_force[bfs])} for bfs in sorted(chosen)
        ],
        "sources": SOURCES,
    }
    wrong = problems(check["municipality-index"], index)
    if wrong:
        raise SystemExit("index: invalid\n" + "\n".join(wrong))
    documents[pages / "data" / "municipality-index.json"] = index
    staging = arguments.target / "staging"
    for path, document in documents.items():
        write(staging / path.relative_to(arguments.target), document)
    for path in documents:
        path.parent.mkdir(parents=True, exist_ok=True)
        (staging / path.relative_to(arguments.target)).replace(path)
    for path in pages.rglob("*.json"):
        if path not in documents:
            path.unlink()
    for comparison, bfs, page, times, notes in summary:
        report(comparison, bfs, page, times, notes)
    print(f"{len(documents)} files after {time.perf_counter() - started:.0f} s")


def report(comparison, bfs, page, times, notes):
    print(f"\n{comparison} {bfs} {page['municipality']['name']}: {page['headline']}")
    print("  lines", {f"{line['name']} {line['line_id']}": line["coverage"] and line["coverage"]["status"] for line in page["lines"]})
    for row in page["metrics"]:
        sides = []
        for side in (row["old"], row["new"]):
            if side["state"] != "value":
                sides.append(side["state"])
            elif row["metric"] == "stop_departures":
                sides.append(f"{side['value']} / {side['dates_total']} = {side['value'] / side['dates_total']:.2f}")
            else:
                sides.append(f"{side['value'] // 3600:02}:{side['value'] % 3600 // 60:02} on {side['dates_holding']} of {side['dates_total']}")
        print(f"  {row['day_type']} {row['metric']}: {sides[0]} -> {sides[1]}, {row.get('change', row.get('reason'))}")
    counts = defaultdict(int)
    for row in page["direct_destinations"]:
        counts[row["day_type"], row["status"]] += 1
    print("  destinations", dict(counts))
    for row in page["changes"]:
        print("  change", row["type"], row["line_id"], row["day_type"], row["dates_affected"], "of", row["dates_compared"])
    for row in times["by_name"]:
        a, b = (row[side]["value"] / row[side]["dates_total"] for side in ("old", "new"))
        if abs(a - b) >= 1:
            print(f"  name {row['operator']} {row['name']} {row['mode']} {row['day_type']} {a:.1f} -> {b:.1f}")
    for row in times["by_stop"]:
        a, b = (row[side]["value"] / row[side]["dates_total"] for side in ("old", "new"))
        if abs(a - b) >= 1 or "name_old" in row:
            print(f"  stop {row['stop_number']} {row['name']} {row.get('name_old', '')} {row['day_type']} {a:.1f} -> {b:.1f}")
    print("  first from night", times["first_from_night"])
    for row in page["direct_destinations"]:
        if row["old"] and row["new"]:
            a, b = (row[side]["trips"] / row[side]["dates_total"] for side in ("old", "new"))
            if abs(a - b) >= 1:
                c, d = (row[side]["linked_trips"] / row[side]["dates_total"] for side in ("old", "new"))
                print(f"  to {row['place']['name']} {row['day_type']} {a:.1f} -> {b:.1f}, over a link {c:.1f} -> {d:.1f} {row['status']} {row.get('reason', '')}")
    linked = [row for row in page["direct_destinations"] if row.get("reason") == "link_only_in_one_feed"]
    print("  only linked", [(row["place"]["name"], row["day_type"], row["old"]["dates_served"], row["new"]["dates_served"]) for row in linked])
    print("  unexplained", page["unexplained"] and page["unexplained"]["count"], notes)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser()
    parser.add_argument("store", type=Path)
    parser.add_argument("work", type=Path)
    parser.add_argument("target", type=Path)
    parser.add_argument("municipalities", type=int, nargs="+", help="numbers of the Federal Statistical Office")
    parser.add_argument("--quiet", help="canton in which one more municipality is chosen, the one with the smallest share of changed departures")
    run(parser.parse_args())
