import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Page } from "playwright-core";
import { inventedFiles, write } from "./invented.ts";
import { inventedMap } from "./invented-map.ts";
import { BUILDS, build, openBrowser, serve, type Served } from "./support.ts";

const root = join(BUILDS, "controls-look");
const out = join(root, "out");
let served: Served;

before(async () => {
  const result = await build({ data: write(join(root, "data"), inventedFiles()), map: write(join(root, "map"), inventedMap()) }, out, "9001");
  assert.equal(result.code, 0, result.output);
  served = await serve(out);
});

after(async () => {
  await served?.close();
  rmSync(root, { recursive: true, force: true });
});

async function open(page: Page, hash: string): Promise<void> {
  await page.goto("about:blank");
  await page.goto(`${served.url}/${hash}`);
  await page.locator(".map.drawn").waitFor();
}

test("the key names the marks that are drawn: two in the country, four closer", async () => {
  const browser = await openBrowser(true, "controls-look");
  try {
    const page = await browser.newPage();
    const key = () => page.locator(".legend-country > span").evaluateAll((all) => all.filter((one) => one.checkVisibility()).map((one) => [one.querySelector("svg")?.getAttribute("class"), one.textContent]));
    await open(page, "");
    assert.deepEqual(await key(), [["mark mark-fewer", "weniger"], ["mark mark-more", "mehr"]]);
    await open(page, "#9001");
    assert.deepEqual(await key(), [["mark mark-fewer", "weniger"], ["mark mark-more", "mehr"], ["mark mark-same", "gleich"], ["mark mark-open", "nicht eingestuft"]]);
  } finally {
    await browser.close();
  }
});

test("every control on the map is at least 44 px on a touch screen", async () => {
  const browser = await openBrowser(true, "controls-look-touch", 1, true);
  try {
    const page = await browser.newPage();
    for (const hash of ["", "#9001", "#9001&direkt=ja"]) {
      await open(page, hash);
      const found = await page.locator(".map-bar :is(button, input, select), .choice label, .map-buttons button, .region-tab").evaluateAll((all) =>
        all.filter((one) => one.checkVisibility()).map((one) => ({ name: one.getAttribute("aria-label") ?? one.textContent!.trim(), box: one.getBoundingClientRect() })).map(({ name, box }) => ({ name, width: box.width, height: box.height })),
      );
      assert.ok(found.length >= 8);
      assert.deepEqual(found.filter(({ width, height }) => Math.min(width, height) < 44), [], hash);
    }
  } finally {
    await browser.close();
  }
});
