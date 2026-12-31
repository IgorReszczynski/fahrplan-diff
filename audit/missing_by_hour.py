import argparse
import datetime as dt
import sys
from pathlib import Path

import duckdb

DAY = 1440
DAY_START = 240
NEVER = 9999


def show(con, title, query):
    result = con.execute(query)
    print(f"\n{title}\n  {[column[0] for column in result.description]}")
    for row in result.fetchall():
        print(f"  {row}")


def same_lines(con, out, draft, final):
    con.execute(
        f"""
        CREATE OR REPLACE TEMP TABLE same_line AS
        WITH d AS (FROM '{(out / draft).as_posix()}/line.parquet'), f AS (FROM '{(out / final).as_posix()}/line.parquet'),
        renamed AS (
          SELECT d.line_key AS draft_key, f.line_key AS final_key
          FROM (FROM d ANTI JOIN f USING (line_key)) d JOIN (FROM f ANTI JOIN d USING (line_key)) f ON f.line = d.line AND f.mode = d.mode
          JOIN '{(out / draft).as_posix()}/line_stop.parquet' a ON a.line_key = d.line_key
          JOIN '{(out / final).as_posix()}/line_stop.parquet' b ON b.line_key = f.line_key AND b.stop_number = a.stop_number
          GROUP BY d.line_key, f.line_key
          QUALIFY row_number() OVER (PARTITION BY d.line_key ORDER BY count(*) DESC, f.line_key) = 1
        )
        SELECT line_key AS draft_key, line_key AS final_key FROM d SEMI JOIN f USING (line_key) UNION ALL FROM renamed
        """
    )


def calls(con, work, out, side, feed, dates, edition):
    base, own = (work / feed).as_posix(), (out / feed).as_posix()
    days = ", ".join(f"DATE '{date}' + {offset}" for date in dates for offset in (-1, 0, 1))
    con.execute(f"CREATE OR REPLACE TEMP TABLE {side}_active AS SELECT service_id, date FROM '{own}/active.parquet' WHERE date IN ({days})")
    key = "final_key" if side == "draft" else "t.line_key"
    link = "LEFT JOIN same_line ON draft_key = t.line_key" if side == "draft" else ""
    con.execute(
        f"""
        CREATE OR REPLACE TEMP TABLE {side}_trip AS
        SELECT trip_id, service_id, {key} AS line_key, line, mode, t.last_stop, t.fingerprint
        FROM '{own}/trip.parquet' t JOIN '{own}/line.parquet' l ON l.line_key = t.line_key {link}
        WHERE mode IN ('bus', 'rail', 'tram') AND intervals IS NULL AND service_id IN (SELECT service_id FROM {side}_active)
        """
    )
    con.execute(
        f"""
        CREATE OR REPLACE TEMP TABLE {side}_call AS
        WITH place AS (SELECT number AS stop_number, kind FROM '{(out / "boundaries").as_posix()}/place.parquet' WHERE source = '{feed}' AND edition = '{edition}')
        SELECT trip_id, stop_number, next_number, minute, CASE WHEN kind = 'liechtenstein' THEN 'liechtenstein' ELSE 'switzerland' END AS place
        FROM (
          SELECT trip_id, stop_number, dep_s // 60 AS minute, pickup_type, lead(stop_number) OVER (PARTITION BY trip_id ORDER BY seq) AS next_number
          FROM '{base}/stop_times.parquet' SEMI JOIN {side}_trip USING (trip_id) JOIN '{base}/stops.parquet' USING (stop_id)
        ) JOIN place USING (stop_number)
        WHERE next_number IS NOT NULL AND coalesce(pickup_type, '0') <> '1' AND kind IN ('municipality', 'lake', 'liechtenstein')
        """
    )


