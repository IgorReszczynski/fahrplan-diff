import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { BrowserContext, Page, Request } from "playwright-core";
import { FOLDER, LONG_STOP, PLACES, inventedFiles, write } from "./invented.ts";
import { inventedMap } from "./invented-map.ts";
import { BUILDS, build, openBrowser, serve, type Served } from "./support.ts";

const root = join(BUILDS, "pages");
const out = join(root, "out");
const axe = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const files = inventedFiles();
const PAGES = ["/", "/so-funktioniert-es/", "/quellen-und-grenzen/", "/ueber-das-projekt/", "/gibt-es-nicht/", ...PLACES.map(({ bfs_nr }) => `/g/${bfs_nr}/`)];

let served: Served;
let browser: BrowserContext;
let page: Page;

before(async () => {
  const result = await build({ data: write(join(root, "data"), files), map: write(join(root, "map"), inventedMap()) }, out, "9001");
  assert.equal(result.code, 0, result.output);
  served = await serve(out);
  browser = await openBrowser();
  page = await browser.newPage();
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

function visibleText(path: string): string {
  const file = path === "/gibt-es-nicht/" ? "404.html" : join(path, "index.html");
  return readFileSync(join(out, file), "utf8")
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/g, " ")
    .replace(/<[^>]+>/g, " ");
}

test("no page scrolls sideways", async () => {
  for (const width of [320, 360, 768, 1064, 1440]) {
    for (const path of PAGES) {
      await open(path, width);
      const [content, screen] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth] as const);
      assert.ok(content <= screen, `${path} ist bei ${width} px ${content} px breit`);
    }
  }
});

test("axe-core finds nothing on any page, also with source rows and suggestions open", async () => {
  const check = async (name: string) => {
    await page.evaluate(axe);
    const found = await page.evaluate(async () => {
      const { violations } = await (window as unknown as { axe: { run: () => Promise<{ violations: { id: string; nodes: { html: string }[] }[] }> } }).axe.run();
      return violations.map(({ id, nodes }) => `${id}: ${nodes[0]?.html}`);
    });
    assert.deepEqual(found, [], name);
  };
  for (const width of [360, 1100]) {
    for (const path of PAGES) {
      await open(path, width);
      await check(`${path} bei ${width} px`);
    }
    await open("/g/9001/", width);
    await page.evaluate(() => document.querySelectorAll("details").forEach((group) => (group.open = true)));
    await page.locator(".numbers button.num").first().click();
    await page.locator(".evidence table").waitFor();
    await check(`Quellenzeilen bei ${width} px`);
    await open("/", width);
    await page.getByRole("combobox").fill("wil");
    await page.getByRole("option").first().waitFor();
    await page.keyboard.press("ArrowDown");
    await check(`Vorschläge bei ${width} px`);
  }
});

test("the browser loads nothing from another server and stores nothing", async () => {
  const requests: string[] = [];
  const failures: string[] = [];
  const note = (request: Request) => requests.push(request.url());
  page.on("request", note);
  page.on("pageerror", (error) => failures.push(error.message));
  for (const path of PAGES) await open(path);
  await open("/g/9001/");
  await page.locator(".numbers button.num").first().click();
  await page.locator(".evidence table").waitFor();
  await open("/");
  await page.getByRole("combobox").fill("Geheime Eingabe");
  await page.keyboard.press("Enter");
  page.off("request", note);
  assert.ok(requests.length > PAGES.length);
  assert.deepEqual(requests.filter((url) => !url.startsWith(`${served.url}/`)), []);
  assert.deepEqual(requests.filter((url) => /geheime/i.test(url)), []);
  assert.deepEqual(failures, []);
  const stored = await page.evaluate(async () => ({
    local: localStorage.length,
    session: sessionStorage.length,
    cookie: document.cookie,
    databases: (await indexedDB.databases()).length,
    caches: (await caches.keys()).length,
    workers: (await navigator.serviceWorker.getRegistrations()).length,
  }));
  assert.deepEqual(stored, { local: 0, session: 0, cookie: "", databases: 0, caches: 0, workers: 0 });
  assert.deepEqual(await browser.cookies(), []);
});

test("every page has noindex, the preview line, the notice, a source and the data version", () => {
  for (const path of PAGES) {
    const file = path === "/gibt-es-nicht/" ? "404.html" : join(path, "index.html");
    assert.match(readFileSync(join(out, file), "utf8"), /<meta name="robots" content="noindex">/, path);
    const text = visibleText(path);
    for (const part of ["Vorschau, nicht veröffentlicht.", "Unabhängiges Projekt, kein Angebot von Bund, Kanton oder Transportunternehmen.", "Erfundene Testdaten", "Datenstand erfunden-1"]) {
      assert.ok(text.includes(part), `${path}: ${part}`);
    }
  }
});

