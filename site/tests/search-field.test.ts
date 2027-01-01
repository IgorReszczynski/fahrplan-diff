import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { after, afterEach, before, test } from "node:test";
import type { BrowserContext, Page } from "playwright-core";
import { inventedFiles, write } from "./invented.ts";
import { inventedMap } from "./invented-map.ts";
import { BUILDS, build, openBrowser, serve, type Served } from "./support.ts";

const root = join(BUILDS, "search");
const out = join(root, "out");
const axe = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");

let served: Served;
let browser: BrowserContext;
let page: Page;

interface Sent {
  sent: [string, unknown][];
  handled: boolean;
}

before(async () => {
  const result = await build({ data: write(join(root, "data"), inventedFiles()), map: write(join(root, "map"), inventedMap()) }, out, "9001");
  assert.equal(result.code, 0, result.output);
  served = await serve(out);
  browser = await openBrowser(true, "search");
  await browser.addInitScript(() => {
    const own = window as unknown as Sent;
    own.sent = [];
    own.handled = true;
    for (const name of ["gemeinde", "gemeinde-vorschau", "gemeinde-geschlossen"]) {
      window.addEventListener(
        name,
        (event) => {
          own.sent.push([name, (event as CustomEvent).detail]);
          event.stopImmediatePropagation();
          if (own.handled) event.preventDefault();
        },
        true,
      );
    }
  });
});

after(async () => {
  await browser?.close();
  await served?.close();
  rmSync(root, { recursive: true, force: true });
});

afterEach(async () => {
  await page.close();
});

const field = () => page.locator("#gemeinde");
const options = () => page.getByRole("option");
const text = () => field().inputValue();
const sent = () => page.evaluate(() => (window as unknown as Sent).sent.splice(0));
const tell = (place: { number: number; name: string } | null) => page.evaluate((detail) => void document.dispatchEvent(new CustomEvent("gemeinde-gewaehlt", { detail })), place);
const focused = () => page.evaluate(() => document.activeElement?.id);

async function open(): Promise<void> {
  page = await browser.newPage();
  await page.goto(served.url);
}

async function type(typed: string): Promise<void> {
  await field().fill(typed);
  await options().first().waitFor();
}

test("a result says what it is and where it lies, with the matching part in bold", async () => {
  await open();
  await type("testwil");
  assert.deepEqual((await options().allTextContents()).slice(0, 2).map((one) => one.trim()), ["Testwil Gemeinde, Kanton Thurgau", "Testwil, Alte Halde Haltestelle, Testwil, nur 2026"]);
  assert.equal(await options().first().locator("b").innerText(), "Testwil");
  assert.deepEqual(await options().locator("use").evaluateAll((all) => all.slice(0, 2).map((one) => one.getAttribute("href"))), ["#zeichen-place", "#zeichen-stop"]);
  assert.equal(await field().getAttribute("aria-expanded"), "true");
});

test("a stop that runs in one of the two years only says which", async () => {
  await open();
  for (const [typed, where] of [["gleichwil ende", "Haltestelle, Gleichwil, nur 2026"], ["weitwil dorf", "Haltestelle, Weitwil, nur 2027"], ["testwil post", "Haltestelle, Testwil"]] as const) {
    await type(typed);
    assert.equal(await options().first().locator(".search-where").evaluate((one) => one.textContent), where);
  }
});

test("arrows mark a result and show it on the map, Enter takes it", async () => {
  await open();
  await type("testwil");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  assert.equal(await field().getAttribute("aria-activedescendant"), await options().nth(1).getAttribute("id"));
  assert.equal(await options().nth(1).getAttribute("aria-selected"), "true");
  await page.keyboard.press("Enter");
  assert.deepEqual(await sent(), [
    ["gemeinde-vorschau", { number: 9001, stop: null }],
    ["gemeinde-vorschau", { number: 9001, stop: 2 }],
    ["gemeinde-vorschau", null],
    ["gemeinde", { number: 9001, stop: 2 }],
  ]);
  assert.equal(await text(), "Testwil, Alte Halde");
  assert.equal(await field().getAttribute("aria-expanded"), "false");
  await type("testwil");
  await page.keyboard.press("ArrowUp");
  assert.equal(await field().getAttribute("aria-activedescendant"), await options().last().getAttribute("id"));
});

