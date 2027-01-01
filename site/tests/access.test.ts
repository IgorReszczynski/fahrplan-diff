import assert from "node:assert/strict";
import { readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { after, afterEach, before, test } from "node:test";
import type { BrowserContext, Page } from "playwright-core";
import type { MunicipalityFile } from "../src/lib/types.ts";
import { FOLDER, inventedFiles, write } from "./invented.ts";
import { inventedMap } from "./invented-map.ts";
import { BUILDS, build, openBrowser, serve, type Served } from "./support.ts";

const root = join(BUILDS, "access");
const out = join(root, "out");
const EVIDENCE = "**/evidence/*.json";
const FIRST_ROW = ".evidence tbody tr";

let served: Served;
let browser: BrowserContext;
let page: Page;

function filesWithNoteOnOldSide(): Map<string, unknown> {
  const files = inventedFiles();
  const file = files.get(`${FOLDER.final}/9009.json`) as MunicipalityFile;
  const first = file.metrics.find(({ metric, day_type }) => metric === "first_departure" && day_type === "weekday");
  assert.ok(first?.old.state === "value");
  first.old.dates_holding = 200;
  return files;
}

before(async () => {
  const result = await build({ data: write(join(root, "data"), filesWithNoteOnOldSide()), map: write(join(root, "map"), inventedMap()) }, out, "9001");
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

afterEach(() => page.unrouteAll({ behavior: "ignoreErrors" }));

async function open(path: string, width = 360, height = 740): Promise<void> {
  await page.setViewportSize({ width, height });
  await page.goto(served.url + path);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

const focused = () => page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.tagName ?? "");

test("source rows open where the visitor can see them and say which number they belong to", async () => {
  for (const width of [360, 1100]) {
    await open("/g/9001/", width);
    await page.getByRole("button", { name: "Abfahrten pro Tag 32, 2027, Montag bis Freitag, Quelle zeigen" }).first().click();
    await page.locator(FIRST_ROW).first().waitFor();
    const top = await page.locator(".evidence").evaluate((panel) => panel.getBoundingClientRect().top);
    assert.ok(top >= 100 && top <= 740 - 128, `${width} px: Quellenzeilen beginnen bei ${top} px`);
    const group = page.getByRole("group", { name: "Abfahrten pro Tag 32, 2027, Montag bis Freitag", exact: true });
    assert.equal(await group.count(), 1);
    assert.ok(await group.getByText("Abfahrten pro Tag 32, 2027, Montag bis Freitag").isVisible());
    assert.match(await group.getByRole("status").innerText(), /^\d+ Quellenzeilen$/);
  }
});

test("while source rows load, a bar with the size of the file is on the screen", async () => {
  await open("/g/9001/");
  let release = () => {};
  const held = new Promise<void>((done) => (release = done));
  await page.route(EVIDENCE, async (route) => {
    await held;
    await route.continue();
  });
  await page.locator(".numbers button.num").first().click();
  const bar = page.getByRole("progressbar", { name: "Quellenzeilen" });
  await bar.waitFor({ timeout: 3000 });
  assert.equal(await bar.evaluate((one) => (one as HTMLProgressElement).max), statSync(join(out, "data", FOLDER.final, "evidence/9001.json")).size);
  assert.equal(await bar.evaluate((one) => (one as HTMLProgressElement).value), 0);
  assert.equal(await page.locator(".evidence").getByRole("status").innerText(), "Quellenzeilen werden geladen");
  release();
  await page.locator(FIRST_ROW).first().waitFor();
  assert.equal(await bar.count(), 0);
});

test("the focus is never lost in the source rows, and Escape closes them", async () => {
  await open("/g/9011/", 1100);
  const number = page.locator(".numbers button.num").first();
  await number.press("Enter");
  await page.locator(FIRST_ROW).first().waitFor();
  const more = page.getByRole("button", { name: "Weitere Zeilen zeigen" });
  for (let loaded = 50; await more.isVisible(); loaded += 50) {
    await more.press("Enter");
    assert.equal(await page.evaluate(() => [...document.querySelectorAll(".evidence tbody tr")].indexOf(document.activeElement as Element)), loaded);
  }
  await page.keyboard.press("Escape");
  assert.equal(await page.locator(".evidence").count(), 0);
  assert.ok(await number.evaluate((one) => one === document.activeElement));

  await page.route(EVIDENCE, (route) => route.abort());
  await open("/g/9001/", 1100);
  await page.locator(".numbers button.num").first().press("Enter");
  await page.getByRole("alert").waitFor();
  assert.equal(await page.locator(".evidence").getByRole("status").textContent(), "");
  await page.unroute(EVIDENCE);
  await page.getByRole("button", { name: "Nochmals laden" }).press("Enter");
  await page.locator(FIRST_ROW).first().waitFor();
  assert.notEqual(await focused(), "BODY");
  assert.ok(await page.evaluate(() => Boolean(document.activeElement?.closest(".evidence"))));
});

test("the source rows of the look back stay inside their column", async () => {
  for (const width of [360, 1064, 1440]) {
    await open("/g/9001/", width);
    await page.locator(".look-back button.num").first().click();
    await page.locator(FIRST_ROW).first().waitFor();
    const [column, table, narrowest] = await page.evaluate(() => [
      document.querySelector(".look-back")!.getBoundingClientRect().right,
      document.querySelector(".evidence table")!.getBoundingClientRect().right,
      Math.min(...[...document.querySelectorAll('.evidence td[data-name="Zeile"]')].map((cell) => cell.getBoundingClientRect().width)),
    ]);
    assert.ok(table! <= column! + 1, `${width} px: Tabelle bis ${table}, Spalte bis ${column}`);
    assert.ok(narrowest! >= 200, `${width} px: Zeile ist ${narrowest} px breit`);
  }
});

test("forced colours keep the seam, the marks, the chosen day and the chosen suggestion", async () => {
  try {
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ forcedColors: "active", colorScheme });
      await open("/g/9001/");
      const found = await page.evaluate(() => {
        const style = (selector: string, pseudo?: string) => getComputedStyle(document.querySelector(selector)!, pseudo);
        return {
          paper: style("html").backgroundColor,
          seams: [".seamed", ".timetables", ".row-days .pair"].map((selector) => style(selector, "::before").backgroundColor),
          marks: [style(".graphic .new .mark").stroke, style(".graphic .old .mark").stroke, style(".drawing text").fill],
          chosen: style(".switch :checked + span").borderBottomColor,
          others: style(".switch input:not(:checked) + span").borderBottomColor,
        };
      });
      const luminance = (color: string) => {
        const [red = 0, green = 0, blue = 0] = (color.match(/[\d.]+/g) ?? []).slice(0, 3).map((part) => {
          const value = Number(part) / 255;
          return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
      };
      const contrast = (color: string) => {
        const [light = 0, dark = 0] = [luminance(color), luminance(found.paper)].sort((a, b) => b - a);
        return (light + 0.05) / (dark + 0.05);
      };
      for (const color of [...found.seams, ...found.marks, found.chosen]) assert.ok(contrast(color) >= 3, `${colorScheme}: ${color} auf ${found.paper}`);
      assert.equal(contrast(found.others), 1, colorScheme);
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

test("text of 200 % neither scrolls sideways nor crosses the seam", async () => {
  for (const path of ["/", "/g/9001/", "/g/9002/", "/g/9007/", "/g/9011/", "/so-funktioniert-es/"]) {
    await open(path);
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(wide <= 0, `${path} ist ${wide} px zu breit`);
    const crossing = await page.evaluate(() =>
      [...document.querySelectorAll(".timetables, .day-drawing .pair, .minis .pair, .row-days .pair")]
        .filter((pair) => pair.getClientRects().length > 0)
        .flatMap((pair) => {
          const area = pair.getBoundingClientRect();
          const seam = area.left + area.width / 2;
          return [...pair.querySelectorAll(".half")].flatMap((half) => {
            const texts = document.createTreeWalker(half, NodeFilter.SHOW_TEXT);
            const boxes: DOMRect[] = [];
            while (texts.nextNode()) {
              if (texts.currentNode.parentElement?.closest(".hidden") || !texts.currentNode.textContent?.trim()) continue;
              const range = document.createRange();
              range.selectNodeContents(texts.currentNode);
              boxes.push(...range.getClientRects());
            }
            const wrong = half.matches(".old") ? boxes.some(({ right }) => right > seam + 1) : boxes.some(({ left }) => left < seam - 1);
            return wrong ? [half.textContent?.trim()] : [];
          });
        }),
    );
    assert.deepEqual(crossing, [], path);
  }
});

test("no word of the statement or of a stop breaks in the middle, at 100 % and at 200 %", async () => {
  for (const bfs of [9001, 9007, 9009, 9011, 9012]) {
    for (const size of ["100%", "200%"]) {
      await open(`/g/${bfs}/`);
      await page.evaluate((one) => (document.documentElement.style.fontSize = one), size);
      const broken = await page.locator(".statement, .row-name .name").evaluateAll((all) =>
        all
          .filter((one) => one.getClientRects().length > 0)
          .flatMap((one) => {
            const texts = document.createTreeWalker(one, NodeFilter.SHOW_TEXT);
            const words: string[] = [];
            while (texts.nextNode()) {
              const node = texts.currentNode as Text;
              if (node.parentElement?.closest(".hidden")) continue;
              for (const word of node.data.matchAll(/[^\s/-]+/g)) {
                const range = document.createRange();
                range.setStart(node, word.index);
                range.setEnd(node, word.index + word[0].length);
                if (new Set([...range.getClientRects()].map(({ top }) => Math.round(top))).size > 1) words.push(word[0]);
              }
            }
            return words;
          }),
      );
      assert.deepEqual(broken, [], `${bfs} bei ${size}`);
    }
  }
});

test("names of stops and places are 22 px high on a phone, numbers of lines 28 px", async () => {
  await open("/g/9001/");
  const sizes = (block: string) => page.locator(`${block} .list .name`).evaluateAll((all) => [...new Set(all.map((one) => getComputedStyle(one).fontSize))]);
  assert.deepEqual([await sizes(".by-stop"), await sizes(".by-line"), await sizes(".destinations")], [["22px"], ["28px"], ["22px"]]);
});

test("the page keeps its place when the font arrives late", async () => {
  const slow = await browser.newPage();
  await slow.setViewportSize({ width: 360, height: 740 });
  await slow.route("**/*.woff2", async (route) => {
    await new Promise((done) => setTimeout(done, 600));
    await route.continue();
  });
  try {
    for (const path of ["/", "/g/9001/", "/g/9002/", "/g/9009/", "/quellen-und-grenzen/"]) {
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

function printedPages(pdf: Buffer): boolean[] {
  return [...pdf.toString("latin1").matchAll(/\/Type\s*\/Page\b([\s\S]*?)\/MediaBox/g)].map(([, resources = ""]) => resources.includes("/Font"));
}

test("no printed page is empty, wherever the drawing and the footer end", async () => {
  await open("/g/9001/", 1100);
  for (const part of [".caption", ".footer-text"]) {
    for (let push = 0; push <= 160; push += 4) {
      await page.locator(part).evaluate((one, height) => ((one as HTMLElement).style.paddingTop = `${height}mm`), push);
      const pages = printedPages(await page.pdf({ preferCSSPageSize: true }));
      assert.ok(pages.length > 1);
      assert.ok(pages.every(Boolean), `${part} um ${push} mm verschoben: ${pages.map(Number).join("")}`);
    }
    await page.locator(part).evaluate((one) => (one as HTMLElement).style.removeProperty("padding-top"));
  }
});

test("a number in a row takes a tap of 24 by 32 px, also if it has one digit", async () => {
  for (const bfs of [9001, 9007, 9011]) {
    await open(`/g/${bfs}/`);
    await page.evaluate(() => document.querySelectorAll("details").forEach((group) => (group.open = true)));
    const small = await page.evaluate(() => {
      const buttons = [...document.querySelectorAll<HTMLElement>(".row-value button.num, .numbers button.num")].filter((one) => one.getClientRects().length > 0);
      return buttons.flatMap((button) => {
        button.scrollIntoView({ block: "center" });
        const { left, width, top, height } = button.getBoundingClientRect();
        const center = left + width / 2;
        const hit = [top + height / 2 - 15, top + height / 2 + 15].every((y) => button === document.elementFromPoint(center, y)?.closest("button"));
        return hit && width >= 24 ? [] : [`${button.getAttribute("aria-label")}: ${Math.round(width)} x ${Math.round(height)}`];
      });
    });
    assert.deepEqual(small, []);
  }
});

test("running text has at most 80 characters in a line", async () => {
  for (const width of [768, 1440]) {
    for (const path of ["/g/9002/", "/g/9009/", "/so-funktioniert-es/", "/quellen-und-grenzen/"]) {
      await open(path, width);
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
      assert.deepEqual(long, [], `${path} bei ${width} px`);
    }
  }
});

test("the difference stands directly below the new value on a phone, also if only the old one has a note", async () => {
  await open("/g/9009/");
  const row = page.locator(".numbers tbody:first-of-type tr").nth(2);
  assert.match(await row.locator("td.old").innerText(), /an 200 von 250 Tagen/);
  const gap = await row.evaluate((one) => {
    const value = document.createRange();
    value.selectNodeContents(one.querySelector("td.new")!);
    return one.querySelector(".difference")!.getBoundingClientRect().top - value.getBoundingClientRect().bottom;
  });
  assert.ok(gap <= 8, `${gap} px`);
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
