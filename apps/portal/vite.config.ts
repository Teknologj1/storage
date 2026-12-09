import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
export default defineConfig({
  server: {
    host: "127.0.0.1", port: 5173,
    proxy: { "/api": { target: "http://127.0.0.1:4100", changeOrigin: true } },
  },
  build: {
    rollupOptions: {
      // Sales page (/), public customer page (/estimar/) and team portal (/equipe/).
      input: {
        site: fileURLToPath(new URL("./index.html", import.meta.url)),
        equipe: fileURLToPath(new URL("./equipe/index.html", import.meta.url)),
        estimar: fileURLToPath(new URL("./estimar/index.html", import.meta.url)),
      },
    },
  },
});
