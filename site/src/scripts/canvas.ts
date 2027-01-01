import type { Direct, Place } from "../lib/direct.ts";
import type { Frame } from "../lib/frames.ts";
import { KILOMETRE, toGround, toScreen, type Size, type View } from "../lib/viewport.ts";
import type { Box, MapFile, MapMunicipality, MapStops } from "../lib/map-types.ts";
import { dotRadius, leftOutAt, pointedMark, LARGEST_RADIUS, type Changes, type Circle, type Placed } from "../lib/marks.ts";
import { number } from "../lib/format.ts";
import { beside, overlaps, placeNames, within, type Name, type PlacedName } from "../lib/names.ts";
import { contains, type Borders, type Line, type Polygon } from "../lib/topology.ts";
import type { DayType } from "../lib/types.ts";
import { Growth, type StopMark } from "./growth.ts";
import { paintMarks, paintPlaced, paintPointed } from "./mark-painter.ts";
import { NetworkPainter } from "./network-painter.ts";

const COLORS = ["paper", "ink", "old", "new", "rule", "control", "lake", "stop", "old-text"] as const;
export const DETAIL_FROM = 8;
export const STOPS_FROM = 25;
const ALL_NAMES_FROM = 11;
const PIXELS_PER_NAME = 80_000;
const FEWEST_NAMES = 5;
const OUTSIDE = 0.45;
const SMALL_MAP = 1.5;
const STATION = 1.5;
const POINTED = 9;
const RING_GAP = 5;
const MARGIN = 12;
const ABOVE = 14;
const CHOSEN_RING = LARGEST_RADIUS + RING_GAP;
const STATIONS_FROM = 5;
const STATION_DOT = { radius: 2.2, line: 1.2 };

export type Colors = Record<(typeof COLORS)[number], string>;

export function readColors(): Colors {
  const probe = document.createElement("span");
  probe.style.forcedColorAdjust = "none";
  document.body.append(probe);
  const colors = Object.fromEntries(
    COLORS.map((name) => {
      probe.style.color = `var(--${name})`;
      return [name, getComputedStyle(probe).color];
    }),
  ) as Colors;
  probe.remove();
  return colors;
}

interface ChosenMark {
  mark: StopMark;
  name: Name;
  after: string;
  color: string;
}

interface Paths {
  outline: Path2D;
  inner: Path2D;
  lakes: Path2D;
}

export interface Pointed {
  number: number;
  stop: number | null;
}

export type Region = { canton: string; number: number | null };

export interface Chosen {
  number: number;
  stop?: number;
  name?: string;
  place: Place | null;
  direct: Direct | null;
}

export interface Scene {
  view: View;
  size: Size;
  dayType: DayType;
  changes: Changes;
  region: Region | null;
  chosen: Chosen | null;
  pointed: Pointed | null;
  outlined: Region[];
}

