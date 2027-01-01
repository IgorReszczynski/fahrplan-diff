import assert from "node:assert/strict";
import { test } from "node:test";
import { Place } from "../src/lib/direct.ts";
import { everyOf, everyText, largestHour, perHour, rowsAt, spanText, togetherWith, type LineRow } from "../src/lib/frequency.ts";
import type { Pattern, PlaceFile, PlaceLine } from "../src/lib/map-types.ts";

const NAMES = ["Testwil, Post", "Testwil, Kirche", "Testwil, Schule", "Gleichwil, Mitte", "Gleichwil, Ende", "Gleichwil, Neues Ende", "Weitwil, Dorf", "Weitwil, See"];
const [POST, KIRCHE, SCHULE, MITTE, ENDE, NEUES_ENDE, WEIT, SEE] = [0, 1, 2, 3, 4, 5, 6, 7] as const;
const LINES: PlaceLine[] = [
  { name: "1", operator: "Erfunden AG", mode: "bus" },
  { name: "2", operator: "Erfunden AG", mode: "bus" },
  { name: "3", operator: "Erfunden AG", mode: "bus", incomplete: "old" },
  { name: "S4", operator: "Erfunden AG", mode: "rail", name_old: "4" },
  { name: "1", operator: "Erfunden AG", mode: "tram" },
];

const every = (step: number, from: number, to: number) => Array.from({ length: Math.ceil((to - from) / step) }, (_, position) => from + position * step);
const at = (hour: number, minute = 0) => hour * 60 + minute;

function runs(side: Pattern["side"], calls: number[], times: number[], others: Partial<Pattern> = {}): Pattern {
  return { side, line: 0, calls, minutes: calls.map(() => 0), board: calls.slice(0, -1).flatMap((stop, position) => (stop <= SCHULE ? [position] : [])), departures: { weekday: times, saturday: [], sunday: [] }, ...others };
}

function rows(patterns: Pattern[], stop: number = POST, unsure = false): LineRow[] {
  const day = { old: "2026-03-10", new: "2027-03-09" };
  const file: PlaceFile = {
    bfs_nr: 9001,
    days: { weekday: day, saturday: day, sunday: day },
    stops: NAMES.map((name, index) => [index, name, index <= SCHULE ? 9001 : 9002]),
    lines: LINES,
    patterns,
    other_dates: [],
    moved: [],
  };
  return rowsAt(new Place(file, { x: NAMES.map((_, index) => index * 1000), y: NAMES.map(() => 0) }, 100), stop, "weekday", unsure);
}

const shown = ({ line, goal, times, group }: LineRow) => [line, NAMES[(goal.new ?? goal.old)!.terminus], times.old.length, times.new.length, group];

test("the interval is the span of the medians of the hours from 6 to 20", () => {
  const alternating = every(15, at(5), at(23)).flatMap((time) => [time, time + 7]);
  assert.equal(everyText(everyOf(alternating)), "alle 7–8 Min.");
  const denser = [...every(10, at(5), at(7)), ...every(5, at(7), at(9)), ...every(10, at(9), at(22))];
  assert.equal(everyText(everyOf(denser)), "alle 5–10 Min.");
  assert.equal(everyText(everyOf([...every(10, at(6), at(20)), ...every(30, at(20), at(24))])), "alle 10 Min.");
});

test("two departures in the same minute are no interval", () => {
  assert.equal(everyText(everyOf(every(10, at(6), at(21)).flatMap((time) => [time, time]))), "alle 10 Min.");
});

test("without a departure in every hour from 6 to 20 there is a number of trips and no interval", () => {
  const lunch = (kept: number) => every(10, at(6), at(20)).filter((time) => time < at(12) || time >= at(13) || time === kept);
  assert.equal(everyText(everyOf(lunch(at(12, 30)))), "alle 10–30 Min.");
  const evening = every(10, at(6), at(19));
  assert.deepEqual([everyText(everyOf(evening)), spanText(everyOf(evening))], ["78 Fahrten", "6.00 bis 18.50"]);
  assert.equal(everyText(everyOf(every(10, at(7), at(20)))), "78 Fahrten");
  const few = everyOf([at(6, 12), at(9), at(9, 30), at(12), at(19, 40)]);
  assert.deepEqual([everyText(few), spanText(few)], ["5 Fahrten", "6.12 bis 19.40"]);
  const one = everyOf([at(24, 5)]);
  assert.deepEqual([everyText(one), spanText(one)], ["1 Fahrt", "um 0.05"]);
  assert.deepEqual([everyText(everyOf([])), spanText(everyOf([]))], ["keine Abfahrt", ""]);
});

