import { number } from "./format.ts";
import { DAY_TYPES } from "./labels.ts";
import type { PerDay, StopColumns } from "./map-types.ts";
import type { DayType } from "./types.ts";

export const LEAST_CHANGE = 1;

export interface Changes {
  order: Uint32Array;
  change: Int32Array;
}

export function changeAt(stops: StopColumns, dayType: DayType, index: number): number {
  if (stops.uneven[dayType][index] === 1) return 0;
  return stops.new[dayType][index]! - stops.old[dayType][index]! - stops.moved[dayType][index]!;
}

export function unevenText(amount: number): string {
  if (amount === 0) return "";
  if (amount === 1) return "Eine Haltestelle fährt nicht an allen Tagen gleich. Sie ist ein grauer Punkt.";
  return `${number(amount)} Haltestellen fahren nicht an allen Tagen gleich. Sie sind graue Punkte.`;
}

export function isMark(change: number): boolean {
  return Math.abs(change) >= LEAST_CHANGE;
}

export type LeftOut = "not_compared" | "on_demand";
export const LEFT_OUT: LeftOut[] = ["not_compared", "on_demand"];

export function leftOutAt(stops: StopColumns, dayType: DayType, index: number): LeftOut | null {
  if (stops.incomplete[index] === 1 || stops.uneven[dayType][index] === 1 || stops.old[dayType][index]! + stops.new[dayType][index]! > 0) return null;
  return LEFT_OUT.find((kind) => stops[kind][index] === 1) ?? null;
}

export function changesOn(stops: StopColumns, dayType: DayType): Changes {
  const change = Int32Array.from(stops.x, (_, index) => (stops.incomplete[index] === 1 ? 0 : changeAt(stops, dayType, index)));
  const marked = [...change.keys()].filter((index) => isMark(change[index]!));
  const order = Uint32Array.from(marked.sort((a, b) => Math.abs(change[b]!) - Math.abs(change[a]!) || change[a]! - change[b]! || a - b));
  return { order, change };
}

export interface Counts {
  stops: number;
  fewer: PerDay<number>;
  more: PerDay<number>;
  uneven: PerDay<number>;
  incomplete: PerDay<number>;
  not_compared: number;
  on_demand: number;
}

export function countsByMunicipality(stops: StopColumns): Map<number, Counts> {
  const none = () => ({ weekday: 0, saturday: 0, sunday: 0 });
  const counts = new Map<number, Counts>();
  stops.bfs.forEach((bfs, index) => {
    const count = counts.get(bfs) ?? { stops: 0, fewer: none(), more: none(), uneven: none(), incomplete: none(), not_compared: 0, on_demand: 0 };
    count.stops += 1;
    for (const kind of LEFT_OUT) count[kind] += stops[kind][index]!;
    for (const dayType of DAY_TYPES) {
      const change = changeAt(stops, dayType, index);
      const uneven = stops.uneven[dayType][index] === 1;
      if (!uneven && !isMark(change)) continue;
      count[stops.incomplete[index] === 1 ? "incomplete" : uneven ? "uneven" : change < 0 ? "fewer" : "more"][dayType] += 1;
    }
    counts.set(bfs, count);
  });
  return counts;
}

export type MarkState = "fewer" | "more" | "same" | "uneven" | "incomplete" | LeftOut;
export type MarkLevel = "country" | "canton" | "municipality" | "station";

export interface Mark {
  x: number;
  y: number;
  change: number;
  old: number;
  new: number;
  state: MarkState;
  key: boolean;
  partly: boolean;
  pointed?: number;
}

export type ChangeKind = "fewer" | "more" | "fewer_partly" | "more_partly";
export type MarkKind = ChangeKind | "same" | "open" | "end";

export interface Circle {
  x: number;
  y: number;
  radius: number;
}

export interface Placed<M extends Mark = Mark> extends Circle {
  kind: MarkKind;
  mark: M;
}

export const MIDDLE_FROM = 10;
export const LARGE_FROM = 50;
export const SIGN_FROM = 4.5;
export const SIGN_LENGTH = 1.1;
export const SIGN_THICKNESS = 0.28;
export const RING_THICKNESS = 0.22;
export const HALO = { signed: 1.5, plain: 1 } as const;
export const YIELDED = 2;
export const END = 4.5;
export const LARGEST_RADIUS = 8;
export const LARGEST_POINTED = 9;
const GROWTH = 2;
const CANTON_FROM = 10;
const MUNICIPALITY_FROM = 36;
const RADII = {
  far: [2, 3, 4.5],
  middle: [3, 4.5, 6],
  near: [4.5, 6, LARGEST_RADIUS],
} as const;
const DOT = { far: 1.5, middle: 2, near: 3 } as const;
const CHANGED = [...new Set([YIELDED, ...Object.values(RADII).flat()])].sort((a, b) => a - b);
export const STAMPS: Record<MarkKind, readonly number[]> = { fewer: CHANGED, more: CHANGED, fewer_partly: CHANGED, more_partly: CHANGED, same: Object.values(DOT), open: Object.values(DOT), end: [END] };
const GAP = 2;
const CELL = 2 * LARGEST_RADIUS + GAP;
const BUCKETS = 4096;

