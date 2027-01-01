import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { after, afterEach, before, test } from "node:test";
import type { BrowserContext, Page } from "playwright-core";
import { fit, toScreen } from "../src/lib/viewport.ts";
import { inventedFiles, write } from "./invented.ts";
import { HALTS, inventedMap } from "./invented-map.ts";
import { BUILDS, build, openBrowser, serve, type Served } from "./support.ts";

const root = join(BUILDS, "map");
const out = join(root, "out");
const axe = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const EXTENT = [100000, 100000, 125000, 115000] as [number, number, number, number];
const OLD = [63, 103, 128];
const NEW = [74, 25, 66];

let served: Served;
let browser: BrowserContext;
let page: Page;

before(async () => {
  const result = await build({ data: write(join(root, "data"), inventedFiles()), map: write(join(root, "map"), inventedMap()) }, out, "9001");
  assert.equal(result.code, 0, result.output);
  served = await serve(out);
  browser = await openBrowser(true, "map");
  page = await browser.newPage();
  page.setDefaultTimeout(5000);
});

after(async () => {
  await browser?.close();
  await served?.close();
  rmSync(root, { recursive: true, force: true });
});

afterEach(async () => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.emulateMedia({ media: null, forcedColors: null });
});

const frames = (target = page) =>
  target.evaluate(async () => {
    for (let count = 0; count < 4; count++) await new Promise((done) => requestAnimationFrame(done));
  });

async function open(hash = "", width = 1100, height = 800): Promise<void> {
  await page.setViewportSize({ width, height });
  await page.goto("about:blank");
  await page.goto(`${served.url}/${hash}`);
  await page.locator(".drawn").waitFor();
  await frames();
}

function pixels(color: number[], area?: { x: number; y: number; reach: number }): Promise<number> {
  return page.locator(".map-canvas").evaluate(
    (canvas: HTMLCanvasElement, { color, area }) => {
      const density = canvas.width / canvas.getBoundingClientRect().width;
      const [left, top, size] = area ? [(area.x - area.reach) * density, (area.y - area.reach) * density, 2 * area.reach * density] : [0, 0, 0];
      const copy = new OffscreenCanvas(canvas.width, canvas.height).getContext("2d", { willReadFrequently: true })!;
      copy.drawImage(canvas, 0, 0);
      const { data } = copy.getImageData(left, top, size || canvas.width, size || canvas.height);
      let count = 0;
      for (let at = 0; at < data.length; at += 4) if (data[at + 3]! > 200 && color.every((value, part) => Math.abs(data[at + part]! - value) < 12)) count += 1;
      return count;
    },
    { color, area },
  );
}

async function at(name: string): Promise<{ x: number; y: number; reach: number }> {
  const size = await page.locator(".map-canvas").evaluate((canvas) => ({ width: canvas.getBoundingClientRect().width, height: canvas.getBoundingClientRect().height }));
  const index = HALTS.findIndex((one) => one.name === name);
  const stops = inventedMap().get("stops.json") as { x: number[]; y: number[] };
  const [x, y] = toScreen(fit(EXTENT, size, size.width * 0.02), size, stops.x[index]!, stops.y[index]!);
  return { x, y, reach: 6 };
}

const heading = () => page.locator("#ort");
const group = (kind: string) => page.locator(`.kind.${kind} li`).evaluateAll((rows) => rows.map((row) => (row.textContent ?? "").replace(/\s+/g, " ").trim()));
const settled = async (name: string) => {
  await page.locator("#ort", { hasText: `Direkt ab ${name}` }).waitFor();
  await page.locator(".place-sentence", { hasNotText: "geladen" }).waitFor();
  await frames();
};

test("fewer departures are a ring, more a disc, and a line that moved draws neither", async () => {
  await open();
  const [post, church] = [await at("Testwil, Post"), await at("Testwil, Kirche")];
  assert.ok((await pixels(OLD, post)) > 10);
  assert.equal(await pixels(OLD, { ...post, reach: 1 }), 0);
  assert.ok((await pixels(NEW, { ...church, reach: 1 })) > 0);
  for (const name of ["Testwil, Alte Halde", "Testwil, Neue Halde"]) {
    assert.equal((await pixels(OLD, await at(name))) + (await pixels(NEW, await at(name))), 0, name);
  }
});