test("a line of the rush hours has its interval and both spans, and the pause between them is no interval", () => {
  const rush = everyOf([...every(15, at(6), at(8)), ...every(15, at(16), at(18))]);
  assert.deepEqual([everyText(rush), spanText(rush)], ["alle 15 Min.", "nur 6.00–7.45 und 16.00–17.45"]);
  assert.equal(everyText(everyOf([at(7), at(7, 30), at(16), at(16, 30), at(17)])), "5 Fahrten");
});

test("one row per direction: short runs, expresses and a stop with two platforms belong to the same way", () => {
  const found = rows([
    runs("new", [POST, KIRCHE, MITTE, ENDE, WEIT], every(30, at(6), at(20))),
    runs("new", [POST, KIRCHE, MITTE], [at(5)]),
    runs("new", [POST, MITTE, WEIT], [at(21)]),
    runs("new", [POST, KIRCHE, MITTE, MITTE, ENDE, WEIT], [at(22), at(23)]),
    runs("new", [WEIT, ENDE, MITTE, KIRCHE, POST, SCHULE, SEE], [at(6), at(7)]),
  ]);
  assert.deepEqual(found.map(shown), [["1", "Weitwil, Dorf", 0, 32, "changed"], ["1", "Weitwil, See", 0, 2, "changed"]]);
});

test("the same way in both years is one row, also where a stop has two platforms", () => {
  const calls = [POST, KIRCHE, MITTE, MITTE, ENDE];
  assert.deepEqual(rows([runs("old", calls, every(30, at(6), at(20))), runs("new", calls, every(30, at(6), at(20)))]).map(shown), [["1", "Gleichwil, Ende", 28, 28, "same"]]);
});

test("a line that comes back through the same stops is one row in both years", () => {
  const calls = [POST, KIRCHE, MITTE, KIRCHE];
  assert.deepEqual(rows([runs("old", calls, [at(6), at(7)]), runs("new", calls, [at(6), at(7)])]).map(shown), [["1", "Testwil, Kirche", 2, 2, "same"]]);
});

test("both ways round a loop stay two rows, also with a short run that fits both", () => {
  const found = rows([
    runs("new", [POST, KIRCHE, MITTE, ENDE, WEIT, POST], [at(6), at(7), at(8)]),
    runs("new", [POST, WEIT, ENDE, MITTE, KIRCHE, POST], [at(6), at(7)]),
    runs("new", [POST, WEIT], [at(9)]),
  ]);
  assert.deepEqual(found.map(({ goal, times }) => [NAMES[goal.new!.next], times.new.length]), [["Testwil, Kirche", 3], ["Weitwil, Dorf", 3]]);
});

test("a trip that passes the stop twice leaves it twice, each time in its own direction", () => {
  const found = rows([runs("new", [POST, KIRCHE, SCHULE, POST, MITTE, ENDE], [at(6), at(7)])]);
  assert.deepEqual(found.map(({ goal, times }) => [NAMES[goal.new!.next], times.new.length]).sort(), [["Gleichwil, Mitte", 2], ["Testwil, Kirche", 2]]);
});

test("where nobody gets on, there is no departure, and a linked trip ends where its own line ends", () => {
  assert.deepEqual(rows([runs("new", [POST, MITTE], [at(6)], { board: [] })]), []);
  const [row] = rows([runs("new", [POST, KIRCHE, MITTE, ENDE], [at(6)], { linked_from: 2 })]);
  assert.equal(NAMES[row!.goal.new!.terminus], "Gleichwil, Mitte");
});

test("the departure is the arrival and the wait at the stop", () => {
  const [row] = rows([runs("new", [WEIT, POST, MITTE], [at(6)], { minutes: [0, 10, 20], wait: [[1, 5]] })]);
  assert.deepEqual(row!.times.new, [at(6, 15)]);
});

