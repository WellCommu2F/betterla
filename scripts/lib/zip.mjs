import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { unzipSync } from "fflate";

const MAX_ENTRIES = 5000;
const MAX_BYTES = 200 * 1024 * 1024;

export function extractZipToTemp(zipFile, { prefix = "betterla-import-" } = {}) {
  const buf = fs.readFileSync(zipFile);
  const entries = unzipSync(new Uint8Array(buf), {
    filter(file) {
      return !file.name.endsWith("/");
    },
  });
  const names = Object.keys(entries);
  if (names.length > MAX_ENTRIES) throw new Error(`ZIP 条目过多（${names.length}）`);
  let total = 0;
  for (const name of names) {
    total += entries[name].length;
    if (total > MAX_BYTES) throw new Error("ZIP 解压后超过 200MB 限制");
    if (
      name.startsWith("/") ||
      name.includes("\\") ||
      name.split("/").some((p) => p === ".." || p === "") ||
      /^[a-zA-Z]:/.test(name)
    ) {
      throw new Error(`ZIP 含不安全路径: ${name}`);
    }
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  for (const [name, data] of Object.entries(entries)) {
    const target = path.join(dir, ...name.split("/"));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, Buffer.from(data));
  }
  // The author may zip a single enclosing folder. Find the shallowest manifest.
  const candidates = [];
  const walk = (d, depth) => {
    if (depth > 3) return;
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(path.join(d, entry.name), depth + 1);
      else if (entry.name === "manifest.json") candidates.push(d);
    }
  };
  walk(dir, 0);
  if (!candidates.length) {
    throw new Error("ZIP 中未找到 manifest.json");
  }
  candidates.sort((a, b) => a.length - b.length);
  return { dir: candidates[0], tempRoot: dir };
}

export function cleanupTemp(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // best effort; temp dirs are safe to leave behind
  }
}
