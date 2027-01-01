import assert from "node:assert/strict";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { build as bundle } from "astro";
import type { BrowserContext, Page } from "playwright-core";
import type { CantonFile, CantonStop, MapFile, PlaceFile, StopColumns } from "../src/lib/map-types.ts";
import { pack } from "../src/lib/pack.ts";
import { mapStops } from "../src/lib/yearly.ts";
import { write } from "./invented.ts";
import { HALTS, LEFT_OUT_STOPS, inventedMap, withLeftOut } from "./invented-map.ts";
import { BUILDS, SITE, openBrowser, serve, type Served } from "./support.ts";

const root = join(BUILDS, "region-box");
const out = join(root, "out");
const axe = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const index = (name: string) => HALTS.findIndex((one) => one.name === name);
const GAP = "Fünfhalten, Dorf";

const PAGE = (source: string) => `---
import "${source}/styles/tokens.css";
import "${source}/styles/site.css";
import RegionBox from "${source}/components/RegionBox.astro";
---
<!doctype html>
<html lang="de-CH">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'" />
    <link rel="icon" href="/icon.svg" type="image/svg+xml" />
    <title>Probe</title>
  </head>
  <body><main><h1 class="hidden">Probe</h1><RegionBox /></main></body>
</html>
`;

const delivered = (name: string, content: unknown, named: CantonStop[]) => (name.startsWith("places/") ? pack(content as PlaceFile) : name === "stops.json" ? mapStops(content as StopColumns, named) : content);
const packed = (files: Map<string, unknown>) => {
  const named = [...files].filter(([name]) => name.startsWith("stops/")).flatMap(([, content]) => (content as CantonFile).stops);
  return new Map([...files].map(([name, content]) => [name, delivered(name, content, named)]));
};

interface Region {
  level: string;
  id: string | number | null;
}

let served: Served;
let browser: BrowserContext;
let page: Page;
let problems: string[] = [];

before(async () => {
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, "src", "pages"), { recursive: true });
  writeFileSync(join(root, "src", "pages", "index.astro"), PAGE(relative(join(root, "src", "pages"), join(SITE, "src")).replaceAll("\\", "/")));
  await bundle({ root, outDir: out, publicDir: join(SITE, "public"), configFile: false, logLevel: "error", devToolbar: { enabled: false }, build: { inlineStylesheets: "never" }, vite: { build: { assetsInlineLimit: 0 } } });
  const files = inventedMap();
  const map: MapFile = { ...(files.get("map.json") as MapFile), incomplete_operators: [{ operator: "Erfunden AG", side: "old", first: "2025-12-14", last: "2026-03-31" }] };
  const stops: StopColumns = { ...(files.get("stops.json") as StopColumns), incomplete: HALTS.map(({ name }) => Number(name === GAP)) };
  cpSync(write(join(root, "data"), packed(new Map([...files, ["map.json", map], ["stops.json", stops]]))), join(out, "karte"), { recursive: true });
  served = await serve(out);
  browser = await openBrowser(true, "region-box");
  page = await browser.newPage();
  page.setDefaultTimeout(5000);
  page.on("console", (message) => message.type() === "error" && problems.push(message.text()));
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("request", (request) => request.url().startsWith(served.url) || problems.push(request.url()));
  await page.addInitScript(() => {
    const sent: unknown[] = [];
    Object.assign(window, { sent });
    for (const name of ["gebiet-waehlen", "vergleich"]) document.addEventListener(name, (event) => sent.push([name, (event as CustomEvent).detail]));
    let shown = { level: "country", id: null as string | number | null, dayType: "weekday", compared: null as unknown };
    document.addEventListener("gebiet", (event) => void (shown = (event as CustomEvent).detail));
    document.addEventListener("vergleich", (event) => {
      const { regions } = (event as CustomEvent<{ regions: (typeof shown)[] }>).detail;
      const ends = regions.length === 1 && Array.isArray(shown.compared) && shown.compared.length > 1;
      document.dispatchEvent(new CustomEvent("gebiet", { detail: { ...shown, ...(ends ? regions[0] : {}), compared: ends ? null : regions } }));
    });
  });
});