export class Painter {
  readonly #canvas: HTMLCanvasElement;
  readonly #context: CanvasRenderingContext2D;
  readonly #origin: [number, number];
  readonly #growth: Growth;
  #stops: MapStops | null = null;
  #borders: Borders | null = null;
  #map: MapFile | null = null;
  #paths: Paths | null = null;
  readonly #municipalities = new Map<string, Path2D>();
  readonly #detailed = new Map<string, Borders>();
  #colors: Colors = readColors();
  #density = 1;
  #font = "";
  #smallFont = "";
  #ranked: MapMunicipality[] = [];
  #inside: { key: string; stops: Uint8Array } | null = null;
  #stopNames: [number, string][] = [];
  #shift: [number, number] = [0, 0];
  #markScale: number | null = null;
  #lineScale: number | null = null;
  #stations: Uint8Array | null = null;
  readonly network = new NetworkPainter((lines) => this.#path(lines));

  constructor(canvas: HTMLCanvasElement, extent: Box) {
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas fehlt");
    this.#canvas = canvas;
    this.#context = context;
    this.#growth = new Growth(context);
    this.#origin = [Math.round((extent[0] + extent[2]) / 2), Math.round((extent[1] + extent[3]) / 2)];
    const { fontFamily } = getComputedStyle(document.body);
    this.#font = `14px ${fontFamily}`;
    this.#smallFont = `12px ${fontFamily}`;
  }

  useStops(stops: MapStops): void {
    this.#stops = stops;
  }

  useStations(stations: Uint8Array): void {
    this.#stations = stations;
  }

  showsStops(view: View, region: Region | null): boolean {
    return view.scale >= STOPS_FROM || typeof region?.number === "number";
  }

  isShown(index: number, all: boolean): boolean {
    return all || this.#stations?.[index] === 1;
  }

  useStopNames(names: [number, string][]): void {
    this.#stopNames = names;
  }

  useMap(map: MapFile, departures: ReadonlyMap<number, number>): void {
    this.#map = map;
    const size = ({ bfs_nr }: MapMunicipality) => departures.get(bfs_nr) ?? 0;
    this.#ranked = [...map.municipalities].sort((a, b) => size(b) - size(a));
  }

  useBorders(borders: Borders): void {
    this.#borders = borders;
    this.#paths = {
      outline: this.#path(borders.shared("cantons", 1)),
      inner: this.#path(borders.shared("cantons", 2)),
      lakes: this.#path([...borders.polygons("lakes").values()].flat(2)),
    };
  }

  useDetail(canton: string, borders: Borders): void {
    this.#detailed.set(canton, borders);
    this.#municipalities.delete(canton);
  }

  resize({ width, height }: Size): void {
    this.#density = window.devicePixelRatio;
    this.#canvas.width = Math.round(width * this.#density);
    this.#canvas.height = Math.round(height * this.#density);
  }

  recolor(): void {
    this.#colors = readColors();
  }

  #path(lines: Line[]): Path2D {
    const path = new Path2D();
    for (const line of lines) {
      for (let at = 0; at < line.length; at += 2) {
        const [x, y] = [line[at]! - this.#origin[0], line[at + 1]! - this.#origin[1]];
        if (at === 0) path.moveTo(x, y);
        else path.lineTo(x, y);
      }
    }
    return path;
  }

