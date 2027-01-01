import type { Box } from "./map-types.ts";
import { fit, type Margins, type Size, type View } from "./viewport.ts";

export interface Frame {
  left: number;
  top: number;
  size: Size;
  view: View;
  bar: { kilometres: number; width: number };
}

const GAP = 8;
const INSIDE: Margins = { top: 52, right: 10, bottom: 10, left: 10 };
const BAR_LENGTHS = [50, 20, 10, 5, 2, 1];
const LONGEST_BAR = 0.3;

function inGrid(boxes: Box[], area: Box, across: boolean): Frame[] {
  const [left, top, right, bottom] = area;
  const size: Size = {
    width: across ? (right - left - GAP * (boxes.length - 1)) / boxes.length : right - left,
    height: across ? bottom - top : (bottom - top - GAP * (boxes.length - 1)) / boxes.length,
  };
  return boxes.map((box, position) => {
    const view = fit(box, size, INSIDE);
    const kilometres = BAR_LENGTHS.find((length) => length * view.scale <= size.width * LONGEST_BAR) ?? 1;
    return {
      left: left + (across ? position * (size.width + GAP) : 0),
      top: top + (across ? 0 : position * (size.height + GAP)),
      size,
      view,
      bar: { kilometres, width: kilometres * view.scale },
    };
  });
}

function smallest(frames: Frame[], boxes: Box[]): number {
  return Math.min(...frames.map(({ view }, position) => {
    const [west, south, east, north] = boxes[position]!;
    return (east - west) * (north - south) * view.scale ** 2;
  }));
}

export function framesFor(boxes: Box[], area: Box): Frame[] {
  const [across, below] = [inGrid(boxes, area, true), inGrid(boxes, area, false)];
  return smallest(across, boxes) >= smallest(below, boxes) ? across : below;
}
