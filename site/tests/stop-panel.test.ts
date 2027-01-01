import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, test } from "node:test";
import type { BrowserContext, Page } from "playwright-core";
import { write } from "./invented.ts";
import type { CantonFile, MapFile, PlaceFile, StopColumns } from "../src/lib/map-types.ts";
import { HALTS, withLeftOut } from "./invented-map.ts";
import { BUILDS, build, openBrowser, serve, type Served } from "./support.ts";

const root = join(BUILDS, "stop-panel");
const out = join(root, "out");
const axe = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const indexOf = (name: string) => HALTS.findIndex((one) => one.name === name);
const addressOf = (name: string) => `#${HALTS[indexOf(name)]!.bfs}&halt=${9900000 + indexOf(name)}`;
const WINDOWS = [".region-panel", ".list-panel", ".more-filters"];

function files(): Map<string, unknown> {
  const all = withLeftOut();
  const place = all.get("places/9001.json") as PlaceFile;
  all.set("places/9001.json", { ...place, unusual: { weekday: true } } satisfies PlaceFile);
  const canton = all.get("stops/ZH.json") as CantonFile;
  const day = (weekday: number) => ({ weekday, saturday: 0, sunday: 0 });
  const nine = { name: "9", operator: "Erfunden AG", old: day(1), new: day(0), nearby: [[indexOf("Weitwil, Badi"), 305, 4, 0, 0]] satisfies [number, number, number, number, number][] };
  all.set("stops/ZH.json", { stops: canton.stops.map((stop) => (stop.name === "Weitwil, Dorf" ? { ...stop, lines: [...stop.lines, nine], on_demand: [{ name: "9", operator: "Erfunden AG", old: null, new: day(5) }] } : stop)) } satisfies CantonFile);
  const dorf = indexOf("Weitwil, Dorf");
  const stops = all.get("stops.json") as StopColumns;
  all.set("stops.json", { ...stops, on_demand: stops.on_demand.map((value, index) => (index === dorf ? 1 : value)) } satisfies StopColumns);
  const map = all.get("map.json") as MapFile;
  all.set("map.json", { ...map, on_demand: map.on_demand + 1, municipalities: map.municipalities.map((one) => (one.bfs_nr === HALTS[dorf]!.bfs ? { ...one, on_demand: 1 } : one)) } satisfies MapFile);
  return all;
}

let served: Served;
let browser: BrowserContext;
let page: Page;
let problems: string[] = [];

before(async () => {
  const result = await build(write(join(root, "map"), files()), out);
  assert.equal(result.code, 0, result.output);
  served = await serve(out);
  browser = await openBrowser(true, "stop-panel", 1, true);
});

after(async () => {
  await browser?.close();
  await served?.close();
  rmSync(root, { recursive: true, force: true });
});

beforeEach(async () => {
  problems = [];
  page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.setViewportSize({ width: 1280, height: 800 });
  page.on("console", (message) => message.type() === "error" && problems.push(message.text()));
  page.on("pageerror", (error) => problems.push(error.message));
});

afterEach(async () => {
  await page.close();
  assert.deepEqual(problems, []);
});

const windows = () => page.evaluate((all) => all.filter((one) => document.querySelector(one)!.checkVisibility()), WINDOWS);
const press = (name: string) => page.getByRole("button", { name, exact: true }).click();
const settled = () => page.evaluate(async () => {
  for (let count = 0; count < 4; count++) await new Promise((done) => requestAnimationFrame(done));
});
const lines = () => page.locator(".stop-line").evaluateAll((all) => all.map((one) => (one.textContent ?? "").replace(/\s+/g, " ").trim()));

async function open(address: string): Promise<void> {
  await page.goto("about:blank");
  await page.goto(`${served.url}/${address}`);
  await page.locator(".drawn").waitFor();
  if (address.includes("halt=") && !address.includes("mit=")) await page.locator(".stop-line").first().waitFor();
  await settled();
}