test("no «ß» and no alarm word anywhere, and no percentage on a municipality page", () => {
  for (const path of PAGES) {
    const text = visibleText(path);
    assert.doesNotMatch(text, /ß|kahlschlag|gestrichen|verliert|abbau/i, path);
    if (path.startsWith("/g/")) assert.doesNotMatch(text, /%|Prozent/, path);
  }
});

test("statement, sentence and both figures are on the first phone screen, also with a long name of a stop", async () => {
  assert.equal(LONG_STOP.length, "Glattbrugg, Unterriet/Glattpark (Opfikon)".length);
  await open("/g/9011/");
  assert.ok((await page.locator(".statement").innerText()).startsWith(LONG_STOP));
  for (const { bfs_nr } of PLACES) {
    await open(`/g/${bfs_nr}/`);
    const bottoms = await page.locator(".statement, .main-statement .sentence, .day:not([hidden]) .figure").evaluateAll((all) =>
      all.filter((one) => one.getClientRects().length > 0).map((one) => one.getBoundingClientRect().bottom),
    );
    assert.equal(bottoms.length, bfs_nr === 9006 ? 2 : 4);
    assert.ok(Math.max(...bottoms) <= 740, `${bfs_nr}: ${Math.max(...bottoms)} px`);
  }
});

test("the old value is left of the seam and the new one right of it, everywhere", async () => {
  for (const width of [320, 360, 768, 1440]) {
    await open("/g/9001/", width);
    await page.evaluate(() => document.querySelectorAll("details").forEach((group) => (group.open = true)));
    const wrong = await page.evaluate(() => {
      const box = (element: Element) => {
        const boxes: DOMRect[] = [];
        const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        while (texts.nextNode()) {
          if (texts.currentNode.parentElement?.closest(".hidden")) continue;
          const range = document.createRange();
          range.selectNodeContents(texts.currentNode);
          boxes.push(...range.getClientRects());
        }
        return { left: Math.min(...boxes.map(({ left }) => left)), right: Math.max(...boxes.map(({ right }) => right)) };
      };
      const center = innerWidth / 2;
      const pairs = [...document.querySelectorAll(".pair, .numbers tbody tr:not(.group)")].filter((pair) => pair.getClientRects().length > 0);
      const problems = pairs.flatMap((pair) => {
        const old = pair.querySelector(".old");
        const now = pair.querySelector(".new");
        if (!old || !now) return ["Seite fehlt"];
        const area = pair.matches("tr, .row-days .pair") ? { left: 0, width: innerWidth } : pair.getBoundingClientRect();
        const seam = area.left + area.width / 2;
        const found: string[] = [];
        if (old.textContent?.trim() && box(old).right > seam) found.push(`alt über der Naht: ${old.textContent.trim()}`);
        if (now.textContent?.trim() && box(now).left < seam) found.push(`neu über der Naht: ${now.textContent.trim()}`);
        return found;
      });
      const seams = [...document.querySelectorAll(".numbers td.new")].map((cell) => cell.getBoundingClientRect().left);
      return [...problems, ...seams.filter((left) => Math.abs(left - center) > 1).map((left) => `Naht bei ${left} statt ${center}`)];
    });
    assert.deepEqual(wrong, [], `${width} px`);
  }
});

test("an unconfirmed draft shows no difference and no old outline", async () => {
  for (const bfs of [9007, 9008]) {
    await open(`/g/${bfs}/`, 1100);
    assert.equal(await page.locator(".outline").count(), 0);
    const differences = await page.locator("td.difference").allInnerTexts();
    assert.ok(differences.length > 0);
    assert.deepEqual([...new Set(differences.map((text) => text.split("\n")[0]))], ["nicht bestätigt"]);
    assert.ok((await page.locator(".timetables").innerText()).includes("Entwurf, kann noch ändern"));
  }
  const text = await page.locator(".half.new .state").allInnerTexts();
  assert.ok(text.includes("nicht bestätigt"));
  await open("/g/9001/", 1100);
  const back = await page.locator(".look-back").innerText();
  assert.match(back, /rechts der Entwurf, nicht bestätigt/);
  assert.doesNotMatch(back, /\d (mehr|weniger)\b|früher|später/);
  assert.match(back, /Nicht im Entwurf enthalten: Linie 998\./);
  assert.match(back, /Im Entwurf, Fahrten können fehlen: Linie 999\./);
});

test("the three states without a plain value keep their words", async () => {
  await open("/g/9004/", 1100);
  const figures = await page.locator(".half.new .figure").allInnerTexts();
  assert.deepEqual(figures, ["41", "unbekannt", "unbekannt"]);
  assert.deepEqual(await page.locator(".half.old .figure").allInnerTexts(), ["29", "29", "kein Angebot"]);
  assert.equal(await page.locator(".graphic .new .hatch").count(), 2);
  assert.equal(await page.locator('.graphic [data-state="no_service"] > *').count(), 0);
});

