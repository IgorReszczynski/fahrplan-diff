import assert from "node:assert/strict";
import { readFileSync, readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { BrowserContext, Page, Request } from "playwright-core";
import { FEEDS, NOTICE, VERSION, write } from "./invented.ts";
import { inventedMap } from "./invented-map.ts";
import { BUILDS, build, openBrowser, serve, type Served } from "./support.ts";

const root = join(BUILDS, "pages");
const out = join(root, "out");
const axe = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const PAGES = ["/", "/hilfe/", "/gibt-es-nicht/"];

let served: Served;
let browser: BrowserContext;
let page: Page;

before(async () => {
  const result = await build(write(join(root, "map"), inventedMap()), out);
  assert.equal(result.code, 0, result.output);
  served = await serve(out);
  browser = await openBrowser();
  page = await browser.newPage();
});

after(async () => {
  await browser?.close();
  await served?.close();
  rmSync(root, { recursive: true, force: true });
});

async function open(path: string, width = 360, height = 740): Promise<void> {
  await page.setViewportSize({ width, height });
  await page.goto(served.url + path);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

function visibleText(path: string): string {
  const file = path === "/gibt-es-nicht/" ? "404.html" : join(path, "index.html");
  return readFileSync(join(out, file), "utf8")
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/g, " ")
    .replace(/<[^>]+>/g, " ");
}

test("no page scrolls sideways", async () => {
  for (const width of [320, 360, 768, 1064, 1440]) {
    for (const path of PAGES) {
      await open(path, width);
      const [content, screen] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth] as const);
      assert.ok(content <= screen, `${path} ist bei ${width} px ${content} px breit`);
    }
  }
});

test("axe-core finds nothing on any page, also with suggestions open", async () => {
  const check = async (name: string) => {
    await page.evaluate(axe);
    const found = await page.evaluate(async () => {
      const { violations } = await (window as unknown as { axe: { run: () => Promise<{ violations: { id: string; nodes: { html: string }[] }[] }> } }).axe.run();
      return violations.map(({ id, nodes }) => `${id}: ${nodes[0]?.html}`);
    });
    assert.deepEqual(found, [], name);
  };
  for (const width of [360, 1100]) {
    for (const path of PAGES) {
      await open(path, width);
      await check(`${path} bei ${width} px`);
    }
    await open("/", width);
    await page.getByRole("combobox").fill("wil");
    await page.getByRole("option").first().waitFor();
    await page.keyboard.press("ArrowDown");
    await check(`Vorschläge bei ${width} px`);
  }
});

test("the browser loads nothing from another server and stores nothing", async () => {
  const requests: string[] = [];
  const failures: string[] = [];
  const note = (request: Request) => requests.push(request.url());
  page.on("request", note);
  page.on("pageerror", (error) => failures.push(error.message));
  for (const path of PAGES) await open(path);
  await open("/");
  await page.getByRole("combobox").fill("Geheime Eingabe");
  await page.keyboard.press("Enter");
  page.off("request", note);
  assert.ok(requests.length > PAGES.length);
  assert.deepEqual(requests.filter((url) => !url.startsWith(`${served.url}/`)), []);
  assert.deepEqual(requests.filter((url) => /geheime/i.test(url)), []);
  assert.deepEqual(failures, []);
  const stored = await page.evaluate(async () => ({
    local: localStorage.length,
    session: sessionStorage.length,
    cookie: document.cookie,
    databases: (await indexedDB.databases()).length,
    caches: (await caches.keys()).length,
    workers: (await navigator.serviceWorker.getRegistrations()).length,
  }));
  assert.deepEqual(stored, { local: 0, session: 0, cookie: "", databases: 0, caches: 0, workers: 0 });
  assert.deepEqual(await browser.cookies(), []);
});

test("every page has noindex, the map says that it is a preview and names its sources, and the help page the rest", () => {
  for (const path of PAGES) {
    const file = path === "/gibt-es-nicht/" ? "404.html" : join(path, "index.html");
    assert.match(readFileSync(join(out, file), "utf8"), /<meta name="robots" content="noindex">/, path);
  }
  const told = { "/": ["Inoffizielle Vorschau", "opentransportdata.swiss", "©swisstopo"], "/hilfe/": [NOTICE, `Datenstand ${VERSION}`, "Diese Karte ist eine Vorschau.", FEEDS.old.file_hash, FEEDS.new.file_hash, "swisstopo", "Bundesamt für Statistik"] };
  for (const [path, parts] of Object.entries(told)) for (const part of parts) assert.ok(visibleText(path).includes(part), `${path}: ${part}`);
});

test("the help page names one mail address and a private project, and no other published file has the address", () => {
  const mail = [...readFileSync(join(out, "hilfe", "index.html"), "utf8").matchAll(/href="mailto:([^"]+)"/g)].map(([, address]) => address!);
  assert.equal(mail.length, 1);
  assert.match(visibleText("/hilfe/"), /Das ist ein privates Projekt und keines der Universität Zürich\./);
  const others = readdirSync(out, { recursive: true, encoding: "utf8" }).filter((name) => /\.\w+$/.test(name) && name !== join("hilfe", "index.html"));
  assert.deepEqual(others.filter((name) => readFileSync(join(out, name)).includes(mail[0]!)), []);
});

test("no «ß» and no alarm word anywhere", () => {
  for (const path of PAGES) {
    assert.doesNotMatch(visibleText(path), /ß|kahlschlag|gestrichen|verliert|abbau/i, path);
  }
});

test("images are only the picture of the map, the page icon and the picture for shared links", () => {
  const images = readdirSync(out, { recursive: true, encoding: "utf8" }).filter((name) => /\.(png|jpe?g|gif|webp|avif|svg|ico|pdf)$/.test(name));
  assert.deepEqual(images.sort(), ["icon.svg", "karte.svg", "vorschau.png"]);
  for (const path of ["/", "/hilfe/"]) {
    const html = readFileSync(join(out, path, "index.html"), "utf8");
    const map = path === "/" ? ["canvas", "img"] : [];
    assert.deepEqual([...html.matchAll(/<(img|picture|video|canvas|iframe)\b/g)].map(([, tag]) => tag).sort(), map, path);
    const outsideTheSearch = html.replace(/<div class="search"[\s\S]*?<\/symbol>\s*<\/svg>\s*<\/div>/, "");
    for (const [tag] of outsideTheSearch.matchAll(/<svg\b[^>]*>/g)) assert.match(tag, /class="(icon|(mark|strand) mark-(fewer|more|same|open))"/, path);
  }
});
