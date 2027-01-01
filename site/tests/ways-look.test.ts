import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, test } from "node:test";
import type { BrowserContext, Page } from "playwright-core";
import type { Pattern, PlaceFile } from "../src/lib/map-types.ts";
import { write } from "./invented.ts";
import { HALTS, inventedMap } from "./invented-map.ts";
import { BUILDS, build, openBrowser, serve, type Served } from "./support.ts";

const root = join(BUILDS, "ways-look");
const out = join(root, "out");
const indexOf = (name: string) => HALTS.findIndex((one) => one.name === name);
const addressOf = (name: string) => `#${HALTS[indexOf(name)]!.bfs}&halt=${9900000 + indexOf(name)}`;

const axe = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");

let served: Served;
let browser: BrowserContext;
let page: Page;
let problems: string[] = [];

function withSecondWay(): Map<string, unknown> {
  const files = inventedMap();
  const place = files.get("places/9001.json") as PlaceFile;
  const calls = ["Testwil, Alte Halde", "Testwil, Kirche"].map((name) => place.stops.findIndex(([, one]) => one === name));
  const added = (["old", "new"] as const).map((side): Pattern => ({ side, line: 0, calls, minutes: [0, 9], board: [0], departures: { weekday: [480, 540], saturday: [], sunday: [] } }));
  return files.set("places/9001.json", { ...place, patterns: [...place.patterns, ...added] } satisfies PlaceFile);
}

before(async () => {
  const result = await build(write(join(root, "map"), withSecondWay()), out);
  assert.equal(result.code, 0, result.output);
  served = await serve(out);
  browser = await openBrowser(true, "ways-look");
});

after(async () => {
  await browser?.close();
  await served?.close();
  rmSync(root, { recursive: true, force: true });
});

