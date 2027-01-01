import assert from "node:assert/strict";
import { test } from "node:test";
import { cantonAt, isPreciseEnough } from "../src/lib/locate.ts";
import { toLv95 } from "../src/lib/lv95.ts";
import { Borders } from "../src/lib/topology.ts";
import { OUTLINES, spotIn } from "./locate-positions.ts";

const degrees = (whole: number, minutes: number, seconds: number) => whole + minutes / 60 + seconds / 3600;
const borders = new Borders(OUTLINES);

test("the published points of swisstopo are hit to half a metre", () => {
  const points = [
    { name: "Zimmerwald", at: [degrees(46, 52, 37.540562), degrees(7, 27, 54.983506)], lv95: [2602030.74, 1191775.03] },
    { name: "Chrischona", at: [degrees(47, 34, 1.385301), degrees(7, 40, 6.983077)], lv95: [2617306.92, 1268507.87] },
    { name: "Pfänder", at: [degrees(47, 30, 55.172797), degrees(9, 47, 3.697723)], lv95: [2776668.59, 1265372.25] },
    { name: "La Givrine", at: [degrees(46, 27, 14.690021), degrees(6, 6, 7.326361)], lv95: [2497312.65, 1145626.14] },
    { name: "Monte Generoso", at: [degrees(45, 55, 45.43802), degrees(9, 1, 16.389053)], lv95: [2722759.06, 1087648.19] },
  ] as const;
  for (const { name, at, lv95 } of points) {
    const [east, north] = toLv95(...at);
    const off = Math.hypot(east - lv95[0], north - lv95[1]);
    assert.ok(off < 0.5, `${name}: ${off} m`);
  }
});

test("the worked example of swisstopo gives the published result", () => {
  const [east, north] = toLv95(degrees(46, 2, 38.87), degrees(8, 43, 49.79));
  assert.deepEqual([east.toFixed(2), north.toFixed(2)], ["2699999.76", "1099999.97"]);
});

test("a position belongs to the canton around its centre, also close to the next canton", () => {
  assert.equal(cantonAt(borders, spotIn("Testwil")), "TG");
  assert.equal(cantonAt(borders, spotIn("Weitwil")), "ZH");
  const halfACell = 2500;
  assert.equal(cantonAt(borders, spotIn("Ohnehalt", 20_000, halfACell - 50)), "GR");
  assert.equal(cantonAt(borders, spotIn("Ohnehalt", 20_000, halfACell + 50)), "ZH");
});

test("a position outside every canton has none", () => {
  assert.equal(cantonAt(borders, spotIn("Weitwil", 100, 5000)), null);
  assert.equal(cantonAt(borders, { latitude: 48.85, longitude: 2.35, accuracy: 100 }), null);
});

test("a position is precise enough up to 50 km", () => {
  assert.deepEqual([100, 50_000, 50_001].map((accuracy) => isPreciseEnough(spotIn("Testwil", accuracy))), [true, true, false]);
});