test("the sentence of the drawing, the table and the figures give the same values", async () => {
  await open("/g/9001/", 1100);
  const names = await page.locator(".graphic svg").evaluateAll((all) => all.map((one) => one.getAttribute("aria-label")));
  assert.equal(
    names[0],
    "Montag bis Freitag in Testwil. Fahrplan 2026: 41 Abfahrten pro Tag, erste um 05.30 Uhr (Fahrt aus der Nacht davor), letzte um 22.10 Uhr. Fahrplan 2027: 32 Abfahrten pro Tag, erste um 05.55 Uhr, letzte um 18.50 Uhr.",
  );
  assert.equal(names[2], "Sonntag in Testwil. Fahrplan 2026: 13 Abfahrten pro Tag, erste um 08.00 Uhr, letzte um 20.00 Uhr. Fahrplan 2027: kein Angebot.");
  const rows = await page.locator(".numbers tbody:first-of-type tr:not(.group)").evaluateAll((all) => all.map((row) => [...row.children].map((cell) => cell.textContent?.trim())));
  assert.deepEqual(rows, [
    ["Abfahrten pro Tag", "41", "32", "9 weniger"],
    ["Erste Abfahrt", "05.30 Uhr (Fahrt aus der Nacht davor)", "05.55 Uhr", "25 Minuten später"],
    ["Letzte Abfahrt", "22.10 Uhr", "18.50 Uhr", "200 Minuten früher"],
  ]);
  assert.deepEqual(await page.locator(".day[data-day=weekday] .figure").allInnerTexts(), ["41", "32"]);
  assert.deepEqual((await page.locator(".graphic .time").allInnerTexts()).filter((text) => text.includes("davor")).map(flat), ["erste um 05.30 Uhr (Fahrt aus der Nacht davor)"]);
});

test("changes stand by line, losses first, with old and new time", async () => {
  await open("/g/9001/", 1100);
  assert.deepEqual(await page.locator(".events summary").allInnerTexts(), [
    "Linie 999, Testbus: 3 Einträge",
    "Linie 998, Testbus: 1 Eintrag",
    "Linie N7, Nachtbus Beispiel: 1 Eintrag",
  ]);
  assert.equal(await page.locator(".changes details[open]").count(), 0);
  await page.locator(".events summary").last().press("Enter");
  assert.equal(flat(await page.locator(".events li").last().innerText()), "Fährt nur an 1 von 50 Tagen Testwil, Post, Samstag");
  await page.locator(".events summary").first().press("Enter");
  assert.match(await page.locator(".events li").first().innerText(), /^Fahrt fällt weg\n+Testwil, Post, Montag bis Freitag, an 250 von 250 Tagen/);
  assert.equal(await page.locator(".unexplained").innerText(), "Welche einzelnen Fahrten wegfallen oder neu sind, zeigen wir noch nicht.");
  assert.equal(await page.locator(".unexplained button").count(), 0);
});

const flat = (text: string) => text.replace(/\s+/g, " ").trim();

async function rowsOf(list: string): Promise<string[][]> {
  return page.locator(list).evaluateAll((all) =>
    all.map((row) =>
      [row.querySelector(".name"), row.querySelector(".row-state"), ...row.querySelectorAll(".row-days .half")].map((part) => {
        const copy = part?.cloneNode(true) as HTMLElement | undefined;
        copy?.querySelectorAll(".hidden").forEach((hidden) => hidden.remove());
        return copy?.textContent?.replace(/\s+/g, " ").trim() ?? "";
      }),
    ),
  );
}

test("a page can say changed without a single named event", async () => {
  await open("/g/9009/");
  assert.equal(await page.locator(".statement").innerText(), "Rätselwil, Post: 2 Abfahrten mehr pro Tag");
  assert.equal(await page.locator(".events details").count(), 0);
  assert.equal(
    flat(await page.locator(".events").innerText()),
    "Welche einzelnen Fahrten wegfallen oder neu sind, zeigen wir noch nicht.",
  );
  assert.deepEqual(await rowsOf(".by-line .row-list > li"), [["999", "", "Montag bis Freitag 29", "31 2 mehr", "Samstag 29", "29 gleich", "Sonntag 29", "29 gleich"]]);
  await open("/g/9010/");
  assert.equal(await page.locator(".statement").innerText(), "Fast gleich viele Abfahrten wie 2026");
  assert.match(await page.locator(".sentence").first().innerText(), /nicht gleich viele Montage oder Freitage haben\.$/);
  assert.equal(await page.locator(".events, .by-line > .list").count(), 0);
  assert.equal(flat(await page.locator(".by-line .same > summary").innerText()), "1 Linie, Unterschied kleiner als eine Abfahrt pro Tag");
});

