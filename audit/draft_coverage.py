import argparse
import datetime as dt
import sys
from pathlib import Path

import duckdb

LINE_KEY = "regexp_replace(route_id, '-j[0-9]{2}-[0-9]+$', '')"

SWISS_STOPS = "8500000 AND 8599999"

QUIET_MINUTES = 15

MODE = """
CASE
  WHEN route_type BETWEEN 100 AND 199 OR route_type = 2 THEN 'rail'
  WHEN route_type BETWEEN 700 AND 799 OR route_type = 3 THEN 'bus'
  WHEN route_type BETWEEN 900 AND 999 OR route_type = 0 THEN 'tram'
  WHEN route_type BETWEEN 1000 AND 1099 OR route_type = 4 THEN 'ship'
  WHEN route_type BETWEEN 1300 AND 1499 OR route_type IN (6, 7) THEN 'cable'
  ELSE 'other'
END
"""


def seconds(column):
    return f"(split_part({column}, ':', 1)::INT * 3600 + split_part({column}, ':', 2)::INT * 60 + split_part({column}, ':', 3)::INT)"


def lines(con, bases):
    for name, base in bases.items():
        con.execute(
            f"""
            CREATE OR REPLACE TEMP TABLE {name}_line AS
            SELECT {LINE_KEY} AS line_key, route_short_name AS line, {MODE} AS mode, agency_name AS agency
            FROM '{base}/routes.parquet' JOIN '{base}/agency.parquet' USING (agency_id)
            """
        )
        con.execute(
            f"""
            CREATE OR REPLACE TEMP TABLE {name}_line_stop AS
            SELECT DISTINCT {LINE_KEY} AS line_key, stop_number
            FROM '{base}/stop_times.parquet'
            JOIN '{base}/trips.parquet' USING (trip_id)
            JOIN '{base}/routes.parquet' USING (route_id)
            JOIN '{base}/stops.parquet' USING (stop_id)
            """
        )
    con.execute("CREATE OR REPLACE TEMP TABLE successor (feed TEXT, old_key TEXT, new_key TEXT, stops INT, shared INT)")
    for name in bases:
        if name == "old":
            continue
        con.execute(
            f"""
            INSERT INTO successor
            WITH gone AS (SELECT * FROM old_line ANTI JOIN {name}_line USING (line_key)),
            fresh AS (SELECT * FROM {name}_line ANTI JOIN old_line USING (line_key)),
            size AS (SELECT line_key, count(*) AS stops FROM old_line_stop GROUP BY 1),
            candidate AS (
              SELECT gone.line_key AS old_key, n.line_key AS new_key, count(*) AS shared
              FROM gone
              JOIN fresh n ON n.line = gone.line AND n.mode = gone.mode
              JOIN old_line_stop a ON a.line_key = gone.line_key
              JOIN {name}_line_stop b ON b.line_key = n.line_key AND b.stop_number = a.stop_number
              GROUP BY ALL
            )
            SELECT '{name}', old_key, new_key, stops, shared
            FROM candidate JOIN size ON size.line_key = old_key
            QUALIFY row_number() OVER (PARTITION BY old_key ORDER BY shared DESC, new_key) = 1
            """
        )
    parent = {}

    def root(key):
        while parent.setdefault(key, key) != key:
            key = parent[key]
        return key

    for old_key, new_key in con.execute("SELECT DISTINCT old_key, new_key FROM successor ORDER BY ALL").fetchall():
        first, second = sorted((root(old_key), root(new_key)))
        parent[second] = first
    con.execute("CREATE OR REPLACE TEMP TABLE same_line (line_key TEXT, joined_key TEXT)")
    moved = [(key, root(key)) for key in parent if root(key) != key]
    if moved:
        con.executemany("INSERT INTO same_line VALUES (?, ?)", moved)


