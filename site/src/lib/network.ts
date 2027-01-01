import type { Mode, PerDay } from "./map-types.ts";
import type { Line } from "./topology.ts";
import type { DayType } from "./types.ts";

export type LinkKind = "rail" | "tram" | "bus" | "boat" | "cable";
export type StrandKind = "fewer" | "more" | "same" | "open" | "none";

export interface SectionFile {
  schema_version: 1;
  first: number;
  sections: {
    path: Line[];
    kind: LinkKind[];
    straight: (0 | 1)[];
    old: PerDay<(number | null)[]>;
    new: PerDay<(number | null)[]>;
    uneven: PerDay<(0 | 1)[]>;
  };
}

export type LinkRow = [number | null, number | null, LinkKind, number[], ...string[]];

export interface LinkFile {
  links: LinkRow[];
}

export interface RoadFile {
  main: Line[];
  small: Line[];
}

export interface TrackFile {
  path: Line[];
}

export interface Strand {
  line: Line;
  kind: StrandKind;
  level: number;
  change: number;
  straight: boolean;
}

export interface Stroke {
  kind: StrandKind;
  level: number;
  isChange: boolean;
  straight: boolean;
  lines: Line[];
}

export interface NetworkIndex {
  firsts: Record<string, number>;
  gaps: number[];
}

export interface OwnTrips {
  ends: [LinkEnd, LinkEnd];
  mode: Mode;
  old: number;
  new: number;
  open: boolean;
}

export interface LinkEnd {
  stop: number | null;
  name: string;
  at: [number, number];
}

const LEVELS = 24;
const MOST_TRIPS = 800;
export const THINNEST = 0.7;
const THINNEST_CHANGE = 1.25;
const STRAIGHT = 1;
const THICKEST = 9;
const WIDTH = 2.6;
const WIDTH_GROWTH = 0.28;
const LINK_KIND: Record<Mode, LinkKind> = { rail: "rail", tram: "tram", bus: "bus", ship: "boat", cable: "cable", other: "bus" };

export function trace(path: Line): Line {
  const line = path.slice(0, 2);
  for (let at = 2; at < path.length; at += 2) line.push(line[at - 2]! + path[at]!, line[at - 1]! + path[at + 1]!);
  return line;
}

export function strandKind(old: number, now: number, unsure: boolean): StrandKind {
  if (old === 0 && now === 0) return "none";
  if (old === now) return "same";
  if (unsure) return "open";
  return now < old ? "fewer" : "more";
}

export function levelOf(trips: number): number {
  return Math.ceil(Math.sqrt(Math.min(trips, MOST_TRIPS) / MOST_TRIPS) * LEVELS);
}

export function strandWidth(level: number, scale: number): number {
  return Math.max(THINNEST, (level / LEVELS) * Math.min(THICKEST, WIDTH * scale ** WIDTH_GROWTH));
}

function strand(line: Line, old: number | null, now: number | null, unsure: boolean, straight: boolean): Strand {
  if (old === null || now === null) return { line, kind: "open", level: 0, change: 0, straight };
  const kind = strandKind(old, now, unsure);
  return { line, kind, level: levelOf(Math.max(old, now)), change: kind === "fewer" || kind === "more" ? levelOf(Math.abs(now - old)) : 0, straight };
}

export function strokesOf(strands: Strand[]): Stroke[] {
  const services = strands
    .filter(({ level, change, straight }) => change === 0 || (change < level && !straight))
    .map(({ line, kind, level, change, straight }) => ({ line, kind: change > 0 ? ("same" as const) : kind, level, isChange: false, straight }));
  const changes = strands.filter(({ change }) => change > 0).map(({ line, kind, change, straight }) => ({ line, kind, level: change, isChange: true, straight }));
  const groups = Map.groupBy([...services, ...changes], ({ kind, level, isChange, straight }) => `${kind} ${level} ${isChange} ${straight}`);
  return [...groups.values()].map((group): Stroke => {
    const [{ kind, level, isChange, straight }] = group as [(typeof group)[number]];
    return { kind, level, isChange, straight, lines: group.map(({ line }) => line) };
  });
}

type Style = Omit<Stroke, "lines">;

export function drawnBefore(one: Style, other: Style): number {
  const order = ({ kind, isChange, straight }: Style) => (isChange ? 2 : 0) + (straight || kind === "none" ? 0 : 1);
  return order(one) - order(other) || other.level - one.level;
}

