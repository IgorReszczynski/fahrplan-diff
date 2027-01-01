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

test("the key names what is drawn: lines everywhere, stops only in a municipality", async () => {
  const browser = await openBrowser(true, "controls-look");
  try {
    const page = await browser.newPage();
    const key = () =>
      page.locator(".legend > span").evaluateAll((all) =>
        all.filter((one) => one.checkVisibility()).map((one) => [...[...one.querySelectorAll("svg")].filter((sign) => sign.checkVisibility()).map((sign) => sign.getAttribute("class")), one.textContent]),
      );
    const lines = [["strand mark-fewer", "weniger"], ["strand mark-more", "mehr"], ["strand mark-same", "gleich"]];
    await open(page, "");
    assert.deepEqual(await key(), lines);
    await open(page, "#9001");
    assert.deepEqual(await key(), [["mark mark-fewer", "weniger"], ["mark mark-more", "mehr"], ["mark mark-same", "gleich"], ["mark mark-open", "nicht eingestuft"]]);
    await page.setViewportSize({ width: 1440, height: 900 });
    assert.deepEqual(await key(), [
      ["strand mark-fewer", "mark mark-fewer", "weniger"],
      ["strand mark-more", "mark mark-more", "mehr"],
      ["strand mark-same", "mark mark-same", "gleich"],
      ["mark mark-open", "nicht eingestuft"],
    ]);
    await open(page, "#9001&direkt=ja");
    assert.deepEqual((await key()).map(([sign]) => sign), lines.map(([sign]) => sign));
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

test("the buttons of the map are free at every width, also beside the open box, the comparison and the list", async () => {
  const browser = await openBrowser(true, "controls-look");
  try {
    const page = await browser.newPage();
    const covered = () =>
      page.evaluate(() =>
        [...document.querySelectorAll(".map-buttons, .map-edge p")]
          .filter((one) => one.checkVisibility({ visibilityProperty: true }))
          .filter((one) => {
            const { x, y, width, height } = one.getBoundingClientRect();
            const others = [...document.querySelectorAll(".region-box, .map-search, .path, .strip, .list-panel.open, .map-buttons")].filter((other) => other !== one && other.checkVisibility({ visibilityProperty: true }));
            return others.some((other) => {
              const box = other.getBoundingClientRect();
              return box.width > 0 && box.left < x + width && box.right > x && box.top < y + height && box.bottom > y;
            });
          })
          .map((one) => one.getAttribute("aria-label") ?? one.className),
      );
    for (const [width, height] of [[1440, 900], [1280, 640], [800, 900], [390, 800]] as const) {
      await page.setViewportSize({ width, height });
      await open(page, "#9001");
      await page.locator(".region-box").waitFor();
      assert.deepEqual(await covered(), [], `${width}`);
      if (width < 768) continue;
      await page.locator("[data-list]").click();
      assert.deepEqual(await covered(), [], `${width}, Liste`);
      const [path, list] = [(await page.locator(".path").boundingBox())!, (await page.locator(".list-panel").boundingBox())!];
      assert.ok(list.x >= path.x + path.width || list.y >= path.y + path.height, `${width}: Liste ab ${list.x} und ${list.y}, Pfad bis ${path.x + path.width} und ${path.y + path.height}`);
      await page.locator(".own-stops .station-link").first().click();
      await page.locator(".region-box.at-stop").waitFor();
      assert.deepEqual(await covered(), [], `${width}, Haltestelle`);
      await open(page, "#9001");
      await page.locator(".region-box").waitFor();
      await page.locator(".region-compare").click();
      await page.locator(".region-table").waitFor();
      assert.deepEqual(await covered(), [], `${width}, Vergleich`);
    }
  } finally {
    await browser.close();
  }
});

test("the chosen day keeps a visible ring when it has the focus", async () => {
  const browser = await openBrowser(true, "controls-look");
  try {
    const page = await browser.newPage();
    await page.setViewportSize({ width: 1280, height: 800 });
    await open(page, "");
    await page.locator("[name=tag]:checked").focus();
    await page.keyboard.press("ArrowRight");
    const { style, width } = await page.locator("[name=tag]:checked + span").evaluate((one) => ({ style: getComputedStyle(one).outlineStyle, width: parseFloat(getComputedStyle(one).outlineWidth) }));
    assert.deepEqual([style, width], ["solid", 3]);
  } finally {
    await browser.close();
  }
});

test("a mark grows under the mouse and goes back, and forced colours keep paper and ink apart", async () => {
  const browser = await openBrowser(true, "controls-look");
  try {
    const page = await browser.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, "#9001");
    await page.waitForTimeout(500);
    const pixels = (at?: { x: number; y: number }) =>
      page.evaluate((around) => {
        const canvas = document.querySelector<HTMLCanvasElement>(".map-canvas")!;
        const [left, top, width, height] = around ? [around.x - 12, around.y - 12, 24, 24] : [0, 0, canvas.width, canvas.height];
        const { data } = canvas.getContext("2d")!.getImageData(left, top, width, height);
        const count = { orange: 0, black: 0, white: 0, data: [...(around ? data : [])].join() };
        for (let index = 0; index < data.length; index += 4) {
          const color = [...data.slice(index, index + 4)].join();
          if (color === "227,82,5,255") count.orange += 1;
          if (color === "0,0,0,255") count.black += 1;
          if (color === "255,255,255,255") count.white += 1;
        }
        return count;
      }, at);
    const at = await page.evaluate(() => {
      const canvas = document.querySelector<HTMLCanvasElement>(".map-canvas")!;
      const { data, width } = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
      const isOrange = (x: number, y: number) => [227, 82, 5].every((value, part) => data[(y * width + x) * 4 + part] === value);
      let best = { x: 0, y: 0, amount: 0 };
      for (let y = 12; y < canvas.height - 12; y += 1) {
        for (let x = 12; x < width - 12; x += 1) {
          if (!isOrange(x, y)) continue;
          let amount = 0;
          for (let down = -7; down <= 7; down += 1) for (let right = -7; right <= 7; right += 1) amount += Number(isOrange(x + right, y + down));
          if (amount > best.amount) best = { x, y, amount };
        }
      }
      return best;
    });
    const before = await pixels(at);
    await page.mouse.move(at.x, at.y);
    await page.waitForTimeout(600);
    const grown = await pixels(at);
    assert.ok(grown.orange > before.orange * 1.15, `${before.orange} ${grown.orange}`);
    await page.mouse.move(at.x + 60, at.y + 200);
    await page.waitForTimeout(300);
    assert.equal((await pixels(at)).data, before.data);
    await page.emulateMedia({ forcedColors: "active", colorScheme: "dark" });
    await open(page, "");
    await page.waitForTimeout(500);
    const forced = await pixels();
    assert.ok(forced.black > 100 && forced.white > 10 && forced.white < 10_000, JSON.stringify({ ...forced, data: "" }));
  } finally {
    await browser.close();
  }
});