beforeEach(async () => {
  problems = [];
  page = await browser.newPage();
  page.setDefaultTimeout(10_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  page.on("console", (message) => message.type() === "error" && !message.location().url.endsWith("/favicon.ico") && problems.push(message.text()));
  page.on("pageerror", (error) => problems.push(error.message));
});

afterEach(async () => {
  await page.close();
  assert.deepEqual(problems, []);
});

async function open(address: string): Promise<void> {
  await page.goto("about:blank");
  await page.goto(`${served.url}/${address}`);
  await page.locator(".drawn").waitFor();
  await page.waitForLoadState("networkidle");
}

const plain = async (selector: string) => (await page.locator(selector).allInnerTexts()).map((one) => one.replace(/\s+/g, " ").trim());
const field = () => page.getByRole("combobox", { name: "Von Gemeinde oder Haltestelle" });
const unfold = () => page.locator(".ways-here summary").click();

test("an address without connections leaves no empty filter window open", async () => {
  for (const [address, direct] of [["#999999&direkt=ja&offen=filter", false], ["#9051&direkt=ja&offen=filter", false], ["#9001&direkt=ja&offen=filter", true]] as const) {
    await open(address);
    assert.equal(await page.locator(".more-filters").isVisible(), direct, address);
    assert.equal(await page.locator(".map").getAttribute("data-window"), direct ? "filter" : null, address);
  }
});

test("the picture of the map is drawn under the policy that the host sends with it", async () => {
  const answer = await page.goto(`${served.url}/karte.svg`);
  assert.match(answer!.headers()["content-security-policy"] ?? "", /^default-src 'none'.*frame-ancestors 'none'$/);
  const colours = await page.evaluate(() => [...new Set([...document.querySelectorAll("path")].map((one) => getComputedStyle(one).stroke))].filter((one) => one !== "none"));
  assert.ok(colours.length > 1, String(colours));
});

test("the stops beside a stop stand under its lines and lead to their own panel", async () => {
  await open(addressOf("Testwil, Alte Halde"));
  await page.locator(".beside").waitFor();
  assert.deepEqual(await plain(".beside li"), ["Neue Halde 80 m 781"]);
  assert.equal(await page.locator(".stop-group ~ .beside ~ .ways-here").count(), 1);
  await page.locator(".beside").getByRole("button", { name: "Neue Halde" }).click();
  await page.locator(".region-name", { hasText: /^Neue Halde$/ }).waitFor();
  await page.locator(".beside .stop-sign.ended").waitFor();
  assert.deepEqual(await plain(".beside li"), ["Alte Halde 80 m 781 , keine Abfahrt mehr"]);
  await open(addressOf("Testwil, Post"));
  await page.locator(".ways-here").waitFor();
  assert.equal(await page.locator(".beside").count(), 0);
});

test("the ways here are closed, and a start shows its lines with the time, the trips and on a click the times", async () => {
  await open(addressOf("Testwil, Post"));
  await page.locator(".ways-here").waitFor();
  assert.ok(!(await field().isVisible()));
  await unfold();
  await field().fill("Gleichw");
  await page.locator(".way-search [role=option]").first().waitFor();
  assert.ok((await plain(".way-search [role=option]")).some((one) => one.startsWith("Gleichwil")));
  await field().press("ArrowDown");
  assert.equal(await field().getAttribute("aria-activedescendant"), await page.locator(".way-search [aria-selected=true]").getAttribute("id"));
  await field().press("Enter");
  const row = page.locator(".way-list .stop-line");
  await row.waitFor();
  assert.equal(await field().inputValue(), "Gleichwil");
  assert.deepEqual(await plain(".way-list .stop-line"), ["1 ab Mitte 4 Min. 6 → 6 am Tag"]);
  await row.click();
  assert.equal(await row.getAttribute("aria-expanded"), "true");
  assert.equal(await page.locator(".way-list .stop-times tbody tr").count(), 6);
  await row.click();
  assert.equal(await page.locator(".way-list .stop-times").count(), 0);
});

test("the start stays for the next stop, and without a direct way it says so", async () => {
  await open(addressOf("Testwil, Alte Halde"));
  await page.locator(".ways-here").waitFor();
  await unfold();
  await field().fill("Gleichwil, Mitte");
  await field().press("ArrowDown");
  await page.locator(".way-search [role=option]").first().click();
  await page.locator(".way-list .region-note").waitFor();
  assert.deepEqual(await plain(".way-list .region-note"), ["Nicht direkt"]);
  await page.locator(".beside").getByRole("button", { name: "Neue Halde" }).click();
  await page.locator(".region-name", { hasText: /^Neue Halde$/ }).waitFor();
  await page.locator(".way-list .region-note").waitFor();
  assert.equal(await field().inputValue(), "Gleichwil, Mitte");
});

test("the three fields take the longest name with its municipality, and not a pasted text without end", async () => {
  await open(addressOf("Testwil, Post"));
  await unfold();
  const longest = "Vuisternens-dt-Romont, Lanciau, Vuisternens-devant-Romont";
  for (const id of ["weg-von", "gebiet-suche", "gemeinde"]) {
    const input = page.locator(`#${id}`);
    if (id === "gebiet-suche") await page.getByRole("button", { name: "Vergleichen" }).click();
    for (const [typed, taken] of [[longest, longest], ["wort ".repeat(500), "wort ".repeat(20)]] as const) {
      await input.fill("");
      await page.keyboard.insertText(typed);
      assert.equal(await input.inputValue(), taken, id);
    }
  }
});

test("only the panel scrolls, the map under it stays where it is", async () => {
  for (const [width, height] of [[1280, 440], [390, 600]] as const) {
    await page.setViewportSize({ width, height });
    await open("#9001");
    if (width < 768) await page.locator(".region-tab").click();
    await page.locator(".region-stop").last().waitFor({ state: "attached" });
    assert.equal(await page.locator(".map").evaluate((one) => one.scrollHeight - one.clientHeight), 0, `${width}: the long panel of a municipality does not stretch the map`);
    await open(addressOf("Testwil, Neue Halde"));
    await page.locator(".beside .stop-sign.ended").waitFor();
    await unfold();
    await field().fill("Gleichwil");
    await page.locator(".way-search [role=option]").first().waitFor();
    await field().press("ArrowUp");
    const [body, map, over] = await page.evaluate(() => {
      const map_ = document.querySelector(".map")!;
      return [document.querySelector(".region-body")!.scrollTop, map_.scrollTop, map_.scrollHeight - map_.clientHeight];
    });
    assert.ok(body! > 0, `${width}: the panel is long enough to scroll`);
    assert.deepEqual([map, over], [0, 0], String(width));
  }
});

test("with the field open nothing is cut off at 320 px, and axe finds nothing in the panel", async () => {
  await page.setViewportSize({ width: 320, height: 700 });
  await open(addressOf("Testwil, Alte Halde"));
  await unfold();
  await field().fill("Gleichwil");
  await page.locator(".way-search [role=option]").first().waitFor();
  const shown = await page.locator(".region-body").evaluate((body) => {
    const { top, bottom } = body.getBoundingClientRect();
    return [".way-search input", ".way-search li"].map((one) => body.querySelector(one)!.getBoundingClientRect()).every((box) => box.top >= top && box.bottom <= bottom);
  });
  assert.ok(shown, "the field and its first suggestion are in view");
  const [inner, outer] = await page.locator(".region-body").evaluate((body) => [body.scrollWidth, body.clientWidth]);
  assert.ok(inner! <= outer!, `${inner} ${outer}`);
  await page.evaluate(axe);
  const found = await page.evaluate(async () => {
    const { violations } = await (window as unknown as { axe: { run: (root: string) => Promise<{ violations: { id: string; nodes: { html: string }[] }[] }> } }).axe.run(".region-box");
    return violations.map(({ id, nodes }) => `${id}: ${nodes[0]!.html}`);
  });
  assert.deepEqual(found, []);
});

const pictureThat = async (fits: "is" | "is none of", known: number[]): Promise<number> => {
  await page.evaluate(() => new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn))));
  const found = await page.waitForFunction(
    ([wanted, numbers]) => {
      const own = window as unknown as { pictures?: Uint8ClampedArray[] };
      const pictures = (own.pictures ??= []);
      const canvas = document.querySelector<HTMLCanvasElement>(".map-canvas")!;
      const copy = new OffscreenCanvas(canvas.width, canvas.height).getContext("2d")!;
      copy.drawImage(canvas, 0, 0);
      const now = copy.getImageData(0, 0, canvas.width, canvas.height).data;
      const changed = numbers.map((number) => pictures[number]!.reduce((count, value, at) => count + Number(Math.abs(value - now[at]!) > 16), 0));
      return changed.every((count) => (wanted === "is" ? count === 0 : count > 100)) && { number: pictures.push(now) - 1 };
    },
    [fits, known] as const,
  );
  return ((await found.jsonValue()) as { number: number }).number;
};
const shows = (known: number) => pictureThat("is", [known]);
const showsAnother = (...known: number[]) => pictureThat("is none of", known);
const startAt = async (stop: string, start: string) => {
  await open(addressOf(stop));
  await page.locator(".ways-here").waitFor();
  await unfold();
  await field().fill(start);
  await page.locator(".way-search [role=option]").first().waitFor();
  await field().press("Enter");
  await page.locator(".way-list .stop-line").first().waitFor();
};

