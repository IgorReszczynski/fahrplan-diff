import { DAY_TYPES } from "./labels.ts";
import type { CantonStop, DatedPeriod, PerDay, Period, StopColumns } from "./map-types.ts";
import { number } from "./format.ts";

function shortDate(iso: string, withYear = true): string {
  const [year, month, day] = iso.split("-").map(Number);
  return `${day}.${month}.${withYear ? year : ""}`;
}

function fromTo(first: string, last: string): string {
  return `vom ${shortDate(first, first.slice(0, 4) !== last.slice(0, 4))} bis ${shortDate(last)}`;
}

function isNextDate(before: string, after: string): boolean {
  const [first, second] = [new Date(before), new Date(after)];
  const weekend = first.getUTCDay() % 6 === 0;
  const days = weekend ? 7 : first.getUTCDay() === 5 ? 3 : 1;
  return second.getTime() - first.getTime() === days * 86_400_000;
}

export function isDated(period: Period | undefined): period is DatedPeriod {
  return period !== undefined && "side" in period;
}

export function periodText(period: Period, old: number): string {
  if (!isDated(period)) return `an ${number(period.holds[0])} von ${number(period.holds[1])} Tagen`;
  const outside = number(period.outside);
  const who = period.side === "old" ? `${number(old)} ` : "";
  if ("pause" in period) return `${who}nicht ${fromTo(...period.pause)}, dann ${outside}`;
  const { from, to, outside_until: before, outside_from: after } = period;
  if (from !== null && to !== null) return `${who}nur ${fromTo(from, to)}, sonst ${outside}`;
  if (from !== null) return `${who}erst ab ${shortDate(from)}, ${isNextDate(before!, from) ? `vorher ${outside}` : `${outside} bis ${shortDate(before!)}`}`;
  if (period.side === "old") return `schon seit ${shortDate(after!)}`;
  return `nur bis ${shortDate(to!)}, ${isNextDate(to!, after!) ? `danach ${outside}` : `${outside} ab ${shortDate(after!)}`}`;
}

export function partlyColumns(stops: StopColumns, named: CantonStop[]): PerDay<number[]> {
  const partly = Object.fromEntries(DAY_TYPES.map((dayType) => [dayType, stops.x.map(() => 0)])) as PerDay<number[]>;
  for (const { i, period = {} } of named) for (const dayType of DAY_TYPES) if (isDated(period[dayType])) partly[dayType][i] = 1;
  return partly;
}

export function partlyText(amount: number): string {
  return `${number(amount)} davon ab oder bis zu einem Datum`;
}
