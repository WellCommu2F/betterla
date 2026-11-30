#!/usr/bin/env node
/**
 * 把 anki-addon/betterla_importer 打包成可双击安装的 .ankiaddon。
 *
 * 包内结构必须扁平（__init__.py 位于压缩包根目录），否则 Anki 会认为
 * 这是一份非法插件。脚本会顺手校验：入口存在、相对导入可用、配置是合法 JSON。
 *
 * 用法：
 *   node scripts/pack-anki.mjs [--out dist-anki/betterla-importer.ankiaddon]
 */
import { readFileSync, writeFileSync, mkdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { zipSync, strToU8 } from "fflate";
import { createHash } from "node:crypto";

const ROOT = resolve(fileURLToPath(new URL("../", import.meta.url)));
const SRC = join(ROOT, "anki-addon", "betterla_importer");
const REQUIRED = ["__init__.py", "core.py", "gui.py", "config.json"];

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : fallback;
}

const out = resolve(ROOT, arg("out", "dist-anki/betterla-importer.ankiaddon"));
const files = {};

for (const name of REQUIRED) {
  const path = join(SRC, name);
  const text = readFileSync(path, "utf8").replace(/\r\n/g, "\n");
  if (name === "config.json") {
    try {
      JSON.parse(text);
    } catch (error) {
      console.error(`config.json 不是合法 JSON：${error.message}`);
      process.exit(1);
    }
  }
  files[name] = strToU8(text);
}

if (!/from \. import core/.test(readFileSync(join(SRC, "__init__.py"), "utf8"))) {
  console.warn("警告：__init__.py 没有使用相对导入，扁平打包后可能导入失败。");
}

mkdirSync(dirname(out), { recursive: true });
const zip = Buffer.from(zipSync(files, { level: 9 }));
writeFileSync(out, zip);

const digest = createHash("sha256").update(zip).digest("hex");
console.log(`已打包：${out}`);
console.log(`条目：${Object.keys(files).join(", ")}`);
console.log(`大小：${(statSync(out).size / 1024).toFixed(1)} KB  sha256=${digest.slice(0, 16)}…`);
