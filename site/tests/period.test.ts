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
  ["nur vom 15.3. bis 19.10.2027, sonst 76", { ...inNew, from: "2027-03-15", to: "2027-10-19", outside_until: "2027-03-12", outside_from: "2027-10-20" }],
  ["nur vom 14.12.2026 bis 2.4.2027, sonst 76", { ...inNew, from: "2026-12-14", to: "2027-04-02", outside_until: "2026-12-11", outside_from: "2027-04-05" }],
  ["erst ab 5.4.2027, vorher 76", { ...inNew, from: "2027-04-05", to: null, outside_until: "2027-04-02", outside_from: null }],
  ["nur bis 2.4.2027, danach 76", { ...inNew, from: null, to: "2027-04-02", outside_until: null, outside_from: "2027-04-05" }],
  ["nicht vom 15.3. bis 19.10.2027, dann 76", { ...inNew, pause: ["2027-03-15", "2027-10-19"], holds_until: "2027-03-12", holds_from: "2027-10-20" }],
  ["schon seit 29.9.2026", { ...inOld, from: null, to: "2026-09-25", outside_until: null, outside_from: "2026-09-29" }],
  ["nur bis 24.4.2027, 76 ab 26.6.2027", { ...inNew, from: null, to: "2027-04-24", outside_until: null, outside_from: "2027-06-26" }],
  ["nur bis 24.4.2027, danach 76", { ...inNew, from: null, to: "2027-04-24", outside_until: null, outside_from: "2027-05-01" }],
  ["erst ab 30.3.2027, 76 bis 25.3.2027", { ...inNew, from: "2027-03-30", to: null, outside_until: "2027-03-25", outside_from: null }],
  ["891 erst ab 6.4.2026, vorher 1’076", { ...inOld, from: "2026-04-06", to: null, outside_until: "2026-04-03", outside_from: null }],
  ["891 erst ab 22.2.2026, 1’076 bis 18.1.2026", { ...inOld, from: "2026-02-22", to: null, outside_until: "2026-01-18", outside_from: null }],
  ["891 nur vom 15.3. bis 19.10.2026, sonst 1’076", { ...inOld, from: "2026-03-15", to: "2026-10-19", outside_until: "2026-03-13", outside_from: "2026-10-20" }],
  ["891 nicht vom 15.3. bis 19.10.2026, dann 1’076", { ...inOld, pause: ["2026-03-15", "2026-10-19"], holds_until: "2026-03-13", holds_from: "2026-10-20" }],
  ["an 160 von 250 Tagen", { holds }],
];

test("a period is told with its dates and the number outside, and a period of the old year names the old number", () => {
  for (const [text, period] of TEXTS) assert.equal(periodText(period, 891), text);
});

const definitions = (source: object, id: string) => ajv.compile({ ...(source as { $defs: object }), $id: id, $ref: "#/$defs/period", type: undefined, required: undefined, properties: undefined, additionalProperties: undefined });

test("the site accepts and refuses the same periods as the contract of the data", () => {
  const { $defs: own } = schema;
  const { $defs: agreed } = contract;
  const [site, data] = [definitions({ $defs: own }, "urn:test:site"), definitions({ $defs: agreed }, "urn:test:data")];
  const from = { ...inNew, from: "2027-03-15", to: null, outside_until: "2027-03-12", outside_from: null };
  const pause = { ...inNew, pause: ["2027-03-15", "2027-10-19"], holds_until: "2027-03-12", holds_from: "2027-10-20" };
  const without = (period: object, ...names: string[]) => Object.fromEntries(Object.entries(period).filter(([name]) => !names.includes(name)));
  const wrong = [
    ...["outside_until", "outside_from", "outside", "to"].map((name) => without(from, name)),
    ...["holds_until", "holds_from", "outside"].map((name) => without(pause, name)),
    { ...from, outside_until: null },
    { ...from, outside_from: "2027-10-20" },
    { ...pause, outside_from: null },
    { holds, holds_until: "2027-03-12" },
    {}, { ...inNew, from: null, to: null, outside_until: null, outside_from: null }, { ...from, pause: ["2027-03-15", "2027-10-19"] }, { ...inNew, from: "2027-03-15" }, { holds, side: "new" }, { holds, outside: 3 }, { holds: [160] }, { ...from, side: "both" }, { ...from, outside: 7.5 }, { ...from, cause: "Bauarbeiten" }, { ...from, from: "15.3.2027" },
  ];
  for (const [text, period] of TEXTS) assert.deepEqual([site(period), data(period)], [true, true], text);
  for (const period of wrong) assert.deepEqual([site(period), data(period)], [false, false], JSON.stringify(period));
});