test("stops come first, then lines, with what is gone and new in both", async () => {
  await open("/g/9001/");
  assert.equal(await page.locator(".statement").innerText(), "Nach Beispielstadt: 22 direkte Fahrten weniger pro Tag");
  assert.equal(flat(await page.locator(".main-statement .sentence").innerText()), "Von Montag bis Freitag sind es 18 statt 40. In ganz Testwil sind es 32 statt 41 Abfahrten.");
  assert.equal(
    flat(await page.locator(".sentence.more").innerText()),
    "Nicht mehr in Testwil: Linie 998 (14 pro Tag, Montag bis Freitag). Neu in Testwil: Linie N7 (11 pro Tag, Montag bis Freitag). Eine Gemeinde ist nicht mehr ohne Umsteigen erreichbar.",
  );
  assert.deepEqual(await page.locator(".by-line h4").allInnerTexts(), ["Weniger Abfahrten", "Mehr Abfahrten"]);
  assert.deepEqual(await rowsOf(".by-line .row-list > li"), [
    ["998", "Nicht mehr in Testwil", "Montag bis Freitag 14", "kein Angebot", "Samstag 7", "kein Angebot", "Sonntag 5", "kein Angebot"],
    ["999", "", "Montag bis Freitag 27", "21 6 weniger", "Samstag 12", "12 gleich", "Sonntag 8", "kein Angebot"],
    ["N7", "Neu in Testwil", "Montag bis Freitag kein Angebot", "11", "Samstag kein Angebot", "7", "Sonntag kein Angebot", "kein Angebot"],
  ]);
  assert.match(await page.locator(".by-line").innerText(), /Eine Linie kann auch nur eine neue Nummer haben\./);
  assert.match(await page.locator(".by-stop").innerText(), /Eine Haltestelle zählt ganz zu der Gemeinde, in der ihr Mittelpunkt liegt\./);
  assert.deepEqual(await page.locator(".changes > div").evaluateAll((all) => all.map((one) => one.classList[0])), ["by-stop", "by-line", "events"]);
});

test("a list shows five rows and closes the sixth, and five rows need no group", async () => {
  await open("/g/9011/");
  const lists = await page.locator(".by-stop > .list").evaluateAll((all) =>
    all.map((list) => [list.querySelector("h4")?.textContent, ...[...list.querySelectorAll(":scope > .row-list .name")].map((name) => name.textContent?.trim().replace("Grosshalten, ", "")), list.querySelector(".rest > summary")?.textContent?.trim()]),
  );
  assert.deepEqual(lists, [
    ["Weniger Abfahrten", "Unterried/Prüfpark (Testwil)", "Alte Post", "Kirche", "Schule", "Mühle", "Eine weitere mit weniger Abfahrten"],
    ["Mehr Abfahrten", "Neue Post", "Bahnhof", undefined],
  ]);
  assert.equal(flat(await page.locator(".by-stop > .same > summary").innerText()), "Eine weitere Haltestelle, Unterschied kleiner als eine Abfahrt pro Tag");
  const years = await page.locator(".list, .same").evaluateAll((all) => all.map((one) => [...(one.querySelector(".row-years")?.children ?? [])].map((year) => year.textContent?.trim()).join(" ")));
  assert.deepEqual([...new Set(years)], ["2026 2027"]);

  await open("/g/9012/");
  assert.equal(await page.locator(".by-stop > .list").first().locator(":scope > .row-list > li").count(), 5);
  assert.equal(await page.locator(".by-stop > .list .rest").count(), 0);
});

test("on a phone a row shows its own day, all three if one goes the other way, on a desktop always all", async () => {
  const shown = (name: string) =>
    page.locator(".by-stop > .list > .row-list > li", { hasText: name }).evaluate((row) => [...row.querySelectorAll(".row-day")].filter((one) => one.checkVisibility({ contentVisibilityAuto: true })).map((one) => one.textContent));
  await open("/g/9011/");
  assert.deepEqual(await shown("Mühle"), ["Montag bis Freitag"]);
  assert.deepEqual(await shown("Kirche"), ["Montag bis Freitag", "Samstag", "Sonntag"]);
  const closed = page.locator(".by-stop > .list > .row-list > li", { hasText: "Mühle" }).locator("summary");
  assert.equal(await closed.innerText(), "Samstag und Sonntag");
  await closed.press("Enter");
  assert.deepEqual(await shown("Mühle"), ["Montag bis Freitag", "Samstag", "Sonntag"]);
  await open("/g/9011/", 1100);
  for (const name of ["Mühle", "Kirche"]) assert.deepEqual(await shown(name), ["Montag bis Freitag", "Samstag", "Sonntag"]);
  assert.equal(await page.locator(".other-days > summary:visible").count(), 0);
});

