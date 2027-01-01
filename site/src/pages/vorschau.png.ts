import type { APIRoute } from "astro";
import { sharePicture } from "../lib/share-picture.ts";
import { country } from "../lib/site.ts";
import tokens from "../styles/tokens.css?raw";

export const GET: APIRoute = async () => new Response(await sharePicture(country, tokens), { headers: { "Content-Type": "image/png" } });