test("after any click at most one window is open", async () => {
  for (const [width, height] of [[1280, 800], [390, 844]] as const) {
    await page.setViewportSize({ width, height });
    const used = new Map<string, number>();
    const seen = new Set<string>();
    for (const address of ["", "#TG", "#9001", "#9001&direkt=ja", addressOf("Testwil, Post")]) {
      await open(address);
      for (let click = 0; click < 30; click++) {
        const clicked = await page.evaluate((known) => {
          const count = (name: string) => known.find(([one]) => one === name)?.[1] ?? 0;
          const named = [...document.querySelectorAll<HTMLButtonElement>(".map button")]
            .filter((one) => one.checkVisibility() && !one.disabled)
            .map((one) => ({ one, name: one.getAttribute("aria-label") ?? one.textContent.trim() }))
            .sort((a, b) => count(a.name) - count(b.name));
          named[0]!.one.click();
          return named[0]!.name;
        }, [...used]);
        used.set(clicked, (used.get(clicked) ?? 0) + 1);
        await settled();
        const shown = await windows();
        assert.ok(shown.length <= 1, `${width} ${address} ${clicked}: ${shown}`);
        for (const one of shown) seen.add(one);
      }
    }
    assert.deepEqual([...seen].sort(), [...WINDOWS].sort());
    for (const name of ["Liste", "Filter", "Vergleichen", "Testwil, Post"]) assert.ok([...used.keys()].some((one) => one.startsWith(name)), `${width} ${name}`);
  }
});

test("a stop with a cable car only is a grey dot, and the line at the pointer, the list and the panel say why", async () => {
  await open("#9051");
  await page.locator(".region-name", { hasText: "Ohnehalt" }).waitFor();
  const dots = await page.locator(".map-canvas").evaluate((canvas: HTMLCanvasElement) => {
    const { left, top, width } = canvas.getBoundingClientRect();
    const copy = new OffscreenCanvas(canvas.width, canvas.height).getContext("2d", { willReadFrequently: true })!;
    copy.drawImage(canvas, 0, 0);
    const { data } = copy.getImageData(0, 0, canvas.width, canvas.height);
    const grey = [134, 140, 150];
    const isGrey = (x: number, y: number) => grey.every((value, part) => Math.abs(data[4 * (y * canvas.width + x) + part]! - value) < 6);
    const found: { x: number; y: number }[] = [];
    for (let y = 1; y < canvas.height - 1; y++) {
      for (let x = 1; x < canvas.width - 1; x++) {
        const isSolid = [-1, 0, 1].every((down) => [-1, 0, 1].every((right) => isGrey(x + right, y + down)));
        if (isSolid && found.every((one) => Math.hypot(one.x - x, one.y - y) > 12)) found.push({ x, y });
      }
    }
    const density = canvas.width / width;
    return found.map(({ x, y }) => ({ x: left + x / density, y: top + y / density }));
  });
  assert.equal(dots.length, 2);
  const said: string[] = [];
  for (const { x, y } of dots) {
    await page.mouse.move(x, y);
    await page.locator(".stop-label:not([hidden])").waitFor();
    said.push(await page.locator(".stop-label").innerText());
    await page.mouse.move(5, 400);
    await page.locator(".stop-label").waitFor({ state: "hidden" });
  }
  assert.deepEqual(said.sort(), ["Ohnehalt, Talstation Seilbahn, nicht verglichen. In einer der beiden Dateien fehlt sie 13 Wochen oder länger.", "Ohnehalt, Weiler Rufbus 700, auf Bestellung, nicht mitgezählt"]);
  await press("Liste");
  const groups = page.locator(".own-stops .kind");
  assert.deepEqual(await groups.locator("summary").allInnerTexts(), ["Nicht verglichen: 1 Haltestelle", "Nur auf Bestellung, nicht mitgezählt: 1 Haltestelle"]);
  await groups.locator("summary").first().click();
  assert.equal((await groups.first().locator("li").innerText()).replace(/\s+/g, " "), "Ohnehalt, Talstation Seilbahn, nicht verglichen. In einer der beiden Dateien fehlt sie 13 Wochen oder länger.");
  await page.locator(".own-stops .station-link", { hasText: "Talstation" }).click();
  await page.locator(".region-name", { hasText: /^Talstation$/ }).waitFor();
  assert.deepEqual(await page.locator(".left-out").allInnerTexts(), ["Seilbahn, nicht verglichen. In einer der beiden Dateien fehlt sie 13 Wochen oder länger."]);
  await open(addressOf("Weitwil, Dorf"));
  assert.deepEqual(await page.locator(".left-out").allInnerTexts(), ["Seilbahn, nicht verglichen. Sie steht nur in der Datei für 2027.", "Rufbus 9, auf Bestellung, nicht mitgezählt, nur 2027"]);
});

