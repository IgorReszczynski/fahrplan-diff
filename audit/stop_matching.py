import argparse
import json
import sys
from pathlib import Path

import duckdb

sys.path.insert(0, str(Path(__file__).parent))
from raw_store import stored_path

METRES = """
CREATE MACRO metres(lat1, lon1, lat2, lon2) AS
6371008.8 * 2 * asin(sqrt(pow(sin(radians(lat2 - lat1) / 2), 2) + cos(radians(lat1)) * cos(radians(lat2)) * pow(sin(radians(lon2 - lon1) / 2), 2)))
"""
CLASSES = """
CREATE MACRO distance_class(d) AS
CASE WHEN d = 0 THEN '00 exactly 0' WHEN d < 1 THEN '01 under 1 m' WHEN d < 10 THEN '02 1 to 10 m' WHEN d < 25 THEN '03 10 to 25 m'
     WHEN d < 50 THEN '04 25 to 50 m' WHEN d < 100 THEN '05 50 to 100 m' WHEN d < 200 THEN '06 100 to 200 m' WHEN d < 500 THEN '07 200 to 500 m'
     ELSE '08 500 m and more' END
"""


def raw_path(store, name):
    for line in (store / "manifest.jsonl").read_text(encoding="utf-8").splitlines():
        entry = json.loads(line)
        if entry["name"] == name:
            return stored_path(store, entry).as_posix()
    raise SystemExit(f"{name} is not in {store}")


def show(con, title, query):
    result = con.execute(query)
    print(f"\n{title}\n  {[column[0] for column in result.description]}")
    for row in result.fetchall():
        print(f"  {row}")


def stations(con, work, out, side, feed, edition):
    base = (work / feed).as_posix()
    own = (out / feed).as_posix()
    con.execute(
        f"""
        CREATE TEMP TABLE {side} AS
        WITH served AS (SELECT stop_number, list(DISTINCT line_key) AS lines, sum(trips)::BIGINT AS trips FROM '{own}/line_stop.parquet' GROUP BY 1),
        sloid AS (
          SELECT stop_number, list(DISTINCT regexp_extract(original_stop_id, '^(ch:1:sloid:[0-9]+)', 1)) FILTER (original_stop_id LIKE 'ch:1:sloid:%') AS sloids
          FROM '{base}/stops.parquet' JOIN '{own}/stop_source.parquet' USING (stop_id) GROUP BY 1
        ),
        named AS (
          SELECT stop_number, arg_min(struct_pack(stop_name, lat, lon), (NOT starts_with(stop_id, 'Parent'), stop_id)) AS s
          FROM '{base}/stops.parquet' GROUP BY 1
        )
        SELECT stop_number, s.stop_name AS name, s.lat, s.lon, coalesce(sloids, []) AS sloids, lines, trips, kind, bfs, municipality
        FROM served JOIN named USING (stop_number) JOIN sloid USING (stop_number)
        JOIN (SELECT number AS stop_number, kind, bfs, municipality FROM '{(out / "boundaries").as_posix()}/place.parquet' WHERE edition = '{edition}' AND source = '{feed}')
        USING (stop_number)
        """
    )


def register(con, store, side, date):
    con.execute(
        f"""
        CREATE TEMP TABLE {side}_register AS
        SELECT number::INT AS stop_number, any_value(sloid) AS sloid, any_value(lv95East::DOUBLE) AS east, any_value(lv95North::DOUBLE) AS north, any_value(designationOfficial) AS name
        FROM read_csv('{raw_path(store, "full-swiss-service-point.csv")}', all_varchar = true, header = true, delim = ';', quote = '"')
        WHERE status = 'VALIDATED' AND validFrom <= '{date}' AND validTo >= '{date}'
        GROUP BY 1
        """
    )


