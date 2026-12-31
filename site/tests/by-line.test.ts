import assert from "node:assert/strict";
import { test } from "node:test";
import { goneAndNew, namedLines, numbersSentence, splitByDifference } from "../src/lib/by-line.ts";
import type { DayType, DeparturesFile, MunicipalityFile, NamedDepartures } from "../src/lib/types.ts";
import { FOLDER, inventedFiles } from "./invented.ts";

const page = (name: string) => JSON.parse(JSON.stringify(inventedFiles().get(name))) as MunicipalityFile;

function row(name: string, old: number, now: number, day_type: DayType = "weekday", operator = "Testbus"): NamedDepartures {
  const side = (perDay: number) => ({ value: Math.round(perDay * 250), dates_total: 250 });
  return { name, operator, day_type, mode: "bus", old: side(old), new: side(now) };
}

const list = (...by_name: NamedDepartures[]) => ({ by_name }) as unknown as DeparturesFile;

test("a line differs from one departure a day on any day type, by the shown values", () => {
  const { differing, others } = splitByDifference(
    namedLines(page(`${FOLDER.final}/9001.json`), list(row("1", 20, 20.94), row("2", 20, 21), row("3", 20, 20), row("3", 8, 3, "sunday"), row("4", 481.4, 480.6), row("5", 0, 0.5))),
  );
  assert.deepEqual(differing.map(({ name }) => name), ["3", "2"]);
  assert.deepEqual(others.map(({ name }) => name), ["1", "4", "5"]);
});

test("a number that only one timetable has is rounded like a pair", () => {
  assert.deepEqual(namedLines(page(`${FOLDER.final}/9001.json`), list(row("10", 2893.1, 0), row("7", 20.4, 0))).map(({ days }) => days[0]?.old), [20.4, 2893]);
});

test("gone and new need one departure a day on some day type, and none at all on the other side", () => {
  const file = page(`${FOLDER.final}/9001.json`);
  const departures = list(row("10", 34, 0), row("EXT", 0.01, 0), row("20", 5, 0.1), row("15", 0, 34), row("N1", 0, 0), row("N1", 0, 2, "saturday"), row("30", 5, 0), row("30", 4, 4, "sunday"));
  assert.deepEqual(goneAndNew(file, departures), { gone: ["10"], added: ["15", "N1"] });
  assert.equal(numbersSentence(file, departures), "Nicht mehr in Testwil: 10. Neu in Testwil: 15 und N1.");
});

test("a number that changes its operator is neither gone nor new", () => {
  const file = page(`${FOLDER.final}/9001.json`);
  assert.equal(numbersSentence(file, list(row("12", 30, 0), row("12", 0, 30, "weekday", "Anderer Testbus"))), "");
});

test("a number that is missing in the data is not called gone", () => {
  const file = page(`${FOLDER.final}/9001.json`);
  file.lines = page(`${FOLDER.final}/9004.json`).lines;
  assert.equal(numbersSentence(file, list(row("S99", 30, 0), row("999", 30, 0))), "Nicht mehr in Testwil: 999.");
});

test("an open draft only says what is not in it", () => {
  const file = page(`${FOLDER.open}/9007.json`);
  assert.equal(numbersSentence(file, list(row("998", 30, 0), row("5", 0, 30))), "Im Entwurf nicht in Entwurfingen: 998.");
});

test("a day nobody knows is no difference, and nothing is called gone because of it", () => {
  const file = page(`${FOLDER.final}/9004.json`);
  const departures = { by_name: [row("7", 30, 0, "saturday")] } as unknown as DeparturesFile;
  assert.deepEqual(namedLines(file, departures), [{ name: "7", operator: "Testbus", days: [{ dayType: "saturday", old: 30, new: null }], largest: 0 }]);
  assert.equal(numbersSentence(file, departures), "");
});