function nearness(scale: number): keyof typeof RADII {
  return scale < CANTON_FROM ? "far" : scale < MUNICIPALITY_FROM ? "middle" : "near";
}

export function markRadius(amount: number, scale: number): number {
  const size = amount >= LARGE_FROM ? 2 : amount >= MIDDLE_FROM ? 1 : 0;
  return RADII[nearness(scale)][size];
}

export function dotRadius(scale: number): number {
  return DOT[nearness(scale)];
}

export function kindOfChange({ change, partly }: Pick<Mark, "change" | "partly">): ChangeKind {
  const way = change < 0 ? "fewer" : "more";
  return partly ? `${way}_partly` : way;
}

export function looksOf(kind: MarkKind): { way: "fewer" | "more"; ring: boolean } | null {
  if (kind === "fewer" || kind === "fewer_partly") return { way: "fewer", ring: kind === "fewer_partly" };
  if (kind === "more" || kind === "more_partly") return { way: "more", ring: kind === "more_partly" };
  return null;
}

export function pointedMark<M extends Mark>(mark: M, scale: number): Placed<M> {
  const { x, y, state, change, key, pointed = 0 } = mark;
  const changed = state === "fewer" || state === "more";
  const radius = key ? END : changed ? markRadius(Math.abs(change), scale) : dotRadius(scale);
  const kind = changed ? kindOfChange(mark) : key ? "end" : state === "same" ? "same" : "open";
  return { x, y, kind, mark, radius: Math.min(LARGEST_POINTED, Math.max(radius, key && changed ? markRadius(Math.abs(change), scale) : 0) + GROWTH * pointed) };
}

function isChanged({ state }: Mark): boolean {
  return state === "fewer" || state === "more";
}

class Taken {
  readonly #first = new Int32Array(BUCKETS).fill(-1);
  readonly #next: Int32Array;
  readonly #x: Float64Array;
  readonly #y: Float64Array;
  readonly #radius: Float64Array;
  #amount = 0;

  constructor(most: number) {
    this.#next = new Int32Array(most);
    this.#x = new Float64Array(most);
    this.#y = new Float64Array(most);
    this.#radius = new Float64Array(most);
  }

  #bucket(column: number, row: number): number {
    return (Math.imul(column, 73_856_093) ^ Math.imul(row, 19_349_663)) & (BUCKETS - 1);
  }

  isFree(x: number, y: number, radius: number, gap: number): boolean {
    const [column, row] = [Math.floor(x / CELL), Math.floor(y / CELL)];
    for (let beside = column - 1; beside <= column + 1; beside++) {
      for (let below = row - 1; below <= row + 1; below++) {
        for (let at = this.#first[this.#bucket(beside, below)]!; at >= 0; at = this.#next[at]!) {
          const reach = this.#radius[at]! + radius + gap;
          const [right, down] = [this.#x[at]! - x, this.#y[at]! - y];
          if (right * right + down * down < reach * reach) return false;
        }
      }
    }
    return true;
  }

  add({ x, y, radius }: Circle): void {
    const bucket = this.#bucket(Math.floor(x / CELL), Math.floor(y / CELL));
    const at = this.#amount++;
    this.#x[at] = x;
    this.#y[at] = y;
    this.#radius[at] = radius;
    this.#next[at] = this.#first[bucket]!;
    this.#first[bucket] = at;
  }
}

export function placeMarks<M extends Mark>(marks: readonly M[], scale: number): Placed<M>[] {
  const taken = new Taken(marks.length);
  const placed: Placed<M>[] = [];
  const put = (one: Placed<M>) => {
    taken.add(one);
    placed.push(one);
  };
  const order = marks
    .filter((mark) => mark.key || (isChanged(mark) && isMark(mark.change)))
    .sort((a, b) => Number(b.key) - Number(a.key) || Math.abs(b.change) - Math.abs(a.change));
  const yielded: M[] = [];
  for (const mark of order) {
    const { x, y, change, key } = mark;
    const radius = isChanged(mark) ? markRadius(Math.abs(change), scale) : END;
    if (key || taken.isFree(x, y, radius, GAP)) put({ x, y, mark, kind: isChanged(mark) ? kindOfChange(mark) : "end", radius: key ? Math.max(radius, END) : radius });
    else yielded.push(mark);
  }
  for (const mark of yielded) {
    const { x, y } = mark;
    if (taken.isFree(x, y, YIELDED, GAP)) put({ x, y, mark, kind: kindOfChange(mark), radius: YIELDED });
  }
  const radius = dotRadius(scale);
  for (const mark of marks) {
    if (mark.key || isChanged(mark)) continue;
    const { x, y, state } = mark;
    if (taken.isFree(x, y, radius, 1)) put({ x, y, mark, kind: state === "same" ? "same" : "open", radius });
  }
  return placed;
}
