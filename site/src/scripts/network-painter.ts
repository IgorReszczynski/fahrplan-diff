import type { LinkFile, RoadFile, SectionFile, Strand, Stroke, TrackFile } from "../lib/network.ts";
import { THINNEST, drawnBefore, strandsOn, strokeWidth, strokesOf, trace } from "../lib/network.ts";
import type { Line } from "../lib/topology.ts";
import type { DayType } from "../lib/types.ts";
import type { Colors } from "./canvas.ts";

const MAIN_ROAD = 2;
const SMALL_ROAD = 1;
const ROAD_STRENGTH = { main: 0.55, small: 0.35 };
const HINT = 0.45;
const DASH = 4;

type Bundle = Omit<Stroke, "lines"> & { path: Path2D };

export interface Look {
  dayType: DayType;
  scale: number;
  pixel: number;
  straight: boolean;
  service: "control" | "stop";
}

export class NetworkPainter {
  readonly #path: (lines: Line[]) => Path2D;
  readonly #files = new Map<string, SectionFile>();
  readonly #bundles = new Map<string, Bundle[]>();
  readonly #hints = new Map<string, Path2D>();
  readonly #roads = new Map<string, Record<"main" | "small", Path2D>>();
  #gaps: ReadonlySet<number> = new Set();
  #tracks: Path2D | null = null;
  #own: Bundle[] = [];

  constructor(path: (lines: Line[]) => Path2D) {
    this.#path = path;
  }

  useSections(name: string, file: SectionFile): void {
    this.#files.set(name, file);
  }

  useGaps(gaps: number[]): void {
    this.#gaps = new Set(gaps);
  }

  useTracks({ path }: TrackFile): void {
    this.#tracks = this.#path(path.map(trace));
  }

  useRoads(canton: string, { main, small }: RoadFile): void {
    this.#roads.set(canton, { main: this.#path(main.map(trace)), small: this.#path(small.map(trace)) });
  }

  useOwn(strands: Strand[]): void {
    this.#own = this.#bundle(strands);
  }

  #bundle(strands: Strand[]): Bundle[] {
    return strokesOf(strands).map(({ lines, ...look }) => ({ ...look, path: this.#path(lines) }));
  }

  #bundlesOf(name: string, dayType: DayType): Bundle[] {
    const file = this.#files.get(name);
    if (!file) return [];
    const key = `${name} ${dayType}`;
    const known = this.#bundles.get(key) ?? this.#bundle(strandsOn(file, dayType, this.#gaps));
    this.#bundles.set(key, known);
    return known;
  }

  #hint(name: string): Path2D | null {
    const file = this.#files.get(name);
    if (!file) return null;
    const { path, straight } = file.sections;
    const known = this.#hints.get(name) ?? this.#path(path.filter((_, position) => straight[position] === 0).map(trace));
    this.#hints.set(name, known);
    return known;
  }

  drawRoads(context: CanvasRenderingContext2D, colors: Colors, cantons: string[], pixel: number, small: boolean): void {
    context.strokeStyle = colors.rule;
    for (const name of small ? (["small", "main"] as const) : (["main"] as const)) {
      context.globalAlpha = ROAD_STRENGTH[name];
      context.lineWidth = (name === "main" ? MAIN_ROAD : SMALL_ROAD) * pixel;
      for (const canton of cantons) {
        const roads = this.#roads.get(canton);
        if (roads) context.stroke(roads[name]);
      }
    }
    context.globalAlpha = 1;
  }

  drawHint(context: CanvasRenderingContext2D, colors: Colors, names: string[], pixel: number): void {
    context.strokeStyle = colors.control;
    context.globalAlpha = HINT;
    context.lineWidth = THINNEST * pixel;
    for (const path of [this.#tracks, ...names.map((name) => this.#hint(name))]) if (path) context.stroke(path);
    context.globalAlpha = 1;
  }

  draw(context: CanvasRenderingContext2D, colors: Colors, names: string[], look: Look): void {
    if (this.#tracks) {
      context.strokeStyle = colors.rule;
      context.lineWidth = THINNEST * look.pixel;
      context.stroke(this.#tracks);
    }
    this.#stroke(context, colors, names.flatMap((name) => this.#bundlesOf(name, look.dayType)), look);
  }

  drawOwn(context: CanvasRenderingContext2D, colors: Colors, look: Look): void {
    this.#stroke(context, colors, this.#own, look);
  }

  #stroke(context: CanvasRenderingContext2D, colors: Colors, bundles: Bundle[], { scale, pixel, straight, service }: Look): void {
    const color = { fewer: colors.old, more: colors.new, same: colors[service], open: colors[service], none: colors.rule };
    for (const bundle of bundles.filter((one) => straight || !one.straight).sort(drawnBefore)) {
      context.strokeStyle = color[bundle.kind];
      context.lineWidth = strokeWidth(bundle, scale) * pixel;
      context.lineCap = bundle.straight ? "butt" : "round";
      context.setLineDash(bundle.straight ? [DASH * pixel, DASH * pixel] : []);
      context.stroke(bundle.path);
    }
    context.setLineDash([]);
    context.lineCap = "butt";
  }
}

export function stationsOf({ links }: LinkFile, size: number): Uint8Array {
  const stations = new Uint8Array(size);
  for (const [from, to] of links) for (const stop of [from, to]) if (stop !== null) stations[stop] = 1;
  return stations;
}
