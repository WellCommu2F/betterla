#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { formatReport, loadPackage, validatePackage } from "./lib/validate.mjs";
import { validateSvgFile } from "./lib/svg.mjs";

const args = process.argv.slice(2);
const jsonFlag = args.includes("--json");
const target = args.find((a) => !a.startsWith("--")) || "content";

const dir = path.resolve(process.cwd(), target);

function fail(message) {
  if (jsonFlag) {
    console.log(JSON.stringify({ ok: false, errors: [{ code: "E_IO", message }] }, null, 2));
  } else {
    console.error(message);
  }
  process.exit(2);
}

if (!fs.existsSync(path.join(dir, "manifest.json"))) {
  fail(`未找到内容包：${dir}/manifest.json`);
}

let pkg;
try {
  pkg = loadPackage(dir);
} catch (err) {
  fail(`无法读取内容包：${err.message}`);
}

const report = validatePackage(pkg);

// Assets are validated as a whitelist; every declared SVG gets an extra
// content-level scan (script/event/foreignObject/external references).
for (const asset of pkg.manifest.assets || []) {
  if (!asset?.path?.endsWith(".svg")) continue;
  const full = path.join(dir, asset.path);
  if (!fs.existsSync(full)) continue;
  const svgErrors = validateSvgFile(full, asset.path);
  for (const e of svgErrors) {
    report.errors.push({ code: e.code, where: `asset ${asset.path}`, message: e.msg });
  }
}
if (report.errors.length) report.ok = false;

if (jsonFlag) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(formatReport(report));
  console.log(`内容目录：${dir}`);
  console.log(`release=${report.stats?.release_version} package=${report.stats?.package_id}`);
  console.log(`sha256=${report.stats?.content_sha256}`);
}

process.exit(report.ok ? 0 : 1);
