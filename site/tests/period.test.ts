import assert from "node:assert/strict";
import { test } from "node:test";
import contract from "../../contracts/publish/map-stops.schema.json" with { type: "json" };
import schema from "../src/schema/map-canton.schema.json" with { type: "json" };
import { periodText } from "../src/lib/period.ts";
import type { Period } from "../src/lib/map-types.ts";
import { ajv } from "../src/lib/read.ts";

const holds: [number, number] = [160, 250];
const inNew = { holds, side: "new", outside: 76 } as const;
const inOld = { holds, side: "old", outside: 1076 } as const;
const TEXTS: [string, Period][] = [
  ["nur vom 15.3. bis 19.10.2027, sonst 76", { ...inNew, from: "2027-03-15", to: "2027-10-19" }],
  ["nur vom 14.12.2026 bis 2.4.2027, sonst 76", { ...inNew, from: "2026-12-14", to: "2027-04-02" }],
  ["erst ab 5.4.2027, vorher 76", { ...inNew, from: "2027-04-05", to: null }],
  ["nur bis 2.4.2027, danach 76", { ...inNew, from: null, to: "2027-04-02" }],
  ["nicht vom 15.3. bis 19.10.2027, dann 76", { ...inNew, pause: ["2027-03-15", "2027-10-19"] }],
  ["schon seit 28.9.2026", { ...inOld, from: null, to: "2026-09-25" }],
  ["891 erst ab 5.4.2026, vorher 1’076", { ...inOld, from: "2026-04-05", to: null }],
  ["891 nur vom 15.3. bis 19.10.2026, sonst 1’076", { ...inOld, from: "2026-03-15", to: "2026-10-19" }],
  ["891 nicht vom 15.3. bis 19.10.2026, dann 1’076", { ...inOld, pause: ["2026-03-15", "2026-10-19"] }],
  ["an 160 von 250 Tagen", { holds }],
];

test("a period is told with its dates and the number outside, and a period of the old year names the old number", () => {
  for (const [text, period] of TEXTS) assert.equal(periodText(period, "weekday", 891), text);
});

test("a gain since the old year begins on the next date of the same day type", () => {
  const since = (to: string, dayType: "weekday" | "saturday" | "sunday") => periodText({ ...inOld, from: null, to }, dayType, 891);
  assert.deepEqual([since("2026-09-23", "weekday"), since("2026-09-26", "saturday"), since("2026-09-27", "sunday")], ["schon seit 24.9.2026", "schon seit 3.10.2026", "schon seit 4.10.2026"]);
});

const definitions = (source: object, id: string) => ajv.compile({ ...(source as { $defs: object }), $id: id, $ref: "#/$defs/period", type: undefined, required: undefined, properties: undefined, additionalProperties: undefined });

test("the site accepts and refuses the same periods as the contract of the data", () => {
  const { $defs: own } = schema;
  const { $defs: agreed } = contract;
  const [site, data] = [definitions({ $defs: own }, "urn:test:site"), definitions({ $defs: agreed }, "urn:test:data")];
  const from = { ...inNew, from: "2027-03-15", to: null };
  const wrong = [{}, { ...inNew, from: null, to: null }, { ...from, pause: ["2027-03-15", "2027-10-19"] }, { ...inNew, from: "2027-03-15" }, { holds, side: "new" }, { holds, outside: 3 }, { holds: [160] }, { ...from, side: "both" }, { ...from, outside: 7.5 }, { ...from, cause: "Bauarbeiten" }, { ...from, from: "15.3.2027" }];
  for (const [text, period] of TEXTS) assert.deepEqual([site(period), data(period)], [true, true], text);
  for (const period of wrong) assert.deepEqual([site(period), data(period)], [false, false], JSON.stringify(period));
});
