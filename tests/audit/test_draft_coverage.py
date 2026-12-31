import subprocess
import sys
from pathlib import Path

import duckdb
import pytest

SCRIPT = Path(__file__).parents[2] / "audit" / "draft_coverage.py"
A, B, C, ABROAD = 8500001, 8500002, 8500003, 8000001


def at(trip, start):
    return (*trip, start)


def write_feed(folder, year, trips, frequencies=()):
    trips = [(*trip, 0)[:5] for trip in trips]
    folder.mkdir(parents=True)
    con = duckdb.connect()

    def table(name, columns, rows):
        con.execute(f"CREATE OR REPLACE TABLE t ({columns})")
        if rows:
            con.executemany(f"INSERT INTO t VALUES ({', '.join('?' * len(rows[0]))})", rows)
        con.execute(f"COPY t TO '{(folder / name).as_posix()}.parquet' (FORMAT parquet)")

    monday = {"2026": "2026-03-09", "2027": "2027-03-08"}[year]
    keys = sorted({(key, line) for key, line, *_ in trips})
    stops = sorted({stop for _, _, _, calls, _ in trips for stop in calls})
    table("agency", "agency_id TEXT, agency_name TEXT", [("1", "Bus AG")])
    table("routes", "route_id TEXT, agency_id TEXT, route_short_name TEXT, route_desc TEXT, route_type INT", [(f"{key}-j{year[2:]}-1", "1", line, "B", 700) for key, line in keys])
    table("trips", "trip_id TEXT, route_id TEXT, service_id TEXT", [(str(i), f"{key}-j{year[2:]}-1", service) for i, (key, _, service, *_) in enumerate(trips)])
    table("stops", "stop_id TEXT, stop_name TEXT, lat DOUBLE, lon DOUBLE, stop_number INT", [(str(stop), str(stop), 47.0, 8.0, stop) for stop in stops])
    table("stop_times", "trip_id TEXT, seq INT, stop_id TEXT, arr_s INT, dep_s INT, pickup_type TEXT, drop_off_type TEXT", [(str(i), n, str(stop), *[30000 + 60 * n + start] * 2, "0", "0") for i, (*_, calls, start) in enumerate(trips) for n, stop in enumerate(calls)])
    con.execute(f"COPY (SELECT s AS service_id, DATE '{monday}' AS start_date, DATE '{monday}' + 6 AS end_date, [1, 1, 1, 1, 1, 0, 0] AS runs FROM (VALUES ('week'), ('not tuesday')) v(s)) TO '{(folder / 'calendar').as_posix()}.parquet' (FORMAT parquet)")
    con.execute(f"COPY (SELECT 'not tuesday' AS service_id, DATE '{monday}' + 1 AS date, 2 AS exception_type) TO '{(folder / 'calendar_dates').as_posix()}.parquet' (FORMAT parquet)")
    if frequencies:
        table("frequencies", "trip_id TEXT, start_time TEXT, end_time TEXT, headway_secs TEXT, exact_times TEXT", frequencies)


@pytest.fixture
def measure(tmp_path):
    def run(old, draft, final, period="2026-03-10:2027-03-09", frequencies=(), journeys=False):
        write_feed(tmp_path / "old", "2026", old)
        write_feed(tmp_path / "draft", "2027", draft, frequencies)
        write_feed(tmp_path / "final", "2027", final, frequencies)
        what = "--journeys" if journeys else period
        done = subprocess.run([sys.executable, "-I", str(SCRIPT), str(tmp_path), "old", "draft", "final", what], capture_output=True, text=True)
        assert done.returncode == 0, done.stderr
        if journeys:
            columns = "line_key, line, mode, swiss_stop, old_journeys, draft_journeys, final_journeys"
            return duckdb.sql(f"SELECT {columns} FROM '{(tmp_path / 'coverage' / 'old_draft_final').as_posix()}/journeys.parquet' ORDER BY 1").fetchall()
        label = "year" if period == "year" else period.split(":")[1]
        rows = duckdb.sql(f"SELECT line_key, in_draft, old_n, announced, not_real, lost, not_announced FROM '{(tmp_path / 'coverage' / 'old_draft_final').as_posix()}/lines_{label}.parquet'").fetchall()
        return {row[0]: row[1:] for row in rows}

    return run


def test_a_loss_that_came_differs_from_one_that_did_not(measure):
    trip = ("92-1", "1", "week", [A, B, C])
    other = ("92-2", "2", "week", [A, B])
    result = measure(old=[trip, at(trip, 600), other, at(other, 600)], draft=[trip, other], final=[trip, at(trip, 600), other])
    assert result["92-1"] == (True, 4, 2, 2, 0, 0)
    assert result["92-2"] == (True, 2, 1, 0, 1, 0)


def test_equal_numbers_in_two_regions_stay_two_lines(measure):
    near = ("96-1", "520", "week", [A, B])
    far = ("96-2", "520", "week", [B, C])
    result = measure(old=[near, far], draft=[near], final=[near, far])
    assert result["96-1"] == (True, 1, 0, 0, 0, 0)
    assert result["96-2"][0] is False


