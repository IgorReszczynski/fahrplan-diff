import type { MapFile, Topology } from "../src/lib/map-types.ts";
import type { Spot } from "../src/lib/locate.ts";
import { inventedMap } from "./invented-map.ts";

const SHIFT = [2_500_000, 1_100_000] as const;
const files = inventedMap();
const { municipalities } = files.get("map.json") as MapFile;
const invented = files.get("borders.topojson") as Topology;
const transform = invented.transform!;

export const OUTLINES: Topology = { ...invented, transform: { ...transform, translate: [transform.translate[0] + SHIFT[0], transform.translate[1] + SHIFT[1]] } };

function toWgs84(east: number, north: number): { latitude: number; longitude: number } {
  const y = (east - 2_600_000) / 1_000_000;
  const x = (north - 1_200_000) / 1_000_000;
  const longitude = 2.6779094 + 4.728982 * y + 0.791484 * y * x + 0.1306 * y * x ** 2 - 0.0436 * y ** 3;
  const latitude = 16.9023892 + 3.238272 * x - 0.270978 * y ** 2 - 0.002528 * x ** 2 - 0.0447 * y ** 2 * x - 0.014 * x ** 3;
  return { latitude: (latitude * 100) / 36, longitude: (longitude * 100) / 36 };
}

export function spotIn(name: string, accuracy = 100, right = 0, up = 0): Spot {
  const place = municipalities.find((one) => one.name === name);
  if (!place) throw new Error(`Unbekannte Gemeinde ${name}`);
  return { ...toWgs84(place.at[0] + SHIFT[0] + right, place.at[1] + SHIFT[1] + up), accuracy };
}
