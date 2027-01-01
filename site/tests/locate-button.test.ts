import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative } from "node:path";
import { after, afterEach, before, test } from "node:test";
import { build as bundle } from "astro";
import type { BrowserContext, Page } from "playwright-core";
import type { Spot } from "../src/lib/locate.ts";
import { OUTLINES, spotIn } from "./locate-positions.ts";
import { BUILDS, SITE, openBrowser, serve, type Served } from "./support.ts";

const root = join(BUILDS, "locate");
const out = join(root, "out");
const axe = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");

const PAGE = (source: string) => `---
import Locate from "${source}/components/Locate.astro";
---
<!doctype html>
<html lang="de-CH">
  <head>
    <meta charset="utf-8" />
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'" />
    <link rel="icon" href="data:," />
    <title>Probe</title>
  </head>
  <body><main><h1>Probe</h1><canvas tabindex="0"></canvas><label>Suche <input /></label><button type="button" id="anderer">Liste</button><p class="map-status" role="status"></p><Locate /></main></body>
</html>
`;

interface Own {
  chosen: unknown[];
  asked: PositionOptions[];
  answer: (() => void)[];
  hold: boolean;
  turned: number;
}

let served: Served;
let browser: BrowserContext;
let page: Page;

before(async () => {
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, "src", "pages"), { recursive: true });
  writeFileSync(join(root, "src", "pages", "index.astro"), PAGE(relative(join(root, "src", "pages"), join(SITE, "src")).replaceAll("\\", "/")));
  await bundle({ root, outDir: out, publicDir: join(SITE, "public"), configFile: false, logLevel: "error", devToolbar: { enabled: false }, vite: { build: { assetsInlineLimit: 0 } } });
  mkdirSync(join(out, "karte"));
  writeFileSync(join(out, "karte", "borders.topojson"), JSON.stringify(OUTLINES));
  served = await serve(out);
  browser = await openBrowser(true, "locate");
  await browser.addInitScript(() => {
    const own = window as unknown as Own;
    Object.assign(own, { chosen: [], asked: [], answer: [], hold: false, turned: 0 });
    addEventListener("wheel", () => void own.turned++, { passive: true });
    document.addEventListener("gebiet-waehlen", (event) => own.chosen.push((event as CustomEvent).detail));
    const ask = Geolocation.prototype.getCurrentPosition;
    Geolocation.prototype.getCurrentPosition = function (found, failed, options) {
      own.asked.push({ ...options });
      const later = <T>(then: ((value: T) => void) | null | undefined) => (value: T) => own.answer.push(() => then?.(value));
      ask.call(this, later(found), later(failed), options);
    };
    setInterval(() => own.hold || own.answer.splice(0).forEach((go) => go()), 20);
  });
});

after(async () => {
  await browser?.close();
  await served?.close();
  rmSync(root, { recursive: true, force: true });
});

afterEach(async () => {
  await page.close();
  await browser.clearPermissions();
});

const button = () => page.getByRole("button", { name: "Mein Standort" });
const status = () => page.locator(".map-status").innerText();
const own = <K extends keyof Own>(name: K) => page.evaluate((key) => (window as unknown as Own)[key as "chosen"], name) as Promise<Own[K]>;
const answered = () => page.waitForFunction(() => (window as unknown as Own).answer.length > 0);
const LONGER_THAN_THE_PAGE_ASKS = { timeout: 12_000 };
const settle = () => page.waitForTimeout(250);
const release = () => page.evaluate(() => void ((window as unknown as Own).hold = false));
const TG = { level: "canton", id: "TG" };

async function open(spot: Spot | null | "denied", hash = "", hold = false): Promise<void> {
  if (spot !== "denied") {
    await browser.grantPermissions(["geolocation"]);
    await browser.setGeolocation(spot);
  }
  page = await browser.newPage();
  page.setDefaultTimeout(5000);
  if (hold) await page.addInitScript(() => void ((window as unknown as Own).hold = true));
  await page.goto(`${served.url}/${hash}`);
}

test("opening the page never asks for the position, whatever the address says", async () => {
  for (const hash of ["", "#tag=sonntag", "#ZH", "#9001&direkt=ja", "#XX"]) {
    await open(spotIn("Testwil"), hash);
    await page.waitForLoadState("networkidle");
    await settle();
    assert.deepEqual([await own("asked"), await own("chosen"), await status()], [[], [], ""], hash);
    if (hash !== "#XX") await page.close();
  }
});

