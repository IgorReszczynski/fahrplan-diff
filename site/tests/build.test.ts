import assert from "node:assert/strict";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { FOLDER, inventedFiles, write } from "./invented.ts";
import { inventedMap } from "./invented-map.ts";
import { BUILDS, build } from "./support.ts";

const root = join(BUILDS, "build");
after(() => rmSync(root, { recursive: true, force: true }));

const pagesIn = (folder: string) => (existsSync(folder) ? readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".html")) : []);

test("the build stops without FAHRPLAN_DATA and writes no page", async () => {
  const out = join(root, "without");
  const { code, output } = await build({ map: write(join(root, "map"), inventedMap()) }, out, "9001");
  assert.notEqual(code, 0);
  assert.match(output, /FAHRPLAN_DATA fehlt/);
  assert.deepEqual(pagesIn(out), []);
});

test("the build stops without FAHRPLAN_MAP and for a broken file of the map, and writes no page", async () => {
  const data = write(join(root, "data"), inventedFiles());
  const files = inventedMap();
  files.delete("borders/TG.topojson");
  const [without, broken] = [join(root, "without-map"), join(root, "broken-map")];
  for (const [folders, out, message] of [[{ data }, without, /FAHRPLAN_MAP fehlt/], [{ data, map: write(join(root, "map"), files) }, broken, /TG\.topojson: fehlt/]] as const) {
    const { code, output } = await build(folders, out, "9001");
    assert.notEqual(code, 0);
    assert.match(output, message);
    assert.deepEqual(pagesIn(out), []);
  }
});

test("the build stops for an invalid file, names it and writes no page", async () => {
  const files = inventedFiles();
  const name = `${FOLDER.final}/9005.json`;
  files.set(name, { ...(files.get(name) as object), headline: "erfunden" });
  const out = join(root, "invalid");
  const { code, output } = await build({ data: write(join(root, "data"), files), map: write(join(root, "map"), inventedMap()) }, out, "9001");
  assert.notEqual(code, 0);
  assert.match(output, /9005\.json: verletzt das Schema bei \/headline/);
  assert.deepEqual(pagesIn(out), []);
});
