/// <reference types="vitest/config" />
import fs from "node:fs";
import path from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

const docsDir = path.resolve(__dirname, "../docs");

const MIME: Record<string, string> = {
  ".js": "application/javascript; charset=utf-8",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
};

/** Serve docs/config.js and docs/photos/* during `vite dev` without duplicating them. */
function serveDocsAssets(): Plugin {
  return {
    name: "serve-docs-assets",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const urlPath = (req.url || "").split("?")[0];
        if (urlPath === "/config.js" || urlPath.startsWith("/photos/")) {
          const filePath = path.resolve(docsDir, "." + decodeURIComponent(urlPath));
          if (filePath.startsWith(docsDir) && fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
            const ext = path.extname(filePath).toLowerCase();
            res.setHeader("Content-Type", MIME[ext] || "application/octet-stream");
            fs.createReadStream(filePath).pipe(res);
            return;
          }
        }
        next();
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), serveDocsAssets()],
  base: "./",
  publicDir: false,
  build: {
    outDir: "../docs",
    emptyOutDir: false,
  },
  test: {
    environment: "jsdom",
  },
});
