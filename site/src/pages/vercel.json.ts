import type { APIRoute } from "astro";

const everywhere = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "geolocation=(self), camera=(), microphone=()",
  "Content-Security-Policy": "frame-ancestors 'none'",
};
const headers = (values: Record<string, string>) => Object.entries(values).map(([key, value]) => ({ key, value }));

export const GET: APIRoute = () =>
  new Response(
    JSON.stringify({
      headers: [
        { source: "/(.*)", headers: headers(everywhere) },
        { source: "/(.*)\\.topojson", headers: headers({ "Content-Type": "application/json" }) },
      ],
    }),
    { headers: { "Content-Type": "application/json" } },
  );
