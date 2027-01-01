import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { inventedFiles, write } from "./invented.ts";
import { inventedMap } from "./invented-map.ts";
import { BUILDS, build, openBrowser, serve } from "./support.ts";

test("without a script the map is a picture with the list by canton and its sources, and no control stands there dead", async () => {
  const root = join(BUILDS, "noscript");
  const out = join(root, "out");
  const result = await build({ data: write(join(root, "data"), inventedFiles()), map: write(join(root, "map"), inventedMap()) }, out, "9001");
  assert.equal(result.code, 0, result.output);
  const served = await serve(out);
  const browser = await openBrowser(false, "noscript");
  try {
    const page = await browser.newPage();
    await page.goto(served.url);
    assert.equal(await page.locator(":is(button, input, select, canvas):visible").count(), 0);
    assert.ok(await page.locator(".map-picture").evaluate((one: HTMLImageElement) => one.checkVisibility() && one.naturalWidth > 0));
    assert.match(await page.locator(".map-foot").innerText(), /opentransportdata\.swiss · ©swisstopo/);
    await page.locator(".cantons summary", { hasText: "Graubünden" }).click();
    assert.ok(await page.locator(".cantons li", { hasText: "Ohnehalt" }).isVisible());
    await page.getByRole("link", { name: "Hilfe" }).click();
    await page.getByRole("heading", { name: "So zählen wir" }).waitFor();
  } finally {
    await browser.close();
    await served.close();
    rmSync(root, { recursive: true, force: true });
  }
});