test("Enter without a marked result takes the first one", async () => {
  await open();
  await type("weitw");
  await page.keyboard.press("Enter");
  assert.deepEqual(await sent(), [["gemeinde", { number: 9050, stop: null }]]);
  assert.equal(await text(), "Weitwil");
});

test("Enter before the list is there takes the first result as soon as it is", async () => {
  await open();
  await page.route("**/search.json", async (route) => {
    await new Promise((done) => setTimeout(done, 300));
    await route.continue();
  });
  await field().fill("weitw");
  await page.keyboard.press("Enter");
  assert.equal(await page.locator(".search-status").innerText(), "Die Liste wird geladen.");
  await page.waitForFunction(() => (window as unknown as Sent).sent.length > 0);
  assert.deepEqual(await sent(), [["gemeinde", { number: 9050, stop: null }]]);
});

test("without a map the choice leads to its address", async () => {
  await open();
  await page.evaluate(() => ((window as unknown as Sent).handled = false));
  await type("weitw");
  await options().first().click();
  await page.waitForURL("**/#9050");
});

test("pointing at a result shows it on the map until the pointer leaves", async () => {
  await open();
  await type("testwil");
  const { x, y, width, height } = (await options().nth(1).boundingBox())!;
  await page.mouse.move(x + width / 2, y + height / 2);
  assert.deepEqual(await sent(), [["gemeinde-vorschau", { number: 9001, stop: 2 }]]);
  await page.mouse.move(4, y + height / 2);
  assert.deepEqual(await sent(), [["gemeinde-vorschau", null]]);
});

test("a finger that pushes the list shows nothing on the map", async () => {
  await open();
  await type("testwil");
  for (const pointerType of ["touch", "mouse"]) await options().nth(1).dispatchEvent("pointermove", { pointerType, bubbles: true });
  assert.deepEqual(await sent(), [["gemeinde-vorschau", { number: 9001, stop: 2 }]]);
  await options().nth(1).dispatchEvent("pointermove", { pointerType: "touch", bubbles: true });
  await options().first().dispatchEvent("pointermove", { pointerType: "touch", bubbles: true });
  assert.deepEqual(await sent(), []);
});

test("Escape closes the list, then clears the field, and keeps the key to itself", async () => {
  await open();
  await page.evaluate(() => document.addEventListener("keydown", ({ key }) => (window as unknown as Sent).sent.push(["key", key])));
  await type("testwil");
  await page.keyboard.press("Escape");
  assert.equal(await options().count(), 0);
  assert.equal(await text(), "testwil");
  await page.keyboard.press("Escape");
  assert.equal(await text(), "");
  assert.deepEqual(await sent(), []);
  await page.keyboard.press("Escape");
  assert.deepEqual(await sent(), [["key", "Escape"]]);
});

test("Tab leaves the field and closes the list", async () => {
  await open();
  await type("testwil");
  await page.keyboard.press("Tab");
  assert.notEqual(await focused(), "gemeinde");
  assert.equal(await options().count(), 0);
});

test("«/» leads into the field, but not while typing elsewhere", async () => {
  await open();
  await page.keyboard.press("/");
  assert.equal(await focused(), "gemeinde");
  await page.keyboard.type("a/b");
  assert.equal(await text(), "a/b");
  await page.evaluate(() => {
    const other = document.createElement("textarea");
    document.body.append(other);
    other.focus();
  });
  await page.keyboard.press("/");
  assert.equal(await page.locator("textarea").inputValue(), "/");
});

test("the x empties the field and stays away from an empty one", async () => {
  await open();
  const clear = page.getByRole("button", { name: "Suche leeren" });
  assert.ok(await clear.isHidden());
  await type("testwil");
  await clear.click();
  assert.equal(await text(), "");
  assert.ok(await clear.isHidden());
  assert.equal(await focused(), "gemeinde");
  assert.deepEqual(await sent(), []);
});

