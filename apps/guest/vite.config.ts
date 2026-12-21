import preact from "@preact/preset-vite";
import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";
import { checkProductionApiUrl } from "./src/apiUrl.ts";

export default defineConfig(({ command, mode }) => {
  // `vite build` must not ship the dev default (a loopback address no guest can reach); dev, preview and tests are unchanged.
  if (command === "build") checkProductionApiUrl(loadEnv(mode, process.cwd(), "VITE_").VITE_API_URL);
  return {
    plugins: [preact()],
    server: { host: "localhost", port: 5173, strictPort: true },
    preview: { host: "localhost", port: 4173, strictPort: true },
    test: {
      environment: "jsdom",
      setupFiles: ["./src/test-setup.ts"],
    },
  };
});
