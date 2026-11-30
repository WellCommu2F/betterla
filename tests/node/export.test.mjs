import assert from "node:assert/strict";
import test from "node:test";
import { loadPackage, taskContentHash } from "../../scripts/lib/validate.mjs";
import { buildModel } from "../../src/js/model.js";
import { buildSelectionExport, collectBlockers, selectionSummary, taskSelectionState } from "../../src/js/export.js";
import { mergeEvents } from "../../src/js/merge.js";
import { CONTENT } from "./helpers.mjs";

function setup() {
  const content = structuredClone(loadPackage(CONTENT).content);
  content.release = 4;
  content.content_sha256 = "a".repeat(64);
  for (const task of content.tasks) {
    task._content_sha256 = taskContentHash(task);
    task._approval = { status: "none", content_sha256: task._content_sha256 };
  }
  const model = buildModel(content);
  return { content, model };
}

function selectEvent(task, id = "e1", base = null) {
  return {
    event_id: id,
    device_id: "d1",
    task_id: task.task_id,
    op: "select",
    base_event_id: base,
    parents: [],
    client_time: "2026-11-30T00:00:00Z",
    content_release: 4,
    task_revision: task.revision,
  };
}

test("默认无选择：0 个任务，不会产生复习项", () => {
  const { content, model } = setup();
  const merged = mergeEvents([]);
  assert.equal(selectionSummary(model, merged, []).selected, 0);
  assert.equal(selectionSummary(model, merged, []).unselected, content.tasks.length);
  const out = buildSelectionExport({ model, merged });
  assert.equal(out.ok, true);
  assert.deepEqual(out.data.selected_task_ids, []);
  assert.deepEqual(out.data.selection_events, []);
});

test("已选但未批准：正式导出被阻止，QA 可隔离导出", () => {
  const { model } = setup();
  const task = model.content.tasks[0];
  const merged = mergeEvents([selectEvent(task)]);
  const blockers = collectBlockers(model, merged);
  assert.equal(blockers.length, 1);
  assert.equal(blockers[0].code, "B_UNAPPROVED");
  const formal = buildSelectionExport({ model, merged });
  assert.equal(formal.ok, false);
  const qa = buildSelectionExport({ model, merged, qa: true });
  assert.equal(qa.ok, true);
  assert.equal(qa.data.qa, true);
  assert.equal(qa.data.formal, false);
  assert.deepEqual(qa.data.approvals, []);
  assert.deepEqual(qa.data.selected_task_ids, [task.task_id]);
});

test("批准绑定 revision 与内容哈希后才允许正式导出", () => {
  const { model } = setup();
  const task = model.content.tasks[0];
  task._approval = {
    status: "approved",
    content_sha256: task._content_sha256,
    approved_at: "2026-11-30T00:00:00Z",
  };
  const merged = mergeEvents([selectEvent(task)]);
  const out = buildSelectionExport({ model, merged });
  assert.equal(out.ok, true, JSON.stringify(out.blockers));
  assert.deepEqual(out.data.selected_task_ids, [task.task_id]);
  assert.equal(out.data.approvals[0].task_id, task.task_id);
  assert.equal(out.data.approvals[0].task_content_sha256, task._content_sha256);
});

test("旧修订批准失效时阻止正式导出", () => {
  const { model } = setup();
  const task = model.content.tasks[0];
  task._approval = { status: "stale", reason: "审批 r1 / 当前 r2", content_sha256: task._content_sha256 };
  const merged = mergeEvents([selectEvent(task)]);
  const out = buildSelectionExport({ model, merged });
  assert.equal(out.ok, false);
  assert.ok(out.blockers.some((b) => b.code === "B_UNAPPROVED" && b.message.includes("失效")));
});

test("并发冲突阻止正式与 QA 导出", () => {
  const { model } = setup();
  const task = model.content.tasks[0];
  const a = selectEvent(task, "a");
  const b = selectEvent(task, "b");
  b.op = "unselect";
  const merged = mergeEvents([a, b]);
  assert.equal(merged.conflicts.length, 1);
  const formal = buildSelectionExport({ model, merged });
  assert.equal(formal.ok, false);
  assert.ok(formal.blockers.some((x) => x.code === "B_CONFLICT"));
  const qa = buildSelectionExport({ model, merged, qa: true });
  assert.equal(qa.ok, false);
});

test("回执只匹配当前 event_id 与 revision 时为已入储备", () => {
  const { model } = setup();
  const task = model.content.tasks[0];
  const merged = mergeEvents([selectEvent(task, "e1")]);
  const ack = { collection_id: "col1", event_id: "e1", task_id: task.task_id, revision: task.revision, result: "created" };
  const s = taskSelectionState(task, merged, [ack]);
  assert.equal(s.state, "acknowledged");
  const stale = taskSelectionState(task, merged, [{ ...ack, revision: task.revision - 1 }]);
  assert.equal(stale.state, "selected_pending");
  assert.match(stale.label, /待新修订回执/);
});

test("回执缺失不等于未导入：选择仍显示待同步，不伪造已入储备", () => {
  const { model } = setup();
  const task = model.content.tasks[0];
  const merged = mergeEvents([selectEvent(task, "e1")]);
  assert.equal(taskSelectionState(task, merged, []).state, "selected_pending");
});
