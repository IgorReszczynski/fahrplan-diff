import type { Direct, Place } from "../lib/direct.ts";
import type { Frame } from "../lib/frames.ts";
import { KILOMETRE, toGround, toScreen, type Size, type View } from "../lib/viewport.ts";
import type { Box, MapFile, MapMunicipality, StopColumns } from "../lib/map-types.ts";
import { HOLE, discRadius, pointRadius, ringRadius, type Changes } from "../lib/marks.ts";
import { contains, type Borders, type Line, type Polygon } from "../lib/topology.ts";
import type { DayType } from "../lib/types.ts";
import { NetworkPainter } from "./network-painter.ts";

const COLORS = ["paper", "ink", "old", "new", "rule", "control", "lake", "stop"] as const;
export const DETAIL_FROM = 8;
export const STOPS_FROM = 25;
const ALL_NAMES_FROM = 11;
const PIXELS_PER_NAME = 80_000;
const FEWEST_NAMES = 5;
const OUTSIDE = 0.45;
const SMALL_MAP = 1.5;
const PLACE_SCALE = 42;
const SMALLEST_PLACE_MARK = 2.5;
const LARGEST_PLACE_MARK = 9;
const PLACE_MARK_GROWTH = 0.1;
const STATION = 1.5;
const POINTED = 9;
const STATIONS_FROM = 5;
const STATION_DOT = { radius: 2.2, line: 1.2 };

export type Colors = Record<(typeof COLORS)[number], string>;