test("the map shows the way that is pointed at, then the open one, then the lines of the stop again", async () => {
  await startAt("Testwil, Kirche", "Testwil");
  const rows = page.locator(".way-list .stop-line");
  assert.equal(await rows.count(), 2);
  const away = () => page.locator(".region-name").hover();
  await away();
  const all = await showsAnother();
  await rows.nth(0).hover();
  const first = await showsAnother(all);
  await rows.nth(1).hover();
  const second = await showsAnother(all, first);
  await away();
  await shows(all);

  await rows.nth(0).click();
  await away();
  await shows(first);
  await rows.nth(1).hover();
  await shows(second);
  await rows.nth(1).click();
  assert.deepEqual(await rows.evaluateAll((every) => every.map((row) => row.getAttribute("aria-expanded"))), ["false", "true"]);
  assert.equal(await page.locator(".way-list .stop-times").count(), 1);
  await away();
  await shows(second);

  const line = page.locator(".stop-group:not(.ways-here) .stop-line").first();
  await line.click();
  await away();
  await showsAnother(second);
  await line.click();
  await away();
  await shows(all);
});

test("the row that is clicked stays under the mouse when the open row above it closes", async () => {
  await page.setViewportSize({ width: 1280, height: 440 });
  await startAt("Testwil, Kirche", "Testwil");
  const rows = page.locator(".way-list .stop-line");
  await rows.nth(0).click();
  await rows.nth(1).scrollIntoViewIfNeeded();
  const topOf = () => rows.nth(1).evaluate((row) => row.getBoundingClientRect().top);
  const before = await topOf();
  const height = await page.locator(".way-list .stop-times").evaluate((table) => table.getBoundingClientRect().height);
  assert.ok(height > 100);
  await rows.nth(1).click();
  assert.equal(await page.locator(".way-list .stop-times").count(), 1);
  assert.ok(Math.abs((await topOf()) - before) < 2, `${before} ${await topOf()}`);
});

test("the keyboard shows a way like the mouse, and folding the ways gives the map back", async () => {
  await startAt("Gleichwil, Mitte", "Testwil");
  await page.locator(".region-name").hover();
  const all = await showsAnother();
  await field().focus();
  await page.keyboard.press("Tab");
  assert.ok(await page.locator(".way-list .stop-line").first().evaluate((row) => row === document.activeElement));
  const way = await showsAnother(all);
  await page.keyboard.press("Shift+Tab");
  await shows(all);
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await page.locator(".way-list .stop-times").waitFor();
  await page.keyboard.press("Shift+Tab");
  await shows(way);
  await unfold();
  await page.locator(".region-name").hover();
  await shows(all);
});

test("a stop without a departure of its own is empty again after a way was shown", async () => {
  await startAt("Gleichwil, Ende", "Testwil");
  await page.locator(".region-name").hover();
  const all = await showsAnother();
  await page.locator(".way-list .stop-line").first().hover();
  await showsAnother(all);
  await page.locator(".region-name").hover();
  await shows(all);
});
