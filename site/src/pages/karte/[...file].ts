import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { APIRoute, GetStaticPaths } from "astro";
import { packChecked } from "../../lib/pack-checked.ts";
import { country } from "../../lib/site.ts";

export const getStaticPaths = (() => country.files.map((file) => ({ params: { file } }))) satisfies GetStaticPaths;

export const GET: APIRoute = ({ params }) => {
  const name = params["file"] ?? "";
  const text = name === "stops.json" ? JSON.stringify(country.stops) : readFileSync(join(country.root, name), "utf8");
  return new Response(name.startsWith("places/") ? packChecked(name, text) : text, { headers: { "Content-Type": "application/json" } });
};
