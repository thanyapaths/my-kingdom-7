import { defineConfig } from "vite";

export default defineConfig({
  envDir: "../../", // one .env for the whole monorepo; only VITE_* reaches the browser
  server: { port: 5173 },
  build: { target: "es2022", chunkSizeWarningLimit: 4000 },
});
