import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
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

test("the public build stops without the address of the website and for one that is no plain https address", async () => {
  const folders = { data: write(join(root, "data-public"), inventedFiles()), map: write(join(root, "map-public"), inventedMap()) };
  for (const [name, more, message] of [
    ["no-address", { FAHRPLAN_PUBLIC: "1" }, /FAHRPLAN_ADDRESS fehlt/],
    ["bad-address", { FAHRPLAN_ADDRESS: "http://fahrplan.example/karte" }, /FAHRPLAN_ADDRESS ist keine Adresse/],
  ] as const) {
    const out = join(root, name);
    const { code, output } = await build(folders, out, "9001", more);
    assert.notEqual(code, 0);
    assert.match(output, message);
    assert.deepEqual(pagesIn(out), []);
  }
});

test("the public build names its address and its picture for shared links, and brings the headers for the host", async () => {
  const folders = { data: write(join(root, "data-shared"), inventedFiles()), map: write(join(root, "map-shared"), inventedMap()) };
  const [shared, plain] = [join(root, "shared"), join(root, "plain")];
  for (const [out, more] of [[shared, { FAHRPLAN_PUBLIC: "1", FAHRPLAN_ADDRESS: "https://fahrplan.example" }], [plain, {}]] as const) {
    const { code, output } = await build(folders, out, "9001", more);
    assert.equal(code, 0, output);
  }
  const meta = (out: string, page: string) => Object.fromEntries([...readFileSync(join(out, page), "utf8").matchAll(/<meta (?:property|name)="([^"]+)" content="([^"]*)"/g)].map(([, name, content]) => [name, content]));
  const start = meta(shared, "index.html");
  assert.deepEqual([start["og:url"], start["og:image"], start["twitter:card"], start["robots"]], ["https://fahrplan.example/", "https://fahrplan.example/vorschau.png", "summary_large_image", "noindex"]);
  assert.ok(start["og:title"] && start["og:description"]);
  assert.equal(meta(shared, "hilfe/index.html")["og:url"], "https://fahrplan.example/hilfe/");
  assert.deepEqual([meta(plain, "index.html")["og:url"], meta(plain, "index.html")["og:image"]], [undefined, undefined]);
  const png = readFileSync(join(shared, "vorschau.png"));
  assert.deepEqual([png.toString("latin1", 1, 4), png.readUInt32BE(16), png.readUInt32BE(20)], ["PNG", 1200, 630]);
  const { headers } = JSON.parse(readFileSync(join(shared, "vercel.json"), "utf8")) as { headers: { source: string; headers: { key: string; value: string }[] }[] };
  const sent = (path: string) => Object.fromEntries(headers.filter(({ source }) => new RegExp(`^${source}$`).test(path)).flatMap((one) => one.headers.map(({ key, value }) => [key, value])));
  assert.deepEqual(sent("/karte/borders.topojson"), { ...sent("/"), "Content-Type": "application/json" });
  assert.deepEqual([sent("/")["X-Content-Type-Options"], sent("/")["Referrer-Policy"], sent("/")["Content-Security-Policy"]], ["nosniff", "no-referrer", "frame-ancestors 'none'"]);
  assert.match(sent("/")["Permissions-Policy"]!, /geolocation=\(self\)/);
});