test("stops say what is gone, what is new and the old name, and the number opens the rows of that stop", async () => {
  await open("/g/9011/", 1100);
  const rows = await rowsOf(".by-stop > .list > .row-list > li");
  assert.deepEqual(rows.filter(([, state]) => state).map(([name, state]) => [name, state]), [
    ["Grosshalten, Alte Post", "Keine Abfahrten mehr"],
    ["Grosshalten, Neue Post", "Neu mit Abfahrten"],
  ]);
  assert.equal(await page.getByText("früher Grosshalten, Schulhaus", { exact: true }).count(), 1);
  assert.equal(await page.getByText(/^früher /).count(), 1);
  for (const [name, year, count, stop] of [["Schule", 2026, 10, "Schulhaus"], ["Schule", 2027, 6, "Schule"]] as const) {
    await page.getByRole("button", { name: `Haltestelle Grosshalten, ${name}, Abfahrten pro Tag ${count}, ${year}, Montag bis Freitag, Quelle zeigen` }).click();
    await page.locator(".evidence tbody tr").first().waitFor();
    assert.deepEqual(await page.locator('.evidence td[data-name="Haltestelle"]').allInnerTexts(), Array(count).fill(`Grosshalten, ${stop}`));
  }
});

test("direct connections show trips per day by the same rule, and use the width of a desktop", async () => {
  await open("/g/9001/", 1100);
  assert.deepEqual(await page.locator(".destinations h3").allInnerTexts(), ["Weniger direkte Fahrten", "Mehr direkte Fahrten", "Nicht vergleichbar"]);
  assert.equal(flat(await page.locator(".destinations > .linked > details > summary").innerText()), "Eine Gemeinde");
  await page.locator(".destinations > .linked > details > summary").click();
  assert.deepEqual((await rowsOf(".destinations > .linked .row-list > li")).map((row) => row.slice(0, 4)), [["Weiterfahrt", "", "Montag bis Freitag 8", "14 nicht vergleichbar"]]);
  assert.deepEqual(await rowsOf(".destinations > .list > .row-list > li"), [
    ["Beispielstadt", "", "Montag bis Freitag 40", "18 22 weniger", "Samstag 20", "20 gleich", "Sonntag 12", "15 3 mehr"],
    ["Musterberg", "", "Montag bis Freitag 12", "nicht direkt", "Samstag 8", "nicht direkt", "Sonntag 6", "nicht direkt"],
    ["Neuheim am Test", "", "Montag bis Freitag nicht direkt", "5", "Samstag nicht direkt", "nicht direkt", "Sonntag nicht direkt", "nicht direkt"],
  ]);
  assert.equal(flat(await page.locator(".destinations > .same > summary").innerText()), "Eine weitere Gemeinde, Unterschied kleiner als eine Fahrt pro Tag");
  await page.locator(".destinations > .same > summary").click();
  assert.deepEqual((await rowsOf(".destinations > .same .row-list > li")).map((row) => row.slice(0, 4)), [["Gleichwil", "", "Montag bis Freitag 10", "10 gleich"]]);
  const [right, middle] = await page.locator(".destinations .row-difference").first().evaluate((one) => [one.getBoundingClientRect().right, innerWidth / 2]);
  assert.ok(right! > middle! + 150, `${right}`);
});

test("the look back starts with the line that was not in the draft and names no line twice", async () => {
  await open("/g/9002/");
  assert.equal(flat(await page.locator(".look-back h2").innerText()), "Im Entwurf fehlte eine Linie, die 2027 fährt");
  const text = flat(await page.locator(".look-back").innerText());
  assert.match(text, /Nicht enthalten im Entwurf vom 1\. Juni 2026: Linie 7\. Ob sie/);
  assert.equal(text.match(/Linie 7\b/g)?.length, 1);
  assert.match(text, /Im Entwurf, Fahrten können fehlen: Linie 999\./);
});

test("a line that is missing in the data is never called gone", async () => {
  await open("/g/9004/");
  assert.doesNotMatch(await page.locator("main").innerText(), /Nicht mehr in/);
  const rows = await rowsOf(".by-line .row-list > li");
  assert.deepEqual(rows.find(([name]) => name === "S99")?.slice(0, 4), ["S99", "", "Montag bis Freitag 14", "nicht in den Daten"]);
  assert.deepEqual(rows.find(([name]) => name === "S99")?.slice(4, 6), ["Samstag 14", "unbekannt"]);
});

