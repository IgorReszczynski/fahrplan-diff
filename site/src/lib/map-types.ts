import type { Canton, DayType, Side } from "./types.ts";

export type PerDay<T> = Record<DayType, T>;
export type Box = [number, number, number, number];
export type Position = [number, number];

export interface MapFeed {
  timetable_year: number;
  published_on: string;
  file_hash: string;
}

export interface MapMunicipality {
  bfs_nr: number;
  name: string;
  canton: Canton;
  bbox: Box;
  at: Position;
  stops: number;
  fewer: PerDay<number>;
  more: PerDay<number>;
  uneven: PerDay<number>;
  incomplete: PerDay<number>;
  not_compared: number;
  on_demand: number;
}

export interface MapFile {
  schema_version: "1";
  notice: string;
  data_version: string;
  comparison_id: string;
  timetables: Record<Side, MapFeed>;
  boundaries: { edition: string; credit: string };
  sources: { id: string; attribution: string; url: string; terms_url: string }[];
  checked_by_hand: number;
  near_m: number;
  lines_differ: PerDay<number>;
  no_normal_day: PerDay<number>;
  incomplete_operators: { operator: string; side: Side; first: string; last: string }[];
  days: PerDay<Record<Side, string>>;
  unusual: PerDay<number>;
  links_left_out: Record<Side, number>;
  extent: Box;
  fewer: PerDay<number>;
  more: PerDay<number>;
  uneven: PerDay<number>;
  incomplete: PerDay<number>;
  not_compared: number;
  on_demand: number;
  cantons: { code: Canton; name: string; bbox: Box }[];
  municipalities: MapMunicipality[];
}

export interface StopColumns {
  x: number[];
  y: number[];
  bfs: number[];
  old: PerDay<number[]>;
  new: PerDay<number[]>;
  moved: PerDay<number[]>;
  uneven: PerDay<number[]>;
  incomplete: number[];
  not_compared: number[];
  on_demand: number[];
}

export interface MapStops extends StopColumns {
  partly: PerDay<number[]>;
  yearly: PerDay<{ old: number[]; new: number[] }>;
}

interface Dated {
  holds: [number, number];
  side: Side;
  outside: number;
}

export type DatedPeriod =
  | (Dated & { from: string | null; to: string | null; outside_until: string | null; outside_from: string | null })
  | (Dated & { pause: [string, string]; holds_until: string; holds_from: string });
export type Period = { holds: [number, number] } | DatedPeriod;

export type Reason = "one_year" | "season" | "stops" | "continuous" | "interval";

export interface Move extends PerDay<number> {
  i: number;
  metres: number;
}

export interface StopLine {
  name: string;
  operator: string;
  operator_old?: string;
  name_old?: string;
  uncertain?: true;
  incomplete?: Side;
  old: PerDay<number>;
  new: PerDay<number>;
  moved_to?: Move[];
  moved_from?: Move[];
  passes?: true;
  also_here?: true;
  nearby?: [number, number, number, number, number][];
}

export interface LeftOutSides {
  old: boolean;
  new: boolean;
}

export interface CantonStop {
  i: number;
  stop_number: number | string;
  name: string;
  name_old?: string;
  period?: Partial<PerDay<Period>>;
  lines_differ?: DayType[];
  year?: Partial<PerDay<[number, number]>>;
  not_compared?: (LeftOutSides & { mode: Mode; reasons: Reason[] })[];
  on_demand?: { name: string; operator: string; old: PerDay<number> | null; new: PerDay<number> | null }[];
  lines: StopLine[];
}

export interface CantonFile {
  stops: CantonStop[];
}

export type SearchFile = [string, number][];

export interface Geometry {
  type: "Polygon" | "MultiPolygon";
  id?: number | string;
  arcs: number[][] | number[][][];
}

export interface Topology {
  type: "Topology";
  transform?: { scale: Position; translate: Position };
  arcs: Position[][];
  objects: Record<"municipalities" | "cantons" | "lakes", { type: "GeometryCollection"; geometries: Geometry[] }>;
}

export type PlaceStop = [number, string, number] | [null, string, null, number, number];

export type Mode = "rail" | "tram" | "bus" | "ship" | "cable" | "other";

export interface PlaceLine {
  name: string;
  operator: string;
  mode: Mode;
  name_old?: string;
  operator_old?: string;
  uncertain?: true;
  incomplete?: Side;
}

export interface Pattern {
  side: Side;
  line: number;
  calls: number[];
  minutes: number[];
  board: number[];
  no_alight?: number[];
  linked_from?: number;
  line_at?: [number, number][];
  wait?: [number, number][];
  departures: PerDay<number[]>;
}

export interface PlaceFile {
  bfs_nr: number;
  days: PerDay<Record<Side, string>>;
  stops: PlaceStop[];
  lines: PlaceLine[];
  patterns: Pattern[];
  other_dates: [number, DayType, number, number][];
  unusual?: Partial<PerDay<true>>;
  moved: [number, number, number[], number, number, number, number][];
}
