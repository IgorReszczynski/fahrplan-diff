import type { Box } from "./map-types.ts";
import type { MapData } from "./load-map.ts";
import { THINNEST, drawnBefore, strandsOn, strokeWidth, strokesOf, trace, type StrandKind } from "./network.ts";
import { Borders, type Line } from "./topology.ts";

const METRES_PER_UNIT = 100;
const SCREEN_WIDTH = 1040;
const MARGIN = 0.02;

export function margined([west, south, east, north]: Box): Box {
  const [x, y] = [(east - west) * MARGIN, (north - south) * MARGIN];
  return [west - x, south - y, east + x, north + y];
}

export function pictureSize(extent: Box): { width: number; height: number } {
  const [west, south, east, north] = margined(extent);
  return { width: Math.ceil((east - west) / METRES_PER_UNIT), height: Math.ceil((north - south) / METRES_PER_UNIT) };
}

export function token(css: string, name: string): string {
  const [, value] = new RegExp(`--${name}:\\s*(#[0-9a-f]{6});`).exec(css) ?? [];
  if (!value) throw new Error(`tokens.css: --${name} fehlt`);
  return value;
}

function numbers(values: number[]): string {
  return values.map((value, index) => (index > 0 && value >= 0 ? " " : "") + value).join("");
}

export function picture({ map, borders: topology, rail, tracks, network }: MapData, css: string): string {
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
  const color: Record<StrandKind, string> = { none: token(css, "rule"), open: token(css, "control"), same: token(css, "control"), more: token(css, "new"), fewer: token(css, "old") };
  const railways = strokesOf(strandsOn(rail, "weekday", new Set(network.gaps)))
    .filter(({ straight }) => !straight)
    .sort(drawnBefore)
    .map((stroke) => `<path stroke="${color[stroke.kind]}" stroke-width="${(strokeWidth(stroke, scale) * pixel).toFixed(1)}" d="${stroke.lines.map((line) => outline(line, false)).join("")}"/>`);
  const borders = new Borders(topology);
  const lakes = [...borders.polygons("lakes").values()].flat(2).map((ring) => outline(ring, true));
  const lines = (times: 1 | 2) => borders.shared("cantons", times).map((line) => outline(line, false)).join("");
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">`,
    `<path fill="${token(css, "lake")}" d="${lakes.join("")}"/>`,
    `<g fill="none" stroke-linejoin="round" stroke-linecap="round">`,
    `<path stroke="${token(css, "rule")}" stroke-width="${(pixel * 0.8).toFixed(1)}" d="${lines(2)}"/>`,
    `<path stroke="${token(css, "rule")}" stroke-width="${(pixel * 1.6).toFixed(1)}" d="${lines(1)}"/>`,
    `<path stroke="${color.none}" stroke-width="${(THINNEST * pixel).toFixed(1)}" d="${tracks.path.map((line) => outline(trace(line), false)).join("")}"/>`,
    ...railways,
    "</g></svg>",
  ].join("");
}
