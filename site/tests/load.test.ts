import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { rmSync } from "node:fs";
import { DataError, loadSite } from "../src/lib/load.ts";
import { WORK } from "./support.ts";
import { FOLDER, inventedFiles, write } from "./invented.ts";

const root = join(WORK, "load");
after(() => rmSync(root, { recursive: true, force: true }));

function load(change: (files: Map<string, any>) => void) {
  const files = new Map<string, any>([...inventedFiles()].map(([name, content]) => [name, JSON.parse(JSON.stringify(content))]));
  change(files);
  return loadSite(write(root, files));
}

const FINAL = `${FOLDER.final}/9001`;
const DRAFT = `${FOLDER.draft}/9001`;
const EVIDENCE = `${FOLDER.final}/evidence/9001.json`;

test("the invented data are valid, the final leads and the draft is the look back", () => {
  const site = load(() => {});
  const lead = (bfs: number) => site.municipalities.find(({ entry }) => entry.bfs_nr === bfs);
  assert.equal(lead(9001)?.lead.file.timetables.new.kind, "final");
  assert.equal(lead(9001)?.draft?.file.timetables.new.kind, "draft");
  assert.equal(lead(9007)?.lead.file.timetables.new.kind, "draft");
  assert.equal(lead(9007)?.draft, null);
  assert.equal(lead(9005)?.lead.departures, null);
});

test("the look back needs the same status date and the same old file", () => {
  const without = (change: (files: Map<string, any>) => void) => load(change).municipalities.find(({ entry }) => entry.bfs_nr === 9001)?.draft;
  assert.equal(without((files) => (files.get(`${DRAFT}.json`).municipality.status_date = "2025-01-01")), null);
  const other = "d".repeat(64);
  assert.equal(
    without((files) => {
      files.get(`${DRAFT}.json`).timetables.old.file_hash = other;
      const evidence = files.get(`${FOLDER.draft}/evidence/9001.json`);
      evidence.timetables.old.file_hash = other;
      files.get(`${DRAFT}.departures.json`).file_hash.old = other;
    }),
    null,
  );
});

test("without the folder there is a clear error", () => {
  assert.throws(() => loadSite(undefined), /FAHRPLAN_DATA fehlt/);
  assert.throws(() => loadSite(""), /FAHRPLAN_DATA fehlt/);
});

