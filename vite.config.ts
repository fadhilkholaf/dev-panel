import { readFileSync } from "node:fs";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The app name is defined once, in src-tauri/tauri.conf.json.
const tauriConfig = JSON.parse(
  readFileSync(new URL("./src-tauri/tauri.conf.json", import.meta.url), "utf8"),
) as { productName: string };

export default defineConfig({
  plugins: [
    react(),
    {
      name: "app-name",
      transformIndexHtml: (html) => html.replaceAll("%APP_NAME%", tauriConfig.productName),
    },
  ],
  define: { __APP_NAME__: JSON.stringify(tauriConfig.productName) },
  clearScreen: false,
  server: {
    host: "127.0.0.1",
    port: 1420,
    strictPort: true,
    watch: { ignored: ["**/src-tauri/**"] },
  },
  build: { target: "es2022", chunkSizeWarningLimit: 800 },
});