test("in an open draft the line numbers show both values, no difference, by number", async () => {
  await open("/g/9007/");
  assert.match(flat(await page.locator(".sentence.more").innerText()), /^Im Entwurf nicht in Entwurfingen: Linie 998 \(\d+ pro Tag, Montag bis Freitag\)\.$/);
  const rows = await rowsOf(".by-line .row-list > li");
  assert.deepEqual(rows.map(([name, state]) => [name, state]), [["5", ""], ["998", "Im Entwurf nicht in Entwurfingen"], ["999", ""]]);
  assert.equal(await page.locator(".destinations .intro").innerText(), "Gemeinden, die ohne Umsteigen erreichbar sind, mit den direkten Fahrten pro Tag. Im Entwurf können Fahrten fehlen.");
  assert.equal(await page.locator(".open-places").count(), 0);
  assert.deepEqual((await rowsOf(".destinations .row-list > li")).map((row) => row.slice(0, 4)), [
    ["Beispielstadt", "", "Montag bis Freitag 20", "25"],
    ["Musterberg", "", "Montag bis Freitag 30", "10"],
  ]);
  for (const block of [".by-stop", ".by-line", ".destinations"]) {
    assert.equal(await page.locator(`${block} .list`).count(), 1);
    assert.equal(await page.locator(`${block} .row-difference, ${block} h4`).count(), 0);
    assert.doesNotMatch(await page.locator(block).innerText(), /\b(mehr|weniger|gleich|neu in|neu mit)\b/i);
    assert.match(await page.locator(`${block} .row-years`).innerText(), /Entwurf, nicht bestätigt/);
  }
});

test("a page without changes lists its lines without speaking of changes", async () => {
  await open("/g/9003/");
  assert.equal(await page.locator(".changes h2").innerText(), "Haltestellen und Linien");
  assert.equal(flat(await page.locator(".by-line .same > summary").innerText()), "3 Linien, Unterschied kleiner als eine Abfahrt pro Tag");
  await open("/g/9006/");
  assert.equal(await page.locator(".changes").count(), 0);
});

test("the number of a line opens only the source rows of that line", async () => {
  await open("/g/9001/", 1100);
  await page.getByRole("button", { name: "Linie 998, Abfahrten pro Tag 14, 2026, Montag bis Freitag, Quelle zeigen" }).click();
  await page.locator(".evidence tbody tr").first().waitFor();
  assert.match(await page.locator(".evidence").innerText(), /^Linie 998, Abfahrten pro Tag 14, 2026, Montag bis Freitag\n+14 Quellenzeilen/);
  assert.deepEqual([...new Set(await page.locator('.evidence td[data-name="Linie"]').allInnerTexts())], ["998"]);
});

test("every page with a drawing explains how departures are counted and names the holidays", () => {
  for (const { bfs_nr, name } of PLACES.filter(({ bfs_nr }) => bfs_nr !== 9006)) {
    const text = flat(visibleText(`/g/${bfs_nr}/`));
    assert.ok(text.includes(`Gezählt wird jede Abfahrt an jeder Haltestelle in ${name}. Ein Bus, der hier an drei Haltestellen hält, zählt dreimal.`), name);
    assert.equal(text.split("Feiertage sind nicht enthalten, ausser sie fallen auf einen Sonntag.").length, 3, name);
  }
});

test("every open line appears by name with its reason", async () => {
  await open("/g/9004/");
  const text = await page.locator(".coverage").innerText();
  assert.match(text, /^0 von 2 Linien sicher zugeordnet/);
  assert.match(text, /999\s+Testbus\s+Zuordnung unsicher/);
  assert.match(text, /S99\s+Testbahn\s+nicht in den Daten/);
});

const coverageRows = () => page.locator(".coverage li").evaluateAll((all) => all.map((row) => [...row.children].map((part) => part.textContent?.replace(/\s+/g, " ").trim())));

test("in a final comparison lines with the same operator and reason share a row, in a draft each has its own", async () => {
  await open("/g/9009/");
  assert.deepEqual(await coverageRows(), [
    ["7", "Testbus", "Zuordnung unsicher, hier nur zum Aussteigen"],
    ["20", "Testbus", "neu in den Daten, hier nur zum Aussteigen"],
    ["999", "Testbus", "Zuordnung unsicher"],
    ["S1", "Testbahn", "Zuordnung unsicher, hier nur zum Aussteigen"],
  ]);
  await open("/g/9004/");
  assert.deepEqual(await coverageRows(), [
    ["999", "Testbus", "Zuordnung unsicher"],
    ["S99", "Testbahn", "nicht in den Daten"],
  ]);
  await open("/g/9007/");
  assert.match(await page.locator(".coverage").innerText(), /^0 von 4 Linien verglichen/);
  assert.deepEqual(await coverageRows(), [
    ["5", "Testbus", "neu in den Daten, nicht bestätigt"],
    ["6", "Testbus", "neu in den Daten, nicht bestätigt"],
    ["998", "Testbus", "nicht im Entwurf, wie in früheren Jahren"],
    ["999", "Testbus", "im Entwurf, Fahrten können fehlen"],
  ]);
});

