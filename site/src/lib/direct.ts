import type { Filters } from "./address.ts";
import { provenWithoutLinks } from "./links.ts";
import type { Mode, Pattern, PlaceFile, Position, StopColumns } from "./map-types.ts";
import type { DayType, Side } from "./types.ts";

export type Kind = "gone" | "fewer" | "new" | "more" | "same" | "open";

export interface Move {
  from: number;
  to: number;
  line: string;
  metres: number;
}

export interface Destination {
  stop: number;
  kind: Kind;
  old: number;
  new: number;
  lines: string[];
  moves: Move[];
}

export interface Segment {
  from: number;
  to: number;
  kind: "gone" | "new" | "both" | "open";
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

interface Day {
  patterns: Pattern[];
  moves: Move[];
}

const MINUTES = 60;
const HOURS = 24;
const LEAST_DIFFERENCE = 1;
const LINKED = 1;
const DIRECT = 2;

function inHours(minute: number, from: number, to: number): boolean {
  const hour = Math.floor(minute / MINUTES) % HOURS;
  return from < to ? hour >= from && hour < to : hour >= from || hour < to;
}

export class Place {
  readonly file: PlaceFile;
  readonly positions: Position[];
  readonly #nearMetres: number;
  readonly #days = new Map<DayType, Day>();
  readonly #lineKeys: string[];

  constructor(file: PlaceFile, stops: Pick<StopColumns, "x" | "y">, nearMetres: number) {
    this.file = file;
    this.#nearMetres = nearMetres;
    this.positions = file.stops.map((stop) => (stop[0] === null ? [stop[3], stop[4]] : [stops.x[stop[0]]!, stops.y[stop[0]]!]));
    this.#lineKeys = file.lines.map(({ name, mode }) => `${mode} ${name}`);
  }

  name(stop: number): string {
    return this.file.stops[stop]![1];
  }

  #findMoves(patterns: Pattern[]): Map<string, Move> {
    const calls = { old: new Map<string, Set<number>>(), new: new Map<string, Set<number>>() };
    for (const { side, line, calls: stops } of patterns) {
      const key = this.#lineKeys[line]!;
      const known = calls[side].get(key) ?? new Set();
      for (const stop of stops) known.add(stop);
      calls[side].set(key, known);
    }
    const moves = new Map<string, Move>();
    for (const [key, before] of calls.old) {
      const after = calls.new.get(key);
      if (!after) continue;
      const added = [...after].filter((stop) => !before.has(stop));
      for (const from of before) {
        if (after.has(from)) continue;
        const near = added
          .map((to) => ({ to, metres: Math.round(Math.hypot(this.positions[to]![0] - this.positions[from]![0], this.positions[to]![1] - this.positions[from]![1])) }))
          .filter(({ metres }) => metres <= this.#nearMetres)
          .sort((a, b) => a.metres - b.metres || a.to - b.to)[0];
        if (near) moves.set(`${key} ${from}`, { from, to: near.to, metres: near.metres, line: key.slice(key.indexOf(" ") + 1) });
      }
    }
    return moves;
  }

  #day(dayType: DayType): Day {
    const known = this.#days.get(dayType);
    if (known) return known;
    const running = this.file.patterns.filter(({ departures }) => departures[dayType].length > 0);
    const moves = this.#findMoves(running);
    const patterns = running.map((pattern) =>
      pattern.side === "new" ? pattern : { ...pattern, calls: pattern.calls.map((stop) => moves.get(`${this.#lineKeys[pattern.line]} ${stop}`)?.to ?? stop) },
    );
    const day = { patterns, moves: [...moves.values()] };
    this.#days.set(dayType, day);
    return day;
  }

  departureStop(name: string, dayType: DayType): string | null {
    const { moves } = this.#day(dayType);
    const { stops } = this.choices(dayType);
    const moved = moves.find(({ from }) => this.name(from) === name);
    return [name, ...(moved ? [this.name(moved.to)] : [])].find((one) => stops.includes(one)) ?? null;
  }

  choices(dayType: DayType): Choices {
    const { patterns } = this.#day(dayType);
    const sorted = <T extends string>(values: Iterable<T>): T[] => [...new Set(values)].sort((a, b) => a.localeCompare(b, "de-CH", { numeric: true }));
    return {
      stops: sorted(patterns.flatMap(({ calls, board }) => board.map((at) => this.name(calls[at]!)))),
      modes: sorted(patterns.map(({ line }) => this.file.lines[line]!.mode)),
      lines: sorted(patterns.map(({ line }) => this.file.lines[line]!.name)),
    };
  }