test("a stop takes the place of the list, and the arrow brings the list back", async () => {
  await open("#9001");
  await press("Liste");
  assert.deepEqual(await windows(), [".list-panel"]);
  await page.locator(".own-stops .station-link", { hasText: "Testwil, Post" }).first().click();
  await page.locator(".stop-line").first().waitFor();
  assert.deepEqual(await windows(), [".region-panel"]);
  await page.locator(".region-box [data-back]").click();
  await settled();
  assert.deepEqual(await windows(), [".list-panel"]);
  assert.equal(hash(), "#9001&offen=liste");
});

const hash = () => new URL(page.url()).hash;
const ways = () => page.locator("[data-back]:visible").evaluateAll((all) => all.map((one) => one.getAttribute("aria-label")));
const waysAre = async (wanted: string[], where: string) => {
  await settled();
  assert.deepEqual(await ways(), wanted, where);
};
const goBack = () => page.locator("[data-back]:visible").click();

test("every state has one visible way back that names its goal, only the country has none", async () => {
  for (const [width, height] of [[1280, 800], [390, 844]] as const) {
    await page.setViewportSize({ width, height });
    for (const [address, goal] of [
      ["", []],
      ["#TG", ["Zurück: Schweiz"]],
      ["#9001", ["Zurück: Kanton Thurgau"]],
      ["#9001&offen=liste", ["Zurück: Testwil"]],
      [addressOf("Testwil, Post"), ["Zurück: Testwil"]],
      ["#9001&direkt=ja", ["Zurück: Testwil"]],
      ["#9001&direkt=ja&offen=filter", ["Zurück: Verbindungen"]],
      ["#9001&mit=", ["Zurück: Testwil"]],
      ["#9001&mit=9050,TG", ["Zurück: Testwil"]],
      [`${addressOf("Testwil, Post")}&mit=9050`, ["Zurück: Post"]],
      ["#TG&mit=ZH", ["Zurück: Kanton Thurgau"]],
      ["#mit=9001", ["Zurück: Schweiz"]],
    ] as [string, string[]][]) {
      await open(address);
      await waysAre(goal, `${width} ${address}`);
      const tab = page.locator(".region-tab");
      if (width > 500 && (await page.locator(".region-close").isVisible())) await page.locator(".region-close").click();
      else if (await tab.isVisible()) await tab.click();
      else continue;
      await waysAre(goal, `${width} ${address}, the other way round`);
    }
  }
});

test("the comparison leads back to the region it was started from: with the arrow, with Escape and with the back button of the browser", async () => {
  for (const leave of [goBack, () => page.keyboard.press("Escape"), () => page.goBack()]) {
    await open("#9001");
    await press("Vergleichen");
    await page.locator(".region-table").waitFor();
    await page.locator("#gebiet-suche").fill("Weitwil");
    await page.keyboard.press("Enter");
    await page.locator(".region-table thead th", { hasText: "Weitwil" }).waitFor();
    assert.equal(hash(), "#9001&mit=9050");
    assert.deepEqual(await page.locator(".path li").allTextContents(), ["Schweiz", "Kanton Thurgau", "Testwil", "Vergleich"]);
    await page.reload();
    await page.locator(".region-table thead th", { hasText: "Weitwil" }).waitFor();
    await leave();
    await page.locator(".region-name", { hasText: "Testwil" }).waitFor();
    await settled();
    assert.equal(hash(), "#9001");
  }
});

test("a comparison started at a stop leads back to the stop, and the stop to its municipality", async () => {
  await open(addressOf("Testwil, Post"));
  await press("Vergleichen");
  await page.locator(".region-table").waitFor();
  await goBack();
  await page.locator(".stop-line").first().waitFor();
  assert.equal(hash(), addressOf("Testwil, Post"));
  await goBack();
  await settled();
  assert.equal(hash(), "#9001");
});

