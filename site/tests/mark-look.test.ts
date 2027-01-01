import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { beside, overlaps, placeNames, within } from "../src/lib/names.ts";
import { LARGEST_RADIUS, SIGN_FROM, STAMPS, YIELDED, dotRadius, markRadius, placeMarks, pointedMark, type Mark, type Placed } from "../src/lib/marks.ts";

const TOWN = 60;
const CANTON = 16;
const COUNTRY = 3;

const at = (x: number, change: number, more: Partial<Mark> = {}): Mark => ({ x, y: 0, change, old: 100, new: 100 + change, state: change < 0 ? "fewer" : change > 0 ? "more" : "same", key: false, partly: false, ...more });
const near = (placed: Placed[], x: number) => placed.find((one) => one.x === x);

test("where marks would overlap the larger change stays and the other becomes a dot", () => {
  for (const marks of [[at(0, 5), at(14, -80)], [at(14, -80), at(0, 5)]]) {
    const placed = placeMarks(marks, TOWN);
    assert.deepEqual([near(placed, 14)?.kind, near(placed, 14)?.radius], ["fewer", 8]);
    assert.deepEqual([near(placed, 0)?.kind, near(placed, 0)?.radius], ["more", YIELDED]);
    for (const { x, mark } of placed) assert.equal(mark, marks.find((one) => one.x === x));
  }
  const apart = placeMarks([at(0, 5), at(15, -80)], TOWN);
  assert.equal(near(apart, 0)?.radius, 4.5);
});

test("no two marks touch in a crowd, and the largest change is always there", () => {
  const crowd = Array.from({ length: 1500 }, (_, index): Mark => ({ ...at((index * 7919) % 400, ((index * 31) % 241) - 120), y: (index * 104_729) % 300 }));
  const largest = Math.max(...crowd.map(({ change }) => Math.abs(change)));
  for (const scale of [TOWN, CANTON, COUNTRY]) {
    const placed = placeMarks(crowd, scale);
    assert.ok(placed.length > 50);
    placed.forEach((a, index) => {
      for (const b of placed.slice(index + 1)) assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= a.radius + b.radius + 1, `${scale}: ${JSON.stringify([a, b])}`);
    });
    assert.ok(placed.some(({ x, y, radius }) => radius === markRadius(largest, scale) && crowd.some((one) => one.x === x && one.y === y && Math.abs(one.change) === largest)));
  }
});

test("a key stop keeps its place beside a larger change", () => {
  const placed = placeMarks([at(0, 0, { key: true }), at(6, 500)], TOWN);
  assert.equal(near(placed, 0)?.kind, "end");
  assert.notEqual(near(placed, 6)?.radius, LARGEST_RADIUS);
});

test("a stop that is not classified never looks like one without a change", () => {
  const placed = placeMarks([at(0, 0), at(50, 0, { state: "uneven" }), at(100, 0, { state: "incomplete" })], TOWN);
  assert.deepEqual(placed.map(({ kind }) => kind), ["same", "open", "open"]);
});

test("a change that does not hold all year is a ring of its way and size, also pointed at or without room", () => {
  const marks = [at(0, 80, { partly: true }), at(12, 5, { partly: true }), at(50, -5, { partly: true }), at(100, -5), at(150, 0, { key: true })];
  const placed = placeMarks(marks, TOWN);
  assert.deepEqual([0, 12, 50, 100, 150].map((x) => [near(placed, x)?.kind, near(placed, x)?.radius]), [["more_partly", 8], ["more_partly", YIELDED], ["fewer_partly", 4.5], ["fewer", 4.5], ["end", 4.5]]);
  assert.deepEqual(marks.map((mark) => pointedMark(mark, TOWN).kind), ["more_partly", "more_partly", "fewer_partly", "fewer", "end"]);
  for (const { kind, radius } of placed) assert.ok(STAMPS[kind].includes(radius), `${kind} ${radius}`);
});

test("marks have three fixed sizes, grow with the zoom and stop at 9 px", () => {
  for (const scale of [COUNTRY, CANTON, TOWN]) {
    const sizes = [1, 9, 10, 49, 50, 5000].map((amount) => markRadius(amount, scale));
    assert.equal(new Set(sizes).size, 3);
    assert.deepEqual(sizes, sizes.toSorted((a, b) => a - b));
    assert.ok(dotRadius(scale) < sizes[0]! && Math.max(...sizes) <= 9);
    for (const kind of ["fewer", "more", "fewer_partly", "more_partly"] as const) for (const size of sizes) assert.ok(STAMPS[kind].includes(size), `${kind} ${size}`);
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

const WINDOW = { width: 300, height: 100 };
const named = (text: string, x: number, width = 40) => ({ text, width, spots: beside({ x, y: 50, radius: 8 }, width) });

test("a name stands beside its mark, else on the other side, above or below, and is left out if a mark or the edge is in the way everywhere", () => {
  const spot = (marks: [number, number][], x = 150) => placeNames([named("A", x)], marks.map(([left, top]) => ({ x: left, y: top, radius: 8 })), WINDOW).map(({ left, middle }) => [left, middle]);
  assert.deepEqual(spot([[150, 50]]), [[162, 50]]);
  assert.deepEqual(spot([[150, 50], [180, 50]]), [[98, 50]]);
  assert.deepEqual(spot([[150, 50], [180, 50], [110, 50]]), [[130, 33]]);
  assert.deepEqual(spot([[150, 50], [180, 50], [110, 50], [150, 30]]), [[130, 67]]);
  assert.deepEqual(spot([[150, 50], [180, 50], [110, 50], [150, 30], [150, 70]]), []);
  assert.deepEqual(spot([[270, 50]], 270), [[218, 50]]);
});

test("the name of a municipality moves away from a mark, but not out of its own borders", () => {
  const place = (area: [number, number, number, number], marks: number[][]) =>
    placeNames([{ text: "A", width: 20, spots: within([150, 50], area, 20) }], marks.map(([x, y]) => ({ x: x!, y: y!, radius: 4 })), WINDOW).map(({ left, middle }) => [left + 10, middle]);
  const row = [30, 50, 64, 78].map((y) => [150, y]);
  assert.deepEqual(place([140, 40, 160, 60], []), [[150, 50]]);
  assert.deepEqual(place([140, 40, 160, 60], row), []);
  const [[x, y]] = place([100, 20, 200, 80], row) as [[number, number]];
  assert.ok(x !== 150 && x >= 100 && x <= 200 && y >= 20 && y <= 80, `${x}, ${y}`);
});

test("in a crowd no name lies on a mark or on another name", () => {
  const crowd = Array.from({ length: 60 }, (_, index) => ({ ...at((index * 7919) % 300, ((index * 31) % 241) - 120), y: (index * 104_729) % 400 }));
  const marks = placeMarks(crowd, TOWN);
  const width = 24;
  const names = placeNames(marks.map((one, index) => ({ text: String(index), width, spots: beside(one, width) })), marks, { width: 300, height: 400 });
  assert.ok(names.length > 10 && names.length < marks.length, String(names.length));
  for (const { left, middle } of names) {
    for (const { x, y, radius } of marks) {
      const [right, down] = [x - Math.min(left + width, Math.max(left, x)), y - Math.min(middle + 6, Math.max(middle - 6, y))];
      assert.ok(Math.hypot(right, down) >= radius, `${left}, ${middle}: ${x}, ${y}`);
    }
  }
  const boxes = names.map(({ left, middle }): [number, number, number, number] => [left, middle - 6, left + width, middle + 6]);
  boxes.forEach((one, index) => assert.ok(!boxes.slice(index + 1).some((other) => overlaps(one, other))));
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
