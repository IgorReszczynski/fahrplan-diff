import type { Position } from "./map-types.ts";

const SECONDS_PER_DEGREE = 3600;
const BERN = { latitude: 169028.66, longitude: 26782.5 };
const UNIT = 10000;

export function toLv95(latitude: number, longitude: number): Position {
  const up = (latitude * SECONDS_PER_DEGREE - BERN.latitude) / UNIT;
  const right = (longitude * SECONDS_PER_DEGREE - BERN.longitude) / UNIT;
  return [
    2600072.37 + 211455.93 * right - 10938.51 * right * up - 0.36 * right * up ** 2 - 44.54 * right ** 3,
    1200147.07 + 308807.95 * up + 3745.25 * right ** 2 + 76.63 * up ** 2 - 194.56 * right ** 2 * up + 119.79 * up ** 3,
  ];
}
