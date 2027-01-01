import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { after, afterEach, before, test } from "node:test";
import type { BrowserContext, Page } from "playwright-core";
import sharp from "sharp";
import { date } from "../src/lib/format.ts";
import type { MapFile, MapStops } from "../src/lib/map-types.ts";
import { unpack } from "../src/lib/pack.ts";
import { write } from "./invented.ts";
import { HALTS, inventedMap } from "./invented-map.ts";
import { BUILDS, build, openBrowser, serve, type Served } from "./support.ts";

const root = join(BUILDS, "map");
const out = join(root, "out");
const axe = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const OLD = [227, 82, 5];
const OLD_TEXT = [194, 65, 12];
const NEW = [23, 78, 166];
const CLOSED_BOX = 390;
const FAINT = 8;
const addressOf = (name: string) => `#${HALTS.find((one) => one.name === name)!.bfs}&halt=${9900000 + HALTS.findIndex((one) => one.name === name)}`;

let served: Served;
let browser: BrowserContext;
let page: Page;

before(async () => {
  const result = await build(write(join(root, "map"), inventedMap()), out);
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

function pixels(color: number[]): Promise<number> {
  return page.locator(".map-canvas").evaluate((canvas: HTMLCanvasElement, color) => {
    const copy = new OffscreenCanvas(canvas.width, canvas.height).getContext("2d", { willReadFrequently: true })!;
    copy.drawImage(canvas, 0, 0);
    const { data } = copy.getImageData(0, 0, canvas.width, canvas.height);
    let count = 0;
    for (let at = 0; at < data.length; at += 4) if (data[at + 3]! > 200 && color.every((value, part) => Math.abs(data[at + part]! - value) < 12)) count += 1;
    return count;
  }, color);
}

const looksLike = (one: Buffer, other: Buffer) => one.length === other.length && one.every((value, at) => Math.abs(value - other[at]!) <= FAINT);
const picture = async (height = 530): Promise<Buffer> => {
  const shot = async () => sharp(await page.screenshot({ clip: { x: 20, y: 190, width: 680, height } })).raw().toBuffer();
  for (let last = await shot(), count = 0; count < 20; count++) {
    await page.waitForTimeout(150);
    const next = await shot();
    if (looksLike(next, last)) return next;
    last = next;
  }
  throw new Error("Die Karte kommt nicht zur Ruhe");
};
const hash = () => new URL(page.url()).hash;
const level = () => page.locator("[data-map]").getAttribute("data-level");
const box = async (selector: string) => (await page.locator(selector).boundingBox())!;
const button = (name: string) => page.getByRole("button", { name, exact: true });
const status = () => page.locator(".map-status");
const sentence = () => page.locator(".place-sentence");
const field = (name: string) => page.waitForFunction((wanted) => document.querySelector<HTMLInputElement>("#gemeinde")!.value === wanted, name);
const kinds = () => page.locator(".direct .kind").evaluateAll((all) => all.map((one) => one.className));
const group = (kind: string) => page.locator(`.direct .kind.${kind} li`).evaluateAll((rows) => rows.map((row) => (row.textContent ?? "").replace(/\s+/g, " ").trim()));

async function openWays(number: number, more = ""): Promise<void> {
  await open(`#${number}&direkt=ja${more}`);
  await page.waitForFunction(() => document.querySelector(".place-sentence")!.textContent !== "");
  await frames();
}

async function middle(above = 0): Promise<[number, number]> {
  const [canvas, bar, edge, numbers] = [await box(".map-canvas"), await box(".map-bar"), await box(".map-edge"), await box(".region-box")];
  const isSheet = numbers.width > canvas.width / 2;
  return [(canvas.x + (isSheet ? canvas.width : numbers.x)) / 2, (bar.y + bar.height + (isSheet ? numbers.y : edge.y)) / 2 - above];
}

test("a stop with fewer departures has an orange change beside it, and a stop whose line only moved has none", async () => {
  await open(addressOf("Testwil, Post"));
  await field("Testwil, Post");
  await page.waitForTimeout(300);
  assert.ok((await pixels(OLD_TEXT)) > 10);
  await open(addressOf("Testwil, Alte Halde"));
  await field("Testwil, Alte Halde");
  await page.waitForTimeout(300);
  assert.equal(await pixels(OLD_TEXT), 0);
});

test("the day switch changes the map and keeps its place, and back undoes it", async () => {
  await open("#9001");
  await field("Testwil");
  await button("Näher").click();
  await page.waitForTimeout(400);
  const weekday = await picture();
  await page.getByRole("radio", { name: "Samstag" }).check({ force: true });
  await page.waitForTimeout(400);
  assert.ok(!looksLike(await picture(), weekday));
  assert.equal(hash(), "#9001&tag=samstag");
  await page.getByRole("radio", { name: "Montag bis Freitag" }).check({ force: true });
  await page.waitForTimeout(400);
  assert.ok(looksLike(await picture(), weekday));
  await page.goBack();
  await frames();
  assert.ok(await page.getByRole("radio", { name: "Samstag" }).isChecked());
  assert.equal(hash(), "#9001&tag=samstag");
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

test("the map fills the window at every size, the page does not scroll, and only the search field and the filters lie at the top", async () => {
  for (const [width, height] of [[320, 568], [390, 844], [844, 390], [1100, 800], [1920, 1080]] as const) {
    await open("", width, height);
    const { x, y, width: wide, height: high } = await box(".map-canvas");
    assert.deepEqual([x, y, wide, high], [0, 0, width, height]);
    assert.deepEqual(await page.evaluate(() => [document.documentElement.scrollWidth - innerWidth, document.documentElement.scrollHeight - innerHeight].map((one) => Math.max(0, one))), [0, 0], `${width}`);
    assert.ok(await page.locator("#gemeinde").isVisible());
    assert.ok(await page.locator(".list-panel").isHidden());
  }
});

test("clicks, the search and the address lead to the same picture", async () => {
  const shown = async () => {
    await field("Testwil");
    await page.locator(".region-name", { hasText: /^Testwil$/ }).waitFor();
    await page.waitForTimeout(500);
    return { hash: hash(), numbers: await page.locator(".region-body").innerText(), old: await pixels(OLD), new: await pixels(NEW) };
  };
  await open("#TG");
  await page.locator("#gemeinde").fill("testw");
  await page.getByRole("option").first().waitFor();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  const searched = await shown();
  await open("#9001");
  const addressed = await shown();
  assert.equal(addressed.hash, "#9001");
  assert.ok(addressed.old > 20 && addressed.new > 100);
  assert.deepEqual(searched, addressed);
  await open();
  const [x, y] = await middle();
  await page.mouse.click(x, y);
  await page.waitForFunction(() => document.querySelector("[data-map]")!.getAttribute("data-level") === "canton");
  await page.waitForTimeout(500);
  await page.mouse.click(...(await middle(60)));
  await page.waitForFunction(() => document.querySelector("[data-map]")!.getAttribute("data-level") === "municipality");
  await page.locator(".region-name", { hasText: /^Entwurfingen$/ }).waitFor();
  assert.equal(hash(), "#9007");
  await page.waitForTimeout(500);
  const [clicked, numbers] = [await picture(), await page.locator(".region-body").innerText()];
  await open("#9007");
  await page.locator(".region-name", { hasText: /^Entwurfingen$/ }).waitFor();
  await page.waitForTimeout(500);
  assert.equal(await page.locator(".region-body").innerText(), numbers);
  assert.ok(looksLike(await picture(), clicked));
});

test("the list of the direct ways says in words what the map shows, in the order gone, fewer, new, more", async () => {
  await openWays(9001);
  await button("Liste").click();
  assert.equal(await sentence().innerText(), "2 Haltestellen sind nicht mehr direkt erreichbar, 1 ist neu.");
  assert.deepEqual(await kinds(), ["kind gone", "kind new", "kind same"]);
  assert.deepEqual(await group("gone"), ["Gleichwil: Ende und SchlossLinie 1Wege: Gleichwil, Ende, Gleichwil, Schloss2026: 122027: nicht direkt"]);
  assert.deepEqual(await group("new"), ["Weitwil, DorfLinie 92026: nicht direkt2027: 3"]);
  assert.match((await group("same")).join(" "), /FernstadtLinie S2/);
  const { weekday } = (inventedMap().get("map.json") as MapFile).days;
  assert.equal(await page.locator(".place-days").innerText(), `Gezeigt sind Dienstag, ${date(weekday.old)}, und Dienstag, ${date(weekday.new)}.`);
});

test("a stop that the year does not confirm is not classified in the box and in the list, with the means of the year, on its day only", async () => {
  await open("#9050&offen=liste");
  const open_ = page.locator(".own-stops .kind", { hasText: "Nicht eingestuft" });
  await open_.locator("summary").click();
  assert.equal((await open_.innerText()).replace(/\s+/g, " "), "Nicht eingestuft: 1 Haltestelle 2026 2027 Weitwil, Badi Im Jahresmittel 6.6 statt 7.1 Abfahrten pro Tag. 2026: 14 2027: 0");
  await page.getByRole("radio", { name: "Samstag" }).check({ force: true });
  await page.locator(".own-stops .kind", { hasText: "Gleich viele" }).waitFor();
  assert.equal(await open_.count(), 0);
});

test("a destination reached on other dates is neither gone nor drawn as gone", async () => {
  await openWays(9050, "&offen=liste");
  assert.equal(await sentence().innerText(), "Eine Haltestelle ist nicht vergleichbar. Alle anderen, die 2026 direkt erreichbar waren, sind es auch 2027.");
  assert.deepEqual(await group("gone"), []);
  await page.getByText("Nicht vergleichbar: 1 Haltestelle").click();
  assert.ok(await page.getByText("An anderen Tagen direkt erreichbar.").isVisible());
  assert.deepEqual(await group("open"), ["Rätselwil, DorfLinie 92026: 12027: nicht direkt"]);
  await openWays(9050);
  await page.waitForTimeout(400);
  assert.equal(await pixels(OLD), 0);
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
  await openWays(9001);
  await page.waitForTimeout(400);
  const before = { old: await pixels(OLD), new: await pixels(NEW) };
  assert.ok(before.old > 0 && before.new > 0);
  await page.getByRole("radio", { name: "Weg", exact: true }).check({ force: true });
  await page.waitForTimeout(400);
  assert.equal(hash(), "#9001&direkt=ja&nur=weg");
  assert.equal(await pixels(NEW), 0);
  assert.deepEqual(await kinds(), ["kind gone"]);
  await page.goBack();
  await page.waitForTimeout(400);
  assert.deepEqual({ old: await pixels(OLD), new: await pixels(NEW) }, before);
  assert.ok(await page.getByRole("radio", { name: "Alle", exact: true }).isChecked());
  await button("Filter").click();
  const choose = async (label: string, value: string) => {
    await page.getByLabel(label, { exact: true }).selectOption({ label: value });
    await frames();
  };
  await choose("Linie", "Linie 9");
  assert.deepEqual([(await group("new")).length, (await group("gone")).length], [1, 0]);
  await choose("Linie", "Alle Linien");
  await choose("Verkehrsmittel", "Zug");
  assert.match((await group("same")).join(), /Fernstadt/);
  assert.deepEqual(await kinds(), ["kind same"]);
  await choose("Verkehrsmittel", "Alle Verkehrsmittel");
  await choose("Abfahrt von", "von 22 Uhr");
  await choose("Abfahrt bis", "bis 2 Uhr");
  assert.match((await group("new")).join(), /2027: 2$/);
  const last = hash();
  assert.match(last, /^#9001&direkt=ja&von=22&bis=2/);
  await page.reload();
  await page.locator(".drawn").waitFor();
  await page.locator(".direct .kind.new").waitFor({ state: "attached" });
  assert.match((await group("new")).join(), /2027: 2$/);
  assert.equal(hash(), last);
});

test("filters that leave nothing say so and can be reset", async () => {
  await openWays(9001, "&von=3&bis=4");
  assert.equal(await sentence().textContent(), "Mit diesen Filtern gibt es keine direkte Verbindung.");
  assert.equal(await status().innerText(), "Mit diesen Filtern gibt es keine direkte Verbindung.");
  await button("Filter").click();
  await button("Zurücksetzen").click();
  await frames();
  assert.equal((await group("gone")).length, 1);
  assert.equal(await status().innerText(), "");
  assert.equal(hash().replace("&offen=filter", ""), "#9001&direkt=ja");
  assert.ok(await button("Zurücksetzen").isHidden());
});

test("a municipality, a stop or a filter that does not exist says so", async () => {
  await open("#9999");
  assert.equal(await status().innerText(), "Diese Gemeinde gibt es auf dieser Karte nicht.");
  assert.equal(await level(), "country");
  await openWays(9001, "&linie=77&farbe=rot");
  await status().filter({ hasText: "Diesen Filter gibt es hier nicht: unbekannte Angabe, linie." }).waitFor();
  assert.equal((await group("gone")).length, 1);
  await open("#9001&halt=1");
  await status().filter({ hasText: "Diese Haltestelle gibt es in Testwil nicht." }).waitFor();
  await open("#9051");
  await status().filter({ hasText: "In dieser Gemeinde gibt es keine Haltestelle." }).waitFor();
});

test("back and forward of the browser go through the places", async () => {
  await open();
  for (const name of ["Testwil", "Weitwil"]) {
    await page.locator("#gemeinde").fill(name);
    await page.keyboard.press("Enter");
    await page.locator(".region-name", { hasText: new RegExp(`^${name}$`) }).waitFor();
  }
  assert.equal(hash(), "#9050");
  await page.goBack();
  await page.locator(".region-name", { hasText: /^Testwil$/ }).waitFor();
  assert.deepEqual([hash(), await page.locator("#gemeinde").inputValue()], ["#9001", "Testwil"]);
  await page.goBack();
  await page.locator(".region-name", { hasText: "Schweiz" }).waitFor();
  assert.equal(await level(), "country");
  await page.goForward();
  await page.locator(".region-name", { hasText: /^Testwil$/ }).waitFor();
});

test("with the keyboard alone: search, a stop, its lines, back, zoom and move", async () => {
  await open();
  await page.locator("#gemeinde").focus();
  await page.keyboard.type("testw");
  await page.getByRole("option").first().waitFor();
  await page.keyboard.press("Enter");
  await page.locator(".region-name", { hasText: /^Testwil$/ }).waitFor();
  await button("Liste").focus();
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.activeElement?.textContent === "Haltestellen in Testwil");
  await page.locator(".own-stops .station-link").first().waitFor();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.activeElement?.classList.contains("region-name"));
  assert.match(hash(), /^#9001&halt=\d+/);
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => location.hash === "#9001&offen=liste");
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => location.hash === "#9001");
  await page.locator(".map-canvas").focus();
  await page.waitForTimeout(400);
  const whole = await picture();
  await page.keyboard.press("+");
  await page.waitForTimeout(400);
  const closer = await picture();
  assert.ok(!looksLike(closer, whole));
  await page.keyboard.press("ArrowLeft");
  await page.waitForTimeout(400);
  assert.ok(!looksLike(await picture(), closer));
  assert.equal(await page.evaluate(() => scrollY), 0);
});

test("the wheel zooms at the pointer, and the page does not scroll", async () => {
  await open("", 1100, 500);
  const before = await picture(250);
  await page.mouse.move(...(await middle()));
  await page.mouse.wheel(0, -240);
  await page.waitForTimeout(400);
  assert.ok(!looksLike(await picture(250), before));
  assert.equal(await page.evaluate(() => scrollY), 0);
  assert.equal(hash(), "");
});

test("on a phone the first tap leads to a canton, the second to a municipality, and the page keeps every finger for the map", async () => {
  const phone = await openBrowser(true, "phone", 2, true);
  const desktop = page;
  try {
    page = await phone.newPage();
    page.setDefaultTimeout(5000);
    await open("", 390, 844);
    assert.equal(await page.locator(".map-canvas").evaluate((one) => getComputedStyle(one).touchAction), "none");
    await page.touchscreen.tap(...(await middle(90)));
    await page.waitForFunction(() => document.querySelector("[data-map]")!.getAttribute("data-level") === "canton");
    await page.waitForTimeout(500);
    await page.touchscreen.tap(...(await middle(90)));
    await page.waitForFunction(() => document.querySelector("[data-map]")!.getAttribute("data-level") === "municipality");
    assert.equal(hash(), "#9007");
  } finally {
    page = desktop;
    await phone.close();
  }
});

test("a filter by line or by kind of transport brings no percentage back to a total that a season moves", async () => {
  await page.route(`${served.url}/karte/stops.json`, async (route) => {
    const stops = (await (await route.fetch()).json()) as MapStops;
    const post = HALTS.findIndex(({ name }) => name === "Testwil, Post");
    stops.old.weekday[post] = 400;
    stops.uneven.weekday[post] = 1;
    stops.yearly.weekday.old.unshift(210.5);
    stops.yearly.weekday.new.unshift(208.5);
    await route.fulfill({ json: stops });
  });
  for (const filter of ["", "&linie=9", "&verkehrsmittel=bus"]) {
    await openWays(9001, filter);
    await page.locator(".region-name", { hasText: /^Testwil$/ }).waitFor({ state: "attached" });
    assert.ok(hash().includes(filter), hash());
    assert.equal(await page.locator(".region-tab-change").textContent(), "schwankt übers Jahr", filter);
    assert.equal(await page.locator(".region-body .region-change:is(.fewer, .more)").count(), 0, filter);
  }
});

test("on a phone the filters open in the sheet, all of them at once, and the button keeps a mark", async () => {
  await open("#9001&direkt=ja", 390, 844);
  await page.locator(".place-filters").waitFor();
  assert.ok(await page.getByLabel("Linie", { exact: true }).isHidden());
  await button("Filter").click();
  for (const name of ["Abfahrt von", "Abfahrt bis", "Verkehrsmittel", "Linie"]) {
    const { y, height } = (await page.getByLabel(name, { exact: true }).boundingBox())!;
    assert.ok(y >= 0 && y + height <= 844, name);
  }
  const [filter, canvas] = [await box(".more-filters"), await box(".map-canvas")];
  assert.ok(filter.height < canvas.height * 0.7);
  await page.getByLabel("Linie", { exact: true }).selectOption("9");
  assert.equal(hash(), "#9001&direkt=ja&linie=9&offen=filter");
  await page.keyboard.press("Escape");
  await page.locator(".more-filters").waitFor({ state: "hidden" });
  assert.ok(await page.locator("[data-more]").evaluate((one) => one.classList.contains("set")));
});

test("search.json comes only when the field gets the focus or the box shows names, and a place only when it is chosen", async () => {
  const asked: string[] = [];
  page.on("request", (request) => asked.push(new URL(request.url()).pathname));
  await open("", CLOSED_BOX, 844);
  assert.ok(!asked.includes("/karte/search.json") && !asked.some((path) => path.includes("/places/")));
  const arrived = page.waitForResponse("**/search.json");
  await page.locator("#gemeinde").focus();
  await arrived;
  await page.locator("#gemeinde").fill("Gleichwil, M");
  await page.getByRole("option").first().click();
  await page.locator(".stop-line").first().waitFor();
  assert.deepEqual([...new Set(asked.filter((path) => path.includes("/places/")))], ["/karte/places/9002.json"]);
  page.removeAllListeners("request");
});

test("a stop found by search opens as a stop, also one whose lines have moved away", async () => {
  await open();
  for (const name of ["Testwil, Kirche", "Testwil, Alte Halde"]) {
    await page.locator("#gemeinde").fill(name);
    await page.keyboard.press("Enter");
    await page.locator(".region-name", { hasText: new RegExp(`^${name.replace("Testwil, ", "")}$`) }).waitFor();
    assert.equal(hash(), addressOf(name));
  }
  await page.locator(".stop-group", { hasText: "Verlegt" }).waitFor();
});

test("files that do not load say so, and the fixed picture stays", async () => {
  await page.route("**/stops.json", (route) => route.abort());
  await page.goto("about:blank");
  await page.goto(served.url);
  await page.locator(".map-status", { hasText: "Die Karte ist nicht geladen" }).waitFor();
  assert.ok(await page.locator(".map-picture").isVisible());
  await page.unrouteAll();
  await page.route("**/places/9001.json", (route) => route.abort());
  await open("#9001&direkt=ja");
  await page.locator(".map-status", { hasText: "Die Verbindungen sind nicht geladen" }).waitFor();
  await open(addressOf("Testwil, Post"));
  await page.locator(".stop-lines", { hasText: "Die Linien sind nicht geladen" }).waitFor();
  await page.route("**/search.json", (route) => route.abort());
  await open();
  await page.locator("#gemeinde").focus();
  await page.locator(".search-status", { hasText: "Die Liste ist nicht geladen" }).waitFor();
});

test("print shows the fixed picture and the list by canton, without controls", async () => {
  await open();
  await page.emulateMedia({ media: "print" });
  assert.equal(await page.locator(".map-picture").evaluate((one: HTMLImageElement) => one.checkVisibility({ visibilityProperty: true }) && one.naturalWidth > 0), true);
  for (const part of [".map-canvas", ".map-buttons", ".map-search", ".filters", ".region-box"]) assert.ok(await page.locator(part).isHidden(), part);
  assert.ok(await page.locator(".cantons li", { hasText: "Ohnehalt" }).evaluate((one) => one.checkVisibility({ contentVisibilityAuto: true })));
  assert.match(await page.locator(".map-foot").innerText(), /opentransportdata\.swiss · ©swisstopo/);
  const [picture_, list] = [await box(".map-picture"), await box(".cantons")];
  assert.ok(list.y >= picture_.y + picture_.height, `${list.y} unter ${picture_.y + picture_.height}`);
});

test("print of the direct ways shows their map and their list in place of the country", async () => {
  await openWays(9001);
  await page.emulateMedia({ media: "print" });
  await frames();
  for (const part of [".map-canvas", ".legend-place", ".direct"]) assert.ok(await page.locator(part).isVisible(), part);
  for (const part of [".map-picture", ".cantons", ".filters", ".region-box"]) assert.ok(await page.locator(part).isHidden(), part);
  const [map, list] = [await box(".map-canvas"), await box(".direct")];
  assert.ok(list.y >= map.y + map.height, `${list.y} unter ${map.y + map.height}`);
  const stretched = await page.locator(".map-canvas").evaluate((canvas: HTMLCanvasElement) => canvas.getBoundingClientRect().width / canvas.getBoundingClientRect().height / (canvas.width / canvas.height));
  assert.ok(Math.abs(stretched - 1) < 0.02, String(stretched));
  assert.ok((await pixels(NEW)) > 100);
});

test("forced colours draw the map in the colours of the system", async () => {
  await page.emulateMedia({ forcedColors: "active", colorScheme: "dark" });
  await openWays(9001);
  await page.waitForTimeout(400);
  const paper = await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
  assert.equal(paper, "rgb(0, 0, 0)");
  assert.ok((await pixels([255, 255, 255])) > 100);
  assert.deepEqual([await pixels(NEW), await pixels(OLD)], [0, 0]);
});

test("the map has no finding of axe-core, in every window", async () => {
  for (const width of [390, 1100]) {
    for (const address of ["", "#offen=liste", "#TG", "#9001", "#9001&offen=liste", "#9001&direkt=ja&offen=liste", "#9001&direkt=ja&offen=filter", addressOf("Testwil, Post"), "#9001&mit=9050"]) {
      await open(address, width);
      await page.waitForTimeout(300);
      await page.evaluate(() => document.querySelectorAll("details").forEach((one) => (one.open = true)));
      await page.evaluate(axe);
      const found = await page.evaluate(async () => {
        const { violations } = await (window as unknown as { axe: { run: (options: unknown) => Promise<{ violations: { id: string; nodes: { html: string }[] }[] }> } }).axe.run({ rules: { "skip-link": { enabled: false } } });
        return violations.map(({ id, nodes }) => `${id}: ${nodes[0]?.html}`);
      });
      assert.deepEqual(found, [], `${address} bei ${width} px`);
    }
  }
});

test("no window scrolls sideways at 320 px or at text of 200 %", async () => {
  for (const [width, size] of [[320, "100%"], [390, "200%"]] as const) {
    for (const address of ["", "#9001&offen=liste", "#9001&direkt=ja&offen=liste", "#9001&direkt=ja&offen=filter", addressOf("Testwil, Post"), "#9001&mit=9050"]) {
      await open(address, width);
      await page.evaluate((value) => {
        document.documentElement.style.fontSize = value;
        document.querySelectorAll("details").forEach((one) => (one.open = true));
      }, size);
      await frames();
      const wide = await page.evaluate(() =>
        [document.documentElement, ...document.querySelectorAll(".region-body, .list-panel, .more-filters")]
          .filter((one) => one.checkVisibility() && one.scrollWidth > one.clientWidth)
          .map((one) => `${one.className || one.tagName} ${one.scrollWidth - one.clientWidth}`),
      );
      assert.deepEqual(wide, [], `${address}, ${width} px, ${size}`);
    }
  }
});

test("the files of the map are published unchanged, the stops with the rings and the yearly means beside them, and the places packed without a loss", () => {
  for (const name of inventedMap().keys()) {
    const [published, given] = [readFileSync(join(out, "karte", name)), readFileSync(join(root, "map", name))];
    if (name === "stops.json") assert.deepEqual(JSON.parse(published.toString()), { ...JSON.parse(given.toString()), partly: { weekday: HALTS.map(() => 0), saturday: HALTS.map(() => 0), sunday: HALTS.map(() => 0) }, yearly: { weekday: { old: [7.1], new: [6.6] }, saturday: { old: [], new: [] }, sunday: { old: [], new: [] } } });
    else if (!name.startsWith("places/")) assert.deepEqual(published, given, name);
    else assert.deepEqual(unpack(JSON.parse(published.toString())), JSON.parse(given.toString()), name);
  }
});