after(async () => {
  await browser?.close();
  await served?.close();
  rmSync(root, { recursive: true, force: true });
});

beforeEach(async () => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  problems = [];
});

async function open(width = 1100, height = 900): Promise<void> {
  await page.setViewportSize({ width, height });
  await page.goto(served.url);
  await page.locator(".region-box:not([hidden])").waitFor();
  await page.locator(".region-tab-name", { hasText: "Schweiz" }).waitFor({ state: "attached" });
}

const emit = (name: string, detail: unknown) => page.evaluate(([type, value]) => void document.dispatchEvent(new CustomEvent(type as string, { detail: value })), [name, detail]);
const show = (level: string, id: string | number | null, dayType = "weekday") => emit("gebiet", { level, id, dayType, compared: null, focus: false });
const sent = () => page.evaluate(() => (window as unknown as { sent: [string, unknown][] }).sent.splice(0));
const text = async (selector: string) => (await page.locator(selector).allInnerTexts()).map((one) => one.replace(/\s+/g, " ").trim());
const title = (name: string) => page.locator(".region-name", { hasText: name }).waitFor();
const columns = () => text(".region-table thead th");
const shownRows = (heading: string) => page.locator(".region-block", { has: page.getByRole("heading", { name: heading }) }).getByRole("button");
const place = (id: number): Region => ({ level: "municipality", id });

async function accessible(): Promise<void> {
  await page.evaluate(axe);
  const found = await page.evaluate(async () => {
    const { violations } = await (window as unknown as { axe: { run: (root: string) => Promise<{ violations: { id: string; nodes: { html: string }[] }[] }> } }).axe.run(".region-box");
    return violations.map(({ id, nodes }) => `${id}: ${nodes[0]!.html}`);
  });
  assert.deepEqual(found, []);
}

test("the box starts with the country: change, both years, bar, averages and the largest changes", async () => {
  await open();
  await title("Schweiz");
  assert.deepEqual(await text(".region-change"), ["schwankt übers Jahr"]);
  assert.deepEqual(await text(".region-pair > div"), ["2026 390.1", "2027 395.6"]);
  assert.deepEqual(await text(".region-legend li"), ["weniger 2", "gleich 12", "mehr 2", "nicht eingestuft 2"]);
  assert.deepEqual(await text(".region-averages tbody tr"), ["Schweiz Mittel des Jahres 22.9 23.3"]);
  await shownRows("Grösste Rückgänge").first().waitFor();
  assert.deepEqual(await text(".region-stop"), ["Testwil, Post , 2026: 40 , 2027: 20", "Gleichwil, Ende , 2026: 12 , 2027: 0", "Testwil, Kirche , 2026: 10 , 2027: 30", "Weitwil, Dorf , 2026: 0 , 2027: 18"]);
  assert.ok((await text(".region-note")).includes("Lücke in der Datei 2026: 1 Haltestelle nicht gezählt"));
  assert.deepEqual(await text(".region-columns"), ["Grösste Rückgänge 2026 2027", "Grösste Zunahmen 2026 2027"]);
  assert.ok((await text("h3")).includes("Abfahrten an allen gezählten Haltestellen pro Tag, Mittel des Jahres"));
  await show("country", null, "saturday");
  await page.locator(".region-day", { hasText: "Samstag" }).waitFor();
  assert.deepEqual(await text(".region-change"), ["+25.8 % mehr"]);
  assert.deepEqual(await text(".region-pair > div"), ["2026 194", "2027 244"]);
  assert.ok((await text("h3")).includes("Abfahrten an allen gezählten Haltestellen pro Tag"));
  assert.deepEqual(problems, []);
});

