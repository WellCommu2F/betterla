import assert from "node:assert/strict";
import test from "node:test";
import { diffContent } from "../../scripts/lib/diff.mjs";
import { loadPackage, validatePackage } from "../../scripts/lib/validate.mjs";
import { makeNextPackage, writePackage, CONTENT } from "./helpers.mjs";

function setup() {
  const current = structuredClone(loadPackage(CONTENT).content);
  current.__release = 4;
  const next = makeNextPackage();
  return { current, next };
}

test("新增单元/任务通过差异检查，旧对象保持不变", () => {
  const { current, next } = setup();
  const c = structuredClone(next.content);
  c.__release = 5;
  const diff = diffContent(current, c);
  assert.equal(diff.ok, true, JSON.stringify(diff.conflicts));
  assert.deepEqual(diff.units.added, ["la.unit.qa-fixture"]);
  assert.deepEqual(diff.tasks.added, ["qa.task.fixture.01"]);
  assert.equal(diff.counts.changed_units, 0);
  assert.equal(diff.counts.changed_tasks, 0);
});

test("正文变化但 revision 未增加时阻止导入", () => {
  const { current, next } = setup();
  const c = structuredClone(next.content);
  c.__release = 5;
  c.units[0].sections[0].body += "（改动）";
  const diff = diffContent(current, c);
  assert.equal(diff.ok, false);
  assert.ok(diff.conflicts.some((x) => x.code === "C_REVISION_REQUIRED" && x.id === c.units[0].unit_id));
});

test("任务题面变化但 revision 未增加时阻止导入", () => {
  const { current, next } = setup();
  const c = structuredClone(next.content);
  c.__release = 5;
  c.tasks[0].question += "（改动）";
  const diff = diffContent(current, c);
  assert.equal(diff.ok, false);
  assert.ok(diff.conflicts.some((x) => x.code === "C_REVISION_REQUIRED" && x.id === c.tasks[0].task_id));
});

test("assessment_key 改变必须使用新 ID", () => {
  const { current, next } = setup();
  const c = structuredClone(next.content);
  c.__release = 5;
  c.tasks[0].question += "（改动）";
  c.tasks[0].revision += 1;
  c.tasks[0].assessment_key = "换了评估语义";
  const diff = diffContent(current, c);
  assert.equal(diff.ok, false);
  assert.ok(diff.conflicts.some((x) => x.code === "C_TASK_SEMANTICS"));
});

test("删除既有任务但无退役记录时阻止", () => {
  const { current, next } = setup();
  const c = structuredClone(next.content);
  c.__release = 5;
  c.tasks = c.tasks.filter((t) => t.task_id !== "la.task.independence.01");
  c.objectives = c.objectives.filter((o) => !(o.task_ids || []).includes("la.task.independence.01"));
  const diff = diffContent(current, c);
  assert.equal(diff.ok, false);
  assert.ok(diff.conflicts.some((x) => x.code === "C_TASK_REMOVED" && x.id === "la.task.independence.01"));
});

test("显式退役映射允许删除", () => {
  const { current, next } = setup();
  const c = structuredClone(next.content);
  c.__release = 5;
  c.tasks = c.tasks.filter((t) => t.task_id !== "la.task.independence.01");
  c.objectives = c.objectives.filter((o) => !(o.task_ids || []).includes("la.task.independence.01"));
  c.retirements = { ...(c.retirements || {}), "la.task.independence.01": { reason: "合并到新 ID", replacement_id: "la.task.independence.02" } };
  const diff = diffContent(current, c);
  assert.ok(!diff.conflicts.some((x) => x.code === "C_TASK_REMOVED"));
});

test("别名被重定向时阻止", () => {
  const { current, next } = setup();
  const c = structuredClone(next.content);
  c.__release = 5;
  c.aliases["sample.s01"] = "la.unit.column-basis";
  const diff = diffContent(current, c);
  assert.equal(diff.ok, false);
  assert.ok(diff.conflicts.some((x) => x.code === "C_ALIAS_RETARGETED"));
});

test("发布号必须递增", () => {
  const { current, next } = setup();
  const c = structuredClone(next.content);
  c.__release = 4;
  const diff = diffContent(current, c);
  assert.equal(diff.ok, false);
  assert.ok(diff.conflicts.some((x) => x.code === "C_RELEASE_ORDER"));
});

test("候选包仍然通过结构校验", () => {
  const { next } = setup();
  const report = validatePackage(loadPackage(next.dir));
  assert.equal(report.ok, true, JSON.stringify(report.errors));
  const c = structuredClone(next.content);
  c.__release = 5;
  const dir2 = writePackage(next.dir, next.manifest, c);
  assert.ok(dir2.sha);
});
