import type { APIRoute } from "astro";
import tokens from "../styles/tokens.css?raw";
import { picture } from "../lib/picture.ts";
import { country } from "../lib/site.ts";

export const GET: APIRoute = () => new Response(picture(country, tokens), { headers: { "Content-Type": "image/svg+xml" } });