def repeated_trips(con, bases):
    for name, base in bases.items():
        frequencies = f"{base}/frequencies.parquet"
        single = f"ANTI JOIN '{frequencies}' USING (trip_id)" if Path(frequencies).exists() else ""
        con.execute(
            f"""
            CREATE OR REPLACE TEMP TABLE {name}_twin AS
            WITH timed AS (
              SELECT trip_id, count(*) AS calls, sum(hash(stop_number, dep_s)) AS content
              FROM '{base}/stop_times.parquet' JOIN '{base}/stops.parquet' USING (stop_id) {single}
              GROUP BY trip_id
            )
            SELECT trip_id, service_id, coalesce(joined_key, k.line_key) AS line_key,
                   min(trip_id) OVER same AS kept_id
            FROM (SELECT trip_id, service_id, {LINE_KEY} AS line_key FROM '{base}/trips.parquet') k
            JOIN timed USING (trip_id)
            LEFT JOIN same_line ON same_line.line_key = k.line_key
            WINDOW same AS (PARTITION BY coalesce(joined_key, k.line_key), calls, content)
            QUALIFY count(*) OVER same > 1
            """
        )


def extra_days(con, name, base, date):
    first, days = con.execute(
        f"""
        SELECT min(date), date_diff('day', min(date), max(date))
        FROM (
          SELECT unnest([start_date, end_date]) AS date FROM '{base}/calendar.parquet'
          UNION ALL SELECT date FROM '{base}/calendar_dates.parquet'
        )
        """
    ).fetchone()
    return f"""
      SELECT kept_id AS trip_id, any_value(line_key) AS line_key, sum(bit_count(dates)) - bit_count(bit_or(dates)) AS extra
      FROM {name}_twin
      JOIN (
        SELECT service_id, bitstring_agg(date_diff('day', DATE '{first}', date), 0, {days}) AS dates
        FROM ({active_dates(base, date)}) GROUP BY service_id
      ) USING (service_id)
      GROUP BY kept_id
      HAVING extra > 0
    """


def active_dates(base, date):
    if date is None:
        planned = (
            "SELECT service_id, unnest(range(start_date::TIMESTAMP, end_date::TIMESTAMP + INTERVAL 1 DAY, INTERVAL 1 DAY))::DATE AS date, runs "
            f"FROM '{base}/calendar.parquet'"
        )
        only = ""
    else:
        planned = f"SELECT service_id, DATE '{date}' AS date, runs FROM '{base}/calendar.parquet' WHERE DATE '{date}' BETWEEN start_date AND end_date"
        only = f"date = DATE '{date}' AND"
    exceptions = f"SELECT service_id, date FROM '{base}/calendar_dates.parquet' WHERE {only} exception_type ="
    return f"""
      SELECT service_id, date FROM ({planned}) WHERE runs[isodow(date)] = 1
      EXCEPT {exceptions} 2
      UNION {exceptions} 1
    """


def active_days(base, date):
    return f"SELECT service_id, count(*) AS days FROM ({active_dates(base, date)}) GROUP BY service_id"


def departures(con, base, date, table):
    frequencies = f"{base}/frequencies.parquet"
    repeats = (
        f"SELECT trip_id, sum(ceil(({seconds('end_time')} - {seconds('start_time')}) / headway_secs::INT))::BIGINT AS runs "
        f"FROM '{frequencies}' GROUP BY 1"
        if Path(frequencies).exists()
        else "SELECT NULL::VARCHAR AS trip_id, NULL::BIGINT AS runs WHERE false"
    )
    con.execute(
        f"""
        CREATE OR REPLACE TEMP TABLE {table} AS
        WITH active AS ({active_days(base, date)}),
        repeats AS ({repeats}),
        twins AS ({extra_days(con, table, base, date)}),
        running AS (
          SELECT trip_id, coalesce(joined_key, k.line_key) AS line_key, mode, coalesce(repeats.runs, 1) * days - coalesce(twins.extra, 0) AS weight
          FROM (
            SELECT trip_id, {LINE_KEY} AS line_key, {MODE} AS mode, days
            FROM '{base}/trips.parquet'
            JOIN active USING (service_id)
            JOIN '{base}/routes.parquet' USING (route_id)
          ) k
          LEFT JOIN same_line ON same_line.line_key = k.line_key
          LEFT JOIN repeats USING (trip_id)
          LEFT JOIN twins USING (trip_id)
        ),
        calls AS (
          SELECT line_key, mode, stop_number, pickup_type, weight,
                 lead(stop_number) OVER (PARTITION BY trip_id ORDER BY seq) AS next_number
          FROM '{base}/stop_times.parquet'
          JOIN running USING (trip_id)
          JOIN '{base}/stops.parquet' USING (stop_id)
        )
        SELECT line_key, stop_number, next_number, any_value(mode) AS mode, sum(weight) AS n
        FROM calls
        WHERE next_number IS NOT NULL AND coalesce(pickup_type, '0') <> '1' AND stop_number BETWEEN {SWISS_STOPS}
        GROUP BY line_key, stop_number, next_number
        """
    )


