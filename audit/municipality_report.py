import argparse
import sys
from pathlib import Path

import duckdb


def show(con, title, query):
    result = con.execute(query)
    print(f"\n{title}\n  {[column[0] for column in result.description]}")
    for row in result.fetchall():
        print(f"  {row}")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser()
    parser.add_argument("out", type=Path, help="folder with the output of municipality_by_location.py")
    parser.add_argument("feed", help="timetable whose stations count as served")
    parser.add_argument("edition", help="newest boundaries")
    arguments = parser.parse_args()
    folder = (arguments.out / "boundaries").as_posix()
    con = duckdb.connect(config={"memory_limit": "1GB", "threads": 3})
    for table in ("place", "region", "register"):
        con.execute(f"CREATE VIEW {table} AS FROM '{folder}/{table}.parquet'")
    con.execute(
        """
        CREATE TEMP TABLE pair AS
        SELECT edition, p.number, r.name, r.is_stop, r.country, r.bfs AS register_bfs, r.municipality AS register_name, p.bfs, p.municipality, p.kind, p.boundary_m
        FROM place p JOIN register r USING (number) WHERE source = 'register'
        """
    )
    show(
        con,
        "register and location, by edition: points of the register with a coordinate",
        """
        SELECT edition, kind, count(*) AS points, count(*) FILTER (is_stop) AS stops, count(register_bfs) AS with_a_number, count(*) FILTER (register_bfs = bfs) AS same,
               count(*) FILTER (register_bfs IS DISTINCT FROM bfs) AS different, count(*) FILTER (register_bfs IS DISTINCT FROM bfs AND is_stop) AS different_stops
        FROM pair GROUP BY ALL ORDER BY ALL
        """,
    )
    show(con, "register points without a coordinate", "SELECT country, count(*) AS n, count(bfs) AS with_a_number FROM register WHERE east IS NULL GROUP BY 1 ORDER BY n DESC")
    show(con, "country in the register against the kind of region, newest edition", f"SELECT country, kind, count(*) AS n FROM pair WHERE edition = '{arguments.edition}' AND (kind <> 'abroad' OR country IN ('CH', 'LI')) GROUP BY ALL ORDER BY n DESC")
    show(con, "points that the register places in Switzerland or Liechtenstein, and the boundaries abroad", f"SELECT number, name, country, is_stop FROM pair WHERE edition = '{arguments.edition}' AND kind = 'abroad' AND country IN ('CH', 'LI') ORDER BY number")
    show(
        con,
        "all differences, grouped: does the number of the register still exist in that edition?",
        """
        SELECT p.edition, register_bfs, register_name, p.bfs, p.municipality, count(*) AS points, count(*) FILTER (is_stop) AS stops, bool_or(r.bfs IS NOT NULL) AS number_still_exists
        FROM pair p LEFT JOIN region r ON r.edition = p.edition AND r.bfs = register_bfs WHERE register_bfs IS DISTINCT FROM p.bfs GROUP BY ALL ORDER BY number_still_exists DESC, points DESC, register_bfs
        """,
    )
    show(
        con,
        "differences that no merger explains",
        """
        SELECT p.edition, number, name, register_name, p.municipality, round(o.boundary_m, 1) AS metres_to_the_old_boundary
        FROM pair p JOIN region r ON r.edition = p.edition AND r.bfs = register_bfs JOIN (SELECT number, min(edition) AS first, arg_min(boundary_m, edition) AS boundary_m FROM pair GROUP BY 1) o USING (number)
        WHERE register_bfs IS DISTINCT FROM p.bfs ORDER BY number
        """,
    )
    show(
        con,
        "all differences, one row per point",
        "SELECT edition, number, name, is_stop, register_bfs, register_name, bfs, municipality FROM pair WHERE register_bfs IS DISTINCT FROM bfs ORDER BY edition, register_bfs, number",
    )
    show(
        con,
        "coordinates of the timetable files against coordinates of the register, same boundaries",
        f"""
        SELECT t.source, t.kind, count(*) AS stations, count(r.number) AS in_the_register, count(*) FILTER (r.number IS NOT NULL AND t.bfs IS DISTINCT FROM r.bfs) AS other_municipality
        FROM place t LEFT JOIN place r ON r.source = 'register' AND r.edition = t.edition AND r.number = t.number
        WHERE t.source <> 'register' AND t.edition = '{arguments.edition}' GROUP BY ALL ORDER BY ALL
        """,
    )
    show(
        con,
        "stations whose two coordinates lie in different municipalities",
        f"""
        SELECT t.source, t.number, g.name, t.municipality AS timetable, r.municipality AS register, round(t.boundary_m, 1) AS metres_timetable, round(r.boundary_m, 1) AS metres_register
        FROM place t JOIN place r ON r.source = 'register' AND r.edition = t.edition AND r.number = t.number JOIN register g ON g.number = t.number
        WHERE t.source LIKE 'final%' AND t.edition = '{arguments.edition}' AND t.bfs IS DISTINCT FROM r.bfs ORDER BY t.source DESC, t.number
        """,
    )
    show(
        con,
        f"stations of {arguments.feed} by the distance to the closest boundary of a municipality, lake or country",
        f"""
        SELECT limit_m, count(*) FILTER (kind = 'municipality') AS stations, count(*) FILTER (kind = 'municipality' AND boundary_m <= limit_m) AS closer, count(*) FILTER (kind = 'liechtenstein' AND boundary_m <= limit_m) AS liechtenstein,
               count(*) FILTER (kind = 'lake' AND boundary_m <= limit_m) AS lake
        FROM place, (VALUES (1), (5), (10), (20), (40), (100), (200)) v(limit_m) WHERE source = '{arguments.feed}' AND edition = '{arguments.edition}' GROUP BY 1 ORDER BY 1
        """,
    )
    show(con, "stations in a lake or an enclave", f"SELECT source, kind, number, g.name, p.municipality, round(boundary_m, 1) AS metres FROM place p JOIN register g USING (number) WHERE source = '{arguments.feed}' AND edition = '{arguments.edition}' AND kind IN ('lake', 'enclave', 'shared area') ORDER BY ALL")
