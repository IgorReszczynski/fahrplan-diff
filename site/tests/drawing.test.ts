import assert from "node:assert/strict";
import { test } from "node:test";
import { caption } from "../src/lib/caption.ts";
import { SHAPE, draw, rowsOf, scaleOf, type Drawing, type Size } from "../src/lib/drawing.ts";
import { DAY_TYPES } from "../src/lib/labels.ts";
import type { Comparison } from "../src/lib/load.ts";
import type { DepartureList, DeparturesFile, MunicipalityFile } from "../src/lib/types.ts";
import { FOLDER, inventedFiles } from "./invented.ts";

const files = inventedFiles();

function comparison(folder: keyof typeof FOLDER, bfs: number): Comparison {
  const file = structuredClone(files.get(`${FOLDER[folder]}/${bfs}.json`)) as MunicipalityFile;
  const departures = structuredClone(files.get(`${FOLDER[folder]}/${bfs}.departures.json`) ?? null) as DeparturesFile | null;
  return { file, departures, evidence: { path: "", url: "", bytes: 0, files: [] } };
}

interface Segment {
  x: number;
  y: number;
  length: number;
}

function segments(path: string): Segment[] {
  return [...path.matchAll(/M(-?[\d.]+) (-?[\d.]+)h(-?[\d.]+)/g)].map(([, x, y, length]) => ({ x: Number(x), y: Number(y), length: Number(length) }));
}

const sum = (parts: Segment[]) => parts.reduce((total, { length }) => total + Math.abs(length), 0);

function busy(): Comparison {
  const town = comparison("final", 9001);
  const list = town.departures?.day_types.weekday.old;
  assert.ok(list);
  list.departures = Array.from({ length: 1100 }, (_, index) => [(300 + index) * 60, 250 * (1 + (index % 4))]);
  const metric = town.file.metrics.find((row) => row.metric === "stop_departures" && row.day_type === "weekday");
  assert.ok(metric?.old.state === "value");
  metric.old.value = list.departures.reduce((total, [, dates]) => total + dates, 0);
  return town;
}

test("the area of a side is its departures per day times one common length", () => {
  let checked = 0;
  for (const both of [[comparison("final", 9001), comparison("draft", 9001)], [busy()]]) {
    const scale = scaleOf(both);
    for (const size of ["main", "mini"] as Size[]) {
      const mark = size === "main" ? scale.mark : (scale.mark * SHAPE.mini.longest) / SHAPE.main.longest / 2;
      const { departures, file } = both[0] ?? assert.fail();
      assert.ok(departures);
      for (const day of DAY_TYPES) {
        const drawing = draw({ file, departures, evidence: { path: "", url: "", bytes: 0, files: [] } }, day, scale, size);
        for (const side of ["old", "new"] as const) {
          const list: DepartureList | null = departures.day_types[day][side];
          assert.ok(list);
          const perDay: number = list.departures.reduce((total, [, dates]) => total + dates, 0) / list.dates_total;
          const parts = segments(drawing.sides[side].solid);
          if (parts.some(({ length }) => Math.abs(length) === SHAPE.smallest)) continue;
          checked += 1;
          assert.ok(Math.abs(sum(parts) - perDay * mark) <= 0.005 * parts.length + 1e-6, `${day} ${side}: ${sum(parts)} statt ${perDay * mark}`);
        }
      }
    }
  }
  assert.equal(checked, 20);
});

test("nothing is cut off, and the longest row fills the side", () => {
  const both = [comparison("final", 9001), comparison("draft", 9001)];
  const dense = [busy()];
  for (const group of [both, dense]) {
    const scale = scaleOf(group);
    for (const size of ["main", "mini"] as Size[]) {
      const { seam, longest } = SHAPE[size];
      for (const one of group) {
        for (const day of DAY_TYPES) {
          const drawing = draw(one, day, scale, size);
          for (const side of ["old", "new"] as const) {
            const { solid, broken } = drawing.sides[side];
            for (const { x, y, length } of segments(solid + (broken ? broken.even + broken.odd + broken.ends + broken.thin : ""))) {
              const outer = Math.abs(x + length - seam);
              assert.ok(y >= 0 && y < drawing.height, `Zeile bei ${y} von ${drawing.height}`);
              assert.ok(outer <= longest + SHAPE.gapToSeam + SHAPE.seamWidth + 0.01, `${outer} px neben der Naht`);
              assert.equal(Math.sign(length), side === "old" ? -1 : 1);
            }
          }
        }
      }
    }
  }
  const scale = scaleOf(dense);
  const list = dense[0]?.departures?.day_types.weekday.old;
  assert.ok(list);
  assert.ok(Math.abs(Math.max(...rowsOf(list, scale, "main").map(({ length }) => length)) - SHAPE.main.longest) < 0.01);
});

function rush(perRow: number): Comparison {
  const town = comparison("final", 9001);
  const list = town.departures?.day_types.weekday.old;
  assert.ok(list);
  list.departures = Array.from({ length: perRow }, () => [480 * 60, list.dates_total]);
  return town;
}

