import { DAY_TYPES } from "./labels.ts";
import type { Pattern, PlaceFile } from "./map-types.ts";

export const PACKED_AS = 2;

type Sparse<T> = [position: number, value: T][];

export interface PackedPlace extends Omit<PlaceFile, "patterns"> {
  packed: number;
  ways: number[][];
  times: number[][];
  boards: number[][];
  runs: number[][];
  patterns: {
    isNew: number[];
    line: number[];
    way: number[];
    time: number[];
    board: number[];
    runs: [number[], number[], number[]];
    no_alight: Sparse<number[]>;
    linked_from: Sparse<number>;
    line_at: Sparse<[number, number][]>;
    wait: Sparse<[number, number][]>;
  };
}

class Shared {
  readonly lists: number[][] = [];
  readonly #known = new Map<string, number>();

  number(list: number[]): number {
    const key = list.join();
    const known = this.#known.get(key);
    if (known !== undefined) return known;
    this.#known.set(key, this.lists.length);
    return this.lists.push(list) - 1;
  }
}

function steps(list: number[]): number[] {
  return list.map((value, at) => (at === 0 ? value : value - list[at - 1]!));
}

function summed(list: number[]): number[] {
  let sum = 0;
  return list.map((step) => (sum += step));
}

function sparse<T>(patterns: Pattern[], value: (pattern: Pattern) => T | undefined): Sparse<T> {
  return patterns.flatMap((pattern, position): Sparse<T> => {
    const found = value(pattern);
    return found === undefined ? [] : [[position, found]];
  });
}

export function pack({ patterns, ...rest }: PlaceFile): PackedPlace {
  const [ways, times, boards, runs] = [new Shared(), new Shared(), new Shared(), new Shared()];
  const columns: PackedPlace["patterns"] = {
    isNew: patterns.map(({ side }) => Number(side === "new")),
    line: patterns.map(({ line }) => line),
    way: patterns.map(({ calls }) => ways.number(calls)),
    time: patterns.map(({ minutes }) => times.number(steps(minutes))),
    board: patterns.map(({ board }) => boards.number(board)),
    runs: DAY_TYPES.map((dayType) => patterns.map(({ departures }) => runs.number(steps(departures[dayType])))) as [number[], number[], number[]],
    no_alight: sparse(patterns, ({ no_alight }) => no_alight),
    linked_from: sparse(patterns, ({ linked_from }) => linked_from),
    line_at: sparse(patterns, ({ line_at }) => line_at),
    wait: sparse(patterns, ({ wait }) => wait),
  };
  return { packed: PACKED_AS, ...rest, ways: ways.lists, times: times.lists, boards: boards.lists, runs: runs.lists, patterns: columns };
}

export function unpack({ packed, ways, times, boards, runs, patterns: columns, ...rest }: PackedPlace): PlaceFile {
  if (packed !== PACKED_AS) throw new Error(`Die Datei ist anders gepackt (${packed}), die Seite kennt ${PACKED_AS}`);
  const minutes = times.map(summed);
  const departures = runs.map(summed);
  const [weekday, saturday, sunday] = columns.runs;
  const patterns = columns.line.map((line, at): Pattern => ({
    side: columns.isNew[at] === 1 ? "new" : "old",
    line,
    calls: ways[columns.way[at]!]!,
    minutes: minutes[columns.time[at]!]!,
    board: boards[columns.board[at]!]!,
    departures: { weekday: departures[weekday[at]!]!, saturday: departures[saturday[at]!]!, sunday: departures[sunday[at]!]! },
  }));
  for (const [at, value] of columns.no_alight) patterns[at]!.no_alight = value;
  for (const [at, value] of columns.linked_from) patterns[at]!.linked_from = value;
  for (const [at, value] of columns.line_at) patterns[at]!.line_at = value;
  for (const [at, value] of columns.wait) patterns[at]!.wait = value;
  return { ...rest, patterns };
}
