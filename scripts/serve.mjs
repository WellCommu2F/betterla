#!/usr/bin/env node
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

const args = process.argv.slice(2);
const getArg = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const port = Number(getArg("--port", process.env.PORT || 4173));
const base = normalizeBase(getArg("--base", "/"));
const dir = path.resolve(root, getArg("--dir", "dist"));

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

function normalizeBase(b) {
  if (!b || b === "/") return "/";
  return "/" + b.replace(/^\/+|\/+$/g, "") + "/";
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  let pathname = decodeURIComponent(url.pathname);
  if (base !== "/") {
    if (!pathname.startsWith(base)) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end(`Not found. This preview is mounted at ${base}`);
      return;
    }
    pathname = pathname.slice(base.length - 1);
  }
  if (pathname.endsWith("/")) pathname += "index.html";
  const file = path.normalize(path.join(dir, pathname));
  if (!file.startsWith(dir)) {
    res.writeHead(403).end("Forbidden");
    return;
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("Not found");
      return;
    }
    res.writeHead(200, {
      "content-type": MIME[path.extname(file)] || "application/octet-stream",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    res.end(data);
  });
});

server.listen(port, "127.0.0.1", () => {
  console.log(`预览：http://127.0.0.1:${port}${base === "/" ? "" : base.slice(0, -1) + "/"}`);
  console.log(`目录：${dir}`);
});
