import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, test } from "node:test";
import type { BrowserContext, Page } from "playwright-core";
import { inventedFiles, write } from "./invented.ts";
import { HALTS, inventedMap } from "./invented-map.ts";
import { BUILDS, build, openBrowser, serve, type Served } from "./support.ts";

const root = join(BUILDS, "map-up");
const out = join(root, "out");
const post = 9900000 + HALTS.findIndex(({ name }) => name === "Testwil, Post");

let served: Served;
let browser: BrowserContext;
let page: Page;
let problems: string[] = [];

before(async () => {
  const result = await build({ data: write(join(root, "data"), inventedFiles()), map: write(join(root, "map"), inventedMap()) }, out, "9001");
  assert.equal(result.code, 0, result.output);
  served = await serve(out);
  browser = await openBrowser(true, "map-up");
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

const level = () => page.locator("[data-map]").getAttribute("data-level");
const hash = () => new URL(page.url()).hash;
const at = (name: string) => page.waitForFunction((wanted) => document.querySelector("#gemeinde") instanceof HTMLInputElement && document.querySelector<HTMLInputElement>("#gemeinde")!.value === wanted, name);
const OUTSIDE = [20, 440] as const;

async function open(address: string, name: string): Promise<void> {
  await page.goto("about:blank");
  await page.goto(`${served.url}/${address}`);
  await page.locator(".drawn").waitFor();
  await at(name);
}

async function middle(): Promise<[number, number]> {
  const canvas = (await page.locator(".map-canvas").boundingBox())!;
  const bar = (await page.locator(".map-bar").boundingBox())!;
  const edge = (await page.locator(".map-edge").boundingBox())!;
  const numbers = (await page.locator(".region-box").boundingBox())!;
  return [(canvas.x + numbers.x) / 2, (bar.y + bar.height + edge.y) / 2];
}

test("a click outside the border goes one level up, from the stop to the country", async () => {
  await open(`#9001&halt=${post}`, "Testwil, Post");
  await page.mouse.click(...OUTSIDE);
  await at("Testwil");
  assert.equal(hash(), "#9001");
  await page.mouse.click(...OUTSIDE);
  await page.waitForFunction(() => location.hash === "#TG");
  assert.equal(await level(), "canton");
  await page.mouse.click(...OUTSIDE);
  await page.waitForFunction(() => location.hash === "");
  assert.equal(await level(), "country");
  await page.mouse.click(600, 790);
  assert.equal(await level(), "country");
});

test("a click on empty paper inside the border stays", async () => {
  await open("#9001", "Testwil");
  const [x, y] = await middle();
  await page.mouse.click(x - 150, y - 150);
  assert.equal(hash(), "#9001");
});

test("dragging and the wheel outside the border change no level", async () => {
  await open("#9001", "Testwil");
  await page.mouse.move(...OUTSIDE);
  await page.mouse.down();
  await page.mouse.move(60, 430, { steps: 4 });
  await page.mouse.up();
  await page.mouse.wheel(0, -200);
  assert.equal(hash(), "#9001");
});

test("from the connections a click outside leads back to the map of the municipality", async () => {
  await open("#9001&direkt=ja", "Testwil");
  await page.mouse.click(...OUTSIDE);
  await page.waitForFunction(() => location.hash === "#9001");
  assert.equal(await level(), "municipality");
});

test("in a comparison a click outside changes nothing", async () => {
  await open("#9001", "Testwil");
  await page.locator(".region-compare").click();
  await page.locator(".region-table").waitFor();
  await page.mouse.click(...OUTSIDE);
  assert.equal(await level(), "compare");
  assert.equal(hash(), "#9001&mit=");
});

test("the pointer shows that a click outside leads somewhere", async () => {
  await open("#9001", "Testwil");
  const cursor = () => page.locator(".map-canvas").evaluate((one) => getComputedStyle(one).cursor);
  await page.mouse.move(...OUTSIDE);
  await page.waitForFunction(() => getComputedStyle(document.querySelector(".map-canvas")!).cursor === "pointer");
  const [x, y] = await middle();
  await page.mouse.move(x - 150, y - 150);
  await page.waitForFunction(() => getComputedStyle(document.querySelector(".map-canvas")!).cursor === "grab");
  assert.equal(await cursor(), "grab");
});