export function readColors(): Colors {
  const probe = document.createElement("span");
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
  #stops: StopColumns | null = null;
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
    this.#origin = [Math.round((extent[0] + extent[2]) / 2), Math.round((extent[1] + extent[3]) / 2)];
    const { fontFamily } = getComputedStyle(document.body);
    this.#font = `14px ${fontFamily}`;
    this.#smallFont = `12px ${fontFamily}`;
  }

  useStops(stops: StopColumns): void {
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

  #drawPoints(view: View, size: Size, changes: Changes, chosen: boolean, inside: Uint8Array | null): void {
    const stops = this.#stops;
    if (!stops) return;
    const context = this.#context;
    const radius = pointRadius(this.#markScale ?? view.scale);
    const [west, south, east, north] = this.#visible(view, size, radius);
    const scale = view.scale / KILOMETRE;
    const [left, top] = [size.width / 2 - view.east * scale, size.height / 2 + view.north * scale];
    context.fillStyle = this.#colors.stop;
    const { x, y } = stops;
    for (let index = 0; index < x.length; index++) {
      const [e, n] = [x[index]!, y[index]!];
      if (e < west || e > east || n < south || n > north || (!chosen && changes.change[index] !== 0) || inside?.[index] === 0) continue;
      context.fillRect(left + e * scale - radius, top - n * scale - radius, 2 * radius, 2 * radius);
    }
  }

  #drawStations(view: View, size: Size, inside: Uint8Array | null): void {
    const stops = this.#stops;
    if (!stops || !this.#stations) return;
    const context = this.#context;
    const [west, south, east, north] = this.#visible(view, size, STATION_DOT.radius);
    context.beginPath();
    for (let index = 0; index < this.#stations.length; index++) {
      const [e, n] = [stops.x[index]!, stops.y[index]!];
      if (this.#stations[index] === 0 || inside?.[index] === 0 || e < west || e > east || n < south || n > north) continue;
      const [x, y] = toScreen(view, size, e, n);
      context.moveTo(x + STATION_DOT.radius, y);
      context.arc(x, y, STATION_DOT.radius, 0, 2 * Math.PI);
    }
    context.fillStyle = this.#colors.paper;
    context.fill();
    context.strokeStyle = this.#colors.ink;
    context.lineWidth = STATION_DOT.line;
    context.stroke();
  }

  #drawMarks(view: View, size: Size, { order, change }: Changes, rings: boolean, inside: Uint8Array | null): void {
    const stops = this.#stops;
    if (!stops) return;
    const context = this.#context;
    const colors = this.#colors;
    const growth = this.#markScale ?? view.scale;
    let at = 0;
    while (at < order.length) {
      const value = change[order[at]!]!;
      const ring = value < 0;
      if (ring !== rings) {
        at += 1;
        continue;
      }
      const outer = ring ? ringRadius(-value, growth) : discRadius(value, growth);
      const line = ring ? outer * (1 - HOLE) : 0;
      const radius = outer - line / 2;
      const [west, south, east, north] = this.#visible(view, size, outer);
      let any = false;
      context.beginPath();
      for (; at < order.length && change[order[at]!] === value; at++) {
        const index = order[at]!;
        const [e, n] = [stops.x[index]!, stops.y[index]!];
        if (e < west || e > east || n < south || n > north || inside?.[index] === 0) continue;
        const [x, y] = toScreen(view, size, e, n);
        context.moveTo(x + radius, y);
        context.arc(x, y, radius, 0, 2 * Math.PI);
        any = true;
      }
      if (!any) continue;
      if (ring) {
        context.strokeStyle = colors.old;
        context.lineWidth = line;
        context.stroke();
      } else {
        context.fillStyle = colors.new;
        context.fill();
      }
    }
  }

  #write(font: string, align: CanvasTextAlign): void {
    const context = this.#context;
    context.font = font;
    context.textAlign = align;
    context.textBaseline = "middle";
    context.lineJoin = "round";
    context.lineWidth = 3;
    context.strokeStyle = this.#colors.paper;
    context.fillStyle = this.#colors.ink;
  }

  #drawNames(view: View, size: Size, region: Region | null): void {
    if (!this.#map) return;
    const context = this.#context;
    const taken: Box[] = [];
    const [west, south, east, north] = this.#visible(view, size);
    const [left, bottom, right, top] = this.#map.extent;
    const pixels = ((right - left) / KILOMETRE) * ((top - bottom) / KILOMETRE) * view.scale ** 2;
    const shown = region || view.scale >= ALL_NAMES_FROM ? this.#ranked.length : Math.max(FEWEST_NAMES, Math.round(pixels / PIXELS_PER_NAME));
    const above = view.scale < ALL_NAMES_FROM && !region ? 14 : 0;
    this.#write(this.#font, "center");
    for (const { name, at, canton } of this.#ranked.slice(0, shown)) {
      if (at[0] < west || at[0] > east || at[1] < south || at[1] > north || (region && canton !== region.canton)) continue;
      const [x, ground] = toScreen(view, size, ...at);
      const y = ground - above;
      const half = context.measureText(name).width / 2;
      const box: Box = [x - half - 6, y - 10, x + half + 6, y + 10];
      if (box[0] < 0 || box[2] > size.width || box[1] < 0 || box[3] > size.height || taken.some((one) => overlaps(one, box))) continue;
      taken.push(box);
      context.strokeText(name, x, y);
      context.fillText(name, x, y);
    }
  }

  #drawStopNames(view: View, size: Size, { change }: Changes): void {
    const stops = this.#stops;
    if (!stops) return;
    const context = this.#context;
    const taken: Box[] = [];
    this.#write(this.#smallFont, "left");
    const ordered = [...this.#stopNames].sort(([a], [b]) => Math.abs(change[b]!) - Math.abs(change[a]!) || a - b);
    for (const [index, name] of ordered) {
      const [x, y] = toScreen(view, size, stops.x[index]!, stops.y[index]!);
      const value = change[index]!;
      const from = x + 4 + (value < 0 ? ringRadius(-value, view.scale) : value > 0 ? discRadius(value, view.scale) : pointRadius(view.scale));
      const box: Box = [from - 4, y - 9, from + context.measureText(name).width + 4, y + 9];
      if (box[2] < 0 || box[0] > size.width || box[3] < 0 || box[1] > size.height || taken.some((one) => overlaps(one, box))) continue;
      taken.push(box);
      context.strokeText(name, from, y);
      context.fillText(name, from, y);
    }
  }

  #drawPlace(view: View, size: Size, dayType: DayType, place: Place, { destinations }: Direct): void {
    const context = this.#context;
    const colors = this.#colors;
    const at = (stop: number) => toScreen(view, size, ...place.positions[stop]!);
    this.#ground(view, size, (pixel) => this.network.drawOwn(context, colors, { dayType, scale: view.scale, pixel, straight: true, service: "control" }));
    context.fillStyle = colors.ink;
    for (const { stop } of destinations) {
      const [x, y] = at(stop);
      context.beginPath();
      context.arc(x, y, STATION, 0, 2 * Math.PI);
      context.fill();
    }
    const scale = Math.min(PLACE_SCALE, view.scale);
    const largest = Math.min(LARGEST_PLACE_MARK, SMALLEST_PLACE_MARK + PLACE_MARK_GROWTH * view.scale);
    const marks = destinations.filter(({ kind }) => kind !== "same" && kind !== "open").sort((a, b) => Math.abs(b.new - b.old) - Math.abs(a.new - a.old));
    for (const { stop, old, new: now } of marks) {
      const [x, y] = at(stop);
      const amount = Math.abs(now - old);
      const disc = Math.min(largest, Math.max(SMALLEST_PLACE_MARK, discRadius(amount, scale)));
      context.beginPath();
      if (now > old) {
        context.arc(x, y, disc, 0, 2 * Math.PI);
        context.fillStyle = colors.new;
        context.fill();
        continue;
      }
      const outer = disc / Math.sqrt(1 - HOLE ** 2);
      const line = outer * (1 - HOLE);
      context.arc(x, y, outer * HOLE, 0, 2 * Math.PI);
      context.fillStyle = colors.paper;
      context.fill();
      context.beginPath();
      context.arc(x, y, outer - line / 2, 0, 2 * Math.PI);
      context.strokeStyle = colors.old;
      context.lineWidth = line;
      context.stroke();
    }
  }

  #drawPointed(view: View, size: Size, { number, stop }: Pointed): void {
    const context = this.#context;
    const own = this.#map?.municipalities.find(({ bfs_nr }) => bfs_nr === number);
    const at = stop === null ? own?.at : this.#stops && ([this.#stops.x[stop]!, this.#stops.y[stop]!] as const);
    if (!at) return;
    const [x, y] = toScreen(view, size, at[0], at[1]);
    for (const [color, width] of [[this.#colors.paper, 7], [this.#colors.ink, 3]] as const) {
      context.beginPath();
      context.arc(x, y, POINTED, 0, 2 * Math.PI);
      context.strokeStyle = color;
      context.lineWidth = width;
      context.stroke();
    }
  }

  #drawEndNames(view: View, size: Size, place: Place, { destinations, segments }: Direct): void {
    const context = this.#context;
    const neighbours = new Map<number, number>();
    for (const { from, to } of segments) for (const stop of [from, to]) neighbours.set(stop, (neighbours.get(stop) ?? 0) + 1);
    const rank = ({ stop, kind }: Direct["destinations"][number]) => (neighbours.get(stop) === 1 ? 0 : kind === "gone" || kind === "new" ? 1 : 2);
    const taken: Box[] = [];
    this.#write(this.#smallFont, "left");
    for (const { stop } of destinations.filter((one) => rank(one) < 2).sort((a, b) => rank(a) - rank(b) || Math.abs(b.new - b.old) - Math.abs(a.new - a.old))) {
      const [x, y] = toScreen(view, size, ...place.positions[stop]!);
      const name = place.name(stop);
      const width = context.measureText(name).width;
      const from = x + width + 16 > size.width ? x - width - 9 : x + 9;
      const box: Box = [from - 3, y - 9, from + width + 3, y + 9];
      if (box[2] < 0 || box[0] > size.width || box[3] < 0 || box[1] > size.height || taken.some((one) => overlaps(one, box))) continue;
      taken.push(box);
      context.strokeText(name, from, y);
      context.fillText(name, from, y);
    }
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
      this.#drawStops(view, size, region, changes, inside);
      if (region.number === null) this.#drawNames(view, size, region);
      context.restore();
    }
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

  #drawStops(view: View, size: Size, region: Region | null, changes: Changes, inside: Uint8Array | null): void {
    if (!this.showsStops(view, region)) {
      if (view.scale >= STATIONS_FROM) this.#drawStations(view, size, inside);
      return;
    }
    this.#drawPoints(view, size, changes, false, inside);
    this.#drawMarks(view, size, changes, false, inside);
    this.#drawMarks(view, size, changes, true, inside);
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
    if (chosen) {
      if (this.showsStops(view, region)) this.#drawPoints(view, size, changes, true, inside);
      if (chosen.place && chosen.direct) {
        this.#drawPlace(view, size, dayType, chosen.place, chosen.direct);
        this.#drawEndNames(view, size, chosen.place, chosen.direct);
      }
    } else {
      this.#drawStops(view, size, region, changes, inside);
      if (region?.number) this.#drawStopNames(view, size, changes);
      else this.#drawNames(view, size, region);
    }
    this.#drawOutlines(view, size, outlined);
    if (pointed) this.#drawPointed(view, size, pointed);
  }
}

function overlaps(a: Box, b: Box): boolean {
  return a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
}

function closed(path: Path2D): Path2D {
  path.closePath();
  return path;
}
