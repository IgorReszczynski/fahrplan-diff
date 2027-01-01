import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, test } from "node:test";
import type { BrowserContext, Page } from "playwright-core";
import { inventedFiles, write } from "./invented.ts";
import { HALTS, inventedMap } from "./invented-map.ts";
import { BUILDS, build, openBrowser, serve, type Served } from "./support.ts";

const root = join(BUILDS, "stop-panel");
const out = join(root, "out");
const axe = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const addressOf = (name: string) => `#9001&halt=${9900000 + HALTS.findIndex((one) => one.name === name)}`;
const WINDOWS = [".region-panel", ".list-panel", ".more-filters"];

let served: Served;
let browser: BrowserContext;
let page: Page;
let problems: string[] = [];

before(async () => {
  const result = await build({ data: write(join(root, "data"), inventedFiles()), map: write(join(root, "map"), inventedMap()) }, out, "9001");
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
  if (address.includes("halt=")) await page.locator(".stop-line").first().waitFor();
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

test("a stop takes the place of the list, and the arrow brings the list back", async () => {
  await open("#9001");
  await press("Liste");
  assert.deepEqual(await windows(), [".list-panel"]);
  await page.locator(".own-stops .station-link", { hasText: "Testwil, Post" }).first().click();
  await page.locator(".stop-line").first().waitFor();
  assert.deepEqual(await windows(), [".region-panel"]);
  await page.locator(".region-back").click();
  await settled();
  assert.deepEqual(await windows(), [".list-panel"]);
  assert.equal(new URL(page.url()).hash, "#9001");
});

test("a stop shows its lines at once, one row per direction with the trips of both years", async () => {
  await open(addressOf("Testwil, Post"));
  assert.deepEqual(await lines(), ["S2 Fernstadt alle 60 Min.", "1 Gleichwil, Mitte bisher Gleichwil, Ende 12 Fahrten"]);
  assert.match((await page.locator(".stop-foot").textContent())!, /10\.3\.2026 und 9\.3\.2027\. An diesen Tagen 30 und 30 Abfahrten\./);
  assert.match((await page.locator(".stop-total").textContent())!, /−20 Abfahrten am Tag 40 → 20/);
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
      for (let y = 12; y < canvas.height - 12; y++) {
        for (let x = 12; x < canvas.width - 12; x++) {
          const count = Array.from({ length: 24 }, (_, step) => (step * Math.PI) / 12).filter((angle) => dark(Math.round(x + 9 * Math.cos(angle)), Math.round(y + 9 * Math.sin(angle)))).length;
          if (count > best.count) best = { y, count };
        }
      }
      return { top: document.querySelector(".strip")!.getBoundingClientRect().bottom, bottom: document.querySelector(".region-box")!.getBoundingClientRect().top, ring: best };
    });
    assert.ok(ring.count >= 20, JSON.stringify(ring));
    assert.ok(ring.y > top && ring.y < bottom, `${name}: ${top} ${ring.y} ${bottom}`);
  }
});
