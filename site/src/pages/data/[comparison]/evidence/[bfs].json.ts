import { readFileSync } from "node:fs";
import type { APIRoute, GetStaticPaths } from "astro";
import { site } from "../../../../lib/site.ts";

export const getStaticPaths = (() =>
  site.comparisons.map(({ file, evidence }) => ({
    params: { comparison: file.timetables.comparison_id, bfs: String(file.municipality.bfs_nr) },
    props: { path: evidence.path },
  }))) satisfies GetStaticPaths;

export const GET: APIRoute<{ path: string }> = ({ props }) =>
  new Response(readFileSync(props.path, "utf8"), { headers: { "Content-Type": "application/json" } });
