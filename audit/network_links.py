import sys
from array import array
from collections import defaultdict
from pathlib import Path

import duckdb

sys.path.insert(0, str(Path(__file__).parent))
import map_data
import preview_pages as pages
from draft_coverage import LINE_KEY, lines as load_line_names, repeated_trips
from municipality_by_location import rings

SIDES = map_data.SIDES
KIND = """
CASE
  WHEN route_type BETWEEN 100 AND 199 OR route_type = 2 OR route_type BETWEEN 400 AND 499 OR route_type = 1 THEN 'rail'
  WHEN route_type BETWEEN 200 AND 299 OR route_type BETWEEN 700 AND 799 OR route_type = 3 OR route_type BETWEEN 1500 AND 1599 THEN 'bus'
  WHEN route_type BETWEEN 900 AND 999 OR route_type = 0 THEN 'tram'
  WHEN route_type BETWEEN 1000 AND 1099 OR route_type = 4 THEN 'boat'
  WHEN route_type BETWEEN 1300 AND 1499 OR route_type IN (6, 7) THEN 'cable'
END
"""
PARTS = 12
TOTALS = ("link", "leaving", "no_boarding", "same_stop", "departure")


def load_hops(con, work, feed):
    base = (work / feed).as_posix()
    unknown = con.execute(f"SELECT DISTINCT route_type FROM '{base}/routes.parquet' WHERE {KIND} IS NULL").fetchall()
    if unknown:
        raise SystemExit(f"{feed}: route types without a kind: {unknown}")
    con.execute(
        f"""
        CREATE TABLE {feed}.line_kind AS
        SELECT line, min({KIND}) AS kind, min(agency_id) AS agency_id
        FROM (SELECT {LINE_KEY} AS line, * FROM '{base}/routes.parquet') GROUP BY line
        """
    )
    con.execute(
        f"""
        CREATE TABLE {feed}.hop AS
        SELECT t, seq, a, b, dep_s, arr_s - dep_s AS seconds, CAST(floor((dep_s - {pages.DAY_CUT_S}) / 86400) AS INT) AS shift
        FROM (
          SELECT t, seq, stop_number AS a, dep_s, lead(stop_number) OVER trip_calls AS b, lead(arr_s) OVER trip_calls AS arr_s
          FROM {feed}.call WINDOW trip_calls AS (PARTITION BY t ORDER BY seq)
        )
        WHERE b IS NOT NULL
        """
    )


def leave_out_interval_lines(con):
    for feed in SIDES.values():
        con.execute(
            f"""
            CREATE TABLE {feed}.counted_line AS
            SELECT line, kind, CASE WHEN kind = 'rail' THEN n.agency_id ELSE '' END AS agency_id
            FROM {feed}.line_kind JOIN {feed}.named n USING (line) ANTI JOIN interval_name USING (name, operator_id)
            """
        )


def count_hops(con, feed):
    con.execute(
        f"""
        CREATE TABLE {feed}.hop_group AS
        SELECT least(a, b) AS a, greatest(a, b) AS b, kind, agency_id, service_id, shift, count(*)::INT AS n
        FROM {feed}.hop JOIN {feed}.trip USING (t) JOIN {feed}.counted_line USING (line) WHERE a <> b GROUP BY ALL
        """
    )
    con.execute(
        f"""
        CREATE TABLE {feed}.hop_repeated AS
        SELECT a, b, kind, agency_id, date, -count(*)::INT AS n
        FROM (
          SELECT least(a, b) AS a, greatest(a, b) AS b, kind, agency_id, date + shift AS date
          FROM {feed}.hop JOIN {feed}.copied USING (t) JOIN {feed}.trip USING (t) JOIN {feed}.counted_line USING (line) WHERE a <> b
          QUALIFY dense_rank() OVER (PARTITION BY kept_id, a, b, dep_s, date ORDER BY copied.trip_id) > 1
        )
        GROUP BY ALL
        """
    )
    first, last = con.execute(f"SELECT min(date), max(date) FROM {feed}.day").fetchone()
    days = (last - first).days + 1
    vectors = {}
    for part in range(PARTS):
        rows = con.execute(
            f"""
            SELECT a, b, kind, agency_id, list(position), list(n) FROM (
              SELECT a, b, kind, agency_id, date_diff('day', DATE '{first}', date)::INT AS position, sum(n)::INT AS n
              FROM (
                SELECT a, b, kind, agency_id, date + shift AS date, n FROM {feed}.hop_group JOIN {feed}.service_date USING (service_id) WHERE (a + b) % {PARTS} = {part}
                UNION ALL
                SELECT a, b, kind, agency_id, date, n FROM {feed}.hop_repeated WHERE (a + b) % {PARTS} = {part}
              )
              WHERE date BETWEEN DATE '{first}' AND DATE '{last}' GROUP BY ALL
            )
            GROUP BY ALL
            """
        ).fetchall()
        for a, b, kind, agency, positions, counts in rows:
            vector = array("H", bytes(2 * days))
            for position, n in zip(positions, counts):
                vector[position] = n
            vectors[a, b, kind, agency] = vector.tobytes()
    return str(first), days, vectors


def hop_facts(con, work, feed):
    seconds = {
        tuple(row[:4]): row[4:]
        for row in con.execute(
            f"""
            SELECT least(a, b), greatest(a, b), kind, agency_id, min(seconds), median(seconds)::INT
            FROM {feed}.hop JOIN {feed}.trip USING (t) JOIN {feed}.counted_line USING (line) WHERE a <> b GROUP BY ALL
            """
        ).fetchall()
    }
    base = (work / feed).as_posix()
    platforms = con.execute(
        f"""
        SELECT s.stop_number, kind, agency_id, lat, lon, count(*)
        FROM '{base}/stop_times.parquet' JOIN {feed}.trip USING (trip_id) SEMI JOIN {feed}.hop USING (t) JOIN {feed}.counted_line USING (line) JOIN '{base}/stops.parquet' s USING (stop_id)
        GROUP BY ALL ORDER BY ALL
        """
    ).fetchall()
    return seconds, platforms