  #cantonPath(canton: string): Path2D | null {
    const known = this.#municipalities.get(canton);
    if (known) return known;
    const borders = this.#detailed.get(canton) ?? this.#borders;
    if (!borders || !this.#map) return null;
    const own = new Set(this.#map.municipalities.filter((one) => one.canton === canton).map(({ bfs_nr }) => String(bfs_nr)));
    const path = this.#path(borders.lines("municipalities", (id) => own.has(id)));
    this.#municipalities.set(canton, path);
    return path;
  }

  #ground(view: View, size: Size, draw: (pixel: number) => void): void {
    const context = this.#context;
    const scale = (view.scale / KILOMETRE) * this.#density;
    const pixel = KILOMETRE / view.scale;
    context.save();
    context.setTransform(
      scale,
      0,
      0,
      -scale,
      (this.#shift[0] + size.width / 2) * this.#density - (view.east - this.#origin[0]) * scale,
      (this.#shift[1] + size.height / 2) * this.#density + (view.north - this.#origin[1]) * scale,
    );
    context.lineJoin = "round";
    draw(pixel);
    context.restore();
  }

  #polygons({ canton, number }: Region): Polygon[] {
    const borders = this.#detailed.get(canton) ?? this.#borders;
    if (!borders) return [];
    return number === null ? borders.polygon("cantons", canton) : borders.polygon("municipalities", String(number));
  }

  isInside(region: Region, east: number, north: number): boolean {
    return contains(this.#polygons(region), east, north);
  }

  stopsInside(region: Region | null): Uint8Array | null {
    if (!region || !this.#map || !this.#stops) return null;
    const key = `${region.canton} ${region.number}`;
    if (this.#inside?.key !== key) {
      const own = new Set(this.#map.municipalities.filter(({ bfs_nr, canton }) => (region.number === null ? canton === region.canton : bfs_nr === region.number)).map(({ bfs_nr }) => bfs_nr));
      this.#inside = { key, stops: Uint8Array.from(this.#stops.bfs, (bfs) => Number(own.has(bfs))) };
    }
    return this.#inside.stops;
  }

  #outlines(polygons: Polygon[]): Path2D {
    const path = new Path2D();
    for (const polygon of polygons) for (const ring of polygon) path.addPath(closed(this.#path([ring])));
    return path;
  }

  #cantonsIn(box: Box): string[] {
    return (this.#map?.cantons ?? []).filter(({ bbox }) => overlaps(bbox, box)).map(({ code }) => code);
  }

  #drawRegion(view: View, size: Size, region: Region, paths: Paths, dayType: DayType, quiet: boolean): void {
    const context = this.#context;
    const colors = this.#colors;
    const cantons = this.#cantonsIn(this.#visible(view, size));
    const shape = this.#outlines(this.#polygons(region));
    this.#ground(view, size, (pixel) => {
      context.fillStyle = colors.lake;
      context.globalAlpha = OUTSIDE;
      context.fill(paths.lakes);
      context.globalAlpha = 1;
      this.network.drawHint(context, colors, ["rail"], pixel);
      context.save();
      context.clip(shape, "evenodd");
      context.fillStyle = colors.paper;
      context.fill(shape);
      context.fillStyle = colors.lake;
      context.fill(paths.lakes);
      const inner = region.number === null ? this.#cantonPath(region.canton) : null;
      if (inner) {
        context.strokeStyle = colors.rule;
        context.lineWidth = pixel;
        context.stroke(inner);
      }
      this.network.drawRoads(context, colors, cantons, pixel, region.number !== null || view.scale >= STOPS_FROM);
      if (quiet) this.network.drawHint(context, colors, ["rail", ...cantons], pixel);
      else this.network.draw(context, colors, ["rail", ...cantons], { dayType, scale: this.#lineScale ?? view.scale, pixel, straight: true, service: "stop" });
      context.restore();
      context.strokeStyle = colors.ink;
      context.lineWidth = 1.5 * pixel;
      context.stroke(shape);
    });
  }

  #drawBorders({ view, size, chosen, dayType }: Scene, paths: Paths): void {
    const context = this.#context;
    const colors = this.#colors;
    const seen = this.#visible(view, size);
    this.#ground(view, size, (pixel) => {
      context.fillStyle = colors.lake;
      context.fill(paths.lakes);
      if (view.scale >= DETAIL_FROM && !chosen) {
        context.strokeStyle = colors.rule;
        context.lineWidth = 0.8 * pixel;
        for (const { code, bbox } of this.#map?.cantons ?? []) {
          const path = overlaps(bbox, seen) ? this.#cantonPath(code) : null;
          if (path) context.stroke(path);
        }
      }
      context.strokeStyle = colors.rule;
      context.lineWidth = (!chosen && view.scale >= DETAIL_FROM ? 2 : 0.7) * pixel;
      context.stroke(paths.inner);
      context.lineWidth = (chosen || view.scale < SMALL_MAP ? 0.8 : 1.6) * pixel;
      context.stroke(paths.outline);
      const close = !chosen && view.scale >= DETAIL_FROM;
      const cantons = close ? this.#cantonsIn(seen) : [];
      this.network.drawRoads(context, colors, cantons, pixel, view.scale >= STOPS_FROM);
      if (chosen) this.network.drawHint(context, colors, ["rail"], pixel);
      else this.network.draw(context, colors, ["rail", ...cantons], { dayType, scale: view.scale, pixel, straight: close, service: close ? "stop" : "control" });
      const canton = chosen && this.#map?.municipalities.find(({ bfs_nr }) => bfs_nr === chosen.number)?.canton;
      if (!canton) return;
      context.strokeStyle = colors.ink;
      context.lineWidth = 1.5 * pixel;
      context.stroke(this.#outlines(this.#polygons({ canton, number: chosen.number })));
    });
  }

  #visible(view: View, size: Size, margin = 0): Box {
    const [west, north] = toGround(view, size, -margin, -margin);
    const [east, south] = toGround(view, size, size.width + margin, size.height + margin);
    return [west, south, east, north];
  }

  #drawOthers(view: View, size: Size, inside: Uint8Array | null): void {
    const stops = this.#stops;
    if (!stops) return;
    const context = this.#context;
    const radius = dotRadius(view.scale) / 2;
    const [west, south, east, north] = this.#visible(view, size, radius);
    context.beginPath();
    for (let index = 0; index < stops.x.length; index++) {
      const [e, n] = [stops.x[index]!, stops.y[index]!];
      if (e < west || e > east || n < south || n > north || inside?.[index] === 0) continue;
      const [x, y] = toScreen(view, size, e, n);
      context.moveTo(x + radius, y);
      context.arc(x, y, radius, 0, 2 * Math.PI);
    }
    context.fillStyle = this.#colors.stop;
    context.fill();
  }