test("the caption says that marks run into each other exactly when they are drawn without a gap", () => {
  const sentence = "Jeder Strich ist eine Abfahrt. Hier sind es so viele, dass die Striche ineinander übergehen. Kürzere Striche";
  const seen = [comparison("final", 9001), rush(14), rush(15), rush(60)].map((one) => {
    const scale = scaleOf([one]);
    return { gap: draw(one, "weekday", scale, "main").sides.old.dash !== null, said: caption(one, scale).includes(sentence) };
  });
  assert.deepEqual(seen, [
    { gap: true, said: false },
    { gap: true, said: false },
    { gap: false, said: true },
    { gap: false, said: true },
  ]);
  const quiet = comparison("final", 9001);
  assert.ok(!caption(quiet, scaleOf([quiet, rush(60)])).includes("ineinander"));
  assert.ok(!caption(comparison("final", 9005), scaleOf([comparison("final", 9005)])).includes("ineinander"));
});

test("the axis covers full hours over all day types and both comparisons", () => {
  const draft = comparison("draft", 9001);
  const list = draft.departures?.day_types.saturday.new;
  assert.ok(list);
  list.departures = [[29 * 3600, 1]];
  assert.deepEqual(scaleOf([comparison("final", 9001), draft]).axis, { start: 300, end: 1800 });
});

test("a departure on a single date stays visible, and one on half of the dates is half a mark", () => {
  const rare = { dates_total: 250, departures: [[36000, 1], [39600, 125], [43200, 250]] as [number, number][] };
  const scale = { form: "marks", axis: { start: 600, end: 780 }, mark: 30, largest: 3 } as const;
  assert.deepEqual(rowsOf(rare, scale, "main").map(({ length }) => length), [SHAPE.smallest, 15, 30]);
});

function shape(drawing: Drawing, side: "old" | "new"): string[] {
  const { solid, broken, field, hatch } = drawing.sides[side];
  return Object.entries({ solid, broken, field, hatch }).filter(([, part]) => part).map(([name]) => name);
}

test("each state has a drawing of its own", () => {
  const final = comparison("final", 9004);
  const scale = scaleOf([final]);
  assert.deepEqual(shape(draw(final, "weekday", scale, "main"), "new"), ["solid"]);
  assert.deepEqual(shape(draw(final, "saturday", scale, "main"), "new"), ["hatch"]);
  assert.deepEqual(shape(draw(final, "sunday", scale, "main"), "old"), []);
  const draft = comparison("open", 9007);
  assert.deepEqual(shape(draw(draft, "weekday", scaleOf([draft]), "main"), "new"), ["broken"]);
  assert.deepEqual(shape(draw(draft, "weekday", scaleOf([draft]), "main"), "old"), ["solid"]);
});

test("a rare departure in an open draft is thinner than a confirmed one", () => {
  const draft = comparison("open", 9007);
  const scale = { ...scaleOf([draft]), mark: 1 };
  const { broken } = draw(draft, "weekday", scale, "main").sides.new;
  assert.equal(broken?.ends, "");
  assert.equal(segments(broken?.thin ?? "").length, draft.departures?.day_types.weekday.new?.departures.length);
});

test("without the list the field runs from the first to the last departure, and its width is the departures per day", () => {
  const one = comparison("final", 9005);
  const scale = scaleOf([one]);
  assert.equal(scale.form, "field");
  const { sides, outline } = draw(one, "weekday", scale, "main");
  const hour = SHAPE.main.hour;
  assert.deepEqual(sides.old.field && { y: sides.old.field.y, bottom: sides.old.field.y + sides.old.field.height, width: sides.old.field.width }, {
    y: hour / 2,
    bottom: (1330 / 60 - 5) * hour,
    width: SHAPE.main.longest,
  });
  assert.ok(sides.new.field && sides.old.field);
  const perDay = (side: "old" | "new") => {
    const value = one.file.metrics[0]?.[side];
    return value?.state === "value" ? value.value / value.dates_total : assert.fail();
  };
  assert.ok(Math.abs(sides.new.field.width / sides.old.field.width - perDay("new") / perDay("old")) < 0.001);
  assert.equal(outline?.width, sides.old.field.width);
});

test("the outline of the old year appears only if departures, first and last can all be compared", () => {
  for (const name of ["stop_departures", "first_departure", "last_departure"]) {
    const one = comparison("final", 9005);
    const metric = one.file.metrics.find((row) => row.metric === name && row.day_type === "weekday");
    assert.ok(metric);
    metric.comparable = false;
    assert.equal(draw(one, "weekday", scaleOf([one]), "main").outline, null, name);
  }
});

test("without first and last departure there are bars and no hours", () => {
  const one = comparison("open", 9008);
  const scale = scaleOf([one]);
  assert.equal(scale.form, "bars");
  const drawing = draw(one, "weekday", scale, "main");
  assert.equal(drawing.height, SHAPE.bar);
  assert.deepEqual(drawing.hours, []);
});
