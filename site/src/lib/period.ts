import { DAY_TYPES } from "./labels.ts";
import type { CantonStop, MapStops, PerDay, Period, StopColumns } from "./map-types.ts";
import type { DayType } from "./types.ts";
import { number } from "./format.ts";

const SATURDAY = 6;
const DAYS_IN_WEEK = 7;

function shortDate(iso: string, withYear = true): string {
  const [year, month, day] = iso.split("-").map(Number);
  return `${day}.${month}.${withYear ? year : ""}`;
}

function fromTo(first: string, last: string): string {
  return `vom ${shortDate(first, first.slice(0, 4) !== last.slice(0, 4))} bis ${shortDate(last)}`;
}

function nextDate(iso: string, dayType: DayType): string {
  const date = new Date(`${iso}T00:00:00Z`);
  const step = () => date.setUTCDate(date.getUTCDate() + 1);
  if (dayType === "weekday") do step(); while (date.getUTCDay() % SATURDAY === 0);
  else date.setUTCDate(date.getUTCDate() + DAYS_IN_WEEK);
  return date.toISOString().slice(0, 10);
}

export function periodText(period: Period, dayType: DayType, old: number): string {
  if (!("side" in period)) return `an ${number(period.holds[0])} von ${number(period.holds[1])} Tagen`;
  const outside = number(period.outside);
  const who = period.side === "old" ? `${number(old)} ` : "";
  if ("pause" in period) return `${who}nicht ${fromTo(...period.pause)}, dann ${outside}`;
  const { from, to } = period;
  if (from !== null && to !== null) return `${who}nur ${fromTo(from, to)}, sonst ${outside}`;
  if (from !== null) return `${who}erst ab ${shortDate(from)}, vorher ${outside}`;
  return period.side === "old" ? `schon seit ${shortDate(nextDate(to!, dayType))}` : `nur bis ${shortDate(to!)}, danach ${outside}`;
}

export function withPeriods(stops: StopColumns, named: Iterable<CantonStop>): MapStops {
  const partly = Object.fromEntries(DAY_TYPES.map((dayType) => [dayType, stops.x.map(() => 0)])) as PerDay<number[]>;
  for (const { i, period = {} } of named) for (const dayType of DAY_TYPES) if (period[dayType]) partly[dayType][i] = 1;
  return { ...stops, partly };
}

export function partlyText(amount: number): string {
  return `${number(amount)} davon nicht das ganze Jahr`;
}