test("the day switch changes the marks and keeps the place of the map", async () => {
  await open();
  await page.getByRole("button", { name: "Näher" }).click();
  await page.getByRole("button", { name: "Ganze Schweiz" }).click();
  await frames();
  const weekday = [await pixels(OLD), await pixels(NEW, await at("Weitwil, Dorf"))];
  await page.getByRole("radio", { name: "Samstag" }).check();
  await frames();
  assert.ok(weekday[0]! > 0);
  assert.equal(await pixels(OLD), 0);
  assert.ok((await pixels(NEW, await at("Weitwil, Dorf"))) > weekday[1]!);
  assert.equal(new URL(page.url()).hash, "#tag=samstag");
  await page.goBack();
  await frames();
  assert.ok(await page.getByRole("radio", { name: "Montag bis Freitag" }).isChecked());
  assert.equal(await pixels(OLD), weekday[0]);
});

test("the canvas has a pixel for every pixel of the screen, also after the window changes", async () => {
  const sharp = await openBrowser(true, "sharp", 3);
  try {
    const phone = await sharp.newPage();
    for (const width of [360, 700]) {
      await phone.setViewportSize({ width, height: 740 });
      await phone.goto(served.url);
      await phone.locator(".drawn").waitFor();
      const [real, shown] = await phone.locator(".map-canvas").evaluate((canvas: HTMLCanvasElement) => [canvas.width, canvas.getBoundingClientRect().width] as const);
      assert.equal(real, Math.round(shown * 3));
    }
    await phone.setViewportSize({ width: 500, height: 740 });
    await frames(phone);
    await frames(phone);
    const [real, shown] = await phone.locator(".map-canvas").evaluate((canvas: HTMLCanvasElement) => [canvas.width, canvas.getBoundingClientRect().width] as const);
    assert.equal(real, Math.round(shown * 3));
  } finally {
    await sharp.close();
  }
});

test("headline, sentence, search field and the whole map are on the first phone screen, and the map is the largest", async () => {
  await open("", 360, 740);
  const boxes = await page.locator("h1, .sentence, .search, .map-frame").evaluateAll((all) => all.map((one) => one.getBoundingClientRect()).map(({ bottom, height }) => ({ bottom, height })));
  assert.equal(boxes.length, 4);
  for (const { bottom } of boxes) assert.ok(bottom <= 740);
  assert.equal(Math.max(...boxes.map(({ height }) => height)), boxes.at(-1)!.height);
});

test("click, search and address give the same connections", async () => {
  const shown = async () => {
    await settled("Testwil");
    return { hash: new URL(page.url()).hash, text: await page.locator(".direct").innerText(), old: await pixels(OLD), new: await pixels(NEW) };
  };
  await open();
  const { x, y } = await at("Testwil, Post");
  await page.locator(".map-canvas").click({ position: { x: x + 40, y: y + 20 } });
  const clicked = await shown();
  await open();
  await page.locator("#gemeinde").fill("testw");
  await page.getByRole("option").first().waitFor();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  const searched = await shown();
  await open("#9001");
  const addressed = await shown();
  assert.equal(clicked.hash, "#9001");
  assert.ok(clicked.old > 20 && clicked.new > 100);
  assert.deepEqual(searched, clicked);
  assert.deepEqual(addressed, clicked);
});

test("the list says in words what the map shows, in the order gone, fewer, new, more", async () => {
  await open("#9001");
  await settled("Testwil");
  assert.equal(await page.locator(".place-sentence").innerText(), "2 Haltestellen sind nicht mehr direkt erreichbar, 1 ist neu.");
  assert.deepEqual(await page.locator(".kind").evaluateAll((all) => all.map((one) => one.className)), ["kind gone", "kind new", "kind same"]);
  assert.deepEqual(await group("gone"), ["Gleichwil: Ende und SchlossLinie 12026: 122027: nicht direkt"]);
  assert.deepEqual(await group("new"), ["Weitwil, DorfLinie 92026: nicht direkt2027: 3"]);
  assert.match((await group("same")).join(" "), /FernstadtLinie S2/);
  assert.ok(await page.getByText("Gezeigt ist ein normaler Tag. Saisonale Fahrten können fehlen.").isVisible());
  const days = await page.locator(".place-days").innerText();
  assert.equal(days, "Gezeigt sind Dienstag, 10. März 2026, und Dienstag, 9. März 2027.");
  assert.ok(await page.getByText("Verbindungen mit Umsteigen sind nicht enthalten.").isVisible());
  assert.ok(await page.getByRole("link", { name: "Die ganze Seite von Testwil" }).isVisible());
  await open("#9050");
  await settled("Weitwil");
  assert.equal(await page.locator(".place-page").innerText(), "Die ganze Seite gibt es in dieser Vorschau erst für 12 Gemeinden.");
});