  #drawStations(view: View, size: Size, inside: Uint8Array | null): Circle[] {
    const stops = this.#stops;
    if (!stops || !this.#stations || view.scale < STATIONS_FROM) return [];
    const drawn: Circle[] = [];
    const context = this.#context;
    const [west, south, east, north] = this.#visible(view, size, STATION_DOT.radius);
    context.beginPath();
    for (let index = 0; index < this.#stations.length; index++) {
      const [e, n] = [stops.x[index]!, stops.y[index]!];
      if (this.#stations[index] === 0 || inside?.[index] === 0 || e < west || e > east || n < south || n > north) continue;
      const [x, y] = toScreen(view, size, e, n);
      context.moveTo(x + STATION_DOT.radius, y);
      context.arc(x, y, STATION_DOT.radius, 0, 2 * Math.PI);
      drawn.push({ x, y, radius: STATION_DOT.radius + STATION_DOT.line / 2 });
    }
    context.fillStyle = this.#colors.paper;
    context.fill();
    context.strokeStyle = this.#colors.ink;
    context.lineWidth = STATION_DOT.line;
    context.stroke();
    return drawn;
  }

  #marksOf(view: View, size: Size, dayType: DayType, { change }: Changes, inside: Uint8Array | null): StopMark[] {
    const stops = this.#stops;
    if (!stops) return [];
    const [west, south, east, north] = this.#visible(view, size, MARGIN);
    const marks: StopMark[] = [];
    for (let index = 0; index < stops.x.length; index++) {
      const [e, n] = [stops.x[index]!, stops.y[index]!];
      if (e < west || e > east || n < south || n > north || inside?.[index] === 0) continue;
      marks.push(this.#markOf(stops, view, size, dayType, change[index]!, index));
    }
    return marks;
  }

  #markOf(stops: MapStops, view: View, size: Size, dayType: DayType, change: number, stop: number): StopMark {
    const [x, y] = toScreen(view, size, stops.x[stop]!, stops.y[stop]!);
    const state = change < 0 ? "fewer" : change > 0 ? "more" : stops.incomplete[stop] === 1 ? "incomplete" : stops.uneven[dayType][stop] === 1 ? "uneven" : (leftOutAt(stops, dayType, stop) ?? "same");
    return { stop, x, y, change, old: stops.old[dayType][stop]!, new: stops.new[dayType][stop]!, state, key: false, partly: stops.partly[dayType][stop] === 1 };
  }

