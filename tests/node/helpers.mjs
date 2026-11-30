import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { zipSync } from "fflate";
import { fileURLToPath } from "node:url";
import { loadPackage, sha256Buffer, taskContentHash } from "../../scripts/lib/validate.mjs";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const CONTENT = path.join(ROOT, "content");

export function tempDir(prefix = "betterla-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    if (entry.isDirectory()) copyDir(src, dst);
    else fs.copyFileSync(src, dst);
  }
  return to;
}

export function copyContent(to) {
  return copyDir(CONTENT, to);
}

export function readCurrent() {
  return loadPackage(CONTENT);
}

export function writePackage(dir, manifest, content) {
  fs.mkdirSync(path.join(dir, "media"), { recursive: true });
  fs.writeFileSync(path.join(dir, "knowledge.json"), JSON.stringify(content, null, 2));
  const sha = sha256Buffer(fs.readFileSync(path.join(dir, "knowledge.json")));
  manifest.content_sha256 = sha;
  manifest.counts = {
    units: content.units.length,
    tasks: content.tasks.length,
    objectives: content.objectives.length,
  };
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest, null, 2));
  const srcSvg = path.join(CONTENT, "media", "fundamental-spaces.svg");
  fs.copyFileSync(srcSvg, path.join(dir, "media", "fundamental-spaces.svg"));
  return { dir, sha };
}

export function makeNextPackage() {
  const dir = tempDir("betterla-pkg-v5-");
  copyDir(CONTENT, dir);
  const pkg = loadPackage(dir);
  const content = structuredClone(pkg.content);
  const manifest = structuredClone(pkg.manifest);

  content.known_knowledge_ids.push("M99.fixture");
  const unit = {
    unit_id: "la.unit.qa-fixture",
    title: "QA 测试单元（非数学内容）",
    primary_knowledge_ids: ["M99.fixture"],
    referenced_knowledge_ids: [],
    sections: [{ heading: "测试节", body: "这是导入与渲染测试用的占位文本，不属于作者数学正文，也不会进入正式发布内容。" }],
    source_refs: [{ source: "Strang", locator: "7.1（测试）", pdf_pages: [1], evidence: "test" }],
    relations: [],
    navigation: [{ book: "Strang", locator: "7.1", relation: "test", module_id: "la.st.7_1" }],
    priority: "C",
    revision: 1,
    verification_state: "draft",
    default_scope: "active",
  };
  const objective = {
    objective_id: "qa.objective.fixture.01",
    unit_id: unit.unit_id,
    knowledge_ids: ["M99.fixture"],
    goal: "验证导入管线（测试目标）",
    importance: "C",
    proof_depth: null,
    assessment: "optional",
    disposition: "direct",
    task_ids: ["qa.task.fixture.01"],
    reason: "自动化测试",
    source_refs: unit.source_refs,
    verification_state: "draft",
  };
  const task = {
    task_id: "qa.task.fixture.01",
    unit_id: unit.unit_id,
    objective_ids: ["qa.objective.fixture.01"],
    kind: "定义",
    question: "测试题面：确认导入后默认未选。",
    answer: "测试答案。",
    grading_points: [{ text: "测试评分点", objective_ids: ["qa.objective.fixture.01"] }],
    accepted_variants: "测试",
    hints: [{ text: "测试提示", reveals_core: false }],
    proof_depth: null,
    priority: "C",
    source_refs: unit.source_refs,
    verification_state: "draft",
    revision: 1,
    reading_revision: 1,
    assessment_key: "qa-fixture-assessment",
    scope: "pending",
  };
  content.units.push(unit);
  content.objectives.push(objective);
  content.tasks.push(task);
  // 版本号跟着当前快照走：之前写死 5，内容包升到 release 5 之后
  // 这个夹具就不再是「更高版本」，导入会被判成冲突而失败。
  const nextRelease = (manifest.release_version || 0) + 1;
  manifest.release_version = nextRelease;
  manifest.package_id = `la.web.build.${String(nextRelease).padStart(3, "0")}`;

  const written = writePackage(dir, manifest, content);
  return { dir, content, manifest, sha: written.sha, task, unit };
}

export function zipPackage(dir, outFile) {
  const entries = {};
  const walk = (d, base = "") => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const rel = base ? `${base}/${entry.name}` : entry.name;
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) walk(full, rel);
      else entries[rel] = new Uint8Array(fs.readFileSync(full));
    }
  };
  walk(dir);
  fs.writeFileSync(outFile, Buffer.from(zipSync(entries)));
  return outFile;
}

export function hashOfTask(task) {
  return taskContentHash(task);
}