test("an uneven stop is a grey point, the page counts them, and the place names them with the means of the year", async () => {
  await open();
  const badi = await at("Weitwil, Badi");
  assert.equal(await pixels(OLD, badi), 0);
  const note = page.locator(".map-uneven");
  assert.equal(await note.innerText(), "Eine Haltestelle fährt nicht an allen Tagen gleich. Sie ist nicht als Ring oder Scheibe gezeichnet.");
  await page.getByRole("radio", { name: "Samstag" }).check();
  await frames();
  assert.ok(await note.isHidden());
  await open("#9050");
  await settled("Weitwil");
  await page.getByText("Nicht eingestuft: 1 Haltestelle der Gemeinde").click();
  await page.locator(".uneven-list li").waitFor();
  assert.equal((await page.locator(".place-uneven details").innerText()).replace(/\s+/g, " "), "Nicht eingestuft: 1 Haltestelle der Gemeinde Diese Haltestellen fahren nicht an allen Tagen gleich, darum sind sie nicht eingestuft. Weitwil, Badi Im Jahresmittel 6.6 statt 7.1 Abfahrten pro Tag.");
  await page.getByRole("radio", { name: "Samstag" }).check();
  await frames();
  assert.equal(await page.locator(".place-uneven details").count(), 0);
});

test("a destination reached on other dates is neither gone nor drawn as gone", async () => {
  await open("#9050");
  await settled("Weitwil");
  assert.equal(await page.locator(".place-sentence").innerText(), "Eine Haltestelle ist nicht vergleichbar. Alle anderen, die 2026 direkt erreichbar waren, sind es auch 2027.");
  assert.equal(await page.locator(".kind.gone").count(), 0);
  assert.equal(await pixels(OLD), 0);
  await page.getByText("Nicht vergleichbar: 1 Haltestelle").click();
  assert.ok(await page.getByText("An anderen Tagen direkt erreichbar.").isVisible());
  assert.deepEqual(await group("open"), ["Rätselwil, DorfLinie 92026: 12027: nicht direkt"]);
});

test("when a place is chosen the rest turns grey and nothing else can be chosen", async () => {
  await open();
  const weitwil = await at("Weitwil, Dorf");
  assert.ok((await pixels(NEW, weitwil)) > 0);
  await open("#9003");
  await settled("Übungen");
  assert.equal((await pixels(OLD)) + (await pixels(NEW)), 0);
  const box = (await page.locator(".map-canvas").boundingBox())!;
  await page.mouse.click(box.x + 20, box.y + 20);
  await frames();
  assert.equal(await heading().innerText(), "Direkt ab Übungen");
});

test("lines and marks of the place stand out from the paper and from the grey", async () => {
  await open("#9001");
  const ratios = await page.evaluate(() => {
    const probe = document.body.appendChild(document.createElement("i"));
    const light = (name: string) => {
      probe.style.color = `var(--${name})`;
      const parts = getComputedStyle(probe).color.match(/\d+/g)!.map((part) => Number(part) / 255).map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
      return 0.2126 * parts[0]! + 0.7152 * parts[1]! + 0.0722 * parts[2]!;
    };
    const ratio = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    return ["old-text", "new", "ink"].flatMap((name) => ["paper", "rule", "lake"].map((ground) => ratio(light(name), light(ground))));
  });
  assert.ok(Math.min(...ratios) >= 3, String(ratios));
});

test("every filter changes map, list and address, and back undoes it", async () => {
  await open("#9001");
  await settled("Testwil");
  const before = { old: await pixels(OLD), new: await pixels(NEW) };
  const choose = async (label: string, value: string) => {
    await page.getByLabel(label, { exact: true }).selectOption({ label: value });
    await frames();
  };
  await choose("Zeigen", "Nur was wegfällt");
  assert.equal(new URL(page.url()).hash, "#9001&nur=weg");
  assert.equal(await pixels(NEW), 0);
  assert.deepEqual(await page.locator(".kind").evaluateAll((all) => all.map((one) => one.className)), ["kind gone"]);
  await page.goBack();
  await frames();
  assert.deepEqual({ old: await pixels(OLD), new: await pixels(NEW) }, before);
  assert.equal(await page.getByLabel("Zeigen", { exact: true }).inputValue(), "all");
  await choose("Linie", "9");
  assert.deepEqual([await pixels(OLD), (await group("new")).length, (await group("gone")).length], [0, 1, 0]);
  await choose("Linie", "alle");
  await choose("Ab Haltestelle", "Testwil, Neue Halde");
  assert.match((await group("same")).join(), /Übungen, Bahnhof/);
  await choose("Ab Haltestelle", "alle");
  await choose("Verkehrsmittel", "Zug");
  assert.match((await group("same")).join(), /Fernstadt/);
  await choose("Verkehrsmittel", "alle");
  await choose("Abfahrt von", "22 Uhr");
  await choose("Abfahrt bis", "02 Uhr");
  assert.match((await group("new")).join(), /2027: 2$/);
  assert.equal(new URL(page.url()).hash, "#9001&von=22&bis=2");
  await page.reload();
  await settled("Testwil");
  assert.match((await group("new")).join(), /2027: 2$/);
});