def journeys(con, bases, target):
    for name, base in bases.items():
        con.execute(
            f"""
            CREATE OR REPLACE TEMP TABLE {name}_year AS
            WITH active AS ({active_dates(base, None)}),
            twins AS (SELECT line_key, sum(extra) AS extra FROM ({extra_days(con, name, base, None)}) GROUP BY 1),
            service_line AS (
              SELECT coalesce(joined_key, k.line_key) AS line_key, service_id, count(*) AS trips
              FROM (
                SELECT {LINE_KEY} AS line_key, service_id
                FROM '{base}/trips.parquet' JOIN '{base}/routes.parquet' USING (route_id)
              ) k
              LEFT JOIN same_line ON same_line.line_key = k.line_key
              GROUP BY ALL
            )
            SELECT line_key, count(DISTINCT date) AS days, (sum(trips) - coalesce(any_value(extra), 0))::BIGINT AS journeys
            FROM service_line JOIN active USING (service_id) LEFT JOIN twins USING (line_key)
            GROUP BY line_key
            """
        )
    con.execute(
        f"""
        COPY (
          WITH swiss AS (SELECT DISTINCT line_key FROM old_line_stop WHERE stop_number BETWEEN {SWISS_STOPS}),
          names AS (
            SELECT coalesce(joined_key, l.line_key) AS line_key, min(agency) AS agency, min(line) AS line, min(mode) AS mode,
                   bool_or(l.line_key IN (FROM swiss)) AS swiss_stop
            FROM old_line l LEFT JOIN same_line ON same_line.line_key = l.line_key
            GROUP BY 1
          )
          SELECT line_key, agency, line, mode, swiss_stop,
                 o.days AS old_days, o.journeys AS old_journeys,
                 d.days AS draft_days, d.journeys AS draft_journeys,
                 f.days AS final_days, f.journeys AS final_journeys
          FROM old_year o
          JOIN names USING (line_key)
          LEFT JOIN draft_year d USING (line_key)
          LEFT JOIN final_year f USING (line_key)
          ORDER BY line_key
        ) TO '{target}' (FORMAT parquet)
        """
    )


