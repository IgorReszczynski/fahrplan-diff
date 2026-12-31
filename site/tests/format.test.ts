import assert from "node:assert/strict";
import { test } from "node:test";
import { clockDifference, clockText, countDifference, date, list, number, shownPerDay } from "../src/lib/format.ts";
import type { StateValue } from "../src/lib/types.ts";

const total = (value: number, dates_total: number): StateValue => ({ state: "value", value, dates_total });

test("numbers carry the Swiss apostrophe and at most one decimal", () => {
  const cases: [number, string][] = [
    [0, "0"],
    [12, "12"],
    [12.5, "12.5"],
    [12.04, "12"],
    [999.95, "1’000"],
    [4012, "4’012"],
    [4012.5, "4’012.5"],
    [1234567, "1’234’567"],
  ];
  for (const [value, text] of cases) assert.equal(number(value), text);
});

test("departures per day are whole only if both sides reach 100", () => {
  assert.deepEqual(shownPerDay(total(56934, 251), total(57612, 254)), { old: 227, new: 227 });
  assert.deepEqual(shownPerDay(total(995, 10), total(1004, 10)), { old: 99.5, new: 100.4 });
  assert.deepEqual(shownPerDay(total(1000, 10), total(1004, 10)), { old: 100, new: 100 });
  assert.deepEqual(shownPerDay(total(1004, 10), { state: "unknown" }), { old: 100.4, new: null });
  assert.deepEqual(shownPerDay({ state: "no_service", dates_total: 5 }, total(85, 10)), { old: null, new: 8.5 });
});

test("a difference comes from the two shown values", () => {
  assert.equal(countDifference(226, 226), "gleich");
  assert.equal(countDifference(29.5, 29.7), "0.2 mehr");
  assert.equal(countDifference(42, 34), "8 weniger");
  assert.equal(countDifference(4012, 5012), "1’000 mehr");
});

test("clock times use a point and name the time after midnight", () => {
  assert.equal(clockText(22 * 3600 + 30 * 60), "22.30 Uhr");
  assert.equal(clockText(5 * 3600 + 59), "05.00 Uhr");
  assert.equal(clockText(24 * 3600), "00.00 Uhr (nach Mitternacht)");
  assert.equal(clockText(24 * 3600 + 15 * 60), "00.15 Uhr (nach Mitternacht)");
  assert.equal(clockText(24 * 3600 - 60), "23.59 Uhr");
});

test("a shift is told in minutes, earlier or later", () => {
  assert.equal(clockDifference(81600, 78000), "60 Minuten früher");
  assert.equal(clockDifference(85800, 86700), "15 Minuten später");
  assert.equal(clockDifference(85800, 85860), "1 Minute später");
  assert.equal(clockDifference(85800, 85810), "gleich");
});

test("dates are written out and an impossible one is refused", () => {
  assert.equal(date("2026-06-01"), "1. Juni 2026");
  assert.equal(date("2026-03-10"), "10. März 2026");
  assert.throws(() => date("2026-13-01"));
});

test("lists end with «und»", () => {
  assert.equal(list(["Samstag"]), "Samstag");
  assert.equal(list(["Montag bis Freitag", "Samstag", "Sonntag"]), "Montag bis Freitag, Samstag und Sonntag");
});
