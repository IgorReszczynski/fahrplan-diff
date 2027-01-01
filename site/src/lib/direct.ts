import { NO_FILTERS, type Filters } from "./address.ts";
import { provenWithoutLinks } from "./links.ts";
import { natural } from "./format.ts";
import { DAY_TYPES } from "./labels.ts";
import type { Mode, Pattern, PlaceFile, Position, StopColumns } from "./map-types.ts";
import type { DayType, Side } from "./types.ts";

export type Kind = "gone" | "fewer" | "new" | "more" | "same" | "open";

export interface Move {
  from: number;
  to: number;
  line: string;
  mode: Mode;
  metres: number;
  trips: number;
  boardings: number;
  all: boolean;
}

export interface Destination {
  stop: number;
  kind: Kind;
  old: number;
  new: number;
  lines: string[];
  moves: Move[];
  otherDates: boolean;
}

export interface Segment {
  from: number;
  to: number;
  kind: "gone" | "new" | "both" | "open";
  mode: Mode;
  old: number;
  new: number;
  open: boolean;
}

export interface Direct {
  destinations: Destination[];
  segments: Segment[];
}

export interface Choices {
  stops: string[];
  modes: Mode[];
  lines: string[];
}

export interface RunningPattern extends Pattern {
  real: number[];
}

interface Candidate {
  key: string;
  from: number;
  to: number;
  metres: number;
}

interface Trip {
  pattern: Pattern;
  departure: number;
  moved: Map<number, number>;
  replaces: Set<number>;
}

export interface Day {
  patterns: RunningPattern[];
  moves: Move[];
  otherDates: Record<Side, ReadonlySet<number>>;
}

interface Counted {
  trips: Record<Side, Int32Array>;
  linked: Record<Side, Int32Array>;
  served: Set<number>[];
  segments: Map<number, Record<Side, number> & { trips: Record<Side, number>; sure: Record<Side, number> }>;
}

export const MODES: Mode[] = ["rail", "tram", "bus", "ship", "cable", "other"];
const RAILS: Mode[] = ["rail", "tram"];
const MINUTES = 60;
const HOURS = 24;
export const LEAST_DIFFERENCE = 1;
const UNSURE = 1;
const DIRECT = 2;

export function leavingMinutes({ minutes, wait = [] }: Pick<Pattern, "minutes" | "wait">): number[] {
  const leaving = [...minutes];
  for (const [at, stay] of wait) leaving[at]! += stay;
  return leaving;
}

export function inHours(minute: number, from: number, to: number): boolean {
  const hour = Math.floor(minute / MINUTES) % HOURS;
  return from < to ? hour >= from && hour < to : hour >= from || hour < to;
}

function tripsOf(patterns: Pattern[], dayType: DayType): Trip[] {
  return patterns.flatMap((pattern) => pattern.departures[dayType].map((departure) => ({ pattern, departure, moved: new Map(), replaces: new Set() })));
}

function patternsOf(trips: Trip[], dayType: DayType): RunningPattern[] {
  return [...Map.groupBy(trips, ({ pattern }) => pattern)].flatMap(([pattern, own]) =>
    [...Map.groupBy(own, ({ moved }) => [...moved].sort(([a], [b]) => a - b).join("|")).values()].map((same) => {
      const { moved } = same[0]!;
      const departures = { ...pattern.departures, [dayType]: same.map(({ departure }) => departure) };
      return { ...pattern, departures, calls: pattern.calls.map((stop) => moved.get(stop) ?? stop), real: pattern.calls };
    }),
  );
}

function sameDirection(before: number[], from: number, after: number[], to: number): boolean {
  const [leave, arrive] = [before.indexOf(from), after.indexOf(to)];
  const shared = before.filter((stop) => after.includes(stop));
  return shared.length === 0 || shared.some((stop) => before.indexOf(stop) < leave === after.indexOf(stop) < arrive);
}

function matched(before: Trip[], after: Trip[], from: number, to: number, most: number): Trip[] {
  const minute = ({ pattern, departure }: Trip, stop: number) => departure + pattern.minutes[pattern.calls.indexOf(stop)]!;
  const open = new Set(before);
  const joined: Trip[] = [];
  const fits = new Map<string, boolean>();
  const numbers = new Map<Pattern, number>();
  const numberOf = (pattern: Pattern) => {
    const number = numbers.get(pattern) ?? numbers.size;
    numbers.set(pattern, number);
    return number;
  };
  const isFit = (one: Pattern, other: Pattern) => {
    const key = `${numberOf(one)} ${numberOf(other)}`;
    const fit = fits.get(key) ?? sameDirection(one.calls, from, other.calls, to);
    fits.set(key, fit);
    return fit;
  };
  for (const trip of after.toSorted((a, b) => minute(a, to) - minute(b, to))) {
    if (joined.length >= most) break;
    let best: Trip | null = null;
    let apart = Number.POSITIVE_INFINITY;
    for (const one of open) {
      const distance = Math.abs(minute(one, from) - minute(trip, to));
      if (distance < apart && isFit(one.pattern, trip.pattern)) [best, apart] = [one, distance];
    }
    if (!best) continue;
    open.delete(best);
    best.moved.set(from, to);
    trip.replaces.add(from);
    joined.push(best);
  }
  return joined;
}