test("the bar is drawn in the colours of the map, and its parts are as long as their numbers", async () => {
  await open();
  const parts = await page.locator(".region-bar span").evaluateAll((all) => all.map((one) => ({ kind: one.className, width: one.getBoundingClientRect().width, color: getComputedStyle(one).backgroundColor })));
  assert.deepEqual(parts.map(({ kind }) => kind), ["fewer", "same", "more", "open"]);
  assert.deepEqual(parts.slice(0, 3).map(({ color }) => color), ["rgb(227, 82, 5)", "rgb(255, 255, 255)", "rgb(23, 78, 166)"]);
  assert.ok(Math.abs(parts[1]!.width / parts[0]!.width - 6) < 0.1);
});

test("a place with a cable car only never reads as 0 stops without departures", async () => {
  for (const [name, content] of packed(withLeftOut())) await page.route(`${served.url}/karte/${name}`, (route) => route.fulfill({ contentType: "application/json", body: JSON.stringify(content) }));
  await open();
  assert.ok((await text(".region-note")).includes("1 Haltestelle nicht verglichen"));
  assert.ok((await text(".region-note")).includes("1 Haltestelle nur auf Bestellung, nicht mitgezählt"));
  await show("municipality", 9051);
  await title("Ohnehalt");
  assert.deepEqual(await text(".region-change"), ["nicht verglichen"]);
  assert.deepEqual(await text(".region-note"), ["1 Haltestelle nicht verglichen", "1 Haltestelle nur auf Bestellung, nicht mitgezählt"]);
  assert.equal((await text(".region-tab-change"))[0] ?? (await page.locator(".region-tab-change").textContent()), "nicht verglichen");
  const body = (await text(".region-body")).join(" ");
  assert.doesNotMatch(body, /keine|0 Haltestellen|2027 0/);
  assert.deepEqual(await text(".region-averages tbody tr"), ["Ohnehalt – –", "Schweiz Mittel des Jahres 22.8 23.1"]);
  await accessible();
  const { cable, onDemand, mixed } = LEFT_OUT_STOPS;
  for (const [stop, name, day, row] of [
    [cable, "Talstation", "weekday", "Seilbahn, nicht verglichen. In einer der beiden Dateien fehlt sie 13 Wochen oder länger."],
    [onDemand, "Weiler", "weekday", "Rufbus 700, auf Bestellung, nicht mitgezählt"],
    [mixed, "Dorf", "sunday", "Seilbahn, nicht verglichen. Sie steht nur in der Datei für 2027."],
    [mixed, "Dorf", "weekday", "Seilbahn, nicht verglichen. Sie steht nur in der Datei für 2027."],
  ] as const) {
    await show("stop", stop, day);
    await title(name);
    await page.locator(".left-out").waitFor();
    assert.deepEqual(await text(".left-out"), [row]);
    assert.equal((await page.locator(".region-body").innerText()).includes("An diesem Tag keine Abfahrt"), false);
    assert.equal(await page.locator(".stop-total").count(), stop === mixed && day === "weekday" ? 1 : 0);
  }
  await accessible();
  await emit("gebiet", { level: "municipality", id: 9051, dayType: "weekday", compared: [place(9051), place(9001)], focus: false });
  await title("Vergleich");
  const rows = await text(".region-table tbody tr");
  assert.equal(rows[rows.indexOf("Haltestellen nicht verglichen") + 1], "1 0 1");
  assert.equal(rows[rows.indexOf("Haltestellen") + 1], "– 4 18");
  assert.deepEqual((await text(".region-table .region-change"))[0], "nicht verglichen");
  assert.deepEqual(problems, []);
});

test("the box follows the region and the day type of the map", async () => {
  await open();
  await show("municipality", 9050);
  await title("Weitwil");
  assert.deepEqual(await text(".region-change"), ["+4 mehr"]);
  assert.equal((await text(".region-averages tbody tr")).length, 2);
  assert.ok((await text("h3")).includes("Abfahrten an allen Haltestellen pro Tag"));
  await show("municipality", 9050, "saturday");
  await page.locator(".region-day", { hasText: "Samstag" }).waitFor();
  assert.deepEqual(await text(".region-pair > div"), ["2026 14", "2027 64"]);
  await show("canton", "GR");
  await title("Kanton Graubünden");
  assert.deepEqual(problems, []);
});