def departures(con, side, date, file_day):
    if file_day:
        trips = f"SELECT trip_id, line_key, line, mode, last_stop, 0 AS shift FROM {side}_trip JOIN {side}_active USING (service_id) WHERE date = DATE '{date}'"
        window = "true"
    else:
        trips = f"""
          SELECT min(trip_id) AS trip_id, line_key, line, mode, any_value(last_stop) AS last_stop, (date - DATE '{date}') * {DAY} AS shift
          FROM {side}_trip JOIN {side}_active USING (service_id) WHERE date BETWEEN DATE '{date}' - 1 AND DATE '{date}' + 1
          GROUP BY line_key, line, mode, fingerprint, date
        """
        window = f"minute + shift BETWEEN {DAY_START} AND {DAY_START + DAY - 1}"
    con.execute(
        f"""
        CREATE OR REPLACE TEMP TABLE {side} AS
        SELECT line_key, line, mode, last_stop, stop_number, next_number, place, (minute + shift)::INT AS minute
        FROM {side}_call JOIN ({trips}) USING (trip_id) WHERE {window}
        """
    )


def compare(con, feed, date):
    con.execute("CREATE OR REPLACE TEMP TABLE pair AS SELECT row_number() OVER () AS pair, * FROM (SELECT DISTINCT stop_number, next_number FROM final)")
    con.execute("CREATE OR REPLACE TEMP TABLE piece AS SELECT row_number() OVER () AS piece, * FROM (SELECT DISTINCT line_key, pair FROM final JOIN pair USING (stop_number, next_number))")
    con.execute(
        """
        CREATE OR REPLACE TEMP TABLE moment AS
        SELECT place, mode, line_key, piece, pair, minute, count(*) AS n
        FROM final JOIN pair USING (stop_number, next_number) JOIN piece USING (line_key, pair)
        WHERE line_key IN (SELECT final_key FROM same_line) GROUP BY ALL
        """
    )
    con.execute("CREATE OR REPLACE TEMP TABLE drafted AS SELECT pair, line_key, minute, count(*) AS n FROM draft JOIN pair USING (stop_number, next_number) GROUP BY ALL")
    con.execute("CREATE OR REPLACE TEMP TABLE drafted_line AS SELECT piece, minute, n FROM drafted JOIN piece USING (line_key, pair)")
    con.execute("CREATE OR REPLACE TEMP TABLE drafted_any AS SELECT DISTINCT pair, minute FROM drafted")
    con.execute("CREATE OR REPLACE TEMP TABLE shifted AS FROM moment ANTI JOIN drafted_line USING (piece, minute)")
    for table, source, drafts, key in (("line_gap", "shifted", "drafted_line", "piece"), ("any_gap", "line_gap WHERE gap > 15", "drafted_any", "pair")):
        con.execute(
            f"""
            CREATE OR REPLACE TEMP TABLE {table} AS
            SELECT m.piece, m.pair, m.minute, least(coalesce(m.minute - a.minute, {NEVER}), coalesce(b.minute - m.minute, {NEVER})) AS gap
            FROM (SELECT DISTINCT piece, pair, minute FROM {source}) m
            ASOF LEFT JOIN {drafts} a ON a.{key} = m.{key} AND a.minute <= m.minute
            ASOF LEFT JOIN {drafts} b ON b.{key} = m.{key} AND b.minute >= m.minute
            """
        )
    con.execute(
        """
        CREATE OR REPLACE TEMP TABLE gap AS
        SELECT m.*, coalesce(l.gap, 0) AS gap, coalesce(a.gap, l.gap, 0) AS gap_any_line
        FROM moment m LEFT JOIN line_gap l USING (piece, minute) LEFT JOIN any_gap a USING (piece, minute)
        """
    )
    con.execute(
        f"""
        INSERT INTO hourly
        WITH net AS (
          SELECT place, mode, hour, sum(greatest(f.n - coalesce(d.n, 0), 0)) AS fewer
          FROM (SELECT place, mode, piece, minute // 60 AS hour, sum(n) AS n FROM moment GROUP BY ALL) f
          LEFT JOIN (SELECT piece, minute // 60 AS hour, sum(n) AS n FROM drafted_line GROUP BY ALL) d USING (piece, hour) GROUP BY ALL
        ),
        near AS (
          SELECT place, mode, minute // 60 AS hour, sum(n) AS n, coalesce(sum(n) FILTER (gap > 0), 0) AS m0, coalesce(sum(n) FILTER (gap > 5), 0) AS m5, coalesce(sum(n) FILTER (gap > 15), 0) AS m15,
                 coalesce(sum(n) FILTER (gap > 30), 0) AS m30, coalesce(sum(n) FILTER (gap_any_line > 15), 0) AS any15
          FROM gap GROUP BY ALL
        )
        SELECT '{feed}', DATE '{date}', place, mode, hour, n, m0, m5, m15, m30, any15, fewer FROM near JOIN net USING (place, mode, hour)
        """
    )
    con.execute(
        f"""
        INSERT INTO daily
        SELECT '{feed}', DATE '{date}', place, mode, sum(f.n), sum(greatest(f.n - coalesce(d.n, 0), 0))
        FROM (SELECT place, mode, piece, sum(n) AS n FROM moment GROUP BY ALL) f LEFT JOIN (SELECT piece, sum(n) AS n FROM drafted_line GROUP BY 1) d USING (piece) GROUP BY ALL
        """
    )
    con.execute(
        f"""
        INSERT INTO ends
        WITH whole AS (
          SELECT stop_number, min(minute) AS first, max(minute) AS last FROM final WHERE place = 'switzerland' GROUP BY 1
          HAVING bool_and(line_key IN (SELECT final_key FROM same_line))
        ),
        d AS (SELECT stop_number, min(minute) AS first, max(minute) AS last FROM draft GROUP BY 1)
        SELECT '{feed}', DATE '{date}', stop_number, whole.first - d.first, whole.last - d.last FROM whole LEFT JOIN d USING (stop_number)
        """
    )
    con.execute(
        f"""
        INSERT INTO example
        SELECT '{feed}', DATE '{date}', any_value(f.line), g.line_key, g.minute, stop_number, min(f.last_stop), g.gap, any_value(on_line)
        FROM (
          SELECT *, count(*) OVER (PARTITION BY line_key) AS on_line FROM gap WHERE gap_any_line > 30 AND place = 'switzerland' AND (minute < 360 OR minute >= 1260)
          QUALIFY row_number() OVER (PARTITION BY line_key ORDER BY gap DESC, minute, pair) = 1
        ) g JOIN pair USING (pair) JOIN final f USING (line_key, stop_number, next_number, minute) GROUP BY g.line_key, g.minute, stop_number, g.gap
        """
    )


