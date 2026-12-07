import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    // Same origin in development, so auth cookies never cross a CORS boundary.
    proxy: { "/api": "http://localhost:4100", "/cm": "http://localhost:4100", "/orgs": "http://localhost:4100", "/sources": "http://localhost:4100" },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["src/test-setup.ts"],
  },
});
