import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { write } from "./invented.ts";
import { inventedMap } from "./invented-map.ts";
import { BUILDS, build, headersOf } from "./support.ts";

const root = join(BUILDS, "build");
after(() => rmSync(root, { recursive: true, force: true }));

const pagesIn = (folder: string) => (existsSync(folder) ? readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".html")) : []);

test("the build stops without FAHRPLAN_MAP and for a broken file of the map, and writes no page", async () => {
  const files = inventedMap();
  files.delete("borders/TG.topojson");
  const [without, broken] = [join(root, "without-map"), join(root, "broken-map")];
  for (const [map, out, message] of [[null, without, /FAHRPLAN_MAP fehlt/], [write(join(root, "map"), files), broken, /TG\.topojson: fehlt/]] as const) {
    const { code, output } = await build(map, out);
    assert.notEqual(code, 0);
    assert.match(output, message);
    assert.deepEqual(pagesIn(out), []);
  }
});

test("the public build stops without the address of the website and for one that is no plain https address", async () => {
  const map = write(join(root, "map-public"), inventedMap());
  for (const [name, more, message] of [
    ["no-address", { FAHRPLAN_PUBLIC: "1" }, /FAHRPLAN_ADDRESS fehlt/],
    ["bad-address", { FAHRPLAN_ADDRESS: "http://fahrplan.example/karte" }, /FAHRPLAN_ADDRESS ist keine Adresse/],
  ] as const) {
    const out = join(root, name);
    const { code, output } = await build(map, out, more);
    assert.notEqual(code, 0);
    assert.match(output, message);
    assert.deepEqual(pagesIn(out), []);
  }
});

test("the public build names its address and its picture for shared links, and brings the headers for the host", async () => {
  const map = write(join(root, "map-shared"), inventedMap());
  const [shared, plain] = [join(root, "shared"), join(root, "plain")];
  for (const [out, more] of [[shared, { FAHRPLAN_PUBLIC: "1", FAHRPLAN_ADDRESS: "https://fahrplan.example" }], [plain, {}]] as const) {
    const { code, output } = await build(map, out, more);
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
  const sent = headersOf(shared);
  assert.deepEqual(sent("/karte/borders.topojson"), { ...sent("/"), "Content-Type": "application/json" });
  assert.deepEqual([sent("/")["X-Content-Type-Options"], sent("/")["Referrer-Policy"]], ["nosniff", "no-referrer"]);
  for (const page of ["index.html", "hilfe/index.html", "404.html"]) {
    const [, policy] = /<meta http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(readFileSync(join(shared, page), "utf8"))!;
    assert.match(policy!, /^default-src 'none'; script-src 'self';/);
    for (const path of ["/", "/hilfe/", "/karte.svg", "/karte/stops.json"]) assert.equal(sent(path)["Content-Security-Policy"], `${policy}; frame-ancestors 'none'`, `${page} ${path}`);
  }
  assert.match(sent("/")["Permissions-Policy"]!, /geolocation=\(self\)/);
});