SHARES = """
sum(n)::BIGINT AS departures, sum(m0)::BIGINT AS other_minute, sum(m5)::BIGINT AS over_5, sum(m15)::BIGINT AS over_15, sum(m30)::BIGINT AS over_30, sum(any15)::BIGINT AS over_15_any_line, sum(fewer)::BIGINT AS fewer_in_the_hour,
round(100 * sum(m0) / sum(n), 2) AS p_other_minute, round(100 * sum(m15) / sum(n), 2) AS p_over_15, round(100 * sum(any15) / sum(n), 2) AS p_any_line, round(100 * sum(fewer) / sum(n), 2) AS p_fewer
"""
BAND = """
CASE WHEN hour < 6 THEN '1 before 6' WHEN hour < 9 THEN '2 6 to 9' WHEN hour < 16 THEN '3 9 to 16' WHEN hour < 19 THEN '4 16 to 19'
     WHEN hour < 22 THEN '5 19 to 22' WHEN hour < 24 THEN '6 22 to 24' ELSE '7 after midnight' END
"""


def report(con, names):
    def by(title, group):
        show(con, title, f"SELECT feed, {group}, {SHARES} FROM hourly WHERE place = 'switzerland' GROUP BY ALL ORDER BY ALL")

    show(con, "fewer departures per line, stop and next stop over the day", "SELECT feed, date, place, mode, n::BIGINT AS n, fewer::BIGINT AS fewer, round(100 * fewer / n, 2) AS percent FROM daily ORDER BY ALL")
    by("all dates together", "count(DISTINCT date) AS dates")
    by("by hour, all dates", "hour")
    by("by part of the day, all dates", f"{BAND} AS part")
    by("by part of the day and mode, all dates", f"mode, {BAND} AS part")
    by("by part of the day and date", f"date, {BAND} AS part")
    show(
        con,
        "first and last departure of a stop, any line, only stops whose lines of the day are all in the draft; minutes",
        """
        SELECT feed, date, count(*) AS stops, count(*) FILTER (last_later IS NULL) AS none_in_the_draft,
               count(*) FILTER (last_later > 0) AS last_too_early, count(*) FILTER (last_later > 15) AS over_15, count(*) FILTER (last_later > 60) AS over_60, count(*) FILTER (last_later < -15) AS last_too_late_over_15,
               count(*) FILTER (first_later < 0) AS first_too_late, count(*) FILTER (first_later < -15) AS first_over_15, count(*) FILTER (first_later < -60) AS first_over_60, count(*) FILTER (first_later > 15) AS first_too_early_over_15
        FROM ends GROUP BY ALL ORDER BY ALL
        """,
    )
    show(
        con,
        "ten departures before 6 or after 21 o'clock with no departure to the same next stop within 30 minutes in the draft, the lines with the most of them",
        f"""
        WITH names AS ({names})
        SELECT date + minute // 1440 AS date, printf('%02d:%02d', minute // 60 % 24, minute % 60) AS departure, a.name AS stop, line, line_key, b.name AS destination, CASE gap WHEN {NEVER} THEN NULL ELSE gap END AS minutes_to_the_draft, on_line
        FROM example LEFT JOIN names a USING (stop_number) LEFT JOIN names b ON b.stop_number = last_stop
        WHERE feed = (SELECT max(feed) FROM example) AND isodow(date) = 2
        QUALIFY row_number() OVER (PARTITION BY line_key ORDER BY example.date) = 1 ORDER BY on_line DESC, line_key LIMIT 10
        """,
    )


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser()
    parser.add_argument("work", type=Path, help="tables of load_gtfs.py")
    parser.add_argument("out", type=Path, help="tables of trip_tables.py and municipality_by_location.py")
    parser.add_argument("edition", help="boundaries that say which stops are in Switzerland")
    parser.add_argument("runs", nargs="+", help="draft:final:date,date,...")
    parser.add_argument("--file-day", action="store_true", help="take the day and the clock as the file writes them, and count repeated trips")
    arguments = parser.parse_args()
    con = duckdb.connect(config={"memory_limit": "1GB", "threads": 3, "temp_directory": str(arguments.out / "spill")})
    con.execute("CREATE TEMP TABLE hourly (feed TEXT, date DATE, place TEXT, mode TEXT, hour INT, n BIGINT, m0 BIGINT, m5 BIGINT, m15 BIGINT, m30 BIGINT, any15 BIGINT, fewer BIGINT)")
    con.execute("CREATE TEMP TABLE daily (feed TEXT, date DATE, place TEXT, mode TEXT, n BIGINT, fewer BIGINT)")
    con.execute("CREATE TEMP TABLE ends (feed TEXT, date DATE, stop_number INT, first_later INT, last_later INT)")
    con.execute("CREATE TEMP TABLE example (feed TEXT, date DATE, line TEXT, line_key TEXT, minute INT, stop_number INT, last_stop INT, gap INT, on_line INT)")
    for run in arguments.runs:
        draft, final, dates = run.split(":")
        dates = [dt.date.fromisoformat(date) for date in dates.split(",")]
        same_lines(con, arguments.out, draft, final)
        for side, feed in (("draft", draft), ("final", final)):
            calls(con, arguments.work, arguments.out, side, feed, dates, arguments.edition)
        for date in dates:
            for side in ("draft", "final"):
                departures(con, side, date, arguments.file_day)
            compare(con, final, date)
    last = arguments.runs[-1].split(":")[1]
    report(con, f"SELECT stop_number, min(stop_name) AS name FROM '{(arguments.work / last).as_posix()}/stops.parquet' GROUP BY 1")