  direct(filters: Filters): Direct {
    const { patterns, moves } = this.#day(filters.dayType);
    const size = this.file.stops.length;
    const names = [...new Set(this.file.lines.map(({ name }) => name))];
    const nameOf = this.file.lines.map(({ name }) => names.indexOf(name));
    const trips: Record<Side, Int32Array> = { old: new Int32Array(size), new: new Int32Array(size) };
    const linked: Record<Side, Int32Array> = { old: new Int32Array(size), new: new Int32Array(size) };
    const served = Array.from({ length: size }, () => new Set<number>());
    const segments = new Map<number, Record<Side, number>>();
    const reached = new Uint8Array(size);
    const allDay = filters.from % HOURS === filters.to % HOURS;

    for (const { side, line, calls, minutes, board, no_alight, linked_from, departures } of patterns) {
      const { name, mode } = this.file.lines[line]!;
      if ((filters.line !== null && filters.line !== name) || (filters.mode !== null && filters.mode !== mode)) continue;
      const entries = board.filter((at) => filters.stop === null || this.name(calls[at]!) === filters.stop);
      if (entries.length === 0) continue;
      const closed = new Set(no_alight);
      const groups = new Map<string, { open: number[]; count: number }>();
      if (allDay) groups.set("", { open: entries, count: departures[filters.dayType].length });
      else {
        for (const departure of departures[filters.dayType]) {
          const open = entries.filter((at) => inHours(departure + minutes[at]!, filters.from, filters.to));
          if (open.length === 0) continue;
          const key = open.join(" ");
          const group = groups.get(key);
          if (group) group.count += 1;
          else groups.set(key, { open, count: 1 });
        }
      }
      for (const { open, count } of groups.values()) {
        const first = Math.min(...open);
        const firstAfterLink = linked_from === undefined ? Number.POSITIVE_INFINITY : Math.min(...open.filter((at) => at >= linked_from));
        const touched: number[] = [];
        for (let at = first + 1; at < calls.length; at++) {
          const stop = calls[at]!;
          const overLink = linked_from !== undefined && at > linked_from;
          const key = Math.min(calls[at - 1]!, stop) * size + Math.max(calls[at - 1]!, stop);
          const way = overLink && at <= firstAfterLink ? LINKED : DIRECT;
          const segment = segments.get(key) ?? { old: 0, new: 0 };
          segment[side] = Math.max(segment[side], way);
          segments.set(key, segment);
          if (closed.has(at)) continue;
          const from = open.filter((entry) => entry < at && calls[entry] !== stop);
          if (from.length === 0) continue;
          const reach = overLink && !from.some((entry) => entry >= linked_from) ? LINKED : DIRECT;
          if (reached[stop] === 0) touched.push(stop);
          reached[stop] = Math.max(reached[stop]!, reach);
        }
        for (const stop of touched) {
          trips[side][stop]! += count;
          if (reached[stop] === LINKED) linked[side][stop]! += count;
          served[stop]!.add(nameOf[line]!);
          reached[stop] = 0;
        }
      }
    }

    const movedTo = Map.groupBy(moves, ({ to }) => to);
    const destinations: Destination[] = [];
    for (let stop = 0; stop < size; stop++) {
      const [old, now] = [trips.old[stop]!, trips.new[stop]!];
      if (old + now === 0) continue;
      const lines = [...served[stop]!].map((position) => names[position]!).sort((a, b) => a.localeCompare(b, "de-CH", { numeric: true }));
      const kind = kindOf(old, now, old - linked.old[stop]!, now - linked.new[stop]!);
      destinations.push({ stop, kind, old, new: now, lines, moves: (movedTo.get(stop) ?? []).filter(({ line }) => lines.includes(line)) });
    }
    const wanted = (kind: string) => filters.show === "all" || kind === filters.show;
    return {
      destinations: destinations.filter(({ kind }) => wanted(kind)),
      segments: [...segments]
        .map(([key, { old, new: now }]): Segment => ({ from: Math.floor(key / size), to: key % size, kind: segmentKind(old, now) }))
        .filter(({ from, to, kind }) => from !== to && wanted(kind)),
    };
  }
}

function kindOf(old: number, now: number, directOld: number, directNew: number): Kind {
  const difference = now - old;
  if (Math.abs(difference) < LEAST_DIFFERENCE) return "same";
  if (!provenWithoutLinks(difference, directNew - directOld, LEAST_DIFFERENCE)) return "open";
  if (now === 0) return "gone";
  if (old === 0) return "new";
  return difference < 0 ? "fewer" : "more";
}

function segmentKind(old: number, now: number): Segment["kind"] {
  if (old > 0 && now > 0) return "both";
  if (Math.max(old, now) === LINKED) return "open";
  return old > 0 ? "gone" : "new";
}
