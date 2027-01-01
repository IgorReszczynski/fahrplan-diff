import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { inventedFiles, write } from "./invented.ts";
import { inventedMap } from "./invented-map.ts";
import { BUILDS, build, openBrowser, serve } from "./support.ts";

test("without a script the page shows statement, coverage, sources and all three drawings", async () => {
  const root = join(BUILDS, "noscript");
  const out = join(root, "out");
  const result = await build({ data: write(join(root, "data"), inventedFiles()), map: write(join(root, "map"), inventedMap()) }, out, "9001");
  assert.equal(result.code, 0, result.output);
  const served = await serve(out);
  const browser = await openBrowser(false, "noscript");
  try {
    const page = await browser.newPage();
    await page.goto(`${served.url}/g/9001/`);
    assert.equal(await page.locator(".day:visible").count(), 3);
    assert.equal(await page.locator(".day h3:visible").count(), 3);
    assert.ok(await page.locator(".switch").isHidden());
    for (const part of [".statement", ".coverage", ".look-back", ".numbers table", ".site-footer"]) assert.ok(await page.locator(part).first().isVisible(), part);
    assert.equal(await page.locator("button").count(), 0);
    const link = page.getByRole("link", { name: "Alle Quellenzeilen dieser Seite als Datei" });
    const response = await page.request.get(served.url + (await link.getAttribute("href")));
    assert.equal(response.status(), 200);
    await page.goto(served.url);
    for (const part of [".search", ".map-canvas", ".map-buttons", ".map .switch", ".direct", ".place-empty"]) assert.ok(await page.locator(part).isHidden(), part);
    assert.ok(await page.locator(".map-picture").isVisible());
    assert.ok(await page.locator(".map-credit").isVisible());
    await page.locator(".cantons summary", { hasText: "Graubünden" }).click();
    assert.ok(await page.locator(".cantons li", { hasText: "Ohnehalt" }).isVisible());
    await page.locator(".all").getByRole("link", { name: "Gleichwil" }).click();
    await page.waitForURL("**/g/9002/");
  } finally {
    await browser.close();
    await served.close();
    rmSync(root, { recursive: true, force: true });
  }
});