test("filters that leave nothing say so and can be reset", async () => {
  await open("#9001&von=3&bis=4");
  await settled("Testwil");
  assert.equal(await page.locator(".place-sentence").innerText(), "Mit diesen Filtern gibt es keine direkte Verbindung.");
  await page.getByRole("button", { name: "Filter zurücksetzen" }).click();
  await frames();
  assert.equal((await group("gone")).length, 1);
  assert.equal(new URL(page.url()).hash, "#9001");
  assert.ok(await page.getByRole("button", { name: "Filter zurücksetzen" }).isHidden());
});

test("a municipality or a filter that does not exist says so", async () => {
  const status = page.locator(".map-status");
  await open("#9999");
  assert.equal(await status.innerText(), "Die Gemeinde 9999 gibt es auf dieser Karte nicht.");
  assert.ok(await page.locator(".direct").isHidden());
  await open("#9001&linie=77&farbe=rot");
  await settled("Testwil");
  assert.equal(await status.innerText(), "Diesen Filter gibt es hier nicht: farbe=rot, linie=77.");
  assert.equal((await group("gone")).length, 1);
  await open("#9051");
  assert.equal(await page.locator(".place-sentence").innerText(), "In dieser Gemeinde gibt es keine Haltestelle.");
});

test("back and forward go through the places, and the skip link closes nothing", async () => {
  await open();
  for (const name of ["Testwil", "Weitwil"]) {
    await page.locator("#gemeinde").fill(name);
    await page.keyboard.press("Enter");
    await settled(name);
  }
  await page.goBack();
  await settled("Testwil");
  await page.evaluate(() => document.querySelector<HTMLAnchorElement>(".skip")!.click());
  assert.ok(await heading().isVisible());
  await page.goBack();
  await page.goBack();
  await page.locator(".direct").waitFor({ state: "hidden" });
  await page.goForward();
  await settled("Testwil");
});

test("with the keyboard alone: search, entry, filter, close and back to the field", async () => {
  await open();
  await page.locator("#gemeinde").focus();
  await page.keyboard.type("fuenfh");
  await page.keyboard.press("Enter");
  await settled("Fünfhalten");
  assert.equal(await page.evaluate(() => document.activeElement?.id), "ort");
  await page.keyboard.press("Escape");
  assert.ok(await page.locator(".direct").isHidden());
  assert.equal(await page.evaluate(() => document.activeElement?.id), "gemeinde");
  assert.equal(new URL(page.url()).hash, "");
  await page.locator(".map-canvas").focus();
  const whole = await pixels(OLD);
  await page.keyboard.press("+");
  await page.keyboard.press("+");
  await frames();
  const closer = await pixels(OLD, { x: 0, y: 0, reach: 9999 });
  assert.notEqual(closer, whole);
  const before = await page.locator(".map-canvas").evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL());
  await page.keyboard.press("ArrowLeft");
  await frames();
  assert.notEqual(await page.locator(".map-canvas").evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL()), before);
  assert.equal(await page.evaluate(() => scrollY), 0);
});

test("the wheel scrolls the page and zooms only with Ctrl", async () => {
  await open("", 1100, 500);
  const box = (await page.locator(".map-canvas").boundingBox())!;
  const picture = () => page.locator(".map-canvas").evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL());
  await page.mouse.move(box.x + 200, box.y + 50);
  const before = await picture();
  await page.mouse.wheel(0, 120);
  await page.waitForFunction(() => scrollY > 0);
  assert.equal(await picture(), before);
  const scrolled = await page.evaluate(() => scrollY);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -120);
  await page.keyboard.up("Control");
  await frames();
  assert.notEqual(await picture(), before);
  assert.equal(await page.evaluate(() => scrollY), scrolled);
});

