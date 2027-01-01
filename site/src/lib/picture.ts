import type { Box } from "./map-types.ts";
import type { MapData } from "./load-map.ts";
import { HALO, SIGN_FROM, SIGN_LENGTH, SIGN_THICKNESS, changesOn, placeMarks, type Mark } from "./marks.ts";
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
  const points = (positions: [number, number][], before: string, each: string) => {
    let [x, y] = [0, 0];
    return positions
      .map(([nextX, nextY], position) => {
        const step = numbers([nextX - x, nextY - y]);
        [x, y] = [nextX, nextY];
        return `${position === 0 ? before : "m"}${step}${each}`;
      })
      .join("");
  };

  const { order, change } = changesOn(stops, "weekday");
  const marks = [...order].map((index): Mark => {
    const [x, y] = place(stops.x[index]!, stops.y[index]!);
    const value = change[index]!;
    return { x: x / pixel, y: y / pixel, change: value, old: stops.old.weekday[index]!, new: stops.new.weekday[index]!, state: value < 0 ? "fewer" : "more", key: false };
  });
  const groups = Map.groupBy(placeMarks(marks, scale, "country"), ({ kind, radius }) => `${radius} ${kind}`);
  const unit = (pixels: number) => Math.round(pixels * pixel);
  const paper = token(css, "paper");
  const signs = [...groups.values()].map((group) => {
    const { kind, radius } = group[0]!;
    const near = group.map(({ x, y }): [number, number] => [Math.round(x * pixel), Math.round(y * pixel)]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const signed = radius >= SIGN_FROM;
    const discs = points(near, "m", "h0");
    const half = unit((radius * SIGN_LENGTH) / 2);
    const bars = `m${-half} 0h${2 * half}${kind === "more" ? `m${-half} ${-half}v${2 * half}m0 ${-half}` : `m${-half} 0`}`;
    const white = `<path stroke="${paper}" stroke-linecap="butt" stroke-width="${unit(2 * radius * SIGN_THICKNESS) / 2}" d="${points(near, "m", bars)}"/>`;
    return [
      `<path stroke="${paper}" stroke-width="${unit(2 * (radius + (signed ? HALO.signed : HALO.plain)))}" d="${discs}"/>`,
      `<path stroke="${token(css, kind === "fewer" ? "old" : "new")}" stroke-width="${unit(2 * radius)}" d="${discs}"/>`,
      ...(signed ? [white] : []),
    ].join("");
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
    ...signs,
    "</g></svg>",
  ].join("");
}
