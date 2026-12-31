import duckdb
import pytest
from small_feeds import A, B, C, D, gtfs_files, gtfs_trip, hrdf_files, hrdf_trip, load, packed, run

SERVICES = {"000001": "1111", "000002": "1000", "000003": "0100", "000004": "1100"}


def way(first, last, leaves):
    return [(first, None, leaves), (last, leaves + 10, None)]


def link(first, stop, second, service="000001"):
    return f"{first:06d} 000801 {stop} {second:06d} 000801 {service} {stop}    %"


@pytest.fixture
def measure(tmp_path):
    def count(trips, links, transfers):
        hrdf = [hrdf_trip(number, calls, service, line=line) for number, calls, service, line in trips]
        gtfs = [gtfs_trip(f"t{at}", str(number), calls, service, line=line) for at, (number, calls, service, line) in enumerate(trips)]
        rows = [(stop, stop, f"t{first}", f"t{second}", 4, service) for first, second, stop, service in transfers]
        results = load(tmp_path, packed(hrdf_files(hrdf, SERVICES, links=links)), packed(gtfs_files(gtfs, SERVICES, transfers=rows)))
        results.append(run("trip_links.py", tmp_path / "work", "hrdf", "gtfs"))
        for result in results:
            assert result.returncode == 0, result.stderr
        found = {}
        for feed in ("hrdf", "gtfs"):
            with duckdb.connect(str(tmp_path / "work" / f"links_{feed}.duckdb"), read_only=True) as con:
                pairs = con.execute("SELECT number_1, number_2, line_1 = line_2, shift, bit_count(days)::INT FROM used ORDER BY ALL").fetchall()
                forks = con.execute("SELECT kind, stop, count(*)::INT, max(others)::INT, min(far_stops)::INT FROM fork GROUP BY ALL ORDER BY ALL").fetchall()
                found[feed] = pairs, forks
        return found["hrdf"], found["gtfs"]

    return count


def test_a_link_counts_the_dates_that_both_trips_run(measure):
    trips = [(1, way(A, B, 600), "000001", "1"), (2, way(B, C, 612), "000004", "2")]
    hrdf, gtfs = measure(trips, [link(1, B, 2)], [(0, 1, B, "000001")])
    assert hrdf == gtfs == ([("1", "2", False, 0, 2)], [])


def test_a_split_needs_two_successors_on_the_same_date(measure):
    trips = [(1, way(A, B, 600), "000001", "1"), (2, way(B, C, 612), "000004", "1"), (3, way(B, D, 613), "000002", "2"), (4, way(B, D, 614), "000003", "2")]
    links = [link(1, B, 2), link(1, B, 3)]
    hrdf, gtfs = measure(trips, links, [(0, 1, B, "000001"), (0, 2, B, "000001")])
    assert hrdf == gtfs == ([("1", "2", True, 0, 2), ("1", "3", False, 0, 1)], [("split", B, 1, 2, 2)])


def test_successors_on_different_dates_are_no_split(measure):
    trips = [(1, way(A, B, 600), "000001", "1"), (3, way(B, D, 613), "000002", "2"), (4, way(B, D, 614), "000003", "2")]
    _, forks = measure(trips, [link(1, B, 3), link(1, B, 4)], [(0, 1, B, "000001"), (0, 2, B, "000001")])[0]
    assert forks == []


def test_a_join_has_two_predecessors(measure):
    trips = [(1, way(A, B, 600), "000001", "1"), (2, way(D, B, 595), "000004", "2"), (3, way(B, C, 615), "000001", "1")]
    hrdf, gtfs = measure(trips, [link(1, B, 3), link(2, B, 3)], [(0, 2, B, "000001"), (1, 2, B, "000001")])
    assert hrdf == gtfs == ([("1", "3", True, 0, 4), ("2", "3", False, 0, 2)], [("join", B, 2, 2, 2)])


def test_a_trip_after_midnight_belongs_to_the_next_date(measure):
    trips = [(1, way(A, B, 1425), "000002", "1"), (2, way(B, C, 5), "000003", "1")]
    hrdf, gtfs = measure(trips, [link(1, B, 2)], [(0, 1, B, "000001")])
    assert hrdf == gtfs == ([("1", "2", True, 1, 1)], [])


def test_a_number_used_twice_gives_no_link_into_the_past(measure):
    trips = [(1, way(A, B, 600), "000001", "1"), (2, way(B, C, 500), "000001", "1"), (2, way(B, C, 615), "000001", "1")]
    hrdf, _ = measure(trips, [link(1, B, 2)], [(0, 2, B, "000001")])
    assert hrdf == ([("1", "2", True, 0, 4)], [])
