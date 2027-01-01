import assert from "node:assert/strict";
import { test } from "node:test";
import { framesFor } from "../src/lib/frames.ts";
import type { Box } from "../src/lib/map-types.ts";
import { toScreen } from "../src/lib/viewport.ts";

const square: Box = [0, 0, 10_000, 10_000];
const wide: Box = [20_000, 0, 60_000, 10_000];

test("frames stand beside each other in a wide window and below each other in a narrow one, without overlap", () => {
  const beside = framesFor([square, square], [0, 0, 800, 300]);
  assert.deepEqual(beside.map(({ left, top, size }) => [left, top, size.width, size.height]), [[0, 0, 396, 300], [404, 0, 396, 300]]);
  const below = framesFor([square, square], [10, 100, 310, 900]);
  assert.deepEqual(below.map(({ left, top, size }) => [left, top, size.width, size.height]), [[10, 100, 300, 396], [10, 504, 300, 396]]);
});

test("every region is whole in its own frame, below the name", () => {
  const boxes = [square, wide, square];
  framesFor(boxes, [0, 0, 900, 500]).forEach(({ size, view }, position) => {
    const [west, south, east, north] = boxes[position]!;
    const [left, top] = toScreen(view, size, west, north);
    const [right, bottom] = toScreen(view, size, east, south);
    assert.ok(left >= 9.99 && top >= 51.99 && right <= size.width - 9.99 && bottom <= size.height - 9.99, `${position}: ${[left, top, right, bottom]}`);
  });
});

test("the line of the scale is as long on the map as its number says", () => {
  for (const { bar, view, size } of framesFor([square, wide], [0, 0, 900, 500])) {
    const [from] = toScreen(view, size, 0, 0);
    const [to] = toScreen(view, size, bar.kilometres * 1000, 0);
    assert.ok(Math.abs(to - from - bar.width) < 1e-6);
    assert.ok(bar.width <= size.width * 0.3);
  }
});
