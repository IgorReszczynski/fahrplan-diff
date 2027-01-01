import type { APIRoute } from "astro";
import { country } from "../../lib/site.ts";

export const GET: APIRoute = () => new Response(JSON.stringify(country.network), { headers: { "Content-Type": "application/json" } });
