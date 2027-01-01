import { MODES, leavingMinutes, type Place, type RunningPattern } from "./direct.ts";
import { natural } from "./format.ts";
import { DAY_TYPES } from "./labels.ts";
import type { Mode, StopLine } from "./map-types.ts";
import type { DayType, Side } from "./types.ts";

export type Every = { kind: "none" } | { kind: "trips"; count: number; first: number; last: number } | { kind: "interval"; least: number; most: number; blocks: [number, number][] };
export type RowGroup = "changed" | "same" | "gone" | "open";

interface Ends {
  terminus: number;
  next: number;
}

interface Goal extends Ends {
  named: Ends;
  termini: number[];
}

export interface LineRow {
  line: string;
  mode: Mode;
  former: string | null;
  serves: boolean;
  goal: Record<Side, Goal | null>;
  formerTerminus: number | null;
  times: Record<Side, number[]>;
  every: Record<Side, Every>;
  group: RowGroup;
}

export interface MovedLine {
  line: string;
  mode: Mode;
  to: number;
  metres: number;
  trips: number;
  all: boolean;
}

export interface Together {
  lines: string[];
  old: number;
  new: number;
}

interface Run extends Ends {
  named: Ends;
  following: number[];
  times: number[];
}

interface Bundle {
  runs: Run[];
}

const HOUR = 60;
const FIRST_HOUR = 6;
const LAST_HOUR = 20;
const LEAST_FOR_A_BLOCK = 3;
const LEAST_DIFFERENCE = 2;
const GROUPS: RowGroup[] = ["changed", "open", "same", "gone"];

export const hourOf = (minute: number) => Math.floor(minute / HOUR);

