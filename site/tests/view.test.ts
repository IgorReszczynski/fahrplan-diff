import assert from "node:assert/strict";
import { test } from "node:test";
import type { DayType, DeparturesFile, Metric, MunicipalityFile, Reason } from "../src/lib/types.ts";
import { drawnReasons, numberRow, sharedReason, spoken } from "../src/lib/view.ts";
import { FOLDER, inventedFiles } from "./invented.ts";

function page(name: string): MunicipalityFile {
  return JSON.parse(JSON.stringify(inventedFiles().get(name))) as MunicipalityFile;
}

function open(file: MunicipalityFile, metric: Metric["metric"], day: DayType, reason: Reason): void {
  const row = file.metrics.find((entry) => entry.metric === metric && entry.day_type === day);
  assert.ok(row);
  delete row.change;
  Object.assign(row, { comparable: false, reason });
}

test("a reason of one time value is not said about the drawing or the whole table", () => {
  const file = page(`${FOLDER.final}/9001.json`);
  open(file, "first_departure", "sunday", "differs_between_dates");
  assert.deepEqual(drawnReasons(file), []);
  assert.equal(sharedReason(file, file.metrics), null);
});

test("a reason of one day names the day, a reason of all days stands once", () => {
  const file = page(`${FOLDER.final}/9001.json`);
  open(file, "stop_departures", "saturday", "low_match_confidence");
  assert.deepEqual(drawnReasons(file), ["Samstag: Eine Linie können wir nicht sicher zuordnen."]);
  open(file, "stop_departures", "weekday", "low_match_confidence");
  open(file, "stop_departures", "sunday", "low_match_confidence");
  assert.deepEqual(drawnReasons(file), ["Eine Linie können wir nicht sicher zuordnen."]);
});

test("a reason of the first day does not stand for the other days", () => {
  const file = page(`${FOLDER.final}/9001.json`);
  open(file, "stop_departures", "weekday", "low_match_confidence");
  assert.deepEqual(drawnReasons(file), ["Montag bis Freitag: Eine Linie können wir nicht sicher zuordnen."]);
});

test("a value that is not confirmed or not comparable has no difference in the table", () => {
  const draft = page(`${FOLDER.draft}/9001.json`);
  assert.deepEqual(new Set(draft.metrics.map((row) => numberRow(draft, row, null).difference)), new Set(["nicht bestätigt"]));
  const final = page(`${FOLDER.final}/9004.json`);
  assert.deepEqual(new Set(final.metrics.map((row) => numberRow(final, row, null).difference)), new Set(["nicht vergleichbar"]));
});

test("a first departure from the night before says so on its own day and side only", () => {
  const file = page(`${FOLDER.final}/9001.json`);
  const departures = inventedFiles().get(`${FOLDER.final}/9001.departures.json`) as DeparturesFile;
  const said = file.metrics.flatMap((row) => (["old", "new"] as const).filter((side) => numberRow(file, row, departures)[side].notes.includes("(Fahrt aus der Nacht davor)")).map((side) => [row.metric, row.day_type, side]));
  assert.deepEqual(said, [["first_departure", "weekday", "old"]]);
  assert.match(spoken(file, "weekday", departures), /^[^.]+\. Fahrplan 2026: 41 Abfahrten pro Tag, erste um 05\.30 Uhr \(Fahrt aus der Nacht davor\), letzte um 22\.10 Uhr\. Fahrplan 2027: [^(]+$/);
  assert.doesNotMatch(spoken(file, "saturday", departures), /Nacht davor/);
});
