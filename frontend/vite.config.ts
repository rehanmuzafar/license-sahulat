import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  base: "/",
  plugins: [react(), tailwindcss()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    // No data: URIs: the CSP allows fonts, images and scripts from 'self' only.
    assetsInlineLimit: 0,
    sourcemap: false,
    // The 3D scene (three.js) is ~1 MB but lazy-loaded after the page is usable.
    chunkSizeWarningLimit: 1200,
  },
  // `npm run preview` sends the same CSP as nginx, to catch CSP breakage before deploying.
  preview: {
    headers: { "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'" },
    proxy: { "/api": "http://127.0.0.1:8000" },
  },
  server: {
    // `make dev`: the API runs on :8000, the page on :5173.
    proxy: { "/api": "http://127.0.0.1:8000" },
  },
});