test("a single stop: own numbers, moved departures, the mean of an uneven stop, no percentage with a gap", async () => {
  await open();
  await show("stop", index("Testwil, Alte Halde"));
  await title("Alte Halde");
  assert.deepEqual([...(await text(".stop-total")), ...(await text(".region-note"))], ["121 Abfahrten an eine Haltestelle daneben verlegt, nicht gezählt"]);
  await show("stop", index("Testwil, Neue Halde"));
  await title("Neue Halde");
  assert.deepEqual([...(await text(".stop-total")), ...(await text(".region-note"))], ["Gleich viele Abfahrten am Tag 121 → 121", "121 der Abfahrten 2026 hielten an der Haltestelle daneben"]);
  await show("stop", index("Weitwil, Badi"));
  await title("Badi");
  assert.deepEqual([...(await text(".region-change")), ...(await text(".region-pair > div"))], ["schwankt übers Jahr", "2026 7.1", "2027 6.6"]);
  assert.ok((await text("h3")).includes("Abfahrten pro Tag, Mittel des Jahres"));
  assert.equal(await page.locator(".region-tab-change").textContent(), "schwankt übers Jahr");
  await show("stop", index(GAP));
  await title("Dorf");
  assert.deepEqual(await text(".region-change"), ["nicht vergleichbar"]);
});

test("a total that a season moves has no percentage and no colour, and every number of it is named as the mean of the year", async () => {
  const files = inventedMap();
  const stops = files.get("stops.json") as StopColumns;
  const dorf = index("Weitwil, Badi");
  const old = stops.old.weekday.map((value, at) => (at === dorf ? 400 : value));
  const cantons = [...files].map(([name, content]): [string, unknown] => (name.startsWith("stops/") ? [name, { stops: (content as CantonFile).stops.map((stop) => (stop.i === dorf ? { ...stop, year: { weekday: [200.4, 190.6] } } : stop)) }] : [name, content]));
  const season = packed(new Map([...cantons, ["stops.json", { ...stops, old: { ...stops.old, weekday: old } }]]));
  await page.route(`${served.url}/karte/stops.json`, (route) => route.fulfill({ contentType: "application/json", body: JSON.stringify(season.get("stops.json")) }));
  await open();
  await show("municipality", 9050);
  await title("Weitwil");
  const grey = await page.evaluate(() => getComputedStyle(document.querySelector(".region-pair .old")!).color);
  assert.deepEqual(await text(".region-change"), ["schwankt übers Jahr"]);
  assert.equal(await page.locator(".region-change").evaluate((one) => getComputedStyle(one).color), grey);
  assert.equal(await page.locator(".region-tab-change").textContent(), "schwankt übers Jahr");
  assert.deepEqual(await text(".region-pair > div"), ["2026 200.4", "2027 208.6"]);
  assert.ok((await text("h3")).includes("Abfahrten an allen Haltestellen pro Tag, Mittel des Jahres"));
  assert.equal((await text(".region-averages tbody tr"))[0], "Weitwil Mittel des Jahres 100.2 104.3");
  assert.ok((await text(".region-note")).includes("Nicht eingestuft: schwankt übers Jahr"));
  await accessible();
  await emit("gebiet", { level: "municipality", id: 9050, dayType: "weekday", compared: [place(9050), place(9002)], focus: false });
  await title("Vergleich");
  assert.deepEqual(await text(".region-table .region-change"), ["schwankt übers Jahr", "−12 weniger", "schwankt übers Jahr"]);
  assert.equal((await text(".region-table tbody:nth-of-type(2) td"))[0], "2026: 100.2 2027: 104.3 Mittel des Jahres");
  assert.deepEqual((await text(".region-table tbody:nth-of-type(4) td")).slice(0, 2), ["2026: 200.4 2027: 208.6 Mittel des Jahres", "2026: 52 2027: 40"]);
  await accessible();
  assert.deepEqual(problems, []);
});

