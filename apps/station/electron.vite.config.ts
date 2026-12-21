import react from "@vitejs/plugin-react";
import { defineConfig } from "electron-vite";

/**
 * The workspace packages (@servision/*) ship TypeScript source, which Electron cannot load from
 * node_modules, so they are bundled; real npm dependencies stay external.
 */
const WORKSPACE_PACKAGES = ["@servision/api-client", "@servision/domain", "@servision/fiscal"];

export default defineConfig({
  main: {
    build: {
      externalizeDeps: { exclude: WORKSPACE_PACKAGES },
      // node:sqlite is a prefix-only built-in; make sure the bundler leaves it alone.
      rolldownOptions: { external: ["node:sqlite"] },
    },
  },
  preload: {
    build: {
      externalizeDeps: false,
      // A sandboxed preload cannot be an ES module.
      rolldownOptions: { output: { format: "cjs", entryFileNames: "index.cjs" } },
    },
  },
  renderer: {
    base: "./",
    plugins: [react()],
    // The guest page owns 5173; keep the station's dev server elsewhere.
    server: { host: "localhost", port: 5199, strictPort: true },
  },
});