test("only a final comparison whose open lines are all uncertain or new closes them in one group", async () => {
  const closed: [number, string][] = [];
  for (const { bfs_nr } of PLACES) {
    await open(`/g/${bfs_nr}/`);
    if (await page.locator(".coverage details").count()) closed.push([bfs_nr, flat(await page.locator(".coverage summary").innerText())]);
  }
  assert.deepEqual(closed, [
    [9001, "Alle Linien sind gezählt. Eine davon können wir keiner alten Linie sicher zuordnen."],
    [9009, "Alle Linien sind gezählt. 4 davon können wir keiner alten Linie sicher zuordnen."],
  ]);
  await open("/g/9001/");
  assert.ok(await page.locator(".coverage li").isHidden());
  assert.deepEqual(await coverageRows(), [["N7", "Nachtbus Beispiel", "neu in den Daten"]]);
});

test("a final comparison shows what changes first, a draft its coverage", async () => {
  const blocks = () => page.locator(".graphic, .changes, .look-back, .coverage, .numbers, .destinations").evaluateAll((all) => all.map((one) => one.classList[0]));
  for (const width of [360, 1100]) {
    await open("/g/9001/", width);
    assert.deepEqual(await blocks(), ["graphic", "changes", "look-back", "coverage", "numbers", "destinations"]);
    await open("/g/9007/", width);
    assert.deepEqual(await blocks(), ["graphic", "coverage", "changes", "numbers", "destinations"]);
  }
});

test("every number opens its source rows with the keyboard", async () => {
  for (const { bfs_nr } of PLACES.filter(({ bfs_nr }) => bfs_nr !== 9006)) {
    await open(`/g/${bfs_nr}/`, 1100);
    await page.evaluate(() => document.querySelectorAll("details").forEach((group) => (group.open = true)));
    const buttons = page.locator("button.num:visible");
    const count = await buttons.count();
    assert.ok(count >= 6);
    assert.equal(await page.locator("span.num").count(), 0);
    for (let position = 0; position < count; position += 1) {
      const button = buttons.nth(position);
      await button.focus();
      await page.keyboard.press("Enter");
      await page.locator(".evidence tbody tr").first().waitFor();
      assert.equal(await page.locator(".evidence").count(), 1);
      assert.equal(await button.getAttribute("aria-expanded"), "true");
      assert.ok(await button.evaluate((one) => one === document.activeElement));
    }
    await page.getByRole("button", { name: "Schliessen" }).press("Enter");
    assert.equal(await page.locator(".evidence").count(), 0);
    assert.ok(await buttons.last().evaluate((one) => one === document.activeElement));
  }
});

test("a number shows its own rows, and long lists come in parts", async () => {
  await open("/g/9001/", 1100);
  await page.getByRole("button", { name: "Letzte Abfahrt 22.10 Uhr, 2026, Montag bis Freitag, Quelle zeigen" }).click();
  const cells = page.locator(".evidence tbody td");
  await cells.first().waitFor();
  assert.deepEqual((await cells.allInnerTexts()).filter((_, position) => position !== 1), ["erfunden-2026.zip", "999", "Testwil, Post", "22.10 Uhr", "250"]);
  await open("/g/9011/", 1100);
  await page.locator(".numbers button.num").first().click();
  await page.locator(".evidence tbody tr").first().waitFor();
  assert.match(await page.locator(".evidence").innerText(), /^Abfahrten pro Tag 121, 2026, Montag bis Freitag\n+50 von 121 Quellenzeilen/);
  await page.getByRole("button", { name: "Weitere Zeilen zeigen" }).click();
  assert.equal(await page.locator(".evidence tbody tr").count(), 100);
});

test("source rows that do not load say so and can be loaded again", async () => {
  await open("/g/9001/", 1100);
  await page.route("**/evidence/*.json", (route) => route.abort());
  await page.locator(".numbers button.num").first().click();
  const alert = page.getByRole("alert");
  await alert.waitFor();
  assert.equal((await alert.innerText()).replace(/\s+/g, " "), "Die Quellenzeilen konnten nicht geladen werden Die Zahl ist davon nicht betroffen.");
  await page.unroute("**/evidence/*.json");
  await page.getByRole("button", { name: "Nochmals laden" }).click();
  await page.locator(".evidence tbody tr").first().waitFor();
});