const BROKEN: Record<string, [RegExp, (files: Map<string, any>) => void]> = {
  "index against the schema": [/municipality-index\.json: verletzt das Schema/, (files) => delete files.get("municipality-index.json").sources],
  "municipality against the schema": [/9001\.json: verletzt das Schema/, (files) => (files.get(`${FINAL}.json`).abfahrten = 34)],
  "comparable value without its change": [/9001\.json: verletzt das Schema/, (files) => delete files.get(`${FINAL}.json`).metrics[0].change],
  "open draft value with a difference": [
    /9001\.json: verletzt das Schema/,
    (files) => (files.get(`${DRAFT}.json`).metrics[0].change = { kind: "difference", value: -8 }),
  ],
  "evidence against the schema": [/evidence.9001\.json: verletzt das Schema/, (files) => files.get(EVIDENCE).rows[0].pop()],
  "departures against the schema": [/departures\.json: verletzt das Schema/, (files) => files.get(`${FINAL}.departures.json`).day_types.weekday.old.departures.push([60])],
  "line numbers that do not add up to the total": [
    /by_name, weekday, old: zusammen/,
    (files) => (files.get(`${FINAL}.departures.json`).by_name[0].old.value += 1),
  ],
  "a line number with other evidence": [
    /die Belege nennen/,
    (files) => {
      const [first, second] = files.get(`${FINAL}.departures.json`).by_name;
      first.old.value += 250;
      second.old.value -= 250;
    },
  ],
  "a list for a value that is unknown": [
    /nur eine der zwei Dateien nennt den Wert unbekannt/,
    (files) => (files.get(`${FOLDER.final}/9004.departures.json`).day_types.saturday.new = { dates_total: 50, departures: [] }),
  ],
  "a line number twice": [/nennt eine Linie zweimal/, (files) => files.get(`${FINAL}.departures.json`).by_name.push(files.get(`${FINAL}.departures.json`).by_name[0])],
  "departures without the line numbers": [/departures\.json: verletzt das Schema/, (files) => delete files.get(`${FINAL}.departures.json`).by_name],
  "departures without the stops": [/departures\.json: verletzt das Schema/, (files) => delete files.get(`${FINAL}.departures.json`).by_stop],
  "departures without the night before": [/departures\.json: verletzt das Schema/, (files) => delete files.get(`${FINAL}.departures.json`).first_from_night],
  "stops that do not add up to the total": [/by_stop, weekday, new: zusammen/, (files) => (files.get(`${FINAL}.departures.json`).by_stop[0].new.value += 1)],
  "a stop with other evidence": [
    /Haltestelle .+: die Belege nennen/,
    (files) => {
      const [first, , , second] = files.get(`${FOLDER.final}/9011.departures.json`).by_stop.toSorted((a: any, b: any) => a.name.localeCompare(b.name)).filter((row: any) => row.day_type === "weekday");
      first.old.value += 250;
      second.old.value -= 250;
    },
  ],
  "a stop without one day type": [
    /nicht genau eine Zeile pro Tagesart/,
    (files) => {
      const departures = files.get(`${FOLDER.final}/9011.departures.json`);
      departures.by_stop = departures.by_stop.filter((row: any) => row.stop_number !== 8500008 || row.day_type !== "sunday");
    },
  ],
  "a stop with two names": [/hat zwei Namen/, (files) => (files.get(`${FOLDER.final}/9011.departures.json`).by_stop[0].name = "Anders")],
  "a direct connection without its trips": [/9001\.json: verletzt das Schema bei \/direct_destinations\/0\/old/, (files) => delete files.get(`${FINAL}.json`).direct_destinations[0].old.trips],
  "more linked trips than trips": [/von \d+ direkten Fahrten über eine Verbindung/, (files) => (files.get(`${FINAL}.json`).direct_destinations[0].old.linked_trips = 999_999)],
  "fewer trips than dates": [/direkte Fahrten an 250 Tagen/, (files) => (files.get(`${FINAL}.json`).direct_destinations[0].old.trips = 3)],
  "direct trips without a source row": [/direkte Fahrten ohne Beleg/, (files) => (files.get(EVIDENCE).evidence["to:9900:weekday"].new = [])],
  "missing evidence file": [/evidence.9001\.json: nicht lesbar/, (files) => files.delete(EVIDENCE)],
  "missing evidence key": [/Beleg fehlt: stop_departures:weekday/, (files) => delete files.get(EVIDENCE).evidence["stop_departures:weekday"]],
  "evidence that cites a row that is not there": [/nennt eine Zeile, die es nicht gibt/, (files) => files.get(EVIDENCE).evidence["line:999"].old.push(1e6)],
  "evidence row of an unknown file": [/nennt eine Datei, die es nicht gibt/, (files) => (files.get(EVIDENCE).rows[0][0] = 2)],
  "evidence of another timetable": [/gehört zu anderen Fahrplänen/, (files) => (files.get(EVIDENCE).timetables.new.file_hash = "e".repeat(64))],
  "departures that do not add up": [/Abfahrten an 250 Tagen, die Gemeindedatei nennt/, (files) => files.get(`${FINAL}.departures.json`).day_types.weekday.old.departures.pop()],
  "departures of another file": [/gehört nicht zur Gemeindedatei/, (files) => (files.get(`${FINAL}.departures.json`).file_hash.new = "e".repeat(64))],
  "missing day type": [
    /stop_departures fehlt für sunday/,
    (files) => {
      const file = files.get(`${FINAL}.json`);
      file.metrics = file.metrics.filter((row: any) => row.metric !== "stop_departures" || row.day_type !== "sunday");
    },
  ],
  "municipality without a file": [/für Übungen \(9003\) gibt es keine Gemeindedatei/, (files) => files.delete(`${FOLDER.final}/9003.json`) && files.delete(`${FOLDER.final}/9003.departures.json`)],
  "look back without a final timetable": [
    /für Testwil fehlt der definitive Fahrplan/,
    (files) => files.delete(`${FINAL}.json`) && files.delete(`${FINAL}.departures.json`),
  ],
  "file that nobody knows": [/unbekannte Datei/, (files) => files.set(`${FOLDER.final}/notiz.json`, {})],
  "file in the wrong folder": [/enthält den Vergleich/, (files) => (files.get(`${FINAL}.json`).timetables.comparison_id = "anders")],
  "another data version": [/Datenstand/, (files) => (files.get("municipality-index.json").data_version = "erfunden-2")],
  "line that is not listed": [/Linie linie-0 steht nicht in lines/, (files) => (files.get(`${FINAL}.json`).changes[0].line_id = "linie-0")],
};

for (const [name, [message, change]] of Object.entries(BROKEN)) {
  test(`stops for: ${name}`, () => {
    assert.throws(
      () => load(change),
      (error) => {
        assert.ok(error instanceof DataError);
        assert.match(error.message, message);
        return true;
      },
    );
  });
}
