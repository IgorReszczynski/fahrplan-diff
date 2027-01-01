import { DAY_TYPES } from "./labels.ts";
import type { CantonStop, MapStops, PerDay, StopColumns } from "./map-types.ts";
import { LEAST_CHANGE } from "./marks.ts";
import { partlyColumns } from "./period.ts";
import type { DayType } from "./types.ts";

export interface Totals {
  old: number;
  new: number;
}

export const SWINGS = "schwankt übers Jahr";
export const YEARLY = "Mittel des Jahres";
const CONFIRMED_SHARE = 0.5;

function unevenStops({ uneven }: StopColumns, dayType: DayType): number[] {
  return uneven[dayType].flatMap((value, index) => (value === 1 ? [index] : []));
}

function yearlyColumns(stops: StopColumns, named: CantonStop[]): MapStops["yearly"] {
  const years = new Map(named.map(({ i, year }) => [i, year]));
  const columns = (dayType: DayType) => {
    const means = unevenStops(stops, dayType).map((index) => {
      const mean = years.get(index)?.[dayType];
      if (!mean) throw new Error(`Für die Haltestelle ${index} fehlt das Mittel des Jahres`);
      return mean;
    });
    return { old: means.map(([old]) => old), new: means.map(([, now]) => now) };
  };
  return Object.fromEntries(DAY_TYPES.map((dayType) => [dayType, columns(dayType)])) as PerDay<{ old: number[]; new: number[] }>;
}

export function mapStops(stops: StopColumns, named: CantonStop[]): MapStops {
  return { ...stops, partly: partlyColumns(stops, named), yearly: yearlyColumns(stops, named) };
}

export function yearlyMeans(stops: MapStops, dayType: DayType): Map<number, Totals> {
  const { old, new: now } = stops.yearly[dayType];
  return new Map(unevenStops(stops, dayType).map((index, at) => [index, { old: old[at]!, new: now[at]! }]));
}

export function tenths(value: number): number {
  return Math.round(value * 10) / 10;
}

export function swings(total: Totals, yearly: Totals): boolean {
  const change = total.new - total.old;
  const overYear = tenths(yearly.new - yearly.old);
  if (Math.abs(change) < LEAST_CHANGE) return Math.abs(overYear) >= LEAST_CHANGE;
  return change * overYear <= 0 || Math.abs(overYear) < CONFIRMED_SHARE * Math.abs(change);
}
