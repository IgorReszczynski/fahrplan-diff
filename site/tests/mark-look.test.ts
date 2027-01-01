import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { LARGEST_RADIUS, SIGN_FROM, STAMPS, YIELDED, dotRadius, markRadius, placeMarks, pointedMark, type Mark, type Placed } from "../src/lib/marks.ts";

const TOWN = 60;
const CANTON = 16;
const COUNTRY = 3;

const at = (x: number, change: number, more: Partial<Mark> = {}): Mark => ({ x, y: 0, change, old: 100, new: 100 + change, state: change < 0 ? "fewer" : change > 0 ? "more" : "same", key: false, ...more });
const near = (placed: Placed[], x: number) => placed.find((one) => one.x === x);

test("where marks would overlap the larger change stays and the other becomes a dot", () => {
  for (const marks of [[at(0, 5), at(14, -80)], [at(14, -80), at(0, 5)]]) {
    const placed = placeMarks(marks, TOWN, "municipality");
    assert.deepEqual(near(placed, 14), { x: 14, y: 0, kind: "fewer", radius: 8 });
    assert.deepEqual(near(placed, 0), { x: 0, y: 0, kind: "more", radius: YIELDED });
  }
  const apart = placeMarks([at(0, 5), at(15, -80)], TOWN, "municipality");
  assert.equal(near(apart, 0)?.radius, 4.5);
});

test("no two marks touch in a crowd, and the largest change is always there", () => {
  const crowd = Array.from({ length: 1500 }, (_, index): Mark => ({ ...at((index * 7919) % 400, ((index * 31) % 241) - 120), y: (index * 104_729) % 300 }));
  const largest = Math.max(...crowd.map(({ change }) => Math.abs(change)));
  for (const [scale, level] of [[TOWN, "municipality"], [CANTON, "canton"], [COUNTRY, "country"]] as const) {
    const placed = placeMarks(crowd, scale, level);
    assert.ok(placed.length > 50);
    placed.forEach((a, index) => {
      for (const b of placed.slice(index + 1)) assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= a.radius + b.radius + 1, `${level}: ${JSON.stringify([a, b])}`);
    });
    assert.ok(placed.some(({ x, y, radius }) => radius === markRadius(largest, scale) && crowd.some((one) => one.x === x && one.y === y && Math.abs(one.change) === largest)));
  }
});

test("a key stop keeps its place beside a larger change", () => {
  const placed = placeMarks([at(0, 0, { key: true }), at(6, 500)], TOWN, "station");
  assert.equal(near(placed, 0)?.kind, "end");
  assert.notEqual(near(placed, 6)?.radius, LARGEST_RADIUS);
});

test("the country shows no stop without a change and none below 10 departures", () => {
  const marks = [at(0, 0), at(50, 9), at(100, -10), at(150, 0, { state: "uneven" })];
  assert.deepEqual(placeMarks(marks, COUNTRY, "country").map(({ x }) => x), [100]);
  assert.deepEqual(placeMarks(marks, CANTON, "canton").map(({ x }) => x).sort((a, b) => a - b), [0, 50, 100, 150]);
});

test("a stop that is not classified never looks like one without a change", () => {
  const placed = placeMarks([at(0, 0), at(50, 0, { state: "uneven" }), at(100, 0, { state: "incomplete" })], TOWN, "municipality");
  assert.deepEqual(placed.map(({ kind }) => kind), ["same", "open", "open"]);
});

test("marks have three fixed sizes, grow with the zoom and stop at 9 px", () => {
  for (const scale of [COUNTRY, CANTON, TOWN]) {
    const sizes = [1, 9, 10, 49, 50, 5000].map((amount) => markRadius(amount, scale));
    assert.equal(new Set(sizes).size, 3);
    assert.deepEqual(sizes, sizes.toSorted((a, b) => a - b));
    assert.ok(dotRadius(scale) < sizes[0]! && Math.max(...sizes) <= 9);
    for (const size of sizes) assert.ok(STAMPS.more.includes(size) && STAMPS.fewer.includes(size));
  }
  for (const amount of [1, 10, 50]) assert.ok(markRadius(amount, COUNTRY) < markRadius(amount, CANTON) && markRadius(amount, CANTON) < markRadius(amount, TOWN));
  assert.ok(markRadius(1, TOWN) >= SIGN_FROM);
});

test("a mark that is pointed at grows, keeps its kind and stays within 9 px", () => {
  const radius = (change: number, pointed: number) => pointedMark(at(0, change, { pointed }), TOWN).radius;
  assert.ok(radius(5, 1) > radius(5, 0.5) && radius(5, 0.5) > markRadius(5, TOWN));
  assert.equal(radius(500, 1), 9);
  assert.deepEqual([-5, 5, 0].map((change) => pointedMark(at(0, change, { pointed: 1 }), TOWN).kind), ["fewer", "more", "same"]);
});

const css = readFileSync(new URL("../src/styles/tokens.css", import.meta.url), "utf8");
const linear = (name: string): number[] => {
  const [, hex] = new RegExp(`--${name}:\\s*#([0-9a-f]{6});`).exec(css) ?? [];
  assert.ok(hex, name);
  return [0, 2, 4].map((from) => {
    const value = parseInt(hex.slice(from, from + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
};
const luminance = ([red, green, blue]: number[]) => 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
const contrast = (a: string, b: string) => {
  const [dark, light] = [luminance(linear(a)), luminance(linear(b))].sort((x, y) => x - y);
  return (light! + 0.05) / (dark! + 0.05);
};

test("marks reach 3:1 and text 4.5:1, and orange and blue differ in lightness too", () => {
  for (const mark of ["old", "new", "stop", "control"]) assert.ok(contrast(mark, "paper") >= 3, `${mark} ${contrast(mark, "paper")}`);
  for (const mark of ["old", "new"]) assert.ok(contrast(mark, "lake") >= 3, `${mark} ${contrast(mark, "lake")}`);
  for (const text of ["ink", "ink-soft", "old-text", "new"]) assert.ok(contrast(text, "paper") >= 4.5, `${text} ${contrast(text, "paper")}`);
  assert.ok(contrast("old", "new") >= 1.9, `${contrast("old", "new")}`);
});