test("on a phone the first tap leads to the canton, the second to the municipality, and one finger scrolls past the whole country", async () => {
  const phone = await openBrowser(true, "phone", 2, true);
  try {
    const touch = await phone.newPage();
    await touch.route("**/borders.topojson", async (route) => {
      const response = await route.fetch();
      const topology = await response.json();
      await route.fulfill({ json: topology });
    });
    await touch.route("**/map.json", async (route) => {
      const map = await (await route.fetch()).json();
      map.extent = [-100000, -100000, 325000, 315000];
      await route.fulfill({ json: map });
    });
    await touch.goto(served.url);
    await touch.locator(".drawn").waitFor();
    const canvas = touch.locator(".map-canvas");
    const action = () => canvas.evaluate((one) => getComputedStyle(one).touchAction);
    assert.equal(await action(), "pan-y");
    const box = (await canvas.boundingBox())!;
    await touch.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await frames(touch);
    assert.equal(await touch.locator(".map-status").innerText(), "Kanton Zürich. Tippen Sie auf eine Gemeinde.");
    assert.ok(await touch.locator(".direct").isHidden());
    assert.equal(await action(), "none");
    await touch.touchscreen.tap(box.x + box.width / 2, box.y + box.height * 0.6);
    await touch.locator("#ort", { hasText: "Direkt ab" }).waitFor();
    const top = await touch.locator("#ort").evaluate((one) => one.getBoundingClientRect().bottom);
    assert.ok(top > 0 && top <= 740);
  } finally {
    await phone.close();
  }
});

test("on a phone a chosen place keeps the map on the screen, with the day type and one button for the filters", async () => {
  await open("#9001", 360, 740);
  await settled("Testwil");
  await page.locator(".map-area").evaluate((one) => one.scrollIntoView());
  assert.ok(await page.getByLabel("Linie", { exact: true }).isHidden());
  const { bottom } = await page.locator(".map-frame").evaluate((one) => one.getBoundingClientRect());
  assert.ok(bottom <= 740);
  await page.locator(".filters > summary").click();
  for (const name of ["Zeigen", "Abfahrt von", "Abfahrt bis", "Ab Haltestelle", "Verkehrsmittel", "Linie"]) assert.ok(await page.getByLabel(name, { exact: true }).isVisible(), name);
  await page.getByLabel("Linie", { exact: true }).selectOption("9");
  assert.equal(await page.locator(".filters > summary").innerText(), "Filter, 1 gewählt");
});

test("search.json comes only when the field gets the focus, and a place only when it is chosen", async () => {
  const asked: string[] = [];
  page.on("request", (request) => asked.push(new URL(request.url()).pathname));
  await open();
  assert.ok(!asked.includes("/karte/search.json") && !asked.some((path) => path.includes("/places/")));
  await page.locator("#gemeinde").focus();
  await page.waitForResponse("**/search.json");
  await page.locator("#gemeinde").fill("Gleichwil, E");
  await page.getByRole("option", { name: "Gleichwil, Ende Haltestelle, Gleichwil" }).click();
  await settled("Gleichwil");
  assert.deepEqual(asked.filter((path) => path.includes("/places/")), ["/karte/places/9002.json"]);
  page.removeAllListeners("request");
});

test("Enter before the list has loaded opens the place as soon as it is there", async () => {
  await page.route("**/search.json", async (route) => {
    await new Promise((done) => setTimeout(done, 300));
    await route.continue();
  });
  await open();
  await page.locator("#gemeinde").fill("Testwil");
  await page.keyboard.press("Enter");
  assert.equal(await page.locator(".search-status").innerText(), "Die Liste wird geladen.");
  await settled("Testwil");
});

test("a stop found by search becomes the stop of departure, a moved one under its new name", async () => {
  await open();
  for (const [typed, hash] of [["Testwil, Kirche", "Testwil, Kirche"], ["Testwil, Alte Halde", "Testwil, Neue Halde"]] as const) {
    await page.locator("#gemeinde").fill(typed);
    await page.keyboard.press("Enter");
    await settled("Testwil");
    assert.equal(new URLSearchParams(new URL(page.url()).hash.slice(1).split("&").slice(1).join("&")).get("ab"), hash);
  }
});

