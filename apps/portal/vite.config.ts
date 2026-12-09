import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
export default defineConfig({
  server: {
    host: "127.0.0.1", port: 5173,
    proxy: { "/api": { target: "http://127.0.0.1:4100", changeOrigin: true } },
  },
  build: {
    rollupOptions: {
      // Operator portal (/) and the public customer page (/estimar/?empresa=<operação>).
      input: {
        portal: fileURLToPath(new URL("./index.html", import.meta.url)),
        estimar: fileURLToPath(new URL("./estimar/index.html", import.meta.url)),
      },
    },
  },
});