def test_a_line_with_a_new_key_is_no_loss(measure):
    before = ("92-2-A", "2", "week", [A, B, C])
    after = ("92-2-O", "2", "week", [A, B, C])
    assert measure(old=[before], draft=[before], final=[after])["92-2-A"] == (True, 2, 0, 0, 0, 0)


def test_a_frequency_counts_every_run(measure):
    trip = ("93-1", "PB", "week", [A, B])
    result = measure(old=[at(trip, 600 * n) for n in range(6)], draft=[trip], final=[trip], frequencies=[("0", "08:00:00", "09:00:00", "600", "0")])
    assert result["93-1"] == (True, 6, 0, 0, 0, 0)


def test_exceptions_and_stops_abroad_are_left_out(measure):
    away = ("92-1", "1", "week", [A, B, ABROAD, C])
    sometimes = ("92-1", "1", "not tuesday", [A, B])
    result = measure(old=[away, sometimes], draft=[away], final=[away])
    assert result["92-1"] == (True, 2, 0, 0, 0, 0)


def test_the_year_counts_days(measure):
    always = ("92-1", "1", "week", [A, B])
    sometimes = ("92-1", "1", "not tuesday", [A, B])
    result = measure(old=[always], draft=[sometimes], final=[always], period="year")
    assert result["92-1"] == (True, 5, 1, 1, 0, 0)


def test_a_trip_that_is_twice_in_a_file_counts_once(measure):
    trip = ("92-1", "1", "week", [A, B, C])
    assert measure(old=[trip, trip, trip], draft=[trip, trip], final=[trip])["92-1"] == (True, 2, 0, 0, 0, 0)


def test_a_repeated_trip_does_not_hide_a_loss(measure):
    trip = ("92-1", "1", "week", [A, B])
    result = measure(old=[trip, at(trip, 600)], draft=[trip, trip], final=[trip, at(trip, 600)])
    assert result["92-1"] == (True, 2, 1, 1, 0, 0)


def test_a_repeated_trip_counts_on_the_dates_of_either_copy(measure):
    week = ("92-1", "1", "week", [A, B])
    part = ("92-1", "1", "not tuesday", [A, B])
    assert measure(old=[week, part], draft=[part, part], final=[week], period="year")["92-1"] == (True, 5, 1, 1, 0, 0)


def test_trips_at_other_times_are_no_repeats(tmp_path):
    trip = ("92-1", "1", "week", [A, B])
    write_feed(tmp_path / "old", "2026", [trip, trip])
    write_feed(tmp_path / "draft", "2027", [trip, trip])
    write_feed(tmp_path / "final", "2027", [trip, at(trip, 600)])
    done = subprocess.run([sys.executable, "-I", str(SCRIPT), str(tmp_path), "old", "draft", "final", "--journeys", "year"], capture_output=True, text=True)
    assert done.returncode == 0, done.stderr
    folder = (tmp_path / "coverage" / "old_draft_final").as_posix()
    assert duckdb.sql(f"SELECT old_journeys, draft_journeys, final_journeys FROM '{folder}/journeys.parquet'").fetchall() == [(5, 5, 10)]
    assert duckdb.sql(f"SELECT sum(old_n), sum(draft_n), sum(final_n) FROM '{folder}/stops_year.parquet'").fetchall() == [(5, 5, 10)]


def test_a_joined_line_keeps_its_name_and_mode(measure):
    before = ("92-2-O", "2", "week", [A, B, C])
    after = ("92-2-A", "2", "week", [A, B, C])
    assert measure(old=[before], draft=[("92-9", "9", "week", [A, B])], final=[after], journeys=True) == [("92-2-A", "2", "bus", True, 5, None, 5)]


def test_a_line_abroad_is_no_swiss_line(measure):
    abroad = ("93-1", "1", "week", [ABROAD, ABROAD + 1])
    across = ("93-2", "2", "week", [ABROAD, A])
    result = measure(old=[abroad, across], draft=[across], final=[abroad, across], journeys=True)
    assert [(row[0], row[3]) for row in result] == [("93-1", False), ("93-2", True)]


def test_an_example_has_no_other_departure_nearby_in_the_draft(tmp_path):
    missing = ("92-1", "1", "week", [A, B])
    replaced = ("92-2", "2", "week", [C, B])
    kept = [("92-1", "1", "week", [B, ABROAD]), ("92-2", "2", "week", [B, ABROAD])]
    write_feed(tmp_path / "old", "2026", [missing, replaced, *kept])
    write_feed(tmp_path / "draft", "2027", [*kept, ("92-3", "3", "week", [C, A])])
    write_feed(tmp_path / "final", "2027", [missing, replaced, *kept])
    done = subprocess.run([sys.executable, "-I", str(SCRIPT), str(tmp_path), "old", "draft", "final", "--examples", "2026-03-10:2027-03-09"], capture_output=True, text=True)
    assert done.returncode == 0, done.stderr
    assert done.stdout.splitlines() == [f"('1', '92-1', 1, 8, 20, '{A}', '{B}', None)"]
