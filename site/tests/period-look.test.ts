import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, test } from "node:test";
import type { BrowserContext, Page } from "playwright-core";
import { write } from "./invented.ts";
import { HALTS, withDates } from "./invented-map.ts";
import { BUILDS, build, openBrowser, serve, type Served } from "./support.ts";

const root = join(BUILDS, "period-look");
const out = join(root, "out");
const indexOf = (name: string) => HALTS.findIndex((one) => one.name === name);
const addressOf = (name: string) => `#${HALTS[indexOf(name)]!.bfs}&halt=${9900000 + indexOf(name)}`;
const DENSITY = 2;
const POST = "nur vom 15.3. bis 19.10.2027, sonst 38";

let served: Served;
let browser: BrowserContext;
let page: Page;
let problems: string[] = [];

before(async () => {
  const result = await build(write(join(root, "map"), withDates()), out);
  assert.equal(result.code, 0, result.output);
  served = await serve(out);
  browser = await openBrowser(true, "period-look", DENSITY);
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

async function open(address: string): Promise<void> {
  await page.goto("about:blank");
  await page.goto(`${served.url}/${address}`);
  await page.locator(".drawn").waitFor();
  await page.waitForTimeout(300);
}

const plain = async (selector: string) => (await page.locator(selector).allInnerTexts()).map((one) => one.replace(/\s+/g, " ").trim());

const found = (radius: number) => page.evaluate(([size, density]) => {
  const canvas = document.querySelector<HTMLCanvasElement>(".map-canvas")!;
  const copy = new OffscreenCanvas(canvas.width, canvas.height).getContext("2d", { willReadFrequently: true })!;
  copy.drawImage(canvas, 0, 0);
  const { data } = copy.getImageData(0, 0, canvas.width, canvas.height);
  const [rim, inner] = [Math.round(size * 0.88), Math.round((size / 2) * Math.SQRT1_2)];
  const seen: Record<"ring" | "disc", { x: number; y: number }[]> = { ring: [], disc: [] };
  const { left, top } = canvas.getBoundingClientRect();
  for (const color of [[227, 82, 5], [23, 78, 166]]) {
    const is = (x: number, y: number, wanted: number[]) => wanted.every((value, part) => Math.abs(data[4 * (y * canvas.width + x) + part]! - value) < 24);
    const corners = (x: number, y: number, far: number, wanted: number[]) => [[-far, -far], [far, -far], [-far, far], [far, far]].every(([right, down]) => is(x + right!, y + down!, wanted));
    for (let y = size; y < canvas.height - size; y++) {
      for (let x = size; x < canvas.width - size; x++) {
        if (!(is(x - rim, y, color) && is(x + rim, y, color) && is(x, y - rim, color) && is(x, y + rim, color))) continue;
        if (is(x, y, color) && corners(x, y, inner, [255, 255, 255])) seen.ring.push({ x: left + x / density, y: top + y / density });
        if (is(x, y, [255, 255, 255]) && corners(x, y, inner, color)) seen.disc.push({ x: left + x / density, y: top + y / density });
      }
    }
  }
  return seen;
}, [radius * DENSITY, DENSITY] as const);
const marks = async (radius: number) => {
  const { ring, disc } = await found(radius);
  return { ring: ring.length > 0, disc: disc.length > 0 };
};

test("a change that does not hold all year is a ring on its day type, and a full disc on the others", async () => {
  for (const name of ["Testwil, Post", "Testwil, Kirche"]) {
    await open(addressOf(name));
    assert.deepEqual(await marks(8), { ring: true, disc: false }, name);
  }
  await open(addressOf("Weitwil, Dorf"));
  assert.deepEqual(await marks(8), { ring: false, disc: true });
  await open("#9002");
  assert.deepEqual(await marks(6), { ring: false, disc: true });
  await open(`${addressOf("Weitwil, Dorf")}&tag=samstag`);
  assert.deepEqual(await marks(8), { ring: true, disc: false });
});

test("the key, the box and the list name the changes that do not hold all year", async () => {
  await open("#9001");
  assert.ok((await plain(".legend-country > span:visible")).includes("ab oder bis zu einem Datum"));
  assert.deepEqual(await plain(".region-partly"), ["2 davon ab oder bis zu einem Datum"]);
  await page.locator(".region-stop").first().waitFor();
  assert.deepEqual(await plain(".region-stop .name"), ["Testwil, Post nicht das ganze Jahr", "Testwil, Kirche nicht das ganze Jahr"]);
  await page.getByRole("button", { name: "Liste", exact: true }).click();
  assert.deepEqual(await plain(".own-stops .row-name:visible"), [`Testwil, Post ${POST}`, "Testwil, Kirche schon seit 28.9.2026"]);
  for (const municipality of [9002, 9050]) {
    await open(`#${municipality}`);
    await page.locator(".region-stop").first().waitFor();
    assert.deepEqual([await page.locator(".region-partly").count(), await plain(".region-stop .name i")], [0, []]);
    await page.getByRole("button", { name: "Liste", exact: true }).click();
    await page.locator(".own-stops .row-name:visible").first().waitFor();
    assert.ok((await plain(".own-stops .row-name")).every((name) => !name.includes("Tagen")));
  }
});

test("the comparison has a row for them, with the number of each region", async () => {
  await open("#9001&mit=9002,9050");
  const row = page.locator(".region-table tbody", { hasText: "Änderungen ab oder bis zu einem Datum" });
  await row.waitFor();
  assert.deepEqual((await row.locator("td").allInnerTexts()).map((one) => one.trim()), ["2", "0", "0", "2"]);
});

test("the panel of a stop and the line at the pointer say from when to when", async () => {
  for (const [name, text] of [["Testwil, Post", POST], ["Testwil, Kirche", "schon seit 28.9.2026"], ["Gleichwil, Ende", "an 160 von 250 Tagen"], ["Weitwil, Dorf", "an 200 von 250 Tagen"]] as const) {
    await open(addressOf(name));
    await page.locator(".stop-period").waitFor();
    assert.deepEqual(await plain(".stop-period"), [text]);
    assert.equal(await page.locator(".stop-period .region-key").count(), text.startsWith("an ") ? 0 : 1, name);
  }
  await open(`${addressOf("Weitwil, Dorf")}&tag=samstag`);
  await page.locator(".stop-period .region-key").waitFor();
  assert.deepEqual(await plain(".stop-period"), ["erst ab 3.4.2027, vorher 2"]);
  await open("#9002");
  const [mark, ...others] = (await found(6)).disc;
  assert.ok(mark && others.every(({ x, y }) => Math.hypot(x - mark.x, y - mark.y) < 3));
  await page.mouse.move(mark.x, mark.y);
  await page.locator(".stop-label:not([hidden])").waitFor();
  assert.deepEqual(await plain(".stop-label"), ["Gleichwil, Ende 12 → 0"]);
});

test("the help page explains the ring and no longer says that the dates are missing", async () => {
  await page.goto(`${served.url}/hilfe/`);
  const text = await page.locator("main").innerText();
  assert.match(text, /Ein Ring statt einer vollen Scheibe heisst: Die Änderung gilt nur ab oder bis zu einem Datum/);
  assert.doesNotMatch(text, /zeigt die Karte noch nicht|Seebach/);
});
