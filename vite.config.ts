import { defineConfig } from "vite";

// GitHub Pages serves the site under /<repository>/
export default defineConfig({
  base: "./",
  worker: { format: "es" },
  build: { target: "es2022" },
});