def examples(con, bases, dates):
    for name, base in bases.items():
        con.execute(
            f"""
            CREATE OR REPLACE TEMP TABLE {name}_minute AS
            WITH active AS ({active_days(base, dates[name])}),
            calls AS (
              SELECT coalesce(joined_key, k.line_key) AS line_key, line, mode, stop_number, stop_name, dep_s // 60 AS minute, pickup_type,
                     lead(stop_number) OVER trip AS next_number,
                     last_value(stop_name) OVER (trip ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING) AS destination
              FROM '{base}/stop_times.parquet'
              JOIN (
                SELECT trip_id, {LINE_KEY} AS line_key, route_short_name AS line, {MODE} AS mode
                FROM '{base}/trips.parquet' JOIN active USING (service_id) JOIN '{base}/routes.parquet' USING (route_id)
              ) k USING (trip_id)
              LEFT JOIN same_line ON same_line.line_key = k.line_key
              JOIN '{base}/stops.parquet' USING (stop_id)
              WINDOW trip AS (PARTITION BY trip_id ORDER BY seq)
            )
            SELECT * EXCLUDE (next_number, pickup_type) FROM calls
            WHERE next_number IS NOT NULL AND coalesce(pickup_type, '0') <> '1' AND stop_number BETWEEN {SWISS_STOPS}
            """
        )
    return con.execute(
        f"""
        WITH covered AS (
          SELECT coalesce(joined_key, l.line_key) AS line_key
          FROM draft_line l LEFT JOIN same_line ON same_line.line_key = l.line_key
        ),
        kept AS (
          SELECT DISTINCT f.* FROM final_minute f
          SEMI JOIN old_minute o USING (line_key, stop_number, minute)
          SEMI JOIN covered USING (line_key)
          WHERE f.mode IN ('bus', 'rail', 'tram')
        ),
        drafted AS (SELECT DISTINCT stop_number, minute FROM draft_minute),
        gap AS (
          SELECT k.*, least(k.minute - before.minute, after.minute - k.minute) AS minutes_to_the_next_in_the_draft
          FROM kept k
          ASOF LEFT JOIN drafted before ON before.stop_number = k.stop_number AND before.minute <= k.minute
          ASOF LEFT JOIN drafted after ON after.stop_number = k.stop_number AND after.minute >= k.minute
        ),
        alone AS (
          SELECT *, count(*) OVER (PARTITION BY line_key) AS on_this_line FROM gap
          WHERE coalesce(minutes_to_the_next_in_the_draft, 1440) > {QUIET_MINUTES}
        )
        SELECT line, line_key, on_this_line, minute // 60 AS hour, minute % 60 AS minute, stop_name, destination, minutes_to_the_next_in_the_draft
        FROM alone
        QUALIFY row_number() OVER (
          PARTITION BY line_key ORDER BY minutes_to_the_next_in_the_draft DESC NULLS FIRST, alone.minute, stop_number, destination
        ) = 1
        ORDER BY on_this_line DESC, line_key
        LIMIT 10
        """
    ).fetchall()