export function strokeWidth({ level, isChange, straight }: Style, scale: number): number {
  if (straight) return Math.min(STRAIGHT, strandWidth(level, scale));
  return Math.max(isChange ? THINNEST_CHANGE : THINNEST, strandWidth(level, scale));
}

export function sectionOf(reference: number): number {
  return reference < 0 ? -reference - 1 : reference;
}

export function sectionsWithGaps(files: LinkFile[], incomplete: number[]): number[] {
  const isGap = (stop: number | null) => stop !== null && incomplete[stop] === 1;
  return [...new Set(files.flatMap(({ links }) => links.filter(([from, to]) => isGap(from) || isGap(to)).flatMap(([, , , sections]) => sections.map(sectionOf))))].sort((a, b) => a - b);
}

export function strandsOn({ first, sections }: SectionFile, dayType: DayType, gaps: ReadonlySet<number>): Strand[] {
  const { path, straight, old, new: now, uneven } = sections;
  return path.map((one, position) => {
    const [before, after] = [old[dayType][position]!, now[dayType][position]!];
    return strand(trace(one), before, after, uneven[dayType][position] === 1 || gaps.has(first + position), straight[position] === 1);
  });
}

export function cableCars(files: SectionFile[], links: LinkFile[]): { compared: number; not_compared: number } {
  const numbers = files.flatMap(({ sections }) => sections.old.weekday);
  const groups: { stops: Set<number | null>; known: boolean }[] = [];
  for (const [from, to, kind, sections] of links.flatMap(({ links: rows }) => rows)) {
    if (kind !== "cable") continue;
    const found = { stops: new Set([from, to]), known: sections.every((section) => numbers[sectionOf(section)] !== null) };
    for (let at = groups.length - 1; at >= 0; at--) {
      const group = groups[at]!;
      if (found.stops.isDisjointFrom(group.stops)) continue;
      found.stops = found.stops.union(group.stops);
      found.known &&= group.known;
      groups.splice(at, 1);
    }
    groups.push(found);
  }
  const compared = groups.filter(({ known }) => known).length;
  return { compared, not_compared: groups.length - compared };
}

function keyOf(ends: readonly (number | string)[], kind: LinkKind): string {
  return `${ends.map(String).sort().join("|")} ${kind}`;
}

export class Network {
  readonly #firsts: [name: string, first: number][];
  readonly #sections = new Map<string, SectionFile>();
  readonly #links = new Map<string, number[]>();

  constructor(firsts: Record<string, number>) {
    this.#firsts = Object.entries(firsts).sort(([, a], [, b]) => a - b);
  }

  useSections(name: string, file: SectionFile): void {
    this.#sections.set(name, file);
  }

  useLinks({ links }: LinkFile): void {
    for (const [from, to, kind, sections, ...names] of links) {
      const abroad = names[Symbol.iterator]();
      const end = (stop: number | null) => stop ?? String(abroad.next().value);
      this.#links.set(keyOf([end(from), end(to)], kind), sections.map(sectionOf));
    }
  }

  #way({ ends, mode }: OwnTrips): number[] | undefined {
    return this.#links.get(keyOf(ends.map(({ stop, name }) => stop ?? name), LINK_KIND[mode]));
  }

  #fileOf(section: number): string {
    const found = this.#firsts.findLast(([, first]) => first <= section);
    if (!found) throw new Error(`Abschnitt fehlt: ${section}`);
    return found[0];
  }

  filesFor(trips: OwnTrips[]): string[] {
    return [...new Set(trips.flatMap((one) => this.#way(one) ?? []).map((section) => this.#fileOf(section)))];
  }

  strandsOf(trips: OwnTrips[]): Strand[] {
    const sums = new Map<number, { old: number; new: number; open: boolean }>();
    const strands: Strand[] = [];
    for (const one of trips) {
      const way = this.#way(one);
      if (!way) {
        const [from, to] = one.ends;
        strands.push(strand([...from.at, ...to.at], one.old, one.new, one.open, true));
        continue;
      }
      for (const section of way) {
        const sum = sums.get(section) ?? { old: 0, new: 0, open: false };
        sums.set(section, { old: sum.old + one.old, new: sum.new + one.new, open: sum.open || one.open });
      }
    }
    for (const [section, { old, new: now, open }] of sums) {
      const name = this.#fileOf(section);
      const file = this.#sections.get(name);
      if (!file) throw new Error(`Das Netz ${name} ist nicht geladen`);
      const at = section - file.first;
      strands.push(strand(trace(file.sections.path[at]!), old, now, open, file.sections.straight[at] === 1));
    }
    return strands;
  }
}