function median(values: number[]): number {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function intervalIn(blocks: number[][], from: number, to: number): { least: number; most: number } {
  const byHour = new Map<number, number[]>();
  for (const block of blocks) {
    for (const [position, time] of block.slice(0, -1).entries()) {
      const hour = hourOf(time);
      if (hour >= from && hour < to) byHour.set(hour, [...(byHour.get(hour) ?? []), block[position + 1]! - time]);
    }
  }
  const middles = [...byHour.values()].map(median);
  return { least: Math.floor(Math.min(...middles)), most: Math.ceil(Math.max(...middles)) };
}

function blocksOf(times: number[]): number[][] {
  const blocks: number[][] = [];
  for (const time of times) {
    const block = blocks.at(-1);
    if (block && hourOf(time) - hourOf(block.at(-1)!) <= 1) block.push(time);
    else blocks.push([time]);
  }
  return blocks;
}

export function everyOf(departures: number[]): Every {
  if (departures.length === 0) return { kind: "none" };
  const times = [...new Set(departures)].sort((a, b) => a - b);
  const hours = new Set(times.map(hourOf));
  const allDay = Array.from({ length: LAST_HOUR - FIRST_HOUR }, (_, position) => FIRST_HOUR + position).every((hour) => hours.has(hour));
  if (allDay) return { kind: "interval", ...intervalIn([times], FIRST_HOUR, LAST_HOUR), blocks: [] };
  const blocks = blocksOf(times);
  if (blocks.length === 2 && blocks.every((block) => block.length >= LEAST_FOR_A_BLOCK)) {
    return { kind: "interval", ...intervalIn(blocks, 0, Number.POSITIVE_INFINITY), blocks: blocks.map((block) => [block[0]!, block.at(-1)!]) };
  }
  return { kind: "trips", count: departures.length, first: times[0]!, last: times.at(-1)! };
}

function runsOf(pattern: RunningPattern, stop: number, dayType: DayType): Run[] {
  const { calls, real, board, linked_from, departures } = pattern;
  const leaving = leavingMinutes(pattern);
  return board
    .filter((at) => calls[at] === stop)
    .map((at) => {
      const end = linked_from !== undefined && at < linked_from ? linked_from : calls.length - 1;
      const after = calls.slice(at + 1, end + 1);
      const back = after.indexOf(stop);
      return { following: [...new Set(back > 0 ? after.slice(0, back) : after)], next: after[0]!, terminus: calls[end]!, named: { next: real[at + 1]!, terminus: real[end]! }, times: departures[dayType].map((departure) => departure + leaving[at]!) };
    });
}

function sharedOf(one: number[], other: number[]): { shared: number; inOrder: boolean } {
  const places = one.map((stop) => other.indexOf(stop)).filter((at) => at >= 0);
  let order = 0;
  for (const [position, first] of places.entries()) for (const second of places.slice(position + 1)) order += Math.sign(second - first);
  return { shared: places.length, inOrder: places.length < 2 || order > 0 };
}

function sameWay(one: Run, other: Run): number {
  const { shared, inOrder } = sharedOf(one.following, other.following);
  return inOrder && (other.following.includes(one.next) || one.following.includes(other.next)) ? shared + (one.next === other.next ? 0.5 : 0) : 0;
}

function merged(runs: Run[]): Run[] {
  return [...Map.groupBy(runs, ({ next, terminus, named, following }) => `${next} ${terminus} ${named.next} ${named.terminus} ${following.join(" ")}`).values()].map((same) => ({ ...same[0]!, times: same.flatMap(({ times }) => times) }));
}

function directionsOf(all: Run[]): Bundle[] {
  const bundles: Bundle[] = [];
  const runs = merged(all);
  for (const run of runs.toSorted((a, b) => b.following.length - a.following.length || b.times.length - a.times.length)) {
    const found = bundles.map((bundle) => ({ bundle, shared: Math.max(...bundle.runs.map((other) => sameWay(run, other))) })).sort((a, b) => b.shared - a.shared)[0];
    if (found && found.shared > 0) found.bundle.runs.push(run);
    else bundles.push({ runs: [run] });
  }
  return bundles;
}

function likeness(before: Bundle, after: Bundle): number {
  return Math.max(
    ...before.runs.flatMap((one) =>
      after.runs.map((other) => {
        const { shared, inOrder } = sharedOf(one.following, other.following);
        return inOrder && shared > 0 ? shared + (one.next === other.next ? 0.5 : 0) + (one.terminus === other.terminus ? 0.25 : 0) : 0;
      }),
    ),
  );
}

function paired(before: Bundle[], after: Bundle[]): Record<Side, Bundle | null>[] {
  const pairs = before.flatMap((old) => after.map((now) => ({ old, new: now, likeness: likeness(old, now) }))).filter((pair) => pair.likeness > 0);
  const taken = new Set<Bundle>();
  const found: Record<Side, Bundle | null>[] = [];
  for (const { old, new: now } of pairs.sort((a, b) => b.likeness - a.likeness)) {
    if (taken.has(old) || taken.has(now)) continue;
    taken.add(old).add(now);
    found.push({ old, new: now });
  }
  return [...found, ...after.filter((one) => !taken.has(one)).map((one) => ({ old: null, new: one })), ...before.filter((one) => !taken.has(one)).map((one) => ({ old: one, new: null }))];
}

function goalOf(bundle: Bundle | null): Goal | null {
  if (!bundle) return null;
  const trips = (runs: Run[]) => runs.reduce((sum, { times }) => sum + times.length, 0);
  const busiest = (runs: Run[], endsOf: (run: Run) => Ends) => [...Map.groupBy(runs, (run) => `${endsOf(run).next} ${endsOf(run).terminus}`).values()].sort((a, b) => trips(b) - trips(a))[0] as [Run, ...Run[]];
  const most = busiest(bundle.runs, (run) => run);
  const [{ next, terminus }] = most;
  const [{ named }] = busiest(most, (run) => run.named);
  return { next, terminus, named, termini: [...new Set(bundle.runs.map((run) => run.terminus))] };
}

function formerTerminusOf(old: Goal | null, now: Goal | null): number | null {
  if (!old || !now || old.terminus === now.terminus) return null;
  if (old.named.terminus === now.terminus) return null;
  return now.termini.includes(old.terminus) && old.termini.includes(now.terminus) ? null : old.named.terminus;
}

function timesOf(bundle: Bundle | null): number[] {
  return (bundle?.runs ?? []).flatMap(({ times }) => times).sort((a, b) => a - b);
}

export function everyText(every: Every): string {
  if (every.kind === "none") return "keine Abfahrt";
  if (every.kind === "trips") return every.count === 1 ? "1 Fahrt" : `${every.count} Fahrten`;
  return `alle ${every.least === every.most ? every.least : `${every.least}–${every.most}`} Min.`;
}

export function clock(minute: number): string {
  return `${hourOf(minute) % 24}.${String(minute % HOUR).padStart(2, "0")}`;
}

export function spanText(every: Every): string {
  if (every.kind === "none") return "";
  if (every.kind === "trips") return every.count === 1 ? `um ${clock(every.first)}` : `${clock(every.first)} bis ${clock(every.last)}`;
  return every.blocks.length === 0 ? "" : `nur ${every.blocks.map(([from, to]) => `${clock(from)}–${clock(to)}`).join(" und ")}`;
}

function groupOf(times: Record<Side, number[]>, every: Record<Side, Every>, open: boolean): RowGroup {
  if (open) return "open";
  if (times.new.length === 0) return "gone";
  return Math.abs(times.new.length - times.old.length) < LEAST_DIFFERENCE && everyText(every.old) === everyText(every.new) ? "same" : "changed";
}

export function rowsAt(place: Place, stop: number, dayType: DayType, unsure = false): LineRow[] {
  const { patterns } = place.runningOn(dayType);
  const { lines } = place.file;
  const here = patterns.filter(({ calls, board }) => board.some((at) => calls[at] === stop));
  const rows = [...Map.groupBy(here, ({ line }) => `${place.modeOf(line)} ${lines[line]!.name}`).values()].flatMap((same): LineRow[] => {
    const numbers = [...new Set(same.map(({ line }) => line))];
    const [first] = numbers as [number];
    const open = unsure || numbers.some((line) => lines[line]!.incomplete !== undefined);
    const sides = (side: Side) => directionsOf(same.filter((one) => one.side === side).flatMap((pattern) => runsOf(pattern, stop, dayType)));
    const serves = same.some(({ side }) => side === "new");
    return paired(sides("old"), sides("new")).map((bundles) => {
      const times = { old: timesOf(bundles.old), new: timesOf(bundles.new) };
      const goal = { old: goalOf(bundles.old), new: goalOf(bundles.new) };
      const every = { old: everyOf(times.old), new: everyOf(times.new) };
      return {
        line: lines[first]!.name,
        mode: place.modeOf(first),
        former: numbers.map((line) => lines[line]!.name_old).find((name) => name !== undefined) ?? null,
        serves,
        goal,
        formerTerminus: formerTerminusOf(goal.old, goal.new),
        times,
        every,
        group: groupOf(times, every, open),
      };
    });
  });
  return inOrder(rows);
}

export function inOrder(rows: LineRow[]): LineRow[] {
  const key = ({ group, mode, line }: LineRow) => `${group} ${mode} ${line}`;
  const busiest = new Map([...Map.groupBy(rows, key)].map(([name, same]) => [name, Math.max(...(["old", "new"] as const).map((side) => same.reduce((sum, { times }) => sum + times[side].length, 0)))]));
  const trips = ({ times }: LineRow) => Math.max(times.old.length, times.new.length);
  return rows.toSorted(
    (a, b) =>
      GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group) ||
      busiest.get(key(b))! - busiest.get(key(a))! ||
      MODES.indexOf(a.mode) - MODES.indexOf(b.mode) ||
      natural(a.line, b.line) ||
      trips(b) - trips(a),
  );
}

