import assert from "node:assert/strict";
import { test } from "node:test";
import { date, list, number } from "../src/lib/format.ts";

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

test("dates are written out and an impossible one is refused", () => {
  assert.equal(date("2026-06-01"), "1. Juni 2026");
  assert.equal(date("2026-03-10"), "10. März 2026");
  assert.throws(() => date("2026-13-01"));
});

test("lists end with «und»", () => {
  assert.equal(list(["Samstag"]), "Samstag");
  assert.equal(list(["Montag bis Freitag", "Samstag", "Sonntag"]), "Montag bis Freitag, Samstag und Sonntag");
});
