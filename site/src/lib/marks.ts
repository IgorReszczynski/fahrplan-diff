import { DAY_TYPES } from "./labels.ts";
import type { PerDay, StopColumns } from "./map-types.ts";
import type { DayType } from "./types.ts";

export const LEAST_CHANGE = 1;
export const HOLE = 0.6;
const INK_PER_DEPARTURE = 0.079;
const LARGEST_GROWTH = 60;
const POINT = 0.37;
const POINT_GROWTH = 0.43;
const LARGEST_POINT = 1.75;
const SMALLEST_MARK = 1.15;

export interface Changes {
  order: Uint32Array;
  change: Int32Array;
}

export function changeAt(stops: StopColumns, dayType: DayType, index: number): number {
  return stops.new[dayType][index]! - stops.old[dayType][index]! - stops.moved[dayType][index]!;
}

export function isMark(change: number): boolean {
  return Math.abs(change) >= LEAST_CHANGE;
}

export function changesOn(stops: StopColumns, dayType: DayType): Changes {
  const change = Int32Array.from(stops.x, (_, index) => changeAt(stops, dayType, index));
  const marked = [...change.keys()].filter((index) => isMark(change[index]!));
  const order = Uint32Array.from(marked.sort((a, b) => Math.abs(change[b]!) - Math.abs(change[a]!) || change[a]! - change[b]! || a - b));
  return { order, change };
}

export function countsByMunicipality(stops: StopColumns): Map<number, { stops: number; fewer: PerDay<number>; more: PerDay<number> }> {
  const none = () => ({ weekday: 0, saturday: 0, sunday: 0 });
  const counts = new Map<number, { stops: number; fewer: PerDay<number>; more: PerDay<number> }>();
  stops.bfs.forEach((bfs, index) => {
    const count = counts.get(bfs) ?? { stops: 0, fewer: none(), more: none() };
    count.stops += 1;
    for (const dayType of DAY_TYPES) {
      const change = changeAt(stops, dayType, index);
      if (isMark(change)) count[change < 0 ? "fewer" : "more"][dayType] += 1;
    }
    counts.set(bfs, count);
  });
  return counts;
}

export function pointRadius(scale: number): number {
  return Math.min(LARGEST_POINT, POINT * scale ** POINT_GROWTH);
}

export function discRadius(departures: number, scale: number): number {
  const radius = Math.sqrt((INK_PER_DEPARTURE * departures * Math.min(scale, LARGEST_GROWTH)) / Math.PI);
  return Math.max(radius, SMALLEST_MARK * pointRadius(scale));
}

export function ringRadius(departures: number, scale: number): number {
  return discRadius(departures, scale) / Math.sqrt(1 - HOLE ** 2);
}
