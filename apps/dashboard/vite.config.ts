import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  build: { target: "es2022", sourcemap: true, chunkSizeWarningLimit: 600 },
  server: { port: 5173 },
  preview: { port: 4173 },
});