test("a click on a row asks the map to go there", async () => {
  await open();
  await shownRows("Grösste Rückgänge").first().click();
  assert.deepEqual(await sent(), [["gebiet-waehlen", { level: "stop", id: index("Testwil, Post") }]]);
});

test("the comparison takes regions from the search and from the map, three at most, and the country is last", async () => {
  await open();
  await show("municipality", 9001);
  await title("Testwil");
  await page.getByRole("button", { name: "Vergleichen" }).click();
  await page.locator(".region-table").waitFor();
  assert.deepEqual(await columns(), ["Testwil", "Schweiz"]);
  await page.keyboard.type("weitw");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.locator(".region-table thead th", { hasText: "Weitwil" }).waitFor();
  await emit("gebiet-dazu", { level: "stop", id: index("Gleichwil, Ende") });
  await page.locator(".region-table thead th", { hasText: "Gleichwil" }).waitFor();
  await emit("gebiet-dazu", { level: "canton", id: "GR" });
  await emit("gebiet-dazu", place(9001));
  assert.deepEqual(await columns(), ["Testwil", "Weitwil", "Gleichwil", "Schweiz"]);
  assert.deepEqual(await text(".region-status"), ["Höchstens 3 Gebiete"]);
  assert.ok(!(await page.locator("#gebiet-suche").isVisible()));
  assert.deepEqual(await sent(), [
    ["vergleich", { regions: [place(9001)] }],
    ["vergleich", { regions: [place(9001), place(9050)] }],
    ["vergleich", { regions: [place(9001), place(9050), place(9002)] }],
  ]);
  const first = await page.locator(".region-table tbody").first().innerText();
  assert.match(first, /Veränderung/);
  assert.deepEqual(await text(".region-table tbody:nth-of-type(6)"), ["Haltestellen nicht gezählt, Lücke in der Datei 2026 0 0 0 1"]);
  assert.deepEqual(await text(".region-table tbody:nth-of-type(2) td"), ["2026: 42.8 2027: 42.8", "2026: 7.0 2027: 9.0", "2026: 17.3 2027: 13.3", "2026: 22.9 2027: 23.3 Mittel des Jahres"]);
  const widths = await page.locator(".region-table .region-bar").evaluateAll((all) => all.map((one) => Math.round(one.getBoundingClientRect().width)));
  assert.equal(new Set(widths).size, 1);
  assert.deepEqual(problems, []);
});

test("taking out the last but one place ends the comparison and shows the other, and one place alone has no cross", async () => {
  await open();
  await show("municipality", 9001);
  await title("Testwil");
  await page.getByRole("button", { name: "Vergleichen" }).click();
  await page.locator(".region-table").waitFor();
  assert.equal(await page.locator(".region-remove").count(), 0);
  assert.ok(!(await page.locator(".region-compare").isVisible()));
  await emit("gebiet-dazu", { level: "canton", id: "GR" });
  await page.getByRole("button", { name: "Testwil entfernen" }).click();
  await title("Kanton Graubünden");
  assert.equal(await page.locator(".region-table").count(), 0);
  assert.deepEqual((await sent()).at(-1), ["vergleich", { regions: [{ level: "canton", id: "GR" }] }]);
  await emit("gebiet-dazu", place(9050));
  assert.equal(await page.locator(".region-table").count(), 0);
});

test("a click on a row in the comparison asks the map to go there", async () => {
  await open();
  await page.getByRole("button", { name: "Vergleichen" }).click();
  await page.locator(".region-table .region-stop").first().click();
  assert.deepEqual((await sent()).slice(-2), [["vergleich", { regions: [{ level: "country", id: null }] }], ["gebiet-waehlen", { level: "stop", id: index("Testwil, Post") }]]);
});

test("a name that is not in the list is said aloud", async () => {
  await open();
  await page.getByRole("button", { name: "Vergleichen" }).click();
  await page.locator("#gebiet-suche").fill("xyz");
  assert.deepEqual(await text(".region-status"), ["«xyz» ist nicht in der Liste"]);
});