def compare(con, bases, dates, target, stops_target, label):
    for name, base in bases.items():
        departures(con, base, dates[name], name)
    con.execute(
        f"""
        COPY (
          WITH covered AS (
            SELECT DISTINCT coalesce(joined_key, l.line_key) AS line_key
            FROM draft_line l LEFT JOIN same_line ON same_line.line_key = l.line_key
          ),
          calls AS (
            SELECT line_key, stop_number, n AS old_n, 0 AS draft_n, 0 AS final_n FROM old
            UNION ALL SELECT line_key, stop_number, 0, n, 0 FROM draft
            UNION ALL SELECT line_key, stop_number, 0, 0, n FROM final
          )
          SELECT stop_number, line_key, line_key IN (FROM covered) AS in_draft,
                 sum(old_n)::BIGINT AS old_n, sum(draft_n)::BIGINT AS draft_n, sum(final_n)::BIGINT AS final_n
          FROM calls GROUP BY ALL ORDER BY ALL
        ) TO '{stops_target}' (FORMAT parquet)
        """
    )
    con.execute(
        f"""
        COPY (
          WITH covered AS (
            SELECT DISTINCT coalesce(joined_key, l.line_key) AS line_key
            FROM draft_line l LEFT JOIN same_line ON same_line.line_key = l.line_key
          ),
          names AS (
            SELECT coalesce(joined_key, l.line_key) AS line_key, min(agency) AS agency, min(line) AS line
            FROM old_line l LEFT JOIN same_line ON same_line.line_key = l.line_key
            GROUP BY 1
          ),
          to_next_stop AS (
            SELECT line_key, any_value(old.mode) AS mode, sum(old.n) AS old_n,
                   sum(greatest(old.n - coalesce(draft.n, 0), 0)) AS announced,
                   sum(greatest(least(old.n, coalesce(final.n, 0)) - coalesce(draft.n, 0), 0)) AS not_real,
                   sum(greatest(old.n - coalesce(final.n, 0), 0)) AS lost,
                   sum(greatest(least(old.n, coalesce(draft.n, 0)) - coalesce(final.n, 0), 0)) AS not_announced
            FROM old
            LEFT JOIN draft USING (line_key, stop_number, next_number)
            LEFT JOIN final USING (line_key, stop_number, next_number)
            GROUP BY line_key
          ),
          old_stop AS (SELECT line_key, stop_number, sum(n) AS n FROM old GROUP BY ALL),
          draft_stop AS (SELECT line_key, stop_number, sum(n) AS n FROM draft GROUP BY ALL),
          final_stop AS (SELECT line_key, stop_number, sum(n) AS n FROM final GROUP BY ALL),
          at_stop AS (
            SELECT line_key,
                   sum(greatest(o.n - coalesce(d.n, 0), 0)) AS stop_announced,
                   sum(greatest(least(o.n, coalesce(f.n, 0)) - coalesce(d.n, 0), 0)) AS stop_not_real,
                   sum(greatest(o.n - coalesce(f.n, 0), 0)) AS stop_lost,
                   sum(greatest(least(o.n, coalesce(d.n, 0)) - coalesce(f.n, 0), 0)) AS stop_not_announced
            FROM old_stop o
            LEFT JOIN draft_stop d USING (line_key, stop_number)
            LEFT JOIN final_stop f USING (line_key, stop_number)
            GROUP BY line_key
          )
          SELECT '{label}' AS period,
                 line_key, agency, line, mode, line_key IN (FROM covered) AS in_draft,
                 old_n::BIGINT AS old_n, announced::BIGINT AS announced, not_real::BIGINT AS not_real,
                 lost::BIGINT AS lost, not_announced::BIGINT AS not_announced,
                 stop_announced::BIGINT AS stop_announced, stop_not_real::BIGINT AS stop_not_real,
                 stop_lost::BIGINT AS stop_lost, stop_not_announced::BIGINT AS stop_not_announced
          FROM to_next_stop JOIN at_stop USING (line_key) JOIN names USING (line_key)
          ORDER BY line_key
        ) TO '{target}' (FORMAT parquet)
        """
    )


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser()
    parser.add_argument("work", type=Path)
    parser.add_argument("old")
    parser.add_argument("draft")
    parser.add_argument("final")
    parser.add_argument("dates", nargs="*", help="old date:new date, or year")
    parser.add_argument("--journeys", action="store_true", help="count journeys per line and year")
    parser.add_argument("--examples", action="store_true", help=f"list departures that only the draft lacks, with no other within {QUIET_MINUTES} minutes")
    arguments = parser.parse_args()
    con = duckdb.connect(
        config={"memory_limit": "2GB", "threads": 4, "temp_directory": str(arguments.work / "spill")}
    )
    folder = arguments.work / "coverage" / f"{arguments.old}_{arguments.draft}_{arguments.final}"
    folder.mkdir(parents=True, exist_ok=True)
    bases = {name: (arguments.work / getattr(arguments, name)).as_posix() for name in ("old", "draft", "final")}
    lines(con, bases)
    repeated_trips(con, bases)
    con.execute(f"COPY successor TO '{(folder / 'successor.csv').as_posix()}' (HEADER)")
    if arguments.journeys:
        journeys(con, bases, (folder / "journeys.parquet").as_posix())
    for pair in arguments.dates:
        if pair == "year":
            stops_target = (folder / "stops_year.parquet").as_posix()
            target = (folder / "lines_year.parquet").as_posix()
            compare(con, bases, dict.fromkeys(bases), target, stops_target, "year")
            print(target, con.execute(f"SELECT count(*), sum(old_n) FROM '{target}'").fetchone(), flush=True)
            continue
        old_date, new_date = (dt.date.fromisoformat(part) for part in pair.split(":"))
        if old_date.isoweekday() != new_date.isoweekday():
            raise SystemExit(f"{pair}: different weekdays")
        if arguments.examples:
            for example in examples(con, bases, {"old": old_date, "draft": new_date, "final": new_date}):
                print(example)
            continue
        target = (folder / f"lines_{new_date}.parquet").as_posix()
        stops_target = (folder / f"stops_{new_date}.parquet").as_posix()
        compare(con, bases, {"old": old_date, "draft": new_date, "final": new_date}, target, stops_target, str(new_date))
        print(target, con.execute(f"SELECT count(*), sum(old_n) FROM '{target}'").fetchone(), flush=True)
