import type { Box } from "./map-types.ts";
import type { Circle } from "./marks.ts";
import type { Size } from "./viewport.ts";

const BESIDE = 4;
const SPACE = 4;
const LINE = 9;
const LETTERS = 7;
const AWAY = [-60, -40, -20, 0, 20, 40, 60];
const ABOVE = [-42, -28, -14, 0, 14, 28, 42];
const NEAR = 14;
const SHIFTS = AWAY.flatMap((right) => ABOVE.map((down): [number, number] => [right, down])).sort((a, b) => Math.hypot(...a) - Math.hypot(...b));

export interface Name {
  text: string;
  width: number;
  spots: [left: number, middle: number][];
}

export interface PlacedName {
  text: string;
  left: number;
  middle: number;
}

export function beside({ x, y, radius }: Circle, width: number): Name["spots"] {
  return [
    [x + radius + BESIDE, y],
    [x - radius - BESIDE - width, y],
    [x - width / 2, y - radius - LINE],
    [x - width / 2, y + radius + LINE],
  ];
}

export function within([x, y]: [number, number], [west, north, east, south]: Box, width: number): Name["spots"] {
  return SHIFTS.map(([right, down]): [number, number] => [x + right, y + down])
    .filter(([middle, line]) => Math.hypot(middle - x, line - y) <= NEAR || (middle >= west && middle <= east && line >= north && line <= south))
    .map(([middle, line]) => [middle - width / 2, line]);
}

function covers([west, north, east, south]: Box, { x, y, radius }: Circle): boolean {
  const [right, down] = [x - Math.min(east, Math.max(west, x)), y - Math.min(south, Math.max(north, y))];
  return right * right + down * down < radius * radius;
}

export function overlaps(a: Box, b: Box): boolean {
  return a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
}

export function placeNames(names: Iterable<Name>, marks: readonly Circle[], { width, height }: Size): PlacedName[] {
  const taken: Box[] = [];
  const placed: PlacedName[] = [];
  for (const { text, width: length, spots } of names) {
    for (const [left, middle] of spots) {
      const box: Box = [left - SPACE, middle - LINE, left + length + SPACE, middle + LINE];
      if (box[0] < 0 || box[2] > width || box[1] < 0 || box[3] > height || taken.some((one) => overlaps(one, box))) continue;
      const letters: Box = [left - 1, middle - LETTERS, left + length + 1, middle + LETTERS];
      if (marks.some((mark) => covers(letters, mark))) continue;
      taken.push(box);
      placed.push({ text, left, middle });
      break;
    }
  }
  return placed;
}
