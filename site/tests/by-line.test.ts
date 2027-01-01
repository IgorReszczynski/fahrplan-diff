import assert from "node:assert/strict";
import { test } from "node:test";
import { goneAndNew, lineRows, numbersSentence } from "../src/lib/by-line.ts";
import { lineNumber } from "../src/lib/format.ts";
import { splitRows } from "../src/lib/rows.ts";
import type { DayType, DeparturesFile, MunicipalityFile, NamedDepartures } from "../src/lib/types.ts";
import { FOLDER, inventedFiles } from "./invented.ts";

const page = (name: string) => JSON.parse(JSON.stringify(inventedFiles().get(name))) as MunicipalityFile;

function row(name: string, old: number, now: number, day_type: DayType = "weekday", operator = "Testbus", mode = "bus"): NamedDepartures {
  const side = (perDay: number) => ({ value: Math.round(perDay * 250), dates_total: 250 });
  return { name, operator, day_type, mode, old: side(old), new: side(now) };
}

const list = (...by_name: NamedDepartures[]) => ({ by_name }) as unknown as DeparturesFile;

test("a line differs from one departure a day on any day type, by the shown values", () => {
  const { fewer, more, others } = splitRows(
    lineRows(page(`${FOLDER.final}/9001.json`), list(row("1", 20, 20.94), row("2", 20, 21), row("3", 20, 20), row("3", 8, 3, "sunday"), row("4", 481.4, 480.6), row("5", 0, 0.5))),
  );
  assert.deepEqual(fewer.map(({ name }) => name), ["3"]);
  assert.deepEqual(more.map(({ name }) => name), ["2"]);
  assert.deepEqual(others.map(({ name }) => name), ["1", "4", "5"]);
});

test("a number that only one timetable has is rounded like a pair", () => {
  assert.deepEqual(lineRows(page(`${FOLDER.final}/9001.json`), list(row("10", 2893.1, 0), row("7", 20.4, 0))).map(({ days }) => days[0]?.old), [20.4, 2893]);
});

test("a line that runs once a year is not shown as no service", () => {
  const rare = row("S", 0, 0.004);
  assert.deepEqual([rare.old.value, rare.new.value], [0, 1]);
  const [day] = lineRows(page(`${FOLDER.final}/9001.json`), list(rare))[0]?.days ?? [];
  assert.ok(day?.new);
  assert.equal(day.old, 0);
  assert.equal(lineNumber(day.new), "unter 0.1");
  assert.deepEqual([0.05, 0.1, 2894].map(lineNumber), ["0.1", "0.1", "2’894"]);
});

test("gone and new need one departure a day on some day type, and none at all on the other side", () => {
  const file = page(`${FOLDER.final}/9001.json`);
  const departures = list(row("10", 34, 0), row("EXT", 0.01, 0), row("20", 5, 0.1), row("15", 0, 34), row("N1", 0, 0), row("N1", 0, 2, "saturday"), row("30", 5, 0), row("30", 4, 4, "sunday"));
  assert.deepEqual(goneAndNew(file, departures), { gone: ["10"], added: ["15", "N1"] });
  assert.equal(numbersSentence(file, departures), "Nicht mehr in Testwil: Linie\u00a010 (34 pro Tag, Montag bis Freitag). Neu in Testwil: Linie\u00a015 (34 pro Tag, Montag bis Freitag) und Linie\u00a0N1 (2 am Samstag).");
});

test("the amount of a gone number adds up its operators and is rounded like the list", () => {
  const file = page(`${FOLDER.final}/9001.json`);
  const departures = list(row("7", 20.4, 0), row("7", 5, 0, "weekday", "Neubus"), row("10", 2893.1, 0), row("S13", 0, 1));
  assert.equal(
    numbersSentence(file, departures),
    "Nicht mehr in Testwil: Linie\u00a07 (25.4 pro Tag, Montag bis Freitag) und Linie\u00a010 (2’893 pro Tag, Montag bis Freitag). Neu in Testwil: Linie\u00a0S13 (1 pro Tag, Montag bis Freitag).",
  );
});

test("a number that changes its operator is neither gone nor new", () => {
  const file = page(`${FOLDER.final}/9001.json`);
  assert.equal(numbersSentence(file, list(row("12", 30, 0), row("12", 0, 30, "weekday", "Anderer Testbus"))), "");
});

const FINAL = page(`${FOLDER.final}/9001.json`);
const operators = (...rows: NamedDepartures[]) => lineRows(FINAL, list(...rows)).map(({ notes }) => notes[0]);

test("a number that passes from one operator to another has one row with both", () => {
  const rows = [row("12", 30, 0), row("12", 0, 28, "weekday", "Neubus"), row("12", 0, 0, "saturday"), row("12", 0, 9, "saturday", "Neubus"), row("12", 0, 0, "sunday", "Altbus")];
  assert.deepEqual(
    lineRows(FINAL, list(...rows)).map(({ name, notes, days }) => [name, notes, days.map((day) => [day.old, day.new])]),
    [["12", ["Testbus, neu Neubus"], [[30, 28], [0, 9], [0, 0]]]],
  );
});

test("the rows of a number stay apart with a third operator, another mode, or one operator in both years", () => {
  const neubus = row("12", 0, 28, "weekday", "Neubus");
  assert.deepEqual(operators(row("12", 30, 0), neubus, row("12", 0, 5, "weekday", "Drittbus")), ["Drittbus", "Neubus", "Testbus"]);
  assert.deepEqual(operators(row("12", 30, 0, "weekday", "Testbus", "tram"), neubus), ["Neubus", "Testbus"]);
  assert.deepEqual(operators(row("12", 30, 0), row("12", 0, 1, "sunday"), neubus), ["Neubus", "Testbus"]);
  assert.deepEqual(operators(row("12", 30, 0), row("12", 8, 0, "weekday", "Neubus")), ["Neubus", "Testbus"]);
});

test("a number without a departure on any day of both years has no row", () => {
  const rows = [row("N1", 0, 0), row("N1", 0, 0, "saturday"), row("N1", 0, 0, "sunday"), row("7", 0, 0), row("7", 0, 3, "sunday")];
  assert.deepEqual(lineRows(FINAL, list(...rows)).map(({ name }) => name), ["7"]);
});

test("a number that is missing in the data is not called gone", () => {
  const file = page(`${FOLDER.final}/9001.json`);
  file.lines = page(`${FOLDER.final}/9004.json`).lines;
  assert.equal(numbersSentence(file, list(row("S99", 30, 0), row("999", 30, 0))), "Nicht mehr in Testwil: Linie\u00a0999 (30 pro Tag, Montag bis Freitag).");
});

test("an open draft only says what is not in it", () => {
  const file = page(`${FOLDER.open}/9007.json`);
  assert.equal(numbersSentence(file, list(row("998", 30, 0), row("5", 0, 30))), "Im Entwurf nicht in Entwurfingen: Linie\u00a0998 (30 pro Tag, Montag bis Freitag).");
});

test("a day nobody knows is no difference, and nothing is called gone because of it", () => {
  const file = page(`${FOLDER.final}/9004.json`);
  const departures = { by_name: [row("7", 30, 0, "saturday")] } as unknown as DeparturesFile;
  const rows = lineRows(file, departures);
  assert.deepEqual(rows.map(({ days }) => days.map((day) => [day.old, day.new])), [[[0, 0], [30, null], [0, null]]]);
  assert.equal(splitRows(rows).others.length, 1);
  assert.equal(numbersSentence(file, departures), "");
});
