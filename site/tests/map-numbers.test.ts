import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, test } from "node:test";
import type { BrowserContext, Page } from "playwright-core";
import { write } from "./invented.ts";
import { HALTS, inventedMap } from "./invented-map.ts";
import { BUILDS, build, openBrowser, serve, type Served } from "./support.ts";

const root = join(BUILDS, "map-numbers");
const out = join(root, "out");
const index = (name: string) => HALTS.findIndex((one) => one.name === name);
const post = index("Testwil, Post");

let served: Served;
let browser: BrowserContext;
let page: Page;
let problems: string[] = [];

before(async () => {
  const result = await build(write(join(root, "map"), inventedMap()), out);
  assert.equal(result.code, 0, result.output);
  served = await serve(out);
  browser = await openBrowser(true, "map-numbers");
  await browser.addInitScript(() => {
    const sent: unknown[] = [];
    Object.assign(window, { sent });
    document.addEventListener("gebiet", (event) => sent.push((event as CustomEvent).detail));
  });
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

const open = async (address = "") => {
  await page.goto(`${served.url}/${address}`);
  await page.locator(".drawn").waitFor();
};
const title = (name: string) => page.locator(".region-name", { hasText: new RegExp(`^${name}$`) }).waitFor();
const told = () => page.evaluate(() => (window as unknown as { sent: unknown[] }).sent.splice(0));
const columns = async () => (await page.locator(".region-table thead th").allInnerTexts()).map((one) => one.trim());
const column = (name: string) => page.locator(".region-table thead th", { hasText: name }).waitFor();
const frames = () => page.locator(".map-frames b").allInnerTexts();
const compareButton = () => page.locator(".region-compare");
const goBack = () => page.locator("[data-back]:visible").click();
const box = async (selector: string) => (await page.locator(selector).boundingBox())!;

test("the map tells the box its region once, also for an address with a stop", async () => {
  await open();
  await title("Schweiz");
  assert.deepEqual(await told(), [{ level: "country", id: null, dayType: "weekday", compared: null, focus: false }]);
  await page.goto("about:blank");
  await open(`#9001&halt=${9900000 + post}`);
  await title("Post");
  assert.deepEqual(await told(), [{ level: "stop", id: post, dayType: "weekday", compared: null, focus: false }]);
});

test("without periods in the data no ring is in the key, and the help page does not explain one", async () => {
  await open("#9001");
  assert.equal(await page.locator(".legend-country .mark.mark-fewer").count(), 1);
  assert.equal(await page.locator(".legend-country .mark-fewer_partly, .region-partly").count(), 0);
  await page.goto(`${served.url}/hilfe/`);
  const help = await page.locator("main").innerText();
  assert.doesNotMatch(help, /Ein Ring/);
  assert.match(help, /Sonst heisst es "schwankt übers Jahr", bei einer Haltestelle und bei der Summe einer Gemeinde/);
  assert.doesNotMatch(help, /Beispiel/);
});

test("a stop that does not exist leaves the box with its municipality", async () => {
  await open("#9001&halt=1");
  await title("Testwil");
});

test("the box follows the day type and the way back", async () => {
  await open("#9001");
  await title("Testwil");
  await page.locator("input[value=saturday]").check({ force: true });
  await page.locator(".region-day", { hasText: "Samstag" }).waitFor();
  await goBack();
  await title("Kanton .+");
});

test("a row of the box leads to its stop, also out of a comparison", async () => {
  await open();
  await page.locator(".region-stop", { hasText: "Testwil, Post" }).click();
  await title("Post");
  assert.equal(new URL(page.url()).hash, `#9001&halt=${9900000 + post}`);
  await compareButton().click();
  await column("Schweiz");
  await page.locator(".region-table .region-stop", { hasText: "Gleichwil, Ende" }).first().click();
  await title("Ende");
  assert.equal(await page.locator("[data-map]").getAttribute("data-level"), "municipality");
});

test("a click on the map adds a region, and two regions stand in frames that the box does not cover", async () => {
  await open();
  await compareButton().click();
  await column("Schweiz");
  const map = await box(".map-canvas");
  const numbers = await box(".region-box");
  await page.mouse.click(map.x + (numbers.x - map.x) / 2, map.y + map.height / 2);
  await page.waitForFunction(() => document.querySelectorAll(".region-table thead th").length === 2);
  assert.deepEqual(await frames(), []);
  await page.locator("#gebiet-suche").fill("weitwil");
  await page.keyboard.press("Enter");
  await page.locator(".map-frames > div").nth(1).waitFor();
  assert.deepEqual(await frames(), (await columns()).slice(0, -1));
  for (const one of await page.locator(".map-frames > div").all()) {
    const { x, width } = (await one.boundingBox())!;
    assert.ok(x + width < (await box(".region-box")).x);
  }
});

test("the search of the map adds its place while regions are compared", async () => {
  await open("#9050");
  await title("Weitwil");
  await compareButton().click();
  await column("Weitwil");
  await page.locator("#gemeinde").fill("testwil");
  await page.getByRole("option").first().waitFor();
  await page.keyboard.press("Enter");
  await column("Testwil");
  assert.deepEqual(await frames(), ["Weitwil", "Testwil"]);
  assert.equal(await page.locator("#gemeinde").inputValue(), "");
});

test("the end of the comparison and the way back give the old map back", async () => {
  await open("#9050");
  await title("Weitwil");
  await goBack();
  await title("Kanton .+");
  await compareButton().click();
  await column("Kanton");
  await goBack();
  await title("Kanton .+");
  assert.equal(await page.locator("[data-map]").getAttribute("data-level"), "canton");
  assert.ok(await page.locator(".path").isVisible());
  await compareButton().click();
  await column("Kanton");
  await page.goBack();
  await title("Kanton .+");
  assert.equal(await page.locator("[data-map]").getAttribute("data-level"), "canton");
});

test("no control lies under the box", async () => {
  for (const width of [800, 1000, 1200, 1280, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("about:blank");
    await open("#9001&direkt=ja");
    await title("Testwil");
    const bar = await box(".map-bar");
    const numbers = await box(".region-box");
    const buttons = await box(".map-buttons");
    assert.ok(bar.x + bar.width < numbers.x, `${width}`);
    assert.ok(numbers.y + numbers.height < buttons.y, `${width}`);
  }
});
