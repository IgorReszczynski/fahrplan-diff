import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { BrowserContext, Page } from "playwright-core";
import { write } from "./invented.ts";
import { inventedMap } from "./invented-map.ts";
import { BUILDS, build, openBrowser, serve, type Served } from "./support.ts";

const root = join(BUILDS, "access");
const out = join(root, "out");

let served: Served;
let browser: BrowserContext;
let page: Page;

before(async () => {
  const result = await build(write(join(root, "map"), inventedMap()), out);
  assert.equal(result.code, 0, result.output);
  served = await serve(out);
  browser = await openBrowser(true, "access");
  page = await browser.newPage();
  page.setDefaultTimeout(5000);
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

test("forced colours keep the chosen suggestion", async () => {
  try {
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ forcedColors: "active", colorScheme });
      await open("/");
      await page.getByRole("combobox").fill("wil");
      await page.getByRole("option").first().waitFor();
      await page.keyboard.press("ArrowDown");
      const options = await page.getByRole("option").evaluateAll((all) =>
        all.map((one) => [getComputedStyle(one).backgroundColor, ...[...one.children].map((part) => getComputedStyle(part).forcedColorAdjust)]),
      );
      assert.notEqual(options[0]?.[0], options[1]?.[0], colorScheme);
      assert.ok(options[0]?.slice(1).every((adjust) => adjust === "none"), `${colorScheme}: Text der Auswahl ist verdeckt`);
    }
  } finally {
    await page.emulateMedia({ forcedColors: null, colorScheme: null });
  }
});

test("text of 200 % does not scroll sideways", async () => {
  for (const path of ["/", "/hilfe/", "/gibt-es-nicht/"]) {
    await open(path);
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(wide <= 0, `${path} ist ${wide} px zu breit`);
  }
});

test("the page keeps its place when the font arrives late", async () => {
  const slow = await browser.newPage();
  await slow.setViewportSize({ width: 360, height: 740 });
  await slow.route("**/*.woff2", async (route) => {
    await new Promise((done) => setTimeout(done, 600));
    await route.continue();
  });
  try {
    for (const path of ["/", "/hilfe/"]) {
      await slow.goto(served.url + path);
      const shift = await slow.evaluate(async () => {
        let sum = 0;
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) sum += (entry as PerformanceEntry & { value: number }).value;
        }).observe({ type: "layout-shift", buffered: true });
        await document.fonts.ready;
        await new Promise((done) => setTimeout(done, 200));
        return sum;
      });
      assert.ok(shift < 0.05, `${path}: ${shift.toFixed(3)}`);
    }
  } finally {
    await slow.close();
  }
});

test("running text has at most 80 characters in a line", async () => {
  for (const width of [768, 1440]) {
    await open("/hilfe/", width);
    const long = await page.locator("main p").evaluateAll((all) =>
      all
        .filter((one) => one.getClientRects().length > 0)
        .flatMap((one) => {
          const range = document.createRange();
          range.selectNodeContents(one);
          const lines = new Set([...range.getClientRects()].map(({ bottom }) => Math.round(bottom / 8))).size;
          const limit = one.textContent!.replace(/\s+/g, " ").trim().length / lines;
          return lines > 1 && limit > 80 ? [`${Math.round(limit)}: ${one.textContent!.trim().slice(0, 40)}`] : [];
        }),
    );
    assert.deepEqual(long, [], `${width} px`);
  }
});

test("the style sheet repeats the metrics of the font for its substitutes", () => {
  const tokens = readFileSync(new URL("../src/styles/tokens.css", import.meta.url), "utf8");
  const substitutes = [...tokens.matchAll(/size-adjust: ([\d.]+)%;\s+ascent-override: ([\d.]+)%;\s+descent-override: ([\d.]+)%/g)];
  assert.equal(substitutes.length, 4);
  for (const [, size, ascent, descent] of substitutes) {
    assert.ok(Math.abs((Number(size) * Number(ascent)) / 100 - 98.4) < 0.2);
    assert.ok(Math.abs((Number(size) * Number(descent)) / 100 - 31.6) < 0.2);
  }
});
