import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  root: "web",
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./web", import.meta.url)) },
  },
  server: {
    port: 5173,
    // WAGGLE_SERVER_PORT points the UI at a server on another port, e.g. to
    // run a second checkout alongside the first.
    proxy: {
      "/ws": { target: `ws://127.0.0.1:${process.env.WAGGLE_SERVER_PORT ?? 8787}`, ws: true },
      "/api": `http://127.0.0.1:${process.env.WAGGLE_SERVER_PORT ?? 8787}`,
    },
  },
});
