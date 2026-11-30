#!/usr/bin/env node
// Run the Anki add-on test suite against the local Anki installation.
//
// The tests need Anki's bundled packages (anki + aqt + pywin32) but must never
// touch the user's real collection: every test creates a throw-away collection
// in a temp directory.
//
//   node scripts/test-anki.mjs
//   ANKI_HOME="C:/Program Files/Anki" node scripts/test-anki.mjs
//
// Exit codes: 0 = passed (or Anki not installed, reported as skipped),
//             1 = failures, 2 = environment problem.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function findAnkiHome() {
  const candidates = [
    process.env.ANKI_HOME,
    "D:/Anki",
    "C:/Program Files/Anki",
    "/Applications/Anki.app/Contents/Resources",
    path.join(process.env.HOME || "", ".local/share/Anki2"),
  ].filter(Boolean);
  for (const dir of candidates) {
    if (dir && fs.existsSync(path.join(dir, "app_packages"))) return dir;
  }
  return null;
}

const ankiHome = findAnkiHome();
if (!ankiHome) {
  console.log("SKIP 未找到 Anki 安装目录（app_packages）。");
  console.log("     设置 ANKI_HOME 指向 Anki 安装目录后重试，例如：");
  console.log('     ANKI_HOME="C:/Program Files/Anki" node scripts/test-anki.mjs');
  process.exit(0);
}

const appPackages = path.join(ankiHome, "app_packages");
const entries = [path.join(ROOT, "anki-addon"), appPackages];
// pywin32 ships a .pth that is ignored for PYTHONPATH entries, so its directories
// are added explicitly on Windows.
if (process.platform === "win32") {
  for (const sub of ["win32", path.join("win32", "lib"), "pythonwin"]) {
    const dir = path.join(appPackages, sub);
    if (fs.existsSync(dir)) entries.push(dir);
  }
}

const python = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const env = {
  ...process.env,
  PYTHONPATH: [...entries, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter),
  QT_QPA_PLATFORM: "offscreen",
  PYTHONIOENCODING: "utf-8",
};

console.log(`Anki:   ${ankiHome}`);
console.log(`Python: ${python}`);
console.log("Collection: 每个用例使用临时集合，不会触碰真实牌组\n");

const result = spawnSync(
  python,
  ["-m", "unittest", "discover", "-s", "anki-addon/tests", "-t", "anki-addon", "-v"],
  { cwd: ROOT, env, stdio: "inherit", shell: process.platform === "win32" }
);

if (result.error) {
  console.error(`无法启动 Python：${result.error.message}`);
  process.exit(2);
}
process.exit(result.status ?? 1);
