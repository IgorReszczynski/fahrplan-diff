import argparse
import datetime as dt
import sys
from pathlib import Path

import duckdb

FIXED = [(1, 1), (1, 2), (1, 6), (3, 1), (3, 19), (5, 1), (6, 23), (6, 29), (8, 1), (8, 15), (9, 22), (9, 25), (11, 1), (12, 8), (12, 24), (12, 25), (12, 26), (12, 31)]
AFTER_EASTER = [-2, 1, 39, 50, 60]


def easter(year):
    a, b, c = year % 19, year // 100, year % 100
    d = (19 * a + b - b // 4 - (b - (b + 8) // 25 + 1) // 3 + 15) % 30
    e = (32 + 2 * (b % 4) + 2 * (c // 4) - d - c % 4) % 7
    f = (a + 11 * d + 22 * e) // 451
    month, day = divmod(d + e - 7 * f + 114, 31)
    return dt.date(year, month, day + 1)


def nth_weekday(year, month, weekday, nth):
    first = dt.date(year, month, 1)
    return first + dt.timedelta((weekday - first.isoweekday()) % 7 + 7 * (nth - 1))


def holidays(year):
    days = {dt.date(year, month, day) for month, day in FIXED}
    days |= {easter(year) + dt.timedelta(offset) for offset in AFTER_EASTER}
    days.add(nth_weekday(year, 4, 4, 1))
    days.add(nth_weekday(year, 9, 7, 1) + dt.timedelta(4))
    days.add(nth_weekday(year, 9, 7, 3) + dt.timedelta(1))
    return days


def show(con, title, query):
    result = con.execute(query)
    print(f"\n{title}\n  {[column[0] for column in result.description]}")
    for row in result.fetchall():
        print(f"  {row}")


def days(con, out, feed, edition):
    base = (out / feed).as_posix()
    con.execute(
        f"""
        CREATE TEMP TABLE line AS
        SELECT line_key, line, mode, agency FROM '{base}/line.parquet' SEMI JOIN (
          SELECT line_key FROM '{base}/line_stop.parquet'
          JOIN (SELECT number AS stop_number, kind FROM '{(out / "boundaries").as_posix()}/place.parquet' WHERE source = '{feed}' AND edition = '{edition}') USING (stop_number)
          WHERE kind IN ('municipality', 'lake')
        ) USING (line_key)
        """
    )
    con.execute(f"CREATE TEMP TABLE date AS SELECT DISTINCT date, isodow(date) AS weekday, date - (isodow(date) - 1)::INT AS week FROM '{base}/active.parquet'")
    start, end = con.execute("SELECT min(date), max(date) FROM date").fetchone()
    closed = [(day,) for year in range(start.year, end.year + 1) for day in sorted(holidays(year))]
    con.execute("CREATE TEMP TABLE holiday (date DATE)")
    con.executemany("INSERT INTO holiday VALUES (?)", closed)
    con.execute(
        """
        CREATE TEMP TABLE plain_week AS
        SELECT week FROM date WHERE weekday <= 5 GROUP BY week HAVING count(*) = 5 AND count(*) FILTER (date IN (FROM holiday)) = 0
        """
    )
    con.execute(
        f"""
        CREATE TEMP TABLE service AS
        SELECT line_key, service_id, count(*) AS trips, sum(hash(fingerprint, coalesce(intervals, ''))::HUGEINT) AS content
        FROM '{base}/trip.parquet' SEMI JOIN line USING (line_key) GROUP BY ALL
        """
    )
    con.execute(
        f"""
        CREATE TEMP TABLE repeated AS
        WITH journey AS (
          SELECT line_key, fingerprint, coalesce(intervals, '') AS intervals, list(service_id) AS services FROM '{base}/trip.parquet' SEMI JOIN line USING (line_key) GROUP BY ALL HAVING count(*) > 1
        ),
        ran AS (
          SELECT line_key, fingerprint, intervals, date, count(*) AS n FROM (SELECT * EXCLUDE (services), unnest(services) AS service_id FROM journey) JOIN '{base}/active.parquet' USING (service_id)
          WHERE isodow(date) <= 5 GROUP BY ALL HAVING count(*) > 1
        )
        SELECT line_key, date, sum(n - 1)::BIGINT AS extra, sum((n - 1) * hash(fingerprint, intervals)::HUGEINT) AS extra_content FROM ran GROUP BY ALL
        """
    )
    con.execute(
        f"""
        CREATE TEMP TABLE line_day AS
        SELECT line_key, date, weekday, week, planned AS with_repeats, planned - coalesce(extra, 0) AS trips, content AS content_with_repeats, content - coalesce(extra_content, 0) AS content
        FROM (
          SELECT line_key, date, weekday, week, sum(trips)::BIGINT AS planned, sum(content) AS content
          FROM service JOIN '{base}/active.parquet' USING (service_id) JOIN date USING (date) WHERE weekday <= 5 GROUP BY ALL
        ) LEFT JOIN repeated USING (line_key, date)
        """
    )
    con.execute(
        """
        CREATE TEMP TABLE line_week AS
        SELECT line_key, week, week IN (FROM plain_week) AS plain, count(*) AS days_with_service, sum(trips) AS trips,
               count(*) = 5 AND count(DISTINCT content) = 1 AS equal, count(*) = 5 AND count(DISTINCT content_with_repeats) = 1 AS equal_with_repeats, count(*) = 5 AND count(DISTINCT trips) = 1 AS equal_number,
               count(*) FILTER (weekday <= 4) = 4 AND count(DISTINCT content) FILTER (weekday <= 4) = 1 AS monday_to_thursday_equal,
               CASE WHEN count(*) < 5 THEN max(trips) ELSE max(trips) - min(trips) END AS spread, max(trips) AS most
        FROM line_day GROUP BY line_key, week
        """
    )


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser()
    parser.add_argument("out", type=Path, help="tables of trip_tables.py and municipality_by_location.py")
    parser.add_argument("feed")
    parser.add_argument("edition", help="boundaries that say which lines stop in Switzerland")
    arguments = parser.parse_args()
    con = duckdb.connect(config={"memory_limit": "1GB", "threads": 3, "temp_directory": str(arguments.out / "spill")})
    days(con, arguments.out, arguments.feed, arguments.edition)
    con.execute(
        """
        CREATE TEMP TABLE line_result AS
        SELECT line_key, any_value(line) AS line, any_value(mode) AS mode, any_value(agency) AS agency, count(*) AS weeks, count(*) FILTER (equal) AS equal_weeks,
               count(*) FILTER (equal_number) AS equal_number_weeks, count(*) FILTER (equal_with_repeats) AS repeat_weeks, count(*) FILTER (monday_to_thursday_equal) AS monday_to_thursday_weeks, max(days_with_service) AS most_days, sum(trips)::BIGINT AS trips
        FROM line_week JOIN line USING (line_key) WHERE plain GROUP BY line_key
        """
    )
    con.execute("CREATE MACRO share_class(part, whole) AS CASE WHEN part = 0 THEN '1 in no week' WHEN part / whole < 0.5 THEN '2 under half' WHEN part / whole < 0.9 THEN '3 50 to 90 %' WHEN part < whole THEN '4 90 to 100 %' ELSE '5 in every week' END")
    show(con, "weeks", "SELECT count(DISTINCT week) AS weeks, count(DISTINCT week) FILTER (plain) AS without_a_holiday, min(week) FILTER (plain) AS first, max(week) FILTER (plain) AS last FROM line_week")
    show(con, "lines with a stop in Switzerland", "SELECT mode, count(*) AS n, count(*) FILTER (line_key IN (SELECT line_key FROM line_week)) AS on_weekdays, count(*) FILTER (line_key IN (SELECT line_key FROM line_week WHERE plain)) AS in_a_week_without_a_holiday FROM line GROUP BY 1 ORDER BY n DESC")
    show(
        con,
        "the same trip more than once on one weekday: same line, stops and times, sums over all dates",
        """
        SELECT agency, count(DISTINCT line_key) AS lines, count(DISTINCT date) AS dates, sum(extra)::BIGINT AS extra_trips, sum(extra) FILTER (isodow(date) = 5)::BIGINT AS on_fridays
        FROM repeated JOIN line USING (line_key) GROUP BY 1 ORDER BY extra_trips DESC, agency LIMIT 8
        """,
    )
    show(
        con,
        "in how many weeks without a holiday are Monday to Friday equal: same trips, stops and times",
        """
        SELECT share_class(equal_weeks, weeks) AS equal, count(*) AS lines, count(*) FILTER (mode = 'bus') AS bus, count(*) FILTER (mode = 'rail') AS rail, count(*) FILTER (mode = 'tram') AS tram,
               count(*) FILTER (mode = 'cable') AS cable, count(*) FILTER (mode NOT IN ('bus', 'rail', 'tram', 'cable')) AS other, sum(trips)::BIGINT AS trips
        FROM line_result GROUP BY 1 ORDER BY 1
        """,
    )
    show(
        con,
        "the same for bus, rail and tram with other definitions",
        """
        WITH d AS (
          SELECT 'same trips, stops and times' AS definition, equal_weeks AS part, weeks FROM line_result WHERE mode IN ('bus', 'rail', 'tram')
          UNION ALL SELECT 'same number of trips', equal_number_weeks, weeks FROM line_result WHERE mode IN ('bus', 'rail', 'tram')
          UNION ALL SELECT 'same trips, repeated rows counted', repeat_weeks, weeks FROM line_result WHERE mode IN ('bus', 'rail', 'tram')
          UNION ALL SELECT 'Monday to Thursday only', monday_to_thursday_weeks, weeks FROM line_result WHERE mode IN ('bus', 'rail', 'tram')
          UNION ALL SELECT 'all 52 weeks, holidays included', count(*) FILTER (equal), count(*) FROM line_week JOIN line USING (line_key) WHERE mode IN ('bus', 'rail', 'tram') GROUP BY line_key
        )
        SELECT definition, count(*) AS lines, count(*) FILTER (part = 0) AS in_no_week, count(*) FILTER (part > 0 AND part / weeks < 0.5) AS under_half,
               count(*) FILTER (part / weeks >= 0.5 AND part < weeks) AS half_and_more, count(*) FILTER (part = weeks) AS in_every_week
        FROM d GROUP BY 1 ORDER BY 1
        """,
    )
    show(
        con,
        "bus, rail and tram lines that are equal in no week: why",
        """
        SELECT CASE WHEN most_days < 5 THEN '1 never on all five days' WHEN monday_to_thursday_weeks = weeks THEN '2 only Friday differs, every week' WHEN monday_to_thursday_weeks > 0 THEN '3 only Friday differs, in some weeks'
                    WHEN equal_number_weeks = weeks THEN '4 same number, other times or stops' ELSE '5 Monday to Thursday differ too' END AS reason, count(*) AS lines, sum(trips)::BIGINT AS trips
        FROM line_result WHERE equal_weeks = 0 AND mode IN ('bus', 'rail', 'tram') GROUP BY 1 ORDER BY 1
        """,
    )
    show(
        con,
        "size of the difference per line and week without a holiday, bus, rail and tram: (most trips - fewest trips) / most trips",
        """
        SELECT CASE WHEN equal THEN '0 equal' WHEN spread = 0 THEN '1 same number, other times or stops' WHEN spread / most < 0.05 THEN '2 under 5 %' WHEN spread / most < 0.1 THEN '3 5 to 10 %'
                    WHEN spread / most < 0.25 THEN '4 10 to 25 %' WHEN days_with_service = 5 THEN '5 25 % and more' ELSE '6 no trip on a weekday' END AS difference, count(*) AS line_weeks, count(DISTINCT line_key) AS lines
        FROM line_week JOIN line USING (line_key) WHERE plain AND mode IN ('bus', 'rail', 'tram') GROUP BY 1 ORDER BY 1
        """,
    )
    show(
        con,
        "which weekday stands alone, line and week without a holiday, bus, rail and tram, service on all five days",
        """
        WITH same AS (SELECT line_key, week, weekday, count(*) OVER (PARTITION BY line_key, week, content) AS alike, count(*) OVER (PARTITION BY line_key, week) AS n FROM line_day WHERE week IN (FROM plain_week)),
        alone AS (SELECT line_key, week, any_value(weekday) FILTER (alike = 1) AS weekday, max(alike) AS largest FROM same WHERE n = 5 GROUP BY ALL)
        SELECT CASE largest WHEN 5 THEN 'none, all equal' WHEN 4 THEN ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'][weekday] ELSE 'more than one' END AS alone, count(*) AS line_weeks
        FROM alone JOIN line USING (line_key) WHERE mode IN ('bus', 'rail', 'tram') GROUP BY 1 ORDER BY line_weeks DESC
        """,
    )
    week = con.execute("SELECT max(week) FROM plain_week WHERE month(week) = 3").fetchone()[0]
    show(
        con,
        f"week of {week}: distinct trips (line, stops, times) by the number of weekdays on which they run",
        f"""
        WITH ran AS (
          SELECT line_key, fingerprint, count(DISTINCT date) AS days FROM '{(arguments.out / arguments.feed).as_posix()}/trip.parquet' JOIN '{(arguments.out / arguments.feed).as_posix()}/active.parquet' USING (service_id)
          WHERE date BETWEEN DATE '{week}' AND DATE '{week}' + 4 GROUP BY ALL
        )
        SELECT mode, count(*) AS trips, count(*) FILTER (days = 5) AS on_five_days, count(*) FILTER (days = 4) AS four, count(*) FILTER (days BETWEEN 2 AND 3) AS two_or_three, count(*) FILTER (days = 1) AS one
        FROM ran JOIN line USING (line_key) GROUP BY 1 ORDER BY trips DESC
        """,
    )
    show(
        con,
        f"week of {week}: trips that run on one weekday only, by weekday and start",
        f"""
        WITH ran AS (
          SELECT line_key, fingerprint, any_value(isodow(date)) AS weekday, any_value(first_dep) AS first_dep FROM '{(arguments.out / arguments.feed).as_posix()}/trip.parquet' JOIN '{(arguments.out / arguments.feed).as_posix()}/active.parquet' USING (service_id)
          WHERE date BETWEEN DATE '{week}' AND DATE '{week}' + 4 GROUP BY ALL HAVING count(DISTINCT date) = 1
        )
        SELECT ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'][weekday] AS weekday, count(*) AS trips, count(*) FILTER (first_dep < 20 * 3600) AS before_20, count(*) FILTER (first_dep BETWEEN 20 * 3600 AND 24 * 3600 - 1) AS from_20_to_24, count(*) FILTER (first_dep >= 24 * 3600) AS after_24
        FROM ran JOIN line USING (line_key) WHERE mode IN ('bus', 'rail', 'tram') GROUP BY ran.weekday ORDER BY ran.weekday
        """,
    )
    show(
        con,
        f"ten lines whose number of trips differs in the week of {week}, one per operator",
        f"""
        WITH w AS (
          SELECT line_key, list_transform([1, 2, 3, 4, 5], lambda d: coalesce(map(list(weekday), list(trips))[d], 0)) AS monday_to_friday FROM line_day WHERE week = DATE '{week}' GROUP BY 1
        )
        SELECT agency, line, line_key, monday_to_friday FROM w JOIN line USING (line_key)
        WHERE mode IN ('bus', 'rail', 'tram') AND list_min(monday_to_friday) > 0
        QUALIFY row_number() OVER (PARTITION BY agency ORDER BY list_max(monday_to_friday) - list_min(monday_to_friday) DESC, line_key) = 1
        ORDER BY list_max(monday_to_friday) - list_min(monday_to_friday) DESC, line_key LIMIT 10
        """,
    )