test("taking out the last but one place shows the remaining one", async () => {
  await open("#9001&mit=9050");
  await press("Testwil entfernen");
  await page.locator(".region-name", { hasText: "Weitwil" }).waitFor();
  assert.equal(hash(), "#9050");
  await waysAre(["Zurück: Kanton Zürich"], "after the last but one");
});

test("a stop shows its lines at once, one row per direction with the trips of both years", async () => {
  await open(addressOf("Testwil, Post"));
  assert.deepEqual(await lines(), ["S2 Fernstadt alle 60 Min.", "1 Gleichwil, Mitte bisher Gleichwil, Ende 12 Fahrten"]);
  assert.match((await page.locator(".stop-foot").textContent())!, /10\.3\.2026 und 9\.3\.2027\. An diesen Tagen 30 und 30 Abfahrten\. Der Vergleichstag ist hier kein gewöhnlicher Tag\./);
  assert.match((await page.locator(".stop-total").textContent())!, /−20 Abfahrten am Tag 40 → 20/);
});

test("a long terminus wraps only between words, and the frequency goes under it where both do not fit", async () => {
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await open(addressOf("Testwil, Post"));
    const broken = await page.locator(".stop-line").evaluateAll((rows, names) => {
      return rows.flatMap((row, at) => {
        const text = row.querySelector(".stop-to")!.firstChild as Text;
        text.data = names[at % names.length]!;
        const words = [...text.data.matchAll(/\S+/g)].filter((word) => {
          const range = document.createRange();
          range.setStart(text, word.index);
          range.setEnd(text, word.index + word[0].length);
          return new Set([...range.getClientRects()].map(({ top }) => Math.round(top))).size > 1;
        });
        const sides = [...row.querySelectorAll(".stop-to, .stop-every")].filter((one) => one.getBoundingClientRect().right > row.getBoundingClientRect().right + 0.5);
        return [...words.map(([word]) => word), ...sides.map(({ className }) => className)];
      });
    }, ["Schwamendingerplatz", "Oberschwamendingerplatz, Bahnhof Nord"]);
    assert.deepEqual(broken, [], String(width));
  }
});

test("a moved line says how far its stop is now and leads there", async () => {
  await open(addressOf("Testwil, Alte Halde"));
  await page.locator(".stop-group", { hasText: "Verlegt" }).waitFor();
  assert.deepEqual(await lines(), ["781 hält jetzt 80 m weiter Neue Halde"]);
  assert.equal(await page.locator(".stop-total").count(), 0);
  await page.locator(".moved .station-link").click();
  await page.locator(".region-name", { hasText: "Neue Halde" }).waitFor();
  await page.locator(".stop-line").first().waitFor();
  assert.deepEqual(await lines(), ["781 Bahnhof alle 30 Min."].map((one) => one.replace("Bahnhof", "Übungen, Bahnhof")));
});

test("a line that is gone names the nearest stop where it still runs and its trips on demand", async () => {
  await open(addressOf("Weitwil, Dorf"));
  await page.locator("li.gone").waitFor();
  const near = page.locator("li.gone .stop-together");
  assert.deepEqual(await near.allTextContents(), ["hält 2027 noch: Badi, 305 m entfernt", "fährt neu auf Bestellung, 5 Fahrten möglich"]);
  await near.getByRole("button").click();
  await page.locator(".region-name", { hasText: "Badi" }).waitFor();
});

