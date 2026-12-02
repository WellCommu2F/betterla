#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadPackage, sha256Text, taskContentHash, validatePackage } from "./lib/validate.mjs";
import { validateSvgFile } from "./lib/svg.mjs";
import { loadApprovals, resolveApprovals } from "./lib/approvals.mjs";
import { buildSearchIndex } from "./lib/search-index.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const contentDir = path.join(root, "content");
const srcDir = path.join(root, "src");
const distDir = path.join(root, "dist");

const args = process.argv.slice(2);
const quiet = args.includes("--quiet");

function log(...a) {
  if (!quiet) console.log(...a);
}

const pkg = loadPackage(contentDir);
const report = validatePackage(pkg);
for (const asset of pkg.manifest.assets || []) {
  if (!asset.path.endsWith(".svg")) continue;
  const full = path.join(contentDir, asset.path);
  for (const e of validateSvgFile(full, asset.path)) {
    report.errors.push({ code: e.code, where: `asset ${asset.path}`, message: e.msg });
  }
}
if (!report.ok) {
  console.error("构建中止：内容未通过校验。旧 dist 未被替换。");
  for (const e of report.errors) console.error(`  [${e.code}] ${e.where}: ${e.message}`);
  process.exit(1);
}

const approvalFile = path.join(root, "approvals", "approvals.json");
const approvals = resolveApprovals(pkg.content, approvalFile);
if (approvals.problems.length) {
  for (const p of approvals.problems) console.warn(`审批警告 [${p.code}] ${p.task_id || ""}: ${p.message}`);
}

const content = structuredClone(pkg.content);
for (const task of content.tasks) {
  task._content_sha256 = taskContentHash(task);
  task._approval = approvals.map[task.task_id] || { status: "none" };
}

const buildId = `r${pkg.manifest.release_version}-${new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 14)}`;
const buildMeta = {
  format: "betterla-build",
  schema_version: 1,
  build_id: buildId,
  built_at: new Date().toISOString(),
  package_id: pkg.manifest.package_id,
  release: pkg.manifest.release_version,
  content_sha256: pkg.contentSha256,
  counts: {
    units: content.units.length,
    tasks: content.tasks.length,
    objectives: content.objectives.length,
    modules: content.modules.length,
    known: content.known_knowledge_ids.length,
  },
  approval_summary: {
    approved: content.tasks.filter((t) => t._approval.status === "approved").length,
    stale: content.tasks.filter((t) => t._approval.status === "stale").length,
    none: content.tasks.filter((t) => t._approval.status === "none").length,
  },
  draft_units: content.units.filter((u) => u.verification_state === "draft").length,
  draft_tasks: content.tasks.filter((t) => t.verification_state === "draft").length,
};

const stage = path.join(root, "dist.stage-" + buildId);
fs.rmSync(stage, { recursive: true, force: true });
fs.mkdirSync(stage, { recursive: true });

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    if (entry.isDirectory()) copyDir(src, dst);
    else fs.copyFileSync(src, dst);
  }
}

copyDir(path.join(srcDir, "js"), path.join(stage, "js"));
copyDir(path.join(srcDir, "styles"), path.join(stage, "styles"));
if (fs.existsSync(path.join(srcDir, "data"))) copyDir(path.join(srcDir, "data"), path.join(stage, "data"));
fs.copyFileSync(path.join(srcDir, "index.html"), path.join(stage, "index.html"));

const vendorDir = path.join(stage, "vendor", "mathjax");
fs.mkdirSync(vendorDir, { recursive: true });
// 用 full 包：正文里有 \boldsymbol / \substack / \dfrac 等需要扩展的命令，
// 基础包 tex-svg.js 遇到它们会去 input/tex/extensions/ 动态取扩展文件，
// 而本站只随包发布单文件，取不到就整页排版中断、公式以原始 TeX 显示。
// full 包把全部 TeX 扩展内联，体积只多约 100KB。
fs.copyFileSync(path.join(root, "node_modules", "mathjax", "es5", "tex-svg-full.js"), path.join(vendorDir, "tex-svg.js"));
const mjLicense = path.join(root, "node_modules", "mathjax", "LICENSE");
if (fs.existsSync(mjLicense)) fs.copyFileSync(mjLicense, path.join(vendorDir, "LICENSE"));