test("files that do not load say so, and the fixed picture stays", async () => {
  await page.route("**/stops.json", (route) => route.abort());
  await page.goto("about:blank");
  await page.goto(served.url);
  await page.locator(".map-status", { hasText: "Die Karte ist nicht geladen" }).waitFor();
  assert.ok(await page.locator(".map-picture").isVisible());
  await page.unrouteAll();
  await page.route("**/places/9001.json", (route) => route.abort());
  await open("#9001");
  await page.locator(".place-sentence", { hasText: "Die Verbindungen sind nicht geladen" }).waitFor();
  await page.route("**/search.json", (route) => route.abort());
  await open();
  await page.locator("#gemeinde").focus();
  await page.locator(".search-status", { hasText: "Die Liste ist nicht geladen" }).waitFor();
});

test("print shows the fixed picture and the list by canton, without controls", async () => {
  await open();
  await page.emulateMedia({ media: "print" });
  assert.ok(await page.locator(".map-picture").isVisible());
  assert.equal(await page.locator(".map-picture").evaluate((one: HTMLImageElement) => getComputedStyle(one).visibility === "visible" && one.naturalWidth > 0), true);
  for (const part of [".map-canvas", ".map-buttons", ".search", ".map .switch", ".place-empty"]) assert.ok(await page.locator(part).isHidden(), part);
  assert.ok(await page.locator(".cantons li", { hasText: "Ohnehalt" }).evaluate((one) => one.checkVisibility({ contentVisibilityAuto: true })));
  assert.equal(await page.locator(".map-credit").innerText(), "Grenzen: ©swisstopo");
  assert.ok(await page.locator(".map-credit").isVisible());
  const [sentence, map] = await page.locator(".map-sentence, .map-picture").evaluateAll((all) => all.map((one) => one.getBoundingClientRect()).map(({ top, bottom }) => ({ top, bottom })));
  assert.ok(map!.top >= sentence!.bottom, `${map!.top} über ${sentence!.bottom}`);
});

test("print of a chosen place shows its connections in place of the country, and no list of cantons", async () => {
  await open("#9001");
  await settled("Testwil");
  const shape = () => page.locator(".map-canvas").evaluate((canvas: HTMLCanvasElement) => [canvas.getBoundingClientRect(), canvas.width / canvas.height] as const).then(([{ width, height }, ratio]) => width / height / ratio);
  await page.emulateMedia({ media: "print" });
  for (const part of [".map-canvas", ".legend", ".direct"]) assert.ok(await page.locator(part).isVisible(), part);
  for (const part of [".map-picture", ".cantons", ".filters"]) assert.ok(await page.locator(part).isHidden(), part);
  assert.ok(Math.abs((await shape()) - 1) < 0.02);
  assert.ok((await pixels(NEW)) > 100);
});

test("forced colours draw the map in the colours of the system", async () => {
  await page.emulateMedia({ forcedColors: "active", colorScheme: "dark" });
  await open("#9001");
  await settled("Testwil");
  const paper = await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
  assert.equal(paper, "rgb(0, 0, 0)");
  assert.ok((await pixels([255, 255, 255])) > 100);
  assert.equal(await pixels(NEW), 0);
});

test("the map has no finding of axe-core, also with a chosen place", async () => {
  for (const width of [360, 1100]) {
    for (const hash of ["", "#9001"]) {
      await open(hash, width);
      if (hash) await settled("Testwil");
      await page.evaluate(() => document.querySelectorAll("details").forEach((one) => (one.open = true)));
      await page.evaluate(axe);
      const found = await page.evaluate(async () => {
        const { violations } = await (window as unknown as { axe: { run: () => Promise<{ violations: { id: string; nodes: { html: string }[] }[] }> } }).axe.run();
        return violations.map(({ id, nodes }) => `${id}: ${nodes[0]?.html}`);
      });
      assert.deepEqual(found, [], `${hash} bei ${width} px`);
    }
  }
});

test("a chosen place neither scrolls sideways at 320 px nor at text of 200 %", async () => {
  for (const [width, size] of [[320, "100%"], [360, "200%"]] as const) {
    await open("#9001", width);
    await settled("Testwil");
    await page.evaluate((value) => {
      document.documentElement.style.fontSize = value;
      document.querySelectorAll("details").forEach((one) => (one.open = true));
    }, size);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(wide <= 0, `${width} px, ${size}: ${wide} px zu breit`);
  }
});

test("the files of the map are published unchanged", () => {
  for (const name of inventedMap().keys()) assert.deepEqual(readFileSync(join(out, "karte", name)), readFileSync(join(root, "map", name)), name);
});
