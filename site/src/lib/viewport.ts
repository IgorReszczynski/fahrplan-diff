import type { Box, Position } from "./map-types.ts";

export const KILOMETRE = 1000;
const LARGEST_SCALE = 260;
const CLOSEST_MUNICIPALITY = 2500;

export interface Size {
  width: number;
  height: number;
}

export interface Margins {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface View {
  east: number;
  north: number;
  scale: number;
}

const NO_MARGINS: Margins = { top: 0, right: 0, bottom: 0, left: 0 };

function shifted(view: View, { top, right, bottom, left }: Margins, direction: 1 | -1): View {
  const metres = (direction * KILOMETRE) / 2 / view.scale;
  return { ...view, east: view.east + (left - right) * metres, north: view.north - (top - bottom) * metres };
}

export function fit([west, south, east, north]: Box, { width, height }: Size, margins: Margins = NO_MARGINS): View {
  const wide = Math.max(east - west, 1) / KILOMETRE;
  const high = Math.max(north - south, 1) / KILOMETRE;
  const free = { width: Math.max(1, width - margins.left - margins.right), height: Math.max(1, height - margins.top - margins.bottom) };
  const scale = Math.min(free.width / wide, free.height / high, LARGEST_SCALE);
  return shifted({ east: (west + east) / 2, north: (south + north) / 2, scale }, margins, -1);
}

export function around([west, south, east, north]: Box): Box {
  const grow = (from: number, to: number): [number, number] => {
    const missing = Math.max(0, CLOSEST_MUNICIPALITY - (to - from)) / 2;
    return [from - missing, to + missing];
  };
  const [left, right] = grow(west, east);
  const [bottom, top] = grow(south, north);
  return [left, bottom, right, top];
}

export function toGround(view: View, size: Size, x: number, y: number): Position {
  return [view.east + ((x - size.width / 2) / view.scale) * KILOMETRE, view.north - ((y - size.height / 2) / view.scale) * KILOMETRE];
}

export function toScreen(view: View, size: Size, east: number, north: number): Position {
  return [((east - view.east) / KILOMETRE) * view.scale + size.width / 2, ((view.north - north) / KILOMETRE) * view.scale + size.height / 2];
}

export function keepInside(view: View, size: Size, whole: View, [west, south, east, north]: Box, margins: Margins = NO_MARGINS): View {
  const scale = Math.min(LARGEST_SCALE, Math.max(whole.scale, view.scale));
  const centre = shifted({ ...view, scale }, margins, 1);
  const inside = (value: number, from: number, to: number, pixels: number) => {
    const half = ((pixels / 2 / scale) * KILOMETRE * whole.scale) / scale;
    return to - from <= 2 * half ? (from + to) / 2 : Math.min(to - half, Math.max(from + half, value));
  };
  return shifted(
    { scale, east: inside(centre.east, west, east, size.width - margins.left - margins.right), north: inside(centre.north, south, north, size.height - margins.top - margins.bottom) },
    margins,
    -1,
  );
}

export function zoomAt(view: View, size: Size, x: number, y: number, factor: number): View {
  const [east, north] = toGround(view, size, x, y);
  const scale = Math.min(LARGEST_SCALE, view.scale * factor);
  return { scale, east: east - ((x - size.width / 2) / scale) * KILOMETRE, north: north + ((y - size.height / 2) / scale) * KILOMETRE };
}

export function moveBy(view: View, x: number, y: number): View {
  return { ...view, east: view.east - (x / view.scale) * KILOMETRE, north: view.north + (y / view.scale) * KILOMETRE };
}
