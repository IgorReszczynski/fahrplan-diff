import type { Box } from "./map-types.ts";
import type { MapData } from "./load-map.ts";
import { HOLE, changesOn, discRadius, ringRadius } from "./marks.ts";
import { Borders, type Line } from "./topology.ts";

const METRES_PER_UNIT = 100;
const SCREEN_WIDTH = 1040;
const MARGIN = 0.02;
const SIZE_STEP = 1;

export function margined([west, south, east, north]: Box): Box {
  const [x, y] = [(east - west) * MARGIN, (north - south) * MARGIN];
  return [west - x, south - y, east + x, north + y];
}

export function pictureSize(extent: Box): { width: number; height: number } {
  const [west, south, east, north] = margined(extent);
  return { width: Math.ceil((east - west) / METRES_PER_UNIT), height: Math.ceil((north - south) / METRES_PER_UNIT) };
}

function token(css: string, name: string): string {
  const [, value] = new RegExp(`--${name}:\\s*(#[0-9a-f]{6});`).exec(css) ?? [];
  if (!value) throw new Error(`tokens.css: --${name} fehlt`);
  return value;
}

function numbers(values: number[]): string {
  return values.map((value, index) => (index > 0 && value >= 0 ? " " : "") + value).join("");
}

export function picture({ map, stops, borders: topology }: MapData, css: string): string {
  const [west, , , north] = margined(map.extent);
  const { width, height } = pictureSize(map.extent);
  const place = (east: number, up: number): [number, number] => [Math.round((east - west) / METRES_PER_UNIT), Math.round((north - up) / METRES_PER_UNIT)];
  const pixel = width / SCREEN_WIDTH;
  const scale = (SCREEN_WIDTH / width) * (1000 / METRES_PER_UNIT);

  const outline = (line: Line, closed: boolean) => {
    let [x, y] = place(line[0]!, line[1]!);
    let path = `M${numbers([x, y])}l`;
    const steps: number[] = [];
    for (let at = 2; at < line.length; at += 2) {
      const [nextX, nextY] = place(line[at]!, line[at + 1]!);
      if (nextX === x && nextY === y) continue;
      steps.push(nextX - x, nextY - y);
      [x, y] = [nextX, nextY];
    }
    path += numbers(steps);
    return steps.length === 0 ? "" : closed ? `${path}z` : path;
  };
  const points = (indices: number[], before: string, each: string) => {
    let [x, y] = [0, 0];
    return indices
      .map((index, position) => {
        const [nextX, nextY] = place(stops.x[index]!, stops.y[index]!);
        const step = numbers([nextX - x, nextY - y]);
        [x, y] = [nextX, nextY];
        return `${position === 0 ? before : "m"}${step}${each}`;
      })
      .join("");
  };

  const { order, change } = changesOn(stops, "weekday");
  const size = (index: number) => {
    const radius = change[index]! < 0 ? ringRadius(-change[index]!, scale) : discRadius(change[index]!, scale);
    return Math.round((radius * pixel) / SIZE_STEP) * SIZE_STEP || SIZE_STEP;
  };
  const groups = Map.groupBy(order, (index) => `${String(size(index)).padStart(5, "0")} ${change[index]! < 0 ? "ring" : "disc"}`);
  const sorted = [...groups].sort(([a], [b]) => b.localeCompare(a));
  const [old, now] = [token(css, "old-text"), token(css, "new")];
  const thickness = (radius: number) => Number((radius * (1 - HOLE)).toFixed(1));
  const marks = sorted.map(([key, indices]) => {
    const radius = Number(key.slice(0, 5));
    const near = indices.toSorted((a, b) => stops.x[a]! - stops.x[b]! || stops.y[a]! - stops.y[b]!);
    if (key.endsWith("disc")) return `<path stroke="${now}" stroke-width="${2 * radius}" d="${points(near, "m", "h0")}"/>`;
    const line = thickness(radius);
    const middle = Number((radius - line / 2).toFixed(1));
    const ring = `a${middle} ${middle} 0 1 0 ${2 * middle} 0a${middle} ${middle} 0 1 0 ${-2 * middle} 0m${middle} 0`;
    return `<path stroke="${old}" stroke-width="${line}" d="${points(near, "m", `m${-middle} 0${ring}`)}"/>`;
  });
  const borders = new Borders(topology);
  const lakes = [...borders.polygons("lakes").values()].flat(2).map((ring) => outline(ring, true));
  const lines = (times: 1 | 2) => borders.shared("cantons", times).map((line) => outline(line, false)).join("");
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">`,
    `<path fill="${token(css, "lake")}" d="${lakes.join("")}"/>`,
    `<g fill="none" stroke-linejoin="round" stroke-linecap="round">`,
    `<path stroke="${token(css, "rule")}" stroke-width="${(pixel * 0.8).toFixed(1)}" d="${lines(2)}"/>`,
    `<path stroke="${token(css, "control")}" stroke-width="${pixel.toFixed(1)}" d="${lines(1)}"/>`,
    ...marks,
    "</g></svg>",
  ].join("");
}
