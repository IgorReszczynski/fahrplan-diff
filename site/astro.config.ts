import { defineConfig } from "astro/config";

export default defineConfig({
  output: "static",
  outDir: process.env["FAHRPLAN_OUT"] ?? "dist",
  trailingSlash: "always",
  devToolbar: { enabled: false },
  build: { inlineStylesheets: "never" },
  vite: { build: { assetsInlineLimit: 0 } },
});
