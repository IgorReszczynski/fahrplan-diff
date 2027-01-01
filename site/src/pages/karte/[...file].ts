import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { APIRoute, GetStaticPaths } from "astro";
import { country } from "../../lib/site.ts";

export const getStaticPaths = (() => country.files.map((file) => ({ params: { file } }))) satisfies GetStaticPaths;

export const GET: APIRoute = ({ params }) => new Response(readFileSync(join(country.root, params["file"] ?? ""), "utf8"), { headers: { "Content-Type": "application/json" } });
