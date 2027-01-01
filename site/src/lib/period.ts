import { DAY_TYPES } from "./labels.ts";
import type { CantonStop, DatedPeriod, MapStops, PerDay, Period, StopColumns } from "./map-types.ts";
import { number } from "./format.ts";

function shortDate(iso: string, withYear = true): string {
  const [year, month, day] = iso.split("-").map(Number);
  return `${day}.${month}.${withYear ? year : ""}`;
}

function fromTo(first: string, last: string): string {
  return `vom ${shortDate(first, first.slice(0, 4) !== last.slice(0, 4))} bis ${shortDate(last)}`;
}

export function isDated(period: Period | undefined): period is DatedPeriod {
  return period !== undefined && "side" in period;
}

export function periodText(period: Period, old: number): string {
  if (!isDated(period)) return `an ${number(period.holds[0])} von ${number(period.holds[1])} Tagen`;
  const outside = number(period.outside);
  const who = period.side === "old" ? `${number(old)} ` : "";
  if ("pause" in period) return `${who}nicht ${fromTo(...period.pause)}, dann ${outside}`;
  const { from, to, outside_from: after } = period;
  if (from !== null && to !== null) return `${who}nur ${fromTo(from, to)}, sonst ${outside}`;
  if (from !== null) return `${who}erst ab ${shortDate(from)}, vorher ${outside}`;
  return period.side === "old" ? `schon seit ${shortDate(after!)}` : `nur bis ${shortDate(to!)}, danach ${outside}`;
}

export function withPeriods(stops: StopColumns, named: Iterable<CantonStop>): MapStops {
  const partly = Object.fromEntries(DAY_TYPES.map((dayType) => [dayType, stops.x.map(() => 0)])) as PerDay<number[]>;
  for (const { i, period = {} } of named) for (const dayType of DAY_TYPES) if (isDated(period[dayType])) partly[dayType][i] = 1;
  return { ...stops, partly };
}

export function partlyText(amount: number): string {
  return `${number(amount)} davon ab oder bis zu einem Datum`;
}