def match(con):
    con.execute(
        """
        CREATE TEMP TABLE matched AS
        SELECT o.stop_number, n.kind, o.name AS old_name, n.name AS new_name, metres(o.lat, o.lon, n.lat, n.lon) AS moved_m,
               o.sloids AS old_sloids, n.sloids AS new_sloids, o.bfs AS old_bfs, n.bfs AS new_bfs, o.municipality AS old_municipality, n.municipality AS new_municipality,
               o.trips AS old_trips, n.trips AS new_trips
        FROM old o JOIN new n USING (stop_number)
        """
    )
    con.execute("CREATE TEMP TABLE old_only AS FROM old ANTI JOIN new USING (stop_number)")
    con.execute("CREATE TEMP TABLE new_only AS FROM new ANTI JOIN old USING (stop_number)")
    con.execute(
        """
        CREATE TEMP TABLE nearest AS
        SELECT o.stop_number, o.name, o.kind, n.stop_number AS new_number, n.name AS new_name, metres(o.lat, o.lon, n.lat, n.lon) AS distance_m,
               lower(o.name) = lower(n.name) AS same_name, jaro_winkler_similarity(lower(o.name), lower(n.name)) AS likeness,
               list_has_any(o.lines, n.lines) AS shared_line, n.stop_number IN (SELECT stop_number FROM new_only) AS new_is_free
        FROM old_only o JOIN new n ON n.lat BETWEEN o.lat - 0.01 AND o.lat + 0.01 AND n.lon BETWEEN o.lon - 0.015 AND o.lon + 0.015
        WHERE metres(o.lat, o.lon, n.lat, n.lon) < 1000
        """
    )


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser()
    parser.add_argument("store", type=Path)
    parser.add_argument("work", type=Path, help="tables of load_gtfs.py")
    parser.add_argument("out", type=Path, help="tables of trip_tables.py and municipality_by_location.py")
    parser.add_argument("old", help="feed_id:date of its file")
    parser.add_argument("new", help="feed_id:date of its file")
    parser.add_argument("edition", help="boundaries that separate Switzerland, Liechtenstein, lakes and foreign stops")
    arguments = parser.parse_args()
    con = duckdb.connect(config={"memory_limit": "1GB", "threads": 3, "temp_directory": str(arguments.out / "spill")})
    con.execute(METRES)
    con.execute(CLASSES)
    for side in ("old", "new"):
        feed, date = getattr(arguments, side).split(":")
        stations(con, arguments.work, arguments.out, side, feed, arguments.edition)
        register(con, arguments.store, side, date)
    match(con)
    show(
        con,
        "stations with a call, and the ones with the same stop number in both files",
        """
        WITH pair AS (SELECT coalesce(n.kind, o.kind) AS place, o.kind AS o, n.kind AS n FROM old o FULL JOIN new n USING (stop_number))
        SELECT coalesce(place, 'all') AS place, count(o) AS old, count(n) AS new, count(*) FILTER (o IS NOT NULL AND n IS NOT NULL) AS same_number,
               count(*) FILTER (n IS NULL) AS only_old, count(*) FILTER (o IS NULL) AS only_new
        FROM pair GROUP BY ROLLUP (place) ORDER BY old DESC
        """,
    )
    show(
        con,
        "SLOID: what the files hold, and whether it says the same as the stop number",
        """
        SELECT file, count(*) AS stations, count(*) FILTER (len(sloids) = 0) AS without_sloid, count(*) FILTER (len(sloids) > 1) AS several,
               count(*) FILTER (len(sloids) = 1 AND sloids[1] = 'ch:1:sloid:' || CASE WHEN stop_number BETWEEN 8500000 AND 8599999 THEN stop_number - 8500000 ELSE stop_number END) AS sloid_is_the_number
        FROM (SELECT 'old' AS file, * FROM old UNION ALL SELECT 'new', * FROM new) GROUP BY 1 ORDER BY 1 DESC
        """,
    )
    show(
        con,
        "stations that the SLOID matches, alone and after the stop number",
        """
        SELECT count(DISTINCT o.stop_number) AS sloid_alone, count(DISTINCT o.stop_number) FILTER (o.stop_number <> n.stop_number) AS another_number,
               count(DISTINCT o.stop_number) FILTER (o.stop_number IN (SELECT stop_number FROM old_only)) AS new_after_number
        FROM (SELECT stop_number, unnest(sloids) AS sloid FROM old) o JOIN (SELECT stop_number, unnest(sloids) AS sloid FROM new) n USING (sloid)
        """,
    )
    show(
        con,
        "register: does a SLOID ever belong to two numbers, or a number to two SLOIDs?",
        f"""
        WITH r AS (SELECT DISTINCT sloid, number FROM read_csv('{raw_path(arguments.store, "full-swiss-service-point.csv")}', all_varchar = true, header = true, delim = ';', quote = '"'))
        SELECT count(*) AS pairs, count(DISTINCT sloid) AS sloids, count(DISTINCT number) AS numbers FROM r
        """,
    )
    show(
        con,
        "stations only in the old file: does the register still know them on the date of the new file?",
        """
        SELECT kind, count(*) AS n, count(r.stop_number) AS still_valid, count(*) - count(r.stop_number) AS ended_or_unknown
        FROM old_only LEFT JOIN new_register r USING (stop_number) GROUP BY 1 ORDER BY n DESC
        """,
    )
    show(
        con,
        "stations only in the old file: closest station of the new file, by distance and by name",
        """
        WITH best AS (
          SELECT o.stop_number, o.kind,
                 min(distance_m) AS any_station, min(distance_m) FILTER (new_is_free) AS free_station, min(distance_m) FILTER (same_name AND new_is_free) AS same_name,
                 min(distance_m) FILTER (new_is_free AND shared_line) AS shared_line, min(distance_m) FILTER (new_is_free AND shared_line AND likeness >= 0.9) AS shared_line_like_name
          FROM old_only o LEFT JOIN nearest USING (stop_number) GROUP BY ALL
        )
        SELECT kind, limit_m, count(*) AS only_old, count(*) FILTER (any_station <= limit_m) AS any_station, count(*) FILTER (free_station <= limit_m) AS only_new_station,
               count(*) FILTER (same_name <= limit_m) AS same_name, count(*) FILTER (shared_line <= limit_m) AS shared_line, count(*) FILTER (shared_line_like_name <= limit_m) AS shared_line_and_like_name
        FROM best, (VALUES (25), (50), (100), (200), (500), (999)) v(limit_m) WHERE kind IN ('municipality', 'abroad') GROUP BY ALL ORDER BY kind DESC, limit_m
        """,
    )
    show(
        con,
        "ten pairs that only similarity could match: Swiss municipalities, both numbers in one file only, a shared line",
        """
        SELECT stop_number, name, new_number, new_name, round(distance_m) AS metres, round(likeness, 2) AS likeness
        FROM nearest WHERE new_is_free AND shared_line AND kind = 'municipality'
        QUALIFY row_number() OVER (PARTITION BY stop_number ORDER BY distance_m, new_number) = 1 ORDER BY distance_m, stop_number LIMIT 10
        """,
    )
    show(
        con,
        "same number: how far the station moved, coordinates of the timetable files",
        """
        SELECT distance_class(moved_m) AS moved, count(*) FILTER (kind = 'municipality') AS municipality, count(*) FILTER (kind = 'liechtenstein') AS liechtenstein,
               count(*) FILTER (kind = 'lake') AS lake, count(*) FILTER (kind = 'enclave') AS enclave, count(*) FILTER (kind = 'abroad') AS abroad,
               count(*) FILTER (kind = 'municipality' AND old_name <> new_name) AS municipality_other_name
        FROM matched GROUP BY 1 ORDER BY 1
        """,
    )
    show(
        con,
        "the same stations in the register, valid on the dates of the two files",
        """
        SELECT CASE WHEN moved_m > 1 THEN 'more than 1 m' ELSE 'up to 1 m' END AS timetable, CASE WHEN r.d IS NULL THEN 'not in the register' WHEN r.d > 1 THEN 'more than 1 m' ELSE 'up to 1 m' END AS register, count(*) AS n
        FROM matched LEFT JOIN (
          SELECT stop_number, sqrt(pow(o.east - n.east, 2) + pow(o.north - n.north, 2)) AS d FROM old_register o JOIN new_register n USING (stop_number)
        ) r USING (stop_number) WHERE kind = 'municipality' GROUP BY ALL ORDER BY n DESC
        """,
    )
    old_feed, new_feed = arguments.old.split(":")[0], arguments.new.split(":")[0]
    show(
        con,
        "another definition: platforms with the same SLOID in both files",
        f"""
        WITH platform AS (
          SELECT file, original_stop_id, any_value(stop_number) AS stop_number, any_value(lat) AS lat, any_value(lon) AS lon FROM (
            SELECT 'old' AS file, * FROM '{(arguments.work / old_feed).as_posix()}/stops.parquet' JOIN '{(arguments.out / old_feed).as_posix()}/stop_source.parquet' USING (stop_id)
            UNION ALL SELECT 'new', * FROM '{(arguments.work / new_feed).as_posix()}/stops.parquet' JOIN '{(arguments.out / new_feed).as_posix()}/stop_source.parquet' USING (stop_id)
          ) WHERE regexp_matches(original_stop_id, '^ch:1:sloid:[0-9]+:') GROUP BY ALL
        )
        SELECT distance_class(metres(o.lat, o.lon, n.lat, n.lon)) AS moved, count(*) AS platforms, count(DISTINCT o.stop_number) AS stations
        FROM (FROM platform WHERE file = 'old') o JOIN (FROM platform WHERE file = 'new') n USING (original_stop_id)
        JOIN matched ON matched.stop_number = o.stop_number AND kind = 'municipality' GROUP BY 1 ORDER BY 1
        """,
    )
    show(
        con,
        "how many matched stations in a municipality would count as moved, by limit",
        """
        SELECT limit_m, count(*) AS stations, count(*) FILTER (moved_m > limit_m) AS moved, count(*) FILTER (moved_m > limit_m AND old_name <> new_name) AS moved_and_other_name,
               count(*) FILTER (old_bfs <> new_bfs) AS other_municipality, count(*) FILTER (old_bfs <> new_bfs AND moved_m > limit_m) AS other_municipality_moved
        FROM matched, (VALUES (0), (1), (10), (25), (40), (50), (75), (100), (150), (200), (300), (500)) v(limit_m) WHERE kind = 'municipality' GROUP BY 1 ORDER BY 1
        """,
    )
    show(
        con,
        "stations that moved into another municipality, same boundaries for both years",
        "SELECT stop_number, old_name, new_name, round(moved_m, 1) AS metres, old_municipality, new_municipality, old_trips, new_trips FROM matched WHERE old_bfs <> new_bfs ORDER BY moved_m, stop_number",
    )
    show(
        con,
        "the ten largest moves with the same number in Switzerland",
        "SELECT stop_number, old_name, new_name, round(moved_m) AS metres FROM matched WHERE kind = 'municipality' ORDER BY moved_m DESC, stop_number LIMIT 10",
    )
    show(
        con,
        "decimals of the register: coordinates in whole metres, rows valid on the date of the new file",
        """
        SELECT count(*) AS n, count(*) FILTER (abs(east - round(east)) < 0.002 AND abs(north - round(north)) < 0.002) AS whole_metres FROM new_register WHERE stop_number IN (SELECT stop_number FROM matched WHERE kind = 'municipality')
        """,
    )