  #chosenMark({ view, size, dayType, changes, chosen }: Scene): ChosenMark | null {
    const stops = this.#stops;
    if (!stops || chosen?.stop === undefined || chosen.name === undefined) return null;
    const mark = this.#markOf(stops, view, size, dayType, changes.change[chosen.stop]!, chosen.stop);
    const { change, state } = mark;
    const after = state === "fewer" || state === "more" ? `${change < 0 ? "−" : "+"}${number(Math.abs(change))}` : state === "same" ? "gleich" : "";
    this.#write(this.#font);
    const text = after === "" ? chosen.name : `${chosen.name} `;
    const width = this.#context.measureText(text + after).width;
    const color = state === "fewer" ? this.#colors["old-text"] : state === "more" ? this.#colors.new : this.#colors.ink;
    return { mark, after, color, name: { text, width, spots: beside({ x: mark.x, y: mark.y, radius: CHOSEN_RING }, width), first: true } };
  }

  #drawChosen({ mark, name: { text }, after, color }: ChosenMark, at: PlacedName | undefined): void {
    const context = this.#context;
    this.#drawRing(mark.x, mark.y, CHOSEN_RING);
    const { kind, radius } = pointedMark(mark, STOPS_FROM);
    paintPlaced(context, { x: mark.x, y: mark.y, kind, radius: mark.change === 0 ? radius : LARGEST_RADIUS });
    if (!at) return;
    this.#write(this.#font);
    context.strokeText(text + after, at.left, at.middle);
    context.fillText(text, at.left, at.middle);
    context.fillStyle = color;
    context.fillText(after, at.left + context.measureText(text).width, at.middle);
  }

  #drawRing(x: number, y: number, radius: number): void {
    const context = this.#context;
    for (const [color, width] of [[this.#colors.paper, 7], [this.#colors.ink, 3]] as const) {
      context.beginPath();
      context.arc(x, y, radius, 0, 2 * Math.PI);
      context.strokeStyle = color;
      context.lineWidth = width;
      context.stroke();
    }
  }

  #write(font: string): void {
    const context = this.#context;
    context.font = font;
    context.textAlign = "left";
    context.textBaseline = "middle";
    context.lineJoin = "round";
    context.lineWidth = 3;
    context.strokeStyle = this.#colors.paper;
    context.fillStyle = this.#colors.ink;
  }

  #writeNames(names: Iterable<Name>, marks: readonly Circle[], size: Size): PlacedName | undefined {
    let first: PlacedName | undefined;
    for (const placed of placeNames(names, marks, size)) {
      if (placed.name.first) {
        first = placed;
        continue;
      }
      this.#context.strokeText(placed.name.text, placed.left, placed.middle);
      this.#context.fillText(placed.name.text, placed.left, placed.middle);
    }
    return first;
  }

  #drawNames(view: View, size: Size, region: Region | null, marks: readonly Circle[]): void {
    if (!this.#map) return;
    const context = this.#context;
    const [west, south, east, north] = this.#visible(view, size);
    const [left, bottom, right, top] = this.#map.extent;
    const pixels = ((right - left) / KILOMETRE) * ((top - bottom) / KILOMETRE) * view.scale ** 2;
    const shown = region || view.scale >= ALL_NAMES_FROM ? this.#ranked.length : Math.max(FEWEST_NAMES, Math.round(pixels / PIXELS_PER_NAME));
    const above = view.scale < ALL_NAMES_FROM && !region ? ABOVE : 0;
    this.#write(this.#font);
    const names = this.#ranked
      .slice(0, shown)
      .filter(({ at, canton }) => at[0] >= west && at[0] <= east && at[1] >= south && at[1] <= north && (!region || canton === region.canton))
      .map(({ name, at, bbox }): Name => {
        const [x, y] = toScreen(view, size, ...at);
        const width = context.measureText(name).width;
        const area: Box = [...toScreen(view, size, bbox[0], bbox[3]), ...toScreen(view, size, bbox[2], bbox[1])];
        return { text: name, width, spots: marks.length === 0 ? [[x - width / 2, y - above]] : within([x, y - above], area, width) };
      });
    this.#writeNames(names, marks, size);
  }

  #drawStopNames(size: Size, marks: readonly Placed<StopMark>[]): void {
    const names = new Map(this.#stopNames);
    this.#write(this.#smallFont);
    const ordered = marks.filter(({ mark }) => names.has(mark.stop)).sort(({ mark: a }, { mark: b }) => Math.abs(b.change) - Math.abs(a.change) || a.stop - b.stop);
    this.#writeNames(
      ordered.map((one): Name => {
        const text = names.get(one.mark.stop)!;
        const width = this.#context.measureText(text).width;
        return { text, width, spots: beside(one, width) };
      }),
      marks,
      size,
    );
  }

  #drawPlace(view: View, size: Size, dayType: DayType, place: Place, direct: Direct, own: ChosenMark | null): { marks: StopMark[]; at: PlacedName | undefined } {
    const context = this.#context;
    const colors = this.#colors;
    const at = (stop: number) => toScreen(view, size, ...place.positions[stop]!);
    this.#ground(view, size, (pixel) => this.network.drawOwn(context, colors, { dayType, scale: view.scale, pixel, straight: true, service: "control" }));
    const marks = direct.destinations.map(({ stop, kind, old, new: now }): StopMark => {
      const [x, y] = at(stop);
      const state = kind === "open" ? "incomplete" : kind === "same" || now === old ? "same" : now < old ? "fewer" : "more";
      return { stop, x, y, change: state === "fewer" || state === "more" ? now - old : 0, old, new: now, state, key: false, partly: false };
    });
    context.fillStyle = colors.ink;
    const drawn = new Map<number, Circle>();
    for (const { stop, x, y } of marks) {
      context.beginPath();
      context.arc(x, y, STATION, 0, 2 * Math.PI);
      context.fill();
      drawn.set(stop, { x, y, radius: STATION });
    }
    const changed = marks.filter(({ change }) => change !== 0);
    for (const placed of paintMarks(context, changed, { scale: view.scale, level: "municipality", dark: false })) drawn.set(placed.mark.stop, placed);
    return { marks, at: this.#drawEndNames(size, place, direct, drawn, own) };
  }

  #drawPointed(view: View, size: Size, { number, stop }: Pointed, marks: readonly StopMark[]): void {
    const context = this.#context;
    const own = this.#map?.municipalities.find(({ bfs_nr }) => bfs_nr === number);
    const at = stop === null ? own?.at : this.#stops && ([this.#stops.x[stop]!, this.#stops.y[stop]!] as const);
    if (!at) return;
    const [x, y] = toScreen(view, size, at[0], at[1]);
    const mark = marks.find((one) => one.stop === stop);
    const radius = Math.max(POINTED, mark ? pointedMark(mark, view.scale).radius + RING_GAP : 0);
    this.#drawRing(x, y, radius);
    if (mark) paintPointed(context, mark, view.scale);
  }

  #drawEndNames(size: Size, place: Place, { destinations, segments }: Direct, drawn: ReadonlyMap<number, Circle>, own: ChosenMark | null): PlacedName | undefined {
    const context = this.#context;
    const neighbours = new Map<number, number>();
    for (const { from, to } of segments) for (const stop of [from, to]) neighbours.set(stop, (neighbours.get(stop) ?? 0) + 1);
    const rank = ({ stop, kind }: Direct["destinations"][number]) => (neighbours.get(stop) === 1 ? 0 : kind === "gone" || kind === "new" ? 1 : 2);
    this.#write(this.#smallFont);
    const ordered = destinations.filter((one) => rank(one) < 2).sort((a, b) => rank(a) - rank(b) || Math.abs(b.new - b.old) - Math.abs(a.new - a.old));
    const ends = ordered.map(({ stop }): Name => {
      const text = place.name(stop);
      const width = context.measureText(text).width;
      return { text, width, spots: beside(drawn.get(stop)!, width) };
    });
    const circles = [...drawn.values()];
    return this.#writeNames(own ? [own.name, ...ends] : ends, own ? [...circles, ringOf(own.mark)] : circles, size);
  }

  #clear(): void {
    this.#context.setTransform(1, 0, 0, 1, 0, 0);
    this.#context.clearRect(0, 0, this.#canvas.width, this.#canvas.height);
  }

  drawFrames(frames: (Frame & { region: Region })[], changes: Changes, dayType: DayType): void {
    const context = this.#context;
    const paths = this.#paths;
    if (!paths) return;
    this.#clear();
    const scales = frames.map(({ view }) => view.scale);
    this.#markScale = Math.sqrt(Math.min(...scales) * Math.max(...scales));
    this.#lineScale = Math.max(DETAIL_FROM, Math.min(...scales));
    for (const { left, top, size, view, region } of frames) {
      const inside = this.stopsInside(region);
      this.#shift = [left, top];
      context.save();
      context.setTransform(this.#density, 0, 0, this.#density, left * this.#density, top * this.#density);
      context.beginPath();
      context.rect(0, 0, size.width, size.height);
      context.clip();
      this.#drawRegion(view, size, region, paths, dayType, false);
      const drawn = this.showsStops(view, region) ? this.#drawStops(view, size, dayType, changes, inside).placed : this.#drawStations(view, size, inside);
      if (region.number === null) this.#drawNames(view, size, region, drawn);
      context.restore();
    }
    this.#growth.use([], 1, false);
    this.#shift = [0, 0];
    this.#markScale = null;
    this.#lineScale = null;
  }

  #drawOutlines(view: View, size: Size, regions: Region[]): void {
    const context = this.#context;
    this.#ground(view, size, (pixel) => {
      context.strokeStyle = this.#colors.ink;
      context.lineWidth = 2.5 * pixel;
      for (const region of regions) context.stroke(this.#outlines(this.#polygons(region)));
    });
  }

  #drawStops(view: View, size: Size, dayType: DayType, changes: Changes, inside: Uint8Array | null): { marks: StopMark[]; placed: Placed<StopMark>[] } {
    const marks = this.#marksOf(view, size, dayType, changes, inside);
    return { marks, placed: paintMarks(this.#context, marks, { scale: this.#markScale ?? view.scale, level: "municipality", dark: false }) };
  }

  draw(scene: Scene): void {
    const { view, size, dayType, changes, region, chosen, pointed, outlined } = scene;
    const context = this.#context;
    const paths = this.#paths;
    if (!paths) return;
    const inside = this.stopsInside(region);
    this.#clear();
    context.setTransform(this.#density, 0, 0, this.#density, 0, 0);
    if (region) this.#drawRegion(view, size, region, paths, dayType, chosen !== null);
    else this.#drawBorders(scene, paths);
    let marks: StopMark[] = [];
    let own: ChosenMark | null = null;
    let at: PlacedName | undefined;
    if (chosen) {
      if (this.showsStops(view, region)) this.#drawOthers(view, size, inside);
      own = this.#chosenMark(scene);
      if (chosen.place && chosen.direct) ({ marks, at } = this.#drawPlace(view, size, dayType, chosen.place, chosen.direct, own));
      else if (own) at = this.#writeNames([own.name], [], size);
    } else if (this.showsStops(view, region)) {
      const drawn = this.#drawStops(view, size, dayType, changes, inside);
      marks = drawn.marks;
      if (region?.number) this.#drawStopNames(size, drawn.placed);
      else this.#drawNames(view, size, region, drawn.placed);
    } else this.#drawNames(view, size, region, this.#drawStations(view, size, inside));
    this.#drawOutlines(view, size, outlined);
    if (own) this.#drawChosen(own, at);
    if (pointed && !(own && pointed.stop === own.mark.stop)) this.#drawPointed(view, size, pointed, chosen ? [] : marks);
    this.#growth.use(marks, view.scale, !chosen);
  }
}

function ringOf({ x, y }: StopMark): Circle {
  return { x, y, radius: CHOSEN_RING };
}

function closed(path: Path2D): Path2D {
  path.closePath();
  return path;
}
