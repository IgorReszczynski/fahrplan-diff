import { spawn } from "node:child_process";
import { createReadStream, existsSync, mkdirSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type BrowserContext } from "playwright-core";

export const SITE = fileURLToPath(new URL("..", import.meta.url));
export const WORK = join(tmpdir(), "fahrplan-diff-site-tests");
export const BUILDS = join(SITE, "node_modules", ".cache", "builds");
mkdirSync(WORK, { recursive: true });

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css",
  ".js": "text/javascript",
  ".json": "application/json",
  ".topojson": "application/json",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

export interface Served {
  url: string;
  close: () => Promise<void>;
}

export async function serve(root: string): Promise<Served> {
  const server: Server = createServer((request, response) => {
    const path = normalize(decodeURIComponent(new URL(request.url ?? "/", "http://127.0.0.1").pathname));
    let file = join(root, path);
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
    const found = file.startsWith(join(root, sep)) && existsSync(file);
    const target = found ? file : join(root, "404.html");
    response.writeHead(found ? 200 : 404, { "Content-Type": TYPES[extname(target)] ?? "application/octet-stream" });
    createReadStream(target).pipe(response);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
}

export function openBrowser(javaScriptEnabled = true, profile = "chrome-profile", deviceScaleFactor = 1, hasTouch = false): Promise<BrowserContext> {
  return chromium.launchPersistentContext(join(WORK, profile), {
    channel: "chrome",
    headless: true,
    javaScriptEnabled,
    deviceScaleFactor,
    hasTouch,
    viewport: { width: 360, height: 740 },
    args: [
      "--disable-features=OptimizationGuideModelDownloading,OptimizationHintsFetching,OptimizationTargetPrediction,OptimizationHints",
      "--disable-component-update",
      "--disable-background-networking",
    ],
  });
}

export interface Folders {
  data?: string;
  map?: string;
}

export function build({ data, map }: Folders, out: string, example: string, more: NodeJS.ProcessEnv = {}): Promise<{ code: number | null; output: string }> {
  const env: NodeJS.ProcessEnv = { ...process.env, FAHRPLAN_OUT: out, FAHRPLAN_EXAMPLE: example, ASTRO_TELEMETRY_DISABLED: "1" };
  for (const name of ["FAHRPLAN_DATA", "FAHRPLAN_MAP", "FAHRPLAN_PUBLIC", "FAHRPLAN_ADDRESS"]) delete env[name];
  Object.assign(env, more);
  if (data) env["FAHRPLAN_DATA"] = data;
  if (map) env["FAHRPLAN_MAP"] = map;
  return new Promise((done, fail) => {
    const run = spawn(process.execPath, [join(SITE, "node_modules/astro/bin/astro.mjs"), "build"], { cwd: SITE, env });
    let output = "";
    run.stdout.on("data", (chunk) => (output += chunk));
    run.stderr.on("data", (chunk) => (output += chunk));
    run.on("error", fail);
    run.on("close", (code) => done({ code, output }));
  });
}