test("a new terminus names the former one, a mere shift between two known ones does not", () => {
  const moved = rows([runs("old", [POST, KIRCHE, MITTE], [at(6), at(7)]), runs("new", [POST, KIRCHE, MITTE, ENDE], [at(6), at(7)])]);
  assert.deepEqual(moved.map(({ formerTerminus }) => formerTerminus), [MITTE]);
  const both = (side: Pattern["side"], short: number, long: number) => [runs(side, [POST, KIRCHE, MITTE], every(10, at(6), at(6) + short * 10)), runs(side, [POST, KIRCHE, MITTE, ENDE], every(10, at(9), at(9) + long * 10))];
  assert.deepEqual(rows([...both("old", 3, 2), ...both("new", 2, 3)]).map(({ formerTerminus }) => formerTerminus), [null]);
});

test("groups: one trip more with the same interval is as before, other intervals are not, and a gap in a file is not judged", () => {
  const way = [POST, MITTE];
  const half = every(30, at(6), at(21));
  assert.equal(rows([runs("old", way, half), runs("new", way, [...half, at(22)])])[0]!.group, "same");
  assert.equal(rows([runs("old", way, half), runs("new", way, [...half, at(22), at(23)])])[0]!.group, "changed");
  assert.equal(rows([runs("old", way, half), runs("new", way, every(29, at(6), at(21)))])[0]!.group, "changed");
  assert.equal(rows([runs("old", way, half)])[0]!.group, "gone");
  assert.equal(rows([runs("new", way, half, { line: 2 })])[0]!.group, "open");
  assert.equal(rows([runs("old", way, half)], POST, true)[0]!.group, "open");
});

test("a line that only loses one direction still serves the stop", () => {
  const found = rows([runs("old", [POST, MITTE], [at(6)]), runs("old", [POST, SEE], [at(6)]), runs("new", [POST, SEE], [at(6)]), runs("old", [POST, WEIT], [at(6)], { line: 1 })]);
  assert.deepEqual(found.map(({ line, group, serves }) => [line, group, serves]), [["1", "same", true], ["1", "gone", true], ["2", "gone", false]]);
});

test("lines to the same next stop and terminus are counted together", () => {
  const old = every(10, at(6), at(16));
  const found = rows([
    runs("old", [POST, KIRCHE, MITTE], old),
    runs("new", [POST, KIRCHE, MITTE], old.slice(0, 40)),
    runs("new", [POST, KIRCHE, MITTE], old.slice(0, 19), { line: 1 }),
    runs("new", [POST, SCHULE, MITTE], old, { line: 3 }),
  ]);
  const one = found.find(({ line }) => line === "1")!;
  assert.deepEqual(togetherWith(one, found), { lines: ["1", "2"], old: 60, new: 59 });
  assert.equal(togetherWith(found.find(({ line }) => line === "S4")!, found), null);
  const sameNumber = rows([runs("old", [POST, KIRCHE, MITTE], old), runs("new", [POST, KIRCHE, MITTE], old, { line: 4 })]);
  assert.deepEqual(sameNumber.map((row) => togetherWith(row, sameNumber)), [null, null]);
});

test("the hour with the largest change, the first of equal ones, and none where the day has as many trips", () => {
  const old = [...every(5, at(7), at(9)), ...every(10, at(9), at(11))];
  const [fewer] = rows([runs("old", [POST, MITTE], old), runs("new", [POST, MITTE], every(10, at(7), at(11)))]);
  assert.deepEqual(largestHour(fewer!), { hour: 7, old: 12, new: 6 });
  assert.deepEqual(perHour(fewer!, [8, 9, 10, 11]).map((one) => [one.old, one.new]), [[12, 6], [6, 6], [6, 6], [0, 0]]);
  const [shifted] = rows([runs("old", [POST, MITTE], every(30, at(6), at(21))), runs("new", [POST, MITTE], every(29, at(6), at(20, 30)))]);
  assert.deepEqual([shifted!.group, shifted!.times.old.length, shifted!.times.new.length], ["changed", 30, 30]);
  assert.equal(largestHour(shifted!), null);
});

test("changed lines first, then the same, then the gone, each by mode and number", () => {
  const found = rows([
    runs("old", [POST, MITTE], [at(6)], { line: 1 }),
    runs("old", [POST, NEUES_ENDE], [at(6)]),
    runs("new", [POST, NEUES_ENDE], [at(6)]),
    runs("new", [POST, MITTE], [at(6)], { line: 3 }),
  ]);
  assert.deepEqual(found.map(({ line, group, former }) => [line, group, former]), [["S4", "changed", "4"], ["1", "same", null], ["2", "gone", null]]);
});