test("one visible button folds the numbers away and one brings them back", async () => {
  await open();
  await show("country", null, "saturday");
  await page.locator(".region-day", { hasText: "Samstag" }).waitFor();
  await page.getByRole("button", { name: "Zahlen ausblenden" }).click();
  const tab = page.locator(".region-tab");
  assert.ok(await tab.evaluate((one) => one === document.activeElement));
  assert.deepEqual(await text(".region-tab"), ["Schweiz +25.8 %"]);
  assert.ok(!(await page.locator(".region-panel").isVisible()));
  await page.keyboard.press("Enter");
  assert.ok(await page.locator(".region-close").evaluate((one) => one === document.activeElement));
  await show("stop", index("Testwil, Post"));
  await title("Post");
  assert.ok(!(await page.locator(".region-close").isVisible()));
});

test("on a phone the box is one line at the bottom that opens on a tap", async () => {
  await open(360, 740);
  await show("municipality", 9050);
  await page.locator(".region-tab", { hasText: "Weitwil" }).waitFor();
  assert.deepEqual(await text(".region-tab"), ["Weitwil +4"]);
  const closed = (await page.locator(".region-box").boundingBox())!;
  assert.deepEqual([closed.x, closed.width, Math.round(closed.y + closed.height)], [0, 360, 740]);
  assert.ok(closed.height >= 44 && closed.height <= 56, String(closed.height));
  await page.locator(".region-tab").click();
  await page.locator(".region-stop").first().waitFor();
  const opened = (await page.locator(".region-box").boundingBox())!;
  assert.ok(opened.y > 740 * 0.2);
  assert.ok(await page.locator(".region-compare").isVisible());
});

test("nothing is cut off at the side, and the box is as wide as agreed", async () => {
  for (const [width, single, comparing] of [[320, 320, 320], [360, 360, 360], [768, 300, 600], [1280, 300, 600]] as const) {
    await open(width, 900);
    if (width < 768) await page.locator(".region-tab").click();
    await page.locator(".region-stop").first().waitFor();
    const size = () => page.locator(".region-box").evaluate((box) => ({ width: Math.round(box.getBoundingClientRect().width), body: box.querySelector(".region-body")!.scrollWidth - box.querySelector(".region-body")!.clientWidth, page: document.documentElement.scrollWidth - innerWidth }));
    assert.deepEqual(await size(), { width: single, body: 0, page: 0 });
    await page.getByRole("button", { name: "Vergleichen" }).click();
    for (const bfs of [9001, 9050, 9005]) await emit("gebiet-dazu", place(bfs));
    await page.locator(".region-table thead th", { hasText: "Flächenau" }).waitFor();
    assert.deepEqual(await size(), { width: comparing, body: 0, page: 0 });
  }
});

test("a screen reader gets headers and names, and every text has enough contrast", async () => {
  await open();
  await page.locator(".region-stop").first().waitFor();
  await accessible();
  await show("municipality", 9002);
  await page.locator(".region-change.fewer", { hasText: "−12 weniger" }).waitFor();
  await accessible();
  await page.getByRole("button", { name: "Vergleichen" }).click();
  await page.locator("#gebiet-suche").fill("wil");
  await page.locator("#gebiet-vorschlaege li").first().waitFor();
  await page.keyboard.press("ArrowDown");
  await accessible();
  assert.equal(await page.locator(".region-table thead th:not([scope=col]), .region-table tbody th:not([scope=rowgroup])").count(), 0);
});

test("a file that does not load is named, and nothing is stored in the browser", async () => {
  await open();
  assert.deepEqual(await page.evaluate(async () => [localStorage.length, sessionStorage.length, document.cookie, (await indexedDB.databases()).length]), [0, 0, "", 0]);
  await page.route("**/karte/stops.json", (route) => route.abort());
  await page.goto(served.url);
  await page.getByText("Die Zahlen sind nicht geladen.").waitFor({ state: "attached" });
  assert.deepEqual(await text(".region-tab-name"), ["Zahlen nicht geladen"]);
});