test("the switch shows one day type at a time below 1064 px", async () => {
  await open("/g/9001/");
  const shown = () => page.locator(".day").evaluateAll((all) => all.filter((one) => one.getClientRects().length > 0).map((one) => (one as HTMLElement).dataset["day"]));
  assert.deepEqual(await shown(), ["weekday"]);
  await page.getByRole("radio", { name: "Montag bis Freitag" }).focus();
  await page.keyboard.press("ArrowRight");
  assert.deepEqual(await shown(), ["saturday"]);
  await page.setViewportSize({ width: 1064, height: 740 });
  assert.deepEqual(await shown(), ["weekday", "saturday", "sunday"]);
  assert.ok(await page.locator(".switch").isHidden());
});

test("search: keyboard, former names, no match and empty field", async () => {
  const status = async () => (await page.locator(".search-status").innerText()).replace(/\s+/g, " ").trim();
  const field = page.getByRole("combobox");
  await open("/");
  await field.press("Enter");
  assert.equal(await status(), "Geben Sie eine Gemeinde ein Oder wählen Sie eine aus der Liste.");
  await field.fill("Bern");
  await page.locator(".search-status", { hasNotText: "geladen" }).waitFor();
  assert.equal(await status(), "«Bern» ist nicht in der Liste Suchen Sie eine Gemeinde oder eine Haltestelle in der Schweiz.");
  await field.fill("alt-testwil");
  assert.equal(await page.getByRole("option").count(), 2);
  assert.equal(await status(), "");
  await field.press("Escape");
  assert.equal(await page.getByRole("option").count(), 0);
  assert.equal(await field.inputValue(), "alt-testwil");
  await field.fill("hinterpruefikon");
  assert.equal(await page.getByRole("option", { name: "Gleichwil Thurgau Hinterprüfikon gehört heute zu Gleichwil" }).count(), 1);
  await field.press("ArrowDown");
  assert.equal(await field.getAttribute("aria-activedescendant"), "vorschlag-0");
  await field.press("Enter");
  await page.waitForURL("**/#9002");
});

test("print shows all day types, open groups and no controls", async () => {
  await open("/g/9001/");
  await page.emulateMedia({ media: "print" });
  await page.evaluate(() => dispatchEvent(new Event("beforeprint")));
  assert.equal(await page.locator(".day:visible").count(), 3);
  assert.equal(await page.locator(".site-header nav:visible, .switch:visible").count(), 0);
  assert.equal(await page.locator("details:not([open])").count(), 0);
  for (const part of [".statement", ".coverage", ".look-back", ".site-footer"]) assert.ok(await page.locator(part).first().isVisible(), part);
  await page.evaluate(() => dispatchEvent(new Event("afterprint")));
  assert.equal(await page.locator("details[open]").count(), 0);
  await page.emulateMedia({ media: null });
});

test("the figures on «So funktioniert es» stand in the audit", () => {
  const audit = readFileSync(new URL("../../docs/data-audit-results.adoc", import.meta.url), "utf8");
  const text = visibleText("/so-funktioniert-es/").replaceAll("&nbsp;", " ");
  const story = text.slice(text.indexOf("Ostermundigen: warum"), text.indexOf("Was die Wörter bedeuten")).replace(/Entwurf, nicht bestätigt[\s\S]*?(?=31 von 80)/, "");
  const figures = [...story.matchAll(/\d[\d’]*(?: %)?/g)].map(([figure]) => figure);
  assert.ok(figures.length >= 15, figures.join(" "));
  for (const figure of new Set(figures)) {
    const english = figure.replaceAll("’", ",");
    assert.match(audit, new RegExp(`(?<![\\d,])${english}(?![\\d,]*\\d)`), figure);
  }
});

test("images are only the drawings and the page icon", () => {
  const images = readdirSync(out, { recursive: true, encoding: "utf8" }).filter((name) => /\.(png|jpe?g|gif|webp|avif|svg|ico|pdf)$/.test(name));
  assert.deepEqual(images.sort(), ["icon.svg", "karte.svg"]);
  for (const path of PAGES.slice(0, -1).filter((name) => name !== "/gibt-es-nicht/")) {
    const html = readFileSync(join(out, path, "index.html"), "utf8");
    const map = path === "/" ? ["canvas", "img"] : [];
    assert.deepEqual([...html.matchAll(/<(img|picture|video|canvas|iframe)\b/g)].map(([, tag]) => tag).sort(), map, path);
    for (const [tag] of html.matchAll(/<svg\b[^>]*>/g)) assert.match(tag, /class="drawing /, path);
  }
});

test("the evidence files are published unchanged", () => {
  const name = `${FOLDER.final}/evidence/9001.json`;
  assert.deepEqual(JSON.parse(readFileSync(join(out, "data", name), "utf8")), JSON.parse(JSON.stringify(files.get(name))));
  assert.ok(!existsSync(join(out, "data", FOLDER.final, "9001.departures.json")));
});
