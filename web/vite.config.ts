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
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
};

const DOCS_STATIC_FILES = new Set([
  "/config.js",
  "/favicon.ico",
  "/favicon-16x16.png",
  "/favicon-32x32.png",
  "/apple-touch-icon.png",
  "/android-chrome-192x192.png",
  "/android-chrome-512x512.png",
  "/site.webmanifest",
]);

/** Serve docs/config.js, favicons, and docs/photos/* during `vite dev` without duplicating them. */
function serveDocsAssets(): Plugin {
  return {
    name: "serve-docs-assets",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const urlPath = (req.url || "").split("?")[0];
        if (DOCS_STATIC_FILES.has(urlPath) || urlPath.startsWith("/photos/")) {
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

/** After a build, delete docs/assets/index-* files the new docs/index.html doesn't load.
 *  (emptyOutDir stays off so docs/config.js and docs/photos survive.) */
function pruneOldAssets(): Plugin {
  return {
    name: "prune-old-assets",
    apply: "build",
    closeBundle() {
      const assetsDir = path.join(docsDir, "assets");
      const html = fs.readFileSync(path.join(docsDir, "index.html"), "utf8");
      if (!fs.existsSync(assetsDir)) return;
      for (const f of fs.readdirSync(assetsDir)) {
        if (/^index-.+\.(js|css)$/.test(f) && !html.includes(`assets/${f}`)) {
          fs.unlinkSync(path.join(assetsDir, f));
        }
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), serveDocsAssets(), pruneOldAssets()],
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
