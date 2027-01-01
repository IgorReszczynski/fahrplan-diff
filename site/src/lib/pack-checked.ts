import { isDeepStrictEqual } from "node:util";
import type { PlaceFile } from "./map-types.ts";
import { pack, unpack } from "./pack.ts";
import { DataError } from "./read.ts";

export function packChecked(name: string, text: string): string {
  const packed = JSON.stringify(pack(JSON.parse(text) as PlaceFile));
  if (!isDeepStrictEqual(unpack(JSON.parse(packed)), JSON.parse(text))) throw new DataError(`${name}: gepackt und wieder ausgepackt ist es nicht dieselbe Datei`);
  return packed;
}