test("the chosen stop keeps its own mark inside the ring and its change beside it", async () => {
  const colours = () => page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>(".map-canvas")!;
    const copy = new OffscreenCanvas(canvas.width, canvas.height).getContext("2d")!;
    copy.drawImage(canvas, 0, 0);
    const { data } = copy.getImageData(0, 0, canvas.width, canvas.height);
    const found = new Map<string, [number, number][]>();
    for (let at = 0; at < data.length; at += 4) {
      const key = `${data[at]},${data[at + 1]},${data[at + 2]}`;
      if (key === "227,82,5" || key === "194,65,12" || key === "23,78,166") found.set(key, [...(found.get(key) ?? []), [(at / 4) % canvas.width, Math.floor(at / 4 / canvas.width)]]);
    }
    return Object.fromEntries([...found].map(([key, all]) => [key, all.length]));
  });
  await open(addressOf("Testwil, Post"));
  await page.waitForTimeout(300);
  const fewer = await colours();
  assert.ok((fewer["227,82,5"] ?? 0) > 100, JSON.stringify(fewer));
  assert.ok((fewer["194,65,12"] ?? 0) > 10, JSON.stringify(fewer));
  await open(addressOf("Testwil, Kirche"));
  await page.waitForTimeout(300);
  const more = await colours();
  assert.ok((more["23,78,166"] ?? 0) > 110 && !more["194,65,12"], JSON.stringify(more));
});

test("one row is open at a time, and the map shows only its line until the row closes", async () => {
  await open(addressOf("Testwil, Post"));
  const picture = () => page.screenshot({ clip: { x: 0, y: 150, width: 800, height: 550 } });
  const all = await picture();
  const rows = page.locator(".stop-line");
  await rows.nth(0).click();
  await settled();
  assert.equal(await page.locator(".stop-times").count(), 1);
  const one = await picture();
  await rows.nth(1).click();
  await settled();
  assert.deepEqual(await rows.evaluateAll((every) => every.map((row) => row.getAttribute("aria-expanded"))), ["false", "true"]);
  assert.equal(await page.locator(".stop-times").count(), 1);
  const other = await picture();
  await rows.nth(1).click();
  await settled();
  assert.equal(await page.locator(".stop-times").count(), 0);
  assert.ok(!all.equals(one) && !all.equals(other) && !one.equals(other));
  await page.evaluate(axe);
  const faults = await page.evaluate(async () => (await (window as unknown as { axe: { run: (where: string) => Promise<{ violations: { id: string }[] }> } }).axe.run(".region-box")).violations.map(({ id }) => id));
  assert.deepEqual(faults, []);
});

test("on a phone the chosen stop lies between the controls and the sheet", async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  for (const name of ["Testwil, Post", "Testwil, Kirche", "Testwil, Neue Halde"]) {
    await open(addressOf(name));
    await page.waitForTimeout(300);
    const { top, bottom, ring } = await page.evaluate(() => {
      const canvas = document.querySelector<HTMLCanvasElement>(".map-canvas")!;
      const copy = new OffscreenCanvas(canvas.width, canvas.height).getContext("2d")!;
      copy.drawImage(canvas, 0, 0);
      const { data } = copy.getImageData(0, 0, canvas.width, canvas.height);
      const dark = (x: number, y: number) => data[(y * canvas.width + x) * 4 + 3]! > 200 && data[(y * canvas.width + x) * 4]! < 50 && data[(y * canvas.width + x) * 4 + 2]! < 60;
      let best = { y: -1, count: 0 };
      for (let y = 14; y < canvas.height - 14; y++) {
        for (let x = 14; x < canvas.width - 14; x++) {
          const count = Array.from({ length: 24 }, (_, step) => (step * Math.PI) / 12).filter((angle) => dark(Math.round(x + 13 * Math.cos(angle)), Math.round(y + 13 * Math.sin(angle)))).length;
          if (count > best.count) best = { y, count };
        }
      }
      return { top: document.querySelector(".strip")!.getBoundingClientRect().bottom, bottom: document.querySelector(".region-box")!.getBoundingClientRect().top, ring: best };
    });
    assert.ok(ring.count >= 20, JSON.stringify(ring));
    assert.ok(ring.y > top && ring.y < bottom, `${name}: ${top} ${ring.y} ${bottom}`);
  }
});

test("a stop that swings and runs on neither of the two compared dates names the dates beside its mean of the year", async () => {
  await page.goto(`${served.url}/${addressOf("Weitwil, Badi")}`);
  await page.locator(".stop-lines .region-note").waitFor();
  assert.deepEqual(await page.locator(".region-change").allTextContents(), ["schwankt übers Jahr"]);
  assert.deepEqual(await page.locator(".stop-lines .region-note").allTextContents(), ["Am 10.3.2026 und 9.3.2027 keine Abfahrt"]);
});