test("the field shows the chosen place, gets it back after a search without a choice, and the x closes it", async () => {
  await open();
  await tell({ number: 9001, name: "Testwil" });
  assert.equal(await text(), "Testwil");
  await field().click();
  await page.keyboard.type("weit");
  await options().first().waitFor();
  await tell({ number: 9001, name: "Testwil" });
  assert.equal(await text(), "weit");
  await field().blur();
  assert.equal(await text(), "Testwil");
  await page.getByRole("button", { name: "Suche leeren" }).click();
  assert.deepEqual(await sent(), [["gemeinde-geschlossen", null]]);
  assert.equal(await text(), "");
  await tell({ number: 9050, name: "Weitwil" });
  await tell(null);
  assert.equal(await text(), "");
});

test("the number of results is announced once, after a pause", async () => {
  await open();
  await type("weitw");
  await page.waitForFunction(() => document.querySelector(".search-count")!.textContent !== "");
  await page.evaluate(() => {
    const own = window as unknown as Sent;
    const count = document.querySelector(".search-count")!;
    new MutationObserver(() => own.sent.push([count.textContent, performance.now()])).observe(count, { childList: true });
  });
  const typed = await field().evaluate((one: HTMLInputElement) => {
    for (const typed of ["t", "te", "weitw"]) {
      one.value = typed;
      one.dispatchEvent(new Event("input"));
    }
    return performance.now();
  });
  const shown = await options().count();
  await page.waitForFunction(() => document.querySelector(".search-count")!.textContent !== "");
  const counts = (await sent()).filter(([told]) => told !== "");
  assert.deepEqual(counts.map(([told]) => told), [`${shown} Ergebnisse`]);
  assert.ok((counts[0]![1] as number) - typed >= 500, `${counts[0]![1]} nach ${typed}`);
  await field().fill("xqzt");
  await page.locator(".search-count", { hasText: "Nichts gefunden" }).waitFor({ state: "attached" });
  assert.equal(await page.locator(".search-status").innerText(), "Nichts gefunden");
});

test("a list that does not load says so, and the next key tries again", async () => {
  await open();
  await page.route("**/search.json", (route) => route.abort());
  await field().focus();
  await page.locator(".search-status", { hasText: "Die Liste ist nicht geladen" }).waitFor();
  await page.unroute("**/search.json");
  await type("testwil");
  assert.ok(await page.locator(".search-status").isHidden());
});

test("on a phone the field fills the width, targets have 44 px and the list ends above the keyboard", async () => {
  await open();
  await type("t");
  assert.equal(await options().count(), 8);
  const box = (await field().boundingBox())!;
  assert.ok(box.x <= 16 && box.width === 360 - 2 * box.x, `${box.x}, ${box.width}`);
  for (const part of [field(), page.locator(".search-clear"), options().first()]) assert.ok((await part.boundingBox())!.height >= 44);
  await page.setViewportSize({ width: 360, height: Math.round(box.y + 300) });
  await page.waitForFunction(() => document.querySelector("#vorschlaege")!.getBoundingClientRect().bottom <= window.innerHeight);
  await page.keyboard.press("ArrowUp");
  const last = (await options().last().boundingBox())!;
  assert.ok(last.y + last.height <= box.y + 300);
  await page.setViewportSize({ width: 1440, height: 900 });
  const wide = (await field().boundingBox())!.width;
  assert.ok(wide >= 300 && wide <= 360, String(wide));
  await page.setViewportSize({ width: 360, height: 740 });
});

test("axe finds nothing in the open field", async () => {
  await open();
  await type("testwil");
  await page.keyboard.press("ArrowDown");
  await page.evaluate(axe);
  const found = await page.evaluate(async () => {
    const { violations } = await (window as unknown as { axe: { run: (root: string) => Promise<{ violations: { id: string; nodes: { html: string }[] }[] }> } }).axe.run(".search");
    return violations.map(({ id, nodes }) => `${id}: ${nodes.map(({ html }) => html).join(" ")}`);
  });
  assert.deepEqual(found, []);
});
