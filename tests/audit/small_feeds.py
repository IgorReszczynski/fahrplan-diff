import csv
import hashlib
import io
import json
import subprocess
import sys
import zipfile
from pathlib import Path

AUDIT = Path(__file__).parents[2] / "audit"
A, B, C, D = 8500001, 8500002, 8500003, 8500009
DAYS = ["20271030", "20271031", "20271101", "20271102"]
NAMES = {A: "Zürich Süd", B: "Berg", C: "Tal", D: "Weit weg"}


def pad(text):
    return f"{text:<59}%"


def clock(minute, allowed=True):
    if minute is None:
        return ""
    return f"{' ' if allowed else '-'}{minute // 60:03d}{minute % 60:02d}"


def call(stop, arrival, departure, alight=True, board=True):
    return pad(f"{stop} {NAMES[stop]:<20} {clock(arrival, alight):>6} {clock(departure, board):>6}")


def hrdf_trip(number, calls, service="", category="B", line="1", operator="000801", variant="000", cycle=("", ""), sections=None, on_request=(), extra=()):
    first, last = calls[0][0], calls[-1][0]
    rows = [pad(f"*Z {number:06d} {operator}   {variant} {cycle[0]:>3} {cycle[1]:>3}"), pad(f"*G {category:<3} {first} {last}")]
    rows += [pad(f"*A VE {a} {b} {dates:>6}") for a, b, dates in sections or [(first, last, service)]]
    rows += [pad(f"*A X  {stop} {stop} {service:>6}") for stop in on_request]
    rows += [pad(f"*L {line:<8} {first} {last}"), *extra]
    return [*rows, *(call(*row) for row in calls)]


def bits(days):
    text = f"11{days}11"
    return f"{int(text, 2):0{len(text) // 4}X}0000"


def hrdf_files(trips, services, links=(), lines=()):
    return {
        "ECKDATEN": ["30.10.2027", "02.11.2027", "Test$30.10.2027 00:00:00$5.40.41$INFO+"],
        "FPLAN": [row for trip in trips for row in trip],
        "BITFELD": [f"{number} {bits(days)}" for number, days in services.items()],
        "DURCHBI": list(links),
        "LINIE": [f"{number} N T {name}" for number, name in lines],
        "BETRIEB_DE": ['00001 K "TST" L "TST" V "Test"', '00001 N "ch:1:sboid:1"', "00001 : 000801"],
        "INFOTEXT_DE": ["000000001 ch:1:sjyid:1:1"],
        "BAHNHOF": [f"{stop}     {name}$<1>" for stop, name in NAMES.items()],
    }


def table(columns, rows):
    text = io.StringIO()
    writer = csv.writer(text, quoting=csv.QUOTE_ALL, lineterminator="\n")
    writer.writerow(columns.split(","))
    writer.writerows(rows)
    return text.getvalue()


def gtfs_time(minute):
    return f"{minute // 60:02d}:{minute % 60:02d}:00"


def gtfs_files(trips, services, transfers=(), frequencies=()):
    routes = sorted({(trip["operator"], trip["category"], trip["line"]) for trip in trips})
    route = {key: f"r{at}" for at, key in enumerate(routes)}
    calls = []
    for trip in trips:
        for at, (stop, arrival, departure, *flags) in enumerate(trip["calls"], 1):
            alight, board = flags or (True, True)
            arrival = departure if arrival is None else arrival
            departure = arrival if departure is None else departure
            calls.append((trip["id"], gtfs_time(arrival), gtfs_time(departure), stop, at, int(not board), int(not alight)))
    return {
        "agency.txt": table("agency_id,agency_name", [("801", "Test")]),
        "routes.txt": table("route_id,agency_id,route_short_name,route_desc,route_type", [(route[key], key[0], key[2], key[1], 700) for key in routes]),
        "stops.txt": table("stop_id,stop_name", list(NAMES.items())),
        "trips.txt": table("route_id,service_id,trip_id,trip_short_name,block_id,original_trip_id,hints", [(route[trip["operator"], trip["category"], trip["line"]], trip["service"], trip["id"], trip["number"], "", "", "") for trip in trips]),
        "calendar.txt": table("service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date", [(name, 0, 0, 0, 0, 0, 0, 0, DAYS[0], DAYS[-1]) for name in services]),
        "calendar_dates.txt": table("service_id,date,exception_type", [(name, day, 1) for name, days in services.items() for day, runs in zip(DAYS, days) if runs == "1"]),
        "transfers.txt": table("from_stop_id,to_stop_id,from_trip_id,to_trip_id,transfer_type,service_id", transfers),
        "frequencies.txt": table("trip_id,start_time,end_time,headway_secs,exact_times", frequencies),
        "stop_times.txt": table("trip_id,arrival_time,departure_time,stop_id,stop_sequence,pickup_type,drop_off_type", calls),
    }


def gtfs_trip(id, number, calls, service, category="B", line="1", operator="801"):
    return {"id": id, "number": number, "calls": calls, "service": service, "category": category, "line": line, "operator": operator}


def packed(files, encoding="utf-8"):
    data = io.BytesIO()
    with zipfile.ZipFile(data, "w") as archive:
        for name, content in files.items():
            text = content if isinstance(content, str) else "".join(f"{row}\r\n" for row in content)
            archive.writestr(name, text.encode(encoding))
    return data.getvalue()


def write_store(store, files):
    register = table("number,cantonAbbreviation,validFrom,validTo", []).replace(",", ";").replace('"', "")
    register += "".join(f"{stop};{'ZH' if stop == D else 'TG'};2020-01-01;2099-12-31\n" for stop in NAMES)
    entries = []
    for name, data in {**files, "register.csv": ("\ufeff" + register).encode("utf-8")}.items():
        digest = hashlib.sha256(data).hexdigest()
        (store / digest[:2]).mkdir(parents=True, exist_ok=True)
        (store / digest[:2] / digest).write_bytes(data)
        entries.append(json.dumps({"name": name, "file_hash": digest}))
    (store / "manifest.jsonl").write_text("\n".join(entries) + "\n", encoding="utf-8")


def run(script, *arguments):
    return subprocess.run([sys.executable, "-I", str(AUDIT / script), *map(str, arguments)], capture_output=True, text=True, encoding="utf-8")


def load(folder, hrdf=None, gtfs=None, options=()):
    files = {}
    if hrdf is not None:
        files["hrdf.zip"] = hrdf
    if gtfs is not None:
        files["gtfs.zip"] = gtfs
    write_store(folder / "store", files)
    results = []
    for kind, script in (("hrdf", "load_hrdf.py"), ("gtfs", "load_gtfs_trips.py")):
        if f"{kind}.zip" in files:
            results.append(run(script, folder / "store", folder / "work", f"{kind}={kind}.zip", "--register", "register.csv", *options))
    return results