test("the button asks once for a rough position and chooses the canton, and keeps the position to itself", async () => {
  const sent: string[] = [];
  const note = (request: { url: () => string; postData: () => string | null }) => void sent.push(`${request.url()} ${request.postData() ?? ""}`);
  browser.on("request", note);
  const spot = spotIn("Testwil");
  await open(spot);
  await button().click();
  await page.waitForFunction(() => (window as unknown as Own).chosen.length > 0);
  await settle();
  browser.off("request", note);
  assert.deepEqual(await own("chosen"), [TG]);
  assert.deepEqual(await own("asked"), [{ enableHighAccuracy: false, timeout: 8000, maximumAge: 3_600_000 }]);
  assert.ok(sent.length > 1 && sent.every((one) => one.startsWith(`${served.url}/`) && !one.includes("?") && one.endsWith(" ")), sent.join("\n"));
  const kept = await page.evaluate(async () => [localStorage.length, sessionStorage.length, document.cookie, (await indexedDB.databases()).length, (await caches.keys()).length, location.search + location.hash, history.state]);
  assert.deepEqual(kept, [0, 0, "", 0, 0, "", null]);
});

test("the button also leads away from a region that is in the address", async () => {
  await open(spotIn("Testwil"), "#ZH");
  await button().click();
  await page.waitForFunction(() => (window as unknown as Own).chosen.length > 0);
  assert.deepEqual(await own("chosen"), [TG]);
});

test("an answer after a click, a typed letter, a key on the map or a turn of the wheel moves nothing", async () => {
  const actions: [string, () => Promise<void>][] = [
    ["press", async () => void (await page.locator("canvas").hover(), await page.mouse.down())],
    ["button by keyboard", () => page.locator("#anderer").press("Enter")],
    ["letter", () => page.getByLabel("Suche").fill("b")],
    ["arrow", () => page.locator("canvas").press("ArrowLeft")],
    ["plus", () => page.locator("canvas").press("+")],
    ["wheel", async () => void (await page.locator("canvas").hover(), await page.mouse.wheel(0, 100), await page.waitForFunction(() => (window as unknown as Own).turned > 0))],
  ];
  for (const [name, action] of actions) {
    await open(spotIn("Testwil"), "", true);
    await button().click();
    await answered();
    await action();
    await release();
    await settle();
    assert.deepEqual(await own("chosen"), [], name);
    if (name !== "wheel") await page.close();
  }
});

test("looking around without an action keeps the answer", async () => {
  await open(spotIn("Testwil"), "", true);
  await button().click();
  await answered();
  await page.locator("canvas").hover();
  await page.keyboard.press("Tab");
  await release();
  await settle();
  assert.deepEqual(await own("chosen"), [TG]);
});

test("an answer after the address got a region moves nothing", async () => {
  await open(spotIn("Testwil"), "", true);
  await button().click();
  await answered();
  await page.evaluate(() => void (location.hash = "#ZH"));
  await release();
  await settle();
  assert.deepEqual(await own("chosen"), []);
});

test("an action while the button waits keeps the map where it is", async () => {
  await open(spotIn("Testwil"), "#ZH", true);
  await button().click();
  await answered();
  await page.locator("canvas").click();
  await release();
  await settle();
  assert.deepEqual(await own("chosen"), []);
});

const failures: [string, Spot | null | "denied", string][] = [
  ["denied", "denied", "Standort nicht verfügbar"],
  ["not available", null, "Standort nicht verfügbar"],
  ["less precise than 50 km", spotIn("Testwil", 50_001), "Standort nicht verfügbar"],
  ["outside", spotIn("Weitwil", 100, 5000), "Ausserhalb der Schweiz"],
];
for (const [name, spot, text] of failures) {
  test(`${name}: the map stays where it is, and the button says why`, async () => {
    await open(spot);
    await button().click();
    await page.waitForFunction(() => document.querySelector(".map-status")?.textContent !== "", undefined, LONGER_THAN_THE_PAGE_ASKS);
    assert.equal(await status(), text);
    assert.deepEqual(await own("chosen"), []);
  });
}

test("a browser without a position says so after the button", async () => {
  await open(spotIn("Testwil"), "#ZH");
  await page.evaluate(() => Object.defineProperty(navigator, "geolocation", { value: undefined }));
  await button().click();
  await settle();
  assert.equal(await status(), "Standort nicht verfügbar");
});

test("the button has a name and axe finds nothing", async () => {
  await open("denied");
  await page.evaluate(axe);
  const found = await page.evaluate(async () => (await (window as unknown as { axe: { run: () => Promise<{ violations: { id: string }[] }> } }).axe.run()).violations.map(({ id }) => id));
  assert.deepEqual(found, []);
  assert.equal(await button().getAttribute("title"), "Mein Standort");
});
