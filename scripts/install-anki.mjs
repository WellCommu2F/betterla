#!/usr/bin/env node
/**
 * 把插件装进本机 Anki 的 addons21 目录，并保证不打扰已有插件。
 *
 * 安全边界：
 * - 只写 addons21/<id>/ 这一个子目录，绝不触碰其它插件目录；
 * - 已安装时只覆盖 4 个代码文件，保留用户的 config.json（路径、日额度等）与 meta.json 的禁用状态；
 * - id 可用 --id 覆盖，避免与将来的 AnkiWeb 插件撞号。
 *
 * 用法：
 *   node scripts/install-anki.mjs            # 安装/更新
 *   node scripts/install-anki.mjs --id 123  # 指定目录名
 *   node scripts/install-anki.mjs --print    # 只打印目标路径
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("../", import.meta.url)));
const SRC = join(ROOT, "anki-addon", "betterla_importer");
const FILES = ["__init__.py", "core.py", "gui.py"];
const ADDON_NAME = "BetterLA 选择导入";

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : fallback;
}

function addonsDir() {
  if (process.env.ANKI_ADDONS) return process.env.ANKI_ADDONS;
  const home = homedir();
  const candidates = [
    process.env.APPDATA ? join(process.env.APPDATA, "Anki2", "addons21") : null,
    join(home, "Library", "Application Support", "Anki2", "addons21"),
    join(home, ".local", "share", "Anki2", "addons21"),
    join(home, ".var", "app", "net.ankiweb.Anki", "data", "Anki2", "addons21"),
  ].filter(Boolean);
  return candidates.find((p) => existsSync(p)) || candidates[0];
}

const base = addonsDir();
const id = arg("id", process.env.BETTERLA_ADDON_ID || "2026113015");
const target = join(base, id);

if (process.argv.includes("--print")) {
  console.log(target);
  process.exit(0);
}

if (!existsSync(base)) {
  console.error(`找不到 Anki 插件目录：${base}`);
  console.error("请先启动过一次 Anki，或用 ANKI_ADDONS=/path/to/addons21 指定。");
  process.exit(1);
}

const firstInstall = !existsSync(target);
mkdirSync(target, { recursive: true });

// 保留用户已有配置：路径、每日额度这些是本地状态，不该被升级冲掉。
const userConfigPath = join(target, "config.json");
let userConfig = null;
if (existsSync(userConfigPath)) {
  try {
    userConfig = JSON.parse(readFileSync(userConfigPath, "utf8"));
  } catch {
    console.warn("现有 config.json 解析失败，将用默认配置覆盖。");
  }
}

for (const name of FILES) {
  writeFileSync(join(target, name), readFileSync(join(SRC, name), "utf8").replace(/\r\n/g, "\n"), "utf8");
}

const defaults = JSON.parse(readFileSync(join(SRC, "config.json"), "utf8"));
writeFileSync(
  userConfigPath,
  JSON.stringify({ ...defaults, ...(userConfig || {}) }, null, 2) + "\n",
  "utf8",
);

const metaPath = join(target, "meta.json");
let meta = {};
if (existsSync(metaPath)) {
  try {
    meta = JSON.parse(readFileSync(metaPath, "utf8"));
  } catch {
    meta = {};
  }
}
writeFileSync(
  metaPath,
  JSON.stringify({ ...meta, name: ADDON_NAME, mod: Math.floor(Date.now() / 1000), disabled: meta.disabled ?? false }, null, 2) + "\n",
  "utf8",
);

console.log(`${firstInstall ? "已安装" : "已更新"}：${target}`);
console.log(`菜单：工具 → BetterLA 选择导入…（重启 Anki 生效）`);
if (!firstInstall) console.log("已保留原有 config.json 与启用/禁用状态。");
