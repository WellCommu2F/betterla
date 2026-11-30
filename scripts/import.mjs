#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { diffContent, formatDiff } from "./lib/diff.mjs";
import { formatReport, loadPackage, validatePackage } from "./lib/validate.mjs";
import { validateSvgFile } from "./lib/svg.mjs";
import { cleanupTemp, extractZipToTemp } from "./lib/zip.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function copyTree(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    if (entry.isDirectory()) copyTree(src, dst);
    else fs.copyFileSync(src, dst);
  }
}
const root = process.env.BETTERLA_ROOT
  ? path.resolve(process.env.BETTERLA_ROOT)
  : path.resolve(__dirname, "..");

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const yes = args.includes("--yes");
const jsonFlag = args.includes("--json");
const dryRun = args.includes("--dry-run") || !apply;
const reportIdx = args.indexOf("--report");
const reportPath = reportIdx >= 0 ? args[reportIdx + 1] : null;
const target = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--report");

if (!target) {
  console.error("用法：npm run import -- <内容包.zip|目录> --dry-run [--json] [--report <file>]");
  console.error("      npm run import -- <内容包.zip|目录> --apply --yes");
  process.exit(2);
}

let tempRoot = null;
let candidateDir;

try {
  const source = path.resolve(process.cwd(), target);
  if (!fs.existsSync(source)) throw new Error(`输入不存在: ${source}`);
  const stat = fs.statSync(source);
  if (stat.isDirectory()) {
    candidateDir = source;
  } else if (/\.zip$/i.test(source)) {
    const extracted = extractZipToTemp(source);
    candidateDir = extracted.dir;
    tempRoot = extracted.tempRoot;
  } else {
    throw new Error("输入必须是 .zip 或包含 manifest.json 的目录");
  }

  const nextPkg = loadPackage(candidateDir);
  const report = validatePackage(nextPkg, { allowDraft: true });
  for (const asset of nextPkg.manifest.assets || []) {
    if (!asset?.path?.endsWith(".svg")) continue;
    const full = path.join(candidateDir, asset.path);
    if (!fs.existsSync(full)) continue;
    for (const e of validateSvgFile(full, asset.path)) {
      report.errors.push({ code: e.code, where: `asset ${asset.path}`, message: e.msg });
    }
  }
  if (!report.ok) {
    console.error(formatReport(report));
    console.error("候选包未通过校验，未做任何改动。");
    process.exit(1);
  }

  const currentDir = path.join(root, "content");
  const prevPkg = loadPackage(currentDir);
  const prev = structuredClone(prevPkg.content);
  const next = structuredClone(nextPkg.content);
  prev.__release = prevPkg.manifest.release_version;
  next.__release = nextPkg.manifest.release_version;

  if (nextPkg.contentSha256 === prevPkg.contentSha256) {
    const msg =
      `重复导入：内容与当前快照完全相同（${nextPkg.manifest.package_id} r${nextPkg.manifest.release_version}）。` +
      "未创建重复对象，未改动选择、审批与复习状态。";
    if (jsonFlag) {
      console.log(
        JSON.stringify(
          {
            mode: dryRun ? "dry-run" : "apply",
            idempotent: true,
            message: msg,
            content_sha256: nextPkg.contentSha256,
          },
          null,
          2
        )
      );
    } else {
      console.log(msg);
    }
    process.exit(0);
  }

  const diff = diffContent(prev, next);
  const out = {
    mode: dryRun ? "dry-run" : "apply",
    source,
    candidate: {
      package_id: nextPkg.manifest.package_id,
      release_version: nextPkg.manifest.release_version,
      content_sha256: nextPkg.contentSha256,
    },
    current: {
      package_id: prevPkg.manifest.package_id,
      release_version: prevPkg.manifest.release_version,
      content_sha256: prevPkg.contentSha256,
    },
    diff,
  };

  if (jsonFlag) {
    console.log(JSON.stringify(out, null, 2));
  } else {
    console.log(formatDiff(diff, prevPkg.manifest.release_version, nextPkg.manifest.release_version));
    console.log(
      `候选包：${nextPkg.manifest.package_id} r${nextPkg.manifest.release_version} sha256=${nextPkg.contentSha256}`
    );
  }

  if (reportPath) {
    const p = path.resolve(process.cwd(), reportPath);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(out, null, 2) + "\n", "utf8");
    if (!jsonFlag) console.log(`差异报告已写入：${p}`);
  }

  if (!diff.ok) {
    console.error("存在阻断冲突，未写入。");
    process.exit(1);
  }

  if (dryRun) {
    if (!jsonFlag) console.log("预演完成，未提交。确认后使用 --apply --yes 应用。");
    process.exit(0);
  }

  if (!yes) {
    console.error("拒绝写入：--apply 必须同时给出 --yes 表示已确认差异报告。");
    process.exit(2);
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupDir = path.join(root, "imports", "backups", `r${prevPkg.manifest.release_version}-${stamp}`);
  fs.mkdirSync(backupDir, { recursive: true });
  for (const name of ["manifest.json", "knowledge.json"]) {
    fs.copyFileSync(path.join(currentDir, name), path.join(backupDir, name));
  }
  const mediaDir = path.join(currentDir, "media");
  if (fs.existsSync(mediaDir)) {
    copyTree(mediaDir, path.join(backupDir, "media"));
  }

  const stage = path.join(root, "content.stage-" + stamp);
  fs.mkdirSync(stage, { recursive: true });
  fs.copyFileSync(path.join(candidateDir, "manifest.json"), path.join(stage, "manifest.json"));
  fs.copyFileSync(path.join(candidateDir, nextPkg.manifest.content_file), path.join(stage, "knowledge.json"));
  fs.mkdirSync(path.join(stage, "media"), { recursive: true });
  for (const asset of nextPkg.manifest.assets || []) {
    const rel = asset.path.replace(/^media\//, "");
    fs.mkdirSync(path.dirname(path.join(stage, "media", rel)), { recursive: true });
    fs.copyFileSync(path.join(candidateDir, asset.path), path.join(stage, "media", rel));
  }

  const stagedPkg = loadPackage(stage);
  const stagedReport = validatePackage(stagedPkg);
  if (!stagedReport.ok) {
    console.error(formatReport(stagedReport));
    fs.rmSync(stage, { recursive: true, force: true });
    console.error("暂存区校验失败，已保留旧内容。");
    process.exit(1);
  }

  const oldDir = path.join(root, "content.previous-" + stamp);
  fs.renameSync(currentDir, oldDir);
  try {
    fs.renameSync(stage, currentDir);
  } catch (err) {
    fs.renameSync(oldDir, currentDir);
    throw err;
  }
  fs.rmSync(oldDir, { recursive: true, force: true });

  const packagesDir = path.join(root, "imports", "packages");
  fs.mkdirSync(packagesDir, { recursive: true });
  const sourceStat = fs.statSync(source);
  if (sourceStat.isFile()) {
    fs.copyFileSync(source, path.join(packagesDir, `${nextPkg.manifest.package_id}-r${nextPkg.manifest.release_version}.zip`));
  } else {
    fs.writeFileSync(
      path.join(packagesDir, `${nextPkg.manifest.package_id}-r${nextPkg.manifest.release_version}.source.json`),
      JSON.stringify({ source_dir: source, content_sha256: nextPkg.contentSha256 }, null, 2)
    );
  }

  const historyPath = path.join(root, "imports", "history.json");
  let history = [];
  if (fs.existsSync(historyPath)) {
    try {
      history = JSON.parse(fs.readFileSync(historyPath, "utf8"));
    } catch {
      history = [];
    }
  }
  history.push({
    applied_at: new Date().toISOString(),
    package_id: nextPkg.manifest.package_id,
    release_version: nextPkg.manifest.release_version,
    content_sha256: nextPkg.contentSha256,
    previous_release: prevPkg.manifest.release_version,
    source,
    backup: path.relative(root, backupDir),
    diff: diff.counts,
  });
  fs.writeFileSync(historyPath, JSON.stringify(history, null, 2) + "\n", "utf8");

  console.log(`已应用：release ${nextPkg.manifest.release_version}，旧内容备份于 ${backupDir}`);
  console.log("下一步：npm run build（审批与选择状态不会被导入操作改写）");
} catch (err) {
  console.error(`导入失败：${err.message}`);
  process.exitCode = 1;
} finally {
  if (tempRoot) cleanupTemp(tempRoot);
}
