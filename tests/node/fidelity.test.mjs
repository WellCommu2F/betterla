// W01 内容保真：构建产物里的每一个数学字段都必须与作者快照逐字段相等。
// 构建只允许追加 `_content_sha256` 与 `_approval` 这类运行时元数据，不得改写正文。

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SOURCE = path.join(ROOT, "content", "knowledge.json");
const DIST = path.join(ROOT, "dist", "data", "content.json");

function ensureBuilt() {
  if (fs.existsSync(DIST)) return;
  execFileSync(process.execPath, [path.join(ROOT, "scripts", "build.mjs")], {
    cwd: ROOT,
    stdio: "ignore",
  });
}

const readJson = (p) => JSON.parse(fs.readFileSync(p, "utf8"));

test("构建产物与作者快照逐字段一致", () => {
  ensureBuilt();
  const source = readJson(SOURCE);
  const built = readJson(DIST);

  assert.equal(built.units.length, source.units.length);
  assert.equal(built.tasks.length, source.tasks.length);
  assert.equal(built.objectives.length, source.objectives.length);

  const builtUnits = new Map(built.units.map((u) => [u.unit_id, u]));
  for (const unit of source.units) {
    const copy = builtUnits.get(unit.unit_id);
    assert.ok(copy, `构建产物缺少单元 ${unit.unit_id}`);
    for (const key of ["title", "revision", "priority", "verification_state", "knowledge_ids", "primary_knowledge_ids", "navigation", "relations", "source_refs"]) {
      assert.deepEqual(copy[key] ?? null, unit[key] ?? null, `${unit.unit_id} 的 ${key} 被改动`);
    }
    assert.equal(copy.sections.length, unit.sections.length, `${unit.unit_id} 的节数被改动`);
    unit.sections.forEach((sec, i) => {
      assert.equal(copy.sections[i].heading, sec.heading, `${unit.unit_id} 第 ${i + 1} 节标题被改动`);
      assert.equal(copy.sections[i].body, sec.body, `${unit.unit_id} 第 ${i + 1} 节正文被改动`);
      assert.deepEqual(copy.sections[i].figure ?? null, sec.figure ?? null);
    });
  }

  const builtTasks = new Map(built.tasks.map((t) => [t.task_id, t]));
  for (const task of source.tasks) {
    const copy = builtTasks.get(task.task_id);
    assert.ok(copy, `构建产物缺少任务 ${task.task_id}`);
    for (const key of ["unit_id", "kind", "question", "answer", "grading_points", "hints", "objective_ids", "assessment_key", "proof_depth", "revision", "priority", "source_refs"]) {
      assert.deepEqual(copy[key] ?? null, task[key] ?? null, `${task.task_id} 的 ${key} 被改动`);
    }
  }

  // 只允许出现约定的运行时元数据键。
  const extraTaskKeys = new Set(built.tasks.flatMap((t) => Object.keys(t)));
  for (const key of ["task_id", "unit_id", "kind", "question", "answer"]) extraTaskKeys.delete(key);
  const suspicious = [...extraTaskKeys].filter((k) => !k.startsWith("_"));
  assert.ok(
    suspicious.every((k) => source.tasks.some((t) => Object.keys(t).includes(k))),
    `构建产物出现来源未知的字段：${suspicious.join(", ")}`
  );
});

test("检索索引覆盖正文、任务与标题，且不含审批细节", () => {
  ensureBuilt();
  const index = readJson(path.join(ROOT, "dist", "data", "search-index.json"));
  const docs = index.docs || [];
  assert.ok(docs.length > 700, `文档数偏少：${docs.length}`);
  const kinds = new Set(docs.map((d) => d.k));
  assert.deepEqual([...kinds].sort(), ["c", "s", "t", "u"], "索引应覆盖正文(s)、任务(t)、标题(u)与结论(c)");
  const text = JSON.stringify(index);
  assert.ok(!text.includes("approved_at"), "索引不应包含审批时间等细节");
  assert.ok(!text.includes("_approval"), "索引不应包含审批对象");
});

test("产物不含原始内容包与审批文件", () => {
  ensureBuilt();
  const dist = path.join(ROOT, "dist");
  for (const forbidden of ["knowledge.json", "manifest.json", "approvals.json"]) {
    const hit = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name === forbidden) hit.push(path.relative(dist, full));
      }
    };
    walk(dist);
    // content.json 是公开产物；单独的 knowledge.json/manifest.json 不应出现。
    assert.deepEqual(hit, [], `产物中出现 ${forbidden}`);
  }
});
