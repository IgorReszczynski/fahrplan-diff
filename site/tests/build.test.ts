import assert from "node:assert/strict";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { FOLDER, inventedFiles, write } from "./invented.ts";
import { BUILDS, build } from "./support.ts";

const root = join(BUILDS, "build");
after(() => rmSync(root, { recursive: true, force: true }));

const pagesIn = (folder: string) => (existsSync(folder) ? readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".html")) : []);

test("the build stops without FAHRPLAN_DATA and writes no page", async () => {
  const out = join(root, "without");
  const { code, output } = await build(undefined, out, "9001");
  assert.notEqual(code, 0);
  assert.match(output, /FAHRPLAN_DATA fehlt/);
  assert.deepEqual(pagesIn(out), []);
});

test("the build stops for an invalid file, names it and writes no page", async () => {
  const files = inventedFiles();
  const name = `${FOLDER.final}/9005.json`;
  files.set(name, { ...(files.get(name) as object), headline: "erfunden" });
  const out = join(root, "invalid");
  const { code, output } = await build(write(join(root, "data"), files), out, "9001");
  assert.notEqual(code, 0);
  assert.match(output, /9005\.json: verletzt das Schema bei \/headline/);
  assert.deepEqual(pagesIn(out), []);
});