function modesOf({ lines, patterns }: PlaceFile): Mode[] {
  const runs = { old: new Set<number>(), new: new Set<number>() };
  for (const { side, line } of patterns) runs[side].add(line);
  const modesOn = (side: Side, same: number[]) => [...new Set(same.filter((line) => runs[side].has(line)).map((line) => lines[line]!.mode))];
  const modes = lines.map(({ mode }) => mode);
  for (const same of Map.groupBy(lines.keys(), (line) => JSON.stringify([lines[line]!.operator, lines[line]!.name])).values()) {
    const [[before, ...moreBefore], [after, ...moreAfter]] = [modesOn("old", same), modesOn("new", same)];
    if (!before || !after || moreBefore.length + moreAfter.length > 0 || !RAILS.includes(before) || !RAILS.includes(after)) continue;
    for (const line of same) if (modes[line] === before) modes[line] = after;
  }
  return modes;
}

export class Place {
  readonly file: PlaceFile;
  readonly positions: Position[];
  readonly #nearMetres: number;
  readonly #days = new Map<DayType, Day>();
  readonly #modes: Mode[];
  readonly #lineKeys: string[];
  readonly #names: string[];
  readonly #nameOf: number[];

  constructor(file: PlaceFile, stops: Pick<StopColumns, "x" | "y">, nearMetres: number) {
    this.file = file;
    this.#nearMetres = nearMetres;
    this.positions = file.stops.map((stop) => (stop[0] === null ? [stop[3], stop[4]] : [stops.x[stop[0]]!, stops.y[stop[0]]!]));
    this.#modes = modesOf(file);
    this.#lineKeys = file.lines.map(({ name }, line) => `${this.#modes[line]!} ${name}`);
    this.#names = [...new Set(file.lines.map(({ name }) => name))].sort(natural);
    const order = new Map(this.#names.map((name, position) => [name, position]));
    this.#nameOf = file.lines.map(({ name }) => order.get(name)!);
  }

  name(stop: number): string {
    return this.file.stops[stop]![1];
  }

  modeOf(line: number): Mode {
    return this.#modes[line]!;
  }

  #mayMove(patterns: Pattern[], dayType: DayType): Candidate[] {
    const calls = { old: new Map<string, Set<number>>(), new: new Map<string, Set<number>>() };
    for (const { side, line, calls: stops } of patterns) {
      const key = this.#lineKeys[line]!;
      const known = calls[side].get(key) ?? new Set();
      for (const stop of stops) known.add(stop);
      calls[side].set(key, known);
    }
    const hasLeft = (key: string, stop: number) => calls.old.get(key)?.has(stop) === true && calls.new.get(key)?.has(stop) === false;
    const listed = this.file.moved
      .map(([from, to, lines, metres, ...trips]) => ({ from, to, metres, lines, trips: trips[DAY_TYPES.indexOf(dayType)]! }))
      .filter(({ trips }) => trips > 0)
      .sort((a, b) => b.trips - a.trips)
      .flatMap(({ from, to, metres, lines }) => [...new Set(lines.map((line) => this.#lineKeys[line]!))].filter((key) => hasLeft(key, from)).map((key) => ({ key, from, to, metres })));
    const known = new Set(listed.map(({ key, from }) => `${key} ${from}`));
    const close = [...calls.old].flatMap(([key, before]) => {
      const added = [...(calls.new.get(key) ?? [])].filter((stop) => !before.has(stop));
      return [...before].flatMap((from): Candidate[] => {
        if (!hasLeft(key, from) || known.has(`${key} ${from}`)) return [];
        return added
          .map((to) => ({ key, from, to, metres: Math.round(Math.hypot(this.positions[to]![0] - this.positions[from]![0], this.positions[to]![1] - this.positions[from]![1])) }))
          .filter(({ metres }) => metres <= this.#nearMetres);
      });
    });
    return [...listed, ...close.sort((a, b) => a.metres - b.metres || a.from - b.from || a.to - b.to)];
  }

  #join(patterns: Pattern[], dayType: DayType): Pick<Day, "patterns" | "moves"> {
    const byLine = Map.groupBy(tripsOf(patterns, dayType), ({ pattern }) => this.#lineKeys[pattern.line]!);
    const moves: Move[] = [];
    for (const { key, from, to, metres } of this.#mayMove(patterns, dayType)) {
      const { old = [], new: now = [] } = Object.groupBy(byLine.get(key)!, ({ pattern }) => pattern.side);
      const before = old.filter(({ pattern }) => pattern.calls.includes(from));
      const gained = now.filter(({ pattern }) => pattern.calls.includes(to)).length - old.filter(({ pattern, moved }) => pattern.calls.includes(to) || [...moved.values()].includes(to)).length;
      const free = before.filter(({ pattern, moved }) => !moved.has(from) && !pattern.calls.includes(to) && ![...moved.values()].includes(to));
      const joined = matched(free, now.filter(({ pattern, replaces }) => pattern.calls.includes(to) && !replaces.has(from)), from, to, gained);
      if (joined.length === 0) continue;
      const boardings = joined.reduce((sum, { pattern: { board, calls } }) => sum + board.filter((at) => calls[at] === from).length, 0);
      moves.push({ from, to, metres, boardings, trips: joined.length, all: before.every(({ moved }) => moved.has(from)), ...this.#lineOf(key) });
    }
    return { patterns: [...byLine.values()].flatMap((trips) => patternsOf(trips, dayType)), moves };
  }

  #lineOf(key: string): Pick<Move, "line" | "mode"> {
    const at = key.indexOf(" ");
    return { mode: key.slice(0, at) as Mode, line: key.slice(at + 1) };
  }

  #day(dayType: DayType): Day {
    const known = this.#days.get(dayType);
    if (known) return known;
    const running = this.file.patterns.filter(({ departures }) => departures[dayType].length > 0);
    const { patterns, moves } = this.#join(running, dayType);
    const none = { old: new Set<number>(), new: new Set<number>() };
    const { trips } = this.#count(patterns, { ...NO_FILTERS, dayType }, none);
    const flagged = this.file.other_dates.filter(([, one]) => one === dayType).map(([stop]) => stop);
    const onlyOn = (side: Side, other: Side) => new Set(flagged.filter((stop) => trips[side][stop]! > 0 && trips[other][stop] === 0));
    const day = { patterns, moves, otherDates: { old: onlyOn("old", "new"), new: onlyOn("new", "old") } };
    this.#days.set(dayType, day);
    return day;
  }

  runningOn(dayType: DayType): Day {
    return this.#day(dayType);
  }

  departureStop(name: string, dayType: DayType): string | null {
    const { moves } = this.#day(dayType);
    const { stops } = this.choices(dayType);
    const moved = moves.find(({ from }) => this.name(from) === name);
    return [name, ...(moved ? [this.name(moved.to)] : [])].find((one) => stops.includes(one)) ?? null;
  }

  choices(dayType: DayType): Choices {
    const { patterns } = this.#day(dayType);
    const sorted = <T extends string>(values: Iterable<T>): T[] => [...new Set(values)].sort(natural);
    return {
      stops: sorted(patterns.flatMap(({ calls, board }) => board.map((at) => this.name(calls[at]!)))),
      modes: sorted(patterns.map(({ line }) => this.modeOf(line))),
      lines: sorted(patterns.map(({ line }) => this.file.lines[line]!.name)),
    };
  }


  #inTime(entries: number[], leaving: number[], departures: number[], { from, to }: Filters): { open: number[]; count: number }[] {
    const offsets = entries.map((at) => leaving[at]!);
    const groups = new Map<string, { open: number[]; count: number }>();
    const all = { open: entries, count: 0 };
    for (const departure of departures) {
      let inside = 0;
      for (const offset of offsets) if (inHours(departure + offset, from, to)) inside += 1;
      if (inside === entries.length) all.count += 1;
      if (inside === 0 || inside === entries.length) continue;
      const open = entries.filter((_, position) => inHours(departure + offsets[position]!, from, to));
      const key = open.join(" ");
      const group = groups.get(key);
      if (group) group.count += 1;
      else groups.set(key, { open, count: 1 });
    }
    return all.count > 0 ? [all, ...groups.values()] : [...groups.values()];
  }

  #count(patterns: Pattern[], filters: Filters, otherDates: Day["otherDates"]): Counted {
    const size = this.file.stops.length;
    const trips: Record<Side, Int32Array> = { old: new Int32Array(size), new: new Int32Array(size) };
    const linked: Record<Side, Int32Array> = { old: new Int32Array(size), new: new Int32Array(size) };
    const served = Array.from({ length: size }, () => new Set<number>());
    const segments: Counted["segments"] = new Map();
    const reached = new Uint8Array(size);
    const allDay = filters.from % HOURS === filters.to % HOURS;

    for (const pattern of patterns) {
      const { side, line, calls, board, no_alight, linked_from, departures } = pattern;
      const { name, incomplete } = this.file.lines[line]!;
      const mode = this.modeOf(line);
      if ((filters.line !== null && filters.line !== name) || (filters.mode !== null && filters.mode !== mode)) continue;
      const entries = board.toSorted((a, b) => a - b).filter((at) => filters.stop === null || this.name(calls[at]!) === filters.stop);
      if (entries.length === 0) continue;
      const closed = new Set(no_alight);
      const lastSure = calls.findLastIndex((stop) => !otherDates[side].has(stop));
      const groups = allDay ? [{ open: entries, count: departures[filters.dayType].length }] : this.#inTime(entries, leavingMinutes(pattern), departures[filters.dayType], filters);
      for (const { open, count } of groups) {
        const first = open[0]!;
        const firstAfterLink = linked_from === undefined ? Number.POSITIVE_INFINITY : (open.find((at) => at >= linked_from) ?? Number.POSITIVE_INFINITY);
        const touched: number[] = [];
        for (let at = first + 1; at < calls.length; at++) {
          const stop = calls[at]!;
          const overLink = linked_from !== undefined && at > linked_from;
          const key = (MODES.indexOf(mode) * size + Math.min(calls[at - 1]!, stop)) * size + Math.max(calls[at - 1]!, stop);
          const way = (overLink && at <= firstAfterLink) || at > lastSure || incomplete ? UNSURE : DIRECT;
          const segment = segments.get(key) ?? { old: 0, new: 0, trips: { old: 0, new: 0 }, sure: { old: 0, new: 0 } };
          segment[side] = Math.max(segment[side], way);
          segment.trips[side] += count;
          if (way === DIRECT) segment.sure[side] += count;
          segments.set(key, segment);
          if (closed.has(at)) continue;
          if (!open.some((entry) => entry < at && calls[entry] !== stop)) continue;
          const reach = incomplete || (overLink && !open.some((entry) => entry < at && entry >= linked_from && calls[entry] !== stop)) ? UNSURE : DIRECT;
          if (reached[stop] === 0) touched.push(stop);
          reached[stop] = Math.max(reached[stop]!, reach);
        }
        for (const stop of touched) {
          trips[side][stop]! += count;
          if (reached[stop] === UNSURE) linked[side][stop]! += count;
          served[stop]!.add(this.#nameOf[line]!);
          reached[stop] = 0;
        }
      }
    }

    return { trips, linked, served, segments };
  }

  direct(filters: Filters): Direct {
    const { patterns, moves, otherDates } = this.#day(filters.dayType);
    const size = this.file.stops.length;
    const { trips, linked, served, segments } = this.#count(patterns, filters, otherDates);
    const movedTo = Map.groupBy(moves, ({ to }) => to);
    const destinations: Destination[] = [];
    for (let stop = 0; stop < size; stop++) {
      const [old, now] = [trips.old[stop]!, trips.new[stop]!];
      if (old + now === 0) continue;
      const lines = [...served[stop]!].sort((a, b) => a - b).map((position) => this.#names[position]!);
      const onOtherDates = otherDates.old.has(stop) || otherDates.new.has(stop);
      const kind = onOtherDates ? "open" : kindOf(old, now, old - linked.old[stop]!, now - linked.new[stop]!);
      destinations.push({ stop, kind, old, new: now, lines, moves: (movedTo.get(stop) ?? []).filter(({ line }) => lines.includes(line)), otherDates: onOtherDates });
    }
    const wanted = (kind: string) => filters.show === "all" || kind === filters.show;
    return {
      destinations: destinations.filter(({ kind }) => wanted(kind)),
      segments: [...segments]
        .map(([key, { old, new: now, trips: all, sure }]): Segment => {
          const from = Math.floor(key / size);
          return { from: from % size, to: key % size, kind: segmentKind(old, now), mode: MODES[Math.floor(from / size)]!, ...all, open: all.new !== all.old && !provenWithoutLinks(all.new - all.old, sure.new - sure.old, LEAST_DIFFERENCE) };
        })
        .filter(({ from, to, kind }) => from !== to && wanted(kind)),
    };
  }
}

export function kindOf(old: number, now: number, directOld: number, directNew: number): Kind {
  const difference = now - old;
  if (Math.abs(difference) < LEAST_DIFFERENCE) return "same";
  if (!provenWithoutLinks(difference, directNew - directOld, LEAST_DIFFERENCE)) return "open";
  if (now === 0) return "gone";
  if (old === 0) return "new";
  return difference < 0 ? "fewer" : "more";
}

function segmentKind(old: number, now: number): Segment["kind"] {
  if (old > 0 && now > 0) return "both";
  if (Math.max(old, now) === UNSURE) return "open";
  return old > 0 ? "gone" : "new";
}