fs.mkdirSync(path.join(stage, "media"), { recursive: true });
for (const asset of pkg.manifest.assets || []) {
  const rel = asset.path.replace(/^media\//, "");
  const out = path.join(stage, "media", ...rel.split("/"));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.copyFileSync(path.join(contentDir, asset.path), out);
}

fs.mkdirSync(path.join(stage, "data"), { recursive: true });

// 记忆包（可选）：存在 content/bundles.json 时一起打包给前端
let conclusions = null;
const conclusionsPath = path.join(contentDir, "conclusions.json");
if (fs.existsSync(conclusionsPath)) {
  try {
    conclusions = JSON.parse(fs.readFileSync(conclusionsPath, "utf8"));
  } catch (e) {
    console.warn("conclusions.json 解析失败，忽略：", e.message);
  }
}

let bundles = [];
const bundlesPath = path.join(contentDir, "bundles.json");
if (fs.existsSync(bundlesPath)) {
  try {
    bundles = JSON.parse(fs.readFileSync(bundlesPath, "utf8")).bundles || [];
  } catch (e) {
    console.warn("bundles.json 解析失败，忽略：", e.message);
  }
}
fs.writeFileSync(
  path.join(stage, "data", "content.json"),
  JSON.stringify({
    schema_version: content.schema_version,
    package_id: pkg.manifest.package_id,
    release: pkg.manifest.release_version,
    content_sha256: pkg.contentSha256,
    counts: buildMeta.counts,
    units: content.units,
    tasks: content.tasks,
    objectives: content.objectives,
    modules: content.modules,
    aliases: content.aliases,
    retirements: content.retirements,
    known_knowledge_ids: content.known_knowledge_ids,
    bundles,
    conclusions,
    build: buildMeta,
  }),
  "utf8"
);

const searchIndex = buildSearchIndex(content, {
  release: pkg.manifest.release_version,
  content_sha256: pkg.contentSha256,
  conclusions: conclusions?.conclusions || [],
});
fs.writeFileSync(path.join(stage, "data", "search-index.json"), JSON.stringify(searchIndex), "utf8");
fs.writeFileSync(path.join(stage, "data", "build.json"), JSON.stringify(buildMeta, null, 2) + "\n", "utf8");
fs.writeFileSync(path.join(stage, ".nojekyll"), "");
fs.writeFileSync(
  path.join(stage, "robots.txt"),
  "User-agent: *\nAllow: /\n# 内容为作者草稿，默认未公开索引；如需关闭搜索收录请删除本文件。\n",
  "utf8"
);

// Static self-check: nothing from approvals/, imports/, reference/ may leak.
const forbidden = ["approvals", "imports", "reference", "node_modules", ".git"];
for (const name of forbidden) {
  if (fs.existsSync(path.join(stage, name))) {
    console.error(`构建中止：dist 中出现禁止目录 ${name}`);
    fs.rmSync(stage, { recursive: true, force: true });
    process.exit(1);
  }
}

function hashTree(dir) {
  const files = [];
  const walk = (d, base = "") => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const rel = base ? `${base}/${entry.name}` : entry.name;
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) walk(full, rel);
      else files.push({ rel, hash: sha256Text(fs.readFileSync(full, "utf8")) });
    }
  };
  walk(dir);
  return { files, digest: sha256Text(files.map((f) => `${f.rel}:${f.hash}`).join("\n")) };
}

const tree = hashTree(stage);

// Atomic-ish switch: keep the previous dist until the staged build is complete.
if (fs.existsSync(distDir)) {
  const prev = path.join(root, "dist.previous");
  fs.rmSync(prev, { recursive: true, force: true });
  fs.renameSync(distDir, prev);
  try {
    fs.renameSync(stage, distDir);
    fs.rmSync(prev, { recursive: true, force: true });
  } catch (err) {
    fs.renameSync(prev, distDir);
    fs.rmSync(stage, { recursive: true, force: true });
    throw err;
  }
} else {
  fs.renameSync(stage, distDir);
}

const historyPath = path.join(root, "releases", "history.json");
fs.mkdirSync(path.dirname(historyPath), { recursive: true });
let history = [];
if (fs.existsSync(historyPath)) {
  try {
    history = JSON.parse(fs.readFileSync(historyPath, "utf8"));
  } catch {
    history = [];
  }
}
history.push({
  build_id: buildId,
  built_at: buildMeta.built_at,
  release: buildMeta.release,
  content_sha256: buildMeta.content_sha256,
  dist_sha256: tree.digest,
  files: tree.files.length,
  bytes: tree.files.reduce((n, f) => n + fs.statSync(path.join(distDir, f.rel)).size, 0),
  approvals: buildMeta.approval_summary,
});
fs.writeFileSync(historyPath, JSON.stringify(history, null, 2) + "\n", "utf8");

log(`构建完成：${buildId}`);
log(`内容：release ${buildMeta.release}，${buildMeta.counts.units} 单元 / ${buildMeta.counts.tasks} 任务 / ${buildMeta.counts.objectives} 目标`);
log(`审批：已批准 ${buildMeta.approval_summary.approved}，失效 ${buildMeta.approval_summary.stale}，未批准 ${buildMeta.approval_summary.none}`);
log(`搜索索引：${searchIndex.doc_count} 文档，${Object.keys(searchIndex.postings).length} 词条`);
log(`dist 摘要：${tree.digest}`);
log(`输出：${distDir}`);
