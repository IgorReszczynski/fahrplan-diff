import assert from "node:assert/strict";
import { test } from "node:test";
import { HOLE, LARGEST_MARK, changeAt, changesOn, countsByMunicipality, discRadius, onlyIn, pointRadius, ringRadius, unevenText } from "../src/lib/marks.ts";
import type { StopColumns } from "../src/lib/map-types.ts";
import { Borders, contains } from "../src/lib/topology.ts";
import { around, fit, keepInside, moveBy, toGround, toScreen, zoomAt } from "../src/lib/viewport.ts";
import { HALTS, inventedMap } from "./invented-map.ts";

const stops = inventedMap().get("stops.json") as StopColumns;
const index = (name: string) => HALTS.findIndex((one) => one.name === name);
const COUNTRY = { phone: 0.92, desktop: 2.9 };

test("the change is new minus old without what moved to a neighbouring stop", () => {
  assert.equal(changeAt(stops, "weekday", index("Testwil, Post")), -20);
  assert.equal(changeAt(stops, "weekday", index("Testwil, Alte Halde")), 0);
  assert.equal(changeAt(stops, "weekday", index("Testwil, Neue Halde")), 0);
});

test("only stops with a change are marks, the large ones first, so a small one lies on top", () => {
  const { order } = changesOn(stops, "weekday");
  assert.deepEqual([...order].map((position) => HALTS[position]!.name), ["Testwil, Post", "Testwil, Kirche", "Weitwil, Dorf", "Gleichwil, Ende"]);
  const one = { x: [0, 0, 0], y: [0, 0, 0], bfs: [1, 1, 1], old: { weekday: [5, 5, 5] }, new: { weekday: [6, 5, 4] }, moved: { weekday: [0, 0, 0] }, uneven: { weekday: [0, 0, 0] }, incomplete: [0, 0, 0] } as unknown as StopColumns;
  assert.deepEqual([...changesOn(one, "weekday").order], [2, 0]);
  assert.deepEqual([...changesOn(stops, "saturday").order].map((position) => HALTS[position]!.name), ["Weitwil, Dorf"]);
});

test("a stop that the year does not confirm is no mark on that day type, and the page says how many there are", () => {
  const badi = index("Weitwil, Badi");
  assert.deepEqual([stops.old.weekday[badi], stops.new.weekday[badi], changeAt(stops, "weekday", badi)], [14, 0, 0]);
  assert.ok(!changesOn(stops, "weekday").order.includes(badi));
  const weitwil = countsByMunicipality(stops).get(9050)!;
  assert.deepEqual([weitwil.fewer.weekday, weitwil.uneven.weekday, weitwil.uneven.saturday], [0, 1, 0]);
  const sure = { ...stops, uneven: { ...stops.uneven, weekday: stops.uneven.weekday.map(() => 0) } };
  assert.equal(changeAt(sure, "weekday", badi), -14);
  assert.equal(unevenText(1285), "1’285 Haltestellen fahren nicht an allen Tagen gleich. Sie sind nicht als Ring oder Scheibe gezeichnet.");
  assert.equal(unevenText(0), "");
});

const discInk = (departures: number, scale: number) => Math.PI * discRadius(departures, scale) ** 2;
const ringInk = (departures: number, scale: number) => Math.PI * ringRadius(departures, scale) ** 2 * (1 - HOLE ** 2);

test("a ring and a disc of the same number have the same inked area, and it grows with the number", () => {
  for (const scale of Object.values(COUNTRY)) {
    for (const departures of [1, 7, 50, 400]) assert.ok(Math.abs(ringInk(departures, scale) / discInk(departures, scale) - 1) < 1e-9);
    assert.ok(Math.abs(discInk(400, scale) / discInk(100, scale) - 4) < 1e-9);
  }
});

test("marks are small at country scale, grow with the zoom and never fall below a point", () => {
  assert.ok(2 * discRadius(40, COUNTRY.desktop) < 4);
  assert.ok(2 * discRadius(40, COUNTRY.phone) < 2.5);
  assert.ok(discRadius(40, 30) > 2 * discRadius(40, COUNTRY.desktop));
  assert.equal(discRadius(40, 200), discRadius(40, 60));
  for (const scale of [0.9, 3, 30, 200]) assert.ok(discRadius(1, scale) > pointRadius(scale));
});

test("a mark stops growing, so that neighbours stay visible", () => {
  assert.equal(discRadius(5000, 60), LARGEST_MARK);
  assert.ok(discRadius(100, 60) < LARGEST_MARK);
});

test("a stop runs in one year only when no day type has departures in the other and the year confirms it", () => {
  const at = (name: string, from = stops) => onlyIn(from, index(name));
  assert.deepEqual([at("Gleichwil, Ende"), at("Weitwil, Dorf"), at("Testwil, Post"), at("Weitwil, Badi")], ["old", "new", null, null]);
  const gap = { ...stops, incomplete: HALTS.map(({ name }) => Number(name === "Weitwil, Dorf")) };
  assert.equal(at("Weitwil, Dorf", gap), null);
  const sunday = { ...stops, new: { ...stops.new, sunday: HALTS.map(() => 1) } };
  assert.equal(at("Gleichwil, Ende", sunday), null);
});

test("the view turns places into pixels and back, and north is up", () => {
  const size = { width: 300, height: 200 };
  const view = fit([0, 0, 30000, 10000], size);
  assert.equal(view.scale, 10);
  assert.deepEqual(toScreen(view, size, 0, 10000), [0, 50]);
  assert.deepEqual(toGround(view, size, 0, 50), [0, 10000]);
  const closer = zoomAt(view, size, 60, 80, 3);
  assert.deepEqual(toGround(closer, size, 60, 80).map(Math.round), toGround(view, size, 60, 80).map(Math.round));
  assert.deepEqual(toScreen(moveBy(view, 12, -5), size, ...toGround(view, size, 100, 100)).map(Math.round), [112, 95]);
});

test("the whole country cannot be moved, and closer its corner never passes the middle of the window", () => {
  const size = { width: 300, height: 200 };
  const extent = [0, 0, 30000, 20000] as [number, number, number, number];
  const whole = fit(extent, size);
  assert.deepEqual(keepInside(moveBy(zoomAt(whole, size, 150, 100, 0.2), 500, 500), size, whole, extent), whole);
  const corner = keepInside(moveBy(zoomAt(whole, size, 150, 100, 4), 9999, 9999), size, whole, extent);
  const [left, top] = toScreen(corner, size, 0, 20000);
  assert.ok(left > 0 && left < 150 && top > 0 && top < 100, `${left}, ${top}`);
  assert.deepEqual(around([0, 0, 500, 9000]), [-1000, 0, 1500, 9000]);
});

test("borders: the outline is used once, inner borders twice, and a point lies in its municipality", () => {
  const borders = new Borders(inventedMap().get("borders.topojson") as ConstructorParameters<typeof Borders>[0]);
  assert.equal(borders.shared("cantons", 1).length, 16);
  assert.equal(borders.shared("cantons", 2).length, 12);
  const testwil = borders.polygon("municipalities", "9001");
  assert.ok(contains(testwil, 107500, 112500));
  assert.ok(!contains(testwil, 112500, 112500));
  assert.throws(() => borders.polygon("municipalities", "1"), /Grenze fehlt: 1/);
});
