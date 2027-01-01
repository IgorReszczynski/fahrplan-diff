import assert from "node:assert/strict";
import { test } from "node:test";
import type { PlaceFile } from "../src/lib/map-types.ts";
import { packChecked } from "../src/lib/pack-checked.ts";
import { pack, unpack, type PackedPlace } from "../src/lib/pack.ts";
import { inventedMap } from "./invented-map.ts";

const testwil = inventedMap().get("places/9001.json") as PlaceFile;
const [first, second, ...others] = testwil.patterns;
const rich: PlaceFile = {
  ...testwil,
  unusual: { sunday: true },
  other_dates: [[1, "saturday", 3, 4]],
  moved: [[0, 1, [1], 80, 4, 2, 1]],
  patterns: [
    { ...first!, no_alight: [0], linked_from: 2, line_at: [[0, 0], [2, 1]], wait: [[1, 9]] },
    { ...second!, departures: { weekday: [1700, 300, 300], saturday: [], sunday: [0] } },
    ...others,
  ],
};

test("a packed place opens to the same file, also times after midnight, out of order and twice", () => {
  const packed = JSON.parse(packChecked("places/9001.json", JSON.stringify(rich))) as PackedPlace;
  assert.deepEqual(unpack(packed), rich);
  const calls = new Set(rich.patterns.map((one) => one.calls.join()));
  assert.equal(packed.ways.length, calls.size);
  assert.ok(calls.size < rich.patterns.length);
});

test("what the packing does not know stops the build and names the file", () => {
  const broken = (change: (pattern: Record<string, unknown>) => void) => {
    const file = JSON.parse(JSON.stringify(rich));
    change(file.patterns[1]);
    return () => packChecked("places/9001.json", JSON.stringify(file));
  };
  assert.throws(broken((pattern) => (pattern["platform"] = "4")), /places\/9001\.json: gepackt und wieder ausgepackt ist es nicht dieselbe Datei/);
  assert.throws(broken((pattern) => (pattern["side"] = "draft")), /nicht dieselbe Datei/);
  assert.throws(broken((pattern) => delete pattern["minutes"]));
});

test("a file packed in another way is an error and not an empty place", () => {
  assert.throws(() => unpack({ ...pack(rich), packed: 1 }), /anders gepackt \(1\)/);
  assert.throws(() => unpack(rich as unknown as PackedPlace), /anders gepackt \(undefined\)/);
});