export function nearestServed(lines: StopLine[], dayType: DayType): Map<string, [stop: number, metres: number]> {
  const day = DAY_TYPES.indexOf(dayType);
  const found = new Map<string, [number, number]>();
  for (const [name, same] of Map.groupBy(lines, (one) => one.name)) {
    const [near] = (same.length === 1 ? (same[0]!.nearby ?? []) : []).filter((one) => one[2 + day]! > 0).sort((a, b) => a[1] - b[1]);
    if (near) found.set(name, [near[0], near[1]]);
  }
  return found;
}

export function hasLost({ group, times }: Pick<LineRow, "group" | "times">): boolean {
  return group === "gone" || (group === "changed" && times.new.length < times.old.length);
}

export function rowToExplain<T extends Pick<LineRow, "line" | "group" | "times">>(rows: T[], line: string): T | undefined {
  const own = rows.filter((row) => row.line === line);
  return own.find(hasLost) ?? own[0];
}

export function movedFrom(place: Place, stop: number, dayType: DayType): MovedLine[] {
  return place
    .runningOn(dayType)
    .moves.filter(({ from, boardings }) => from === stop && boardings > 0)
    .map(({ line, mode, to, metres, boardings, all }) => ({ line, mode, to, metres, trips: boardings, all }))
    .sort((a, b) => b.trips - a.trips || natural(a.line, b.line));
}

export function togetherWith(row: LineRow, rows: LineRow[]): Together | null {
  if (row.group !== "changed" && row.group !== "gone") return null;
  const goals = ({ goal }: LineRow) => [goal.old, goal.new].filter((one) => one !== null);
  const sameGoal = (other: LineRow) => goals(row).some((one) => goals(other).some(({ next, terminus }) => next === one.next && terminus === one.terminus));
  const others = rows.filter((other) => other !== row && other.line !== row.line && other.group !== "open" && sameGoal(other));
  if (others.length === 0) return null;
  const all = [row, ...others].sort((a, b) => natural(a.line, b.line));
  const sum = (side: Side) => all.reduce((total, { times }) => total + times[side].length, 0);
  return { lines: [...new Set(all.map(({ line }) => line))], old: sum("old"), new: sum("new") };
}

export interface HourOfDay {
  hour: number;
  old: number;
  new: number;
}

export function hoursOf(rows: LineRow[]): number[] {
  const hours = rows.flatMap(({ times }) => [...times.old, ...times.new]).map(hourOf);
  const first = Math.min(...hours);
  return hours.length === 0 ? [] : Array.from({ length: Math.max(...hours) - first + 1 }, (_, position) => first + position);
}

export function perHour({ times }: LineRow, hours: number[]): HourOfDay[] {
  const count = (side: Side, hour: number) => times[side].filter((time) => hourOf(time) === hour).length;
  return hours.map((hour) => ({ hour, old: count("old", hour), new: count("new", hour) }));
}

export function largestHour(row: LineRow): HourOfDay | null {
  const { old, new: now } = row.times;
  if (row.group !== "changed" || old.length === 0 || old.length === now.length) return null;
  const direction = Math.sign(now.length - old.length);
  const change = (one: HourOfDay) => (one.new - one.old) * direction;
  return perHour(row, hoursOf([row])).reduce((best, one) => (change(one) > change(best) ? one : best));
}