def stop_totals(con, feed):
    first, last = con.execute(f"SELECT min(date), max(date) FROM {feed}.day").fetchone()
    con.execute(
        f"""
        CREATE TABLE {feed}.runs AS
        SELECT service_id, shift, count(*) AS dates
        FROM {feed}.service_date, (SELECT DISTINCT shift FROM {feed}.hop) WHERE date + shift BETWEEN DATE '{first}' AND DATE '{last}' GROUP BY ALL
        """
    )
    counted = f"JOIN {feed}.trip USING (t) JOIN {feed}.counted_line USING (line) JOIN {feed}.runs ON runs.service_id = trip.service_id AND runs.shift = x.shift WHERE kind <> 'cable'"
    repeated = f"FROM {feed}.hop_repeated WHERE kind <> 'cable'"
    rows = con.execute(
        f"""
        WITH leaving AS (
          SELECT a, b, dates, d.t IS NOT NULL AS can_board
          FROM {feed}.hop x {counted.replace("WHERE", f"LEFT JOIN {feed}.departure d ON d.t = x.t AND d.seq = x.seq AND d.stop_number = x.a WHERE")}
        )
        SELECT stop, {", ".join(f"coalesce(sum(n) FILTER (what = '{what}'), 0)::BIGINT" for what in TOTALS)}
        FROM (
          SELECT a AS stop, 'link' AS what, sum(dates) AS n FROM leaving WHERE a <> b GROUP BY a
          UNION ALL SELECT b, 'link', sum(dates) FROM leaving WHERE a <> b GROUP BY b
          UNION ALL SELECT a, 'link', sum(n) {repeated} GROUP BY a
          UNION ALL SELECT b, 'link', sum(n) {repeated} GROUP BY b
          UNION ALL SELECT a, 'leaving', sum(dates) FROM leaving WHERE a <> b GROUP BY a
          UNION ALL SELECT a, 'no_boarding', sum(dates) FROM leaving WHERE a <> b AND NOT can_board GROUP BY a
          UNION ALL SELECT a, 'same_stop', sum(dates) FROM leaving WHERE a = b AND can_board GROUP BY a
          UNION ALL SELECT stop_number, 'departure', sum(dates) FROM (SELECT t, stop_number, shift FROM {feed}.departure) x {counted} GROUP BY stop_number
        )
        GROUP BY stop
        """
    ).fetchall()
    return {stop: dict(zip(TOTALS, counts)) for stop, *counts in rows}


def connect(path, memory, spill):
    con = duckdb.connect(str(path), config={"memory_limit": memory, "threads": 3, "temp_directory": str(spill)})
    con.execute("SET preserve_insertion_order = false")
    return con


def load_timetables(con, arguments, spill, say):
    files = pages.raw_files(arguments.store)
    pages.load_places(con, files)
    boundaries = map_data.extract(files, map_data.BOUNDARY_FILE, spill / "boundaries.gpkg")
    cantons, municipalities = map_data.load_areas(con, boundaries)
    bases = {side: (arguments.work / feed).as_posix() for side, feed in SIDES.items()}
    load_line_names(con, bases)
    repeated_trips(con, bases)
    for side, feed in SIDES.items():
        info = pages.load_feed(con, arguments.work, files, feed, spill)
        pages.load_days(con, feed, info)
        pages.load_calls(con, arguments.work, feed, "SELECT bfs FROM place")
        say(f"{feed} calls")
        pages.load_departures(con, feed)
        pages.load_repeated(con, feed, f"{side}_twin")
        load_hops(con, arguments.work, feed)
        say(f"{feed} hops")
    map_data.load_labels(con, {"pairs": {}, "removed": set(), "added": set()})
    for feed in SIDES.values():
        map_data.load_platforms(con, arguments.work, feed)
    stops, abroad, nowhere = map_data.load_stops(con, files, municipalities)
    leave_out_interval_lines(con)
    outlines = [(canton["code"], [(xs, ys) for xs, ys in rings(blob)]) for canton, (blob,) in zip(cantons, map_data.read_table(boundaries, "SELECT geom FROM tlm_kantonsgebiet ORDER BY kantonsnummer"))]
    return {
        "stops": [(number, stop["name"], *stop["position"], municipalities[stop["bfs"]]["canton"]) for number, stop in stops.items()],
        "names": map_data.stop_names(con),
        "cantons": outlines,
    }


def count_links(con, work, say):
    sides = {}
    for side, feed in SIDES.items():
        con.execute(f"DROP TABLE IF EXISTS {feed}.hop_group")
        con.execute(f"DROP TABLE IF EXISTS {feed}.hop_repeated")
        con.execute(f"DROP TABLE IF EXISTS {feed}.runs")
        first, days, vectors = count_hops(con, feed)
        say(f"{feed} {len(vectors)} links counted")
        seconds, platforms = hop_facts(con, work, feed)
        kinds = defaultdict(dict)
        for canton, day_type, positions in con.execute(f"SELECT canton, day_type, list(date_diff('day', DATE '{first}', date)::INT ORDER BY date) FROM {feed}.day GROUP BY ALL").fetchall():
            kinds[canton][day_type] = positions
        sides[side] = {"first": first, "days": days, "vectors": vectors, "seconds": seconds, "platforms": platforms, "totals": stop_totals(con, feed), "day_types": dict(kinds)}
        say(f"{feed} finished")
    return sides
