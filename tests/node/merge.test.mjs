import assert from "node:assert/strict";
import test from "node:test";
import {
  baseEventIdFor,
  makeEvent,
  makeMergeEvent,
  mergeEvents,
  selectedTaskIds,
  stateFor,
} from "../../src/js/merge.js";

const T = "la.task.independence.01";
const R = 4;

function ev(id, op, { base = null, parents = [], device = "d1", task = T } = {}) {
  return {
    event_id: id,
    device_id: device,
    task_id: task,
    op,
    base_event_id: base,
    parents,
    client_time: "2026-11-30T00:00:00Z",
    content_release: R,
    task_revision: 1,
  };
}

test("空事件 = 未选", () => {
  const merged = mergeEvents([]);
  assert.equal(stateFor(merged, T).state, "none");
  assert.deepEqual(selectedTaskIds(merged), []);
});

test("单链 select → unselect 以末端为准", () => {
  const a = ev("a", "select");
  const b = ev("b", "unselect", { base: "a" });
  const merged = mergeEvents([a, b]);
  assert.equal(stateFor(merged, T).state, "unselected");
  assert.equal(stateFor(merged, T).tips[0], "b");
  assert.equal(baseEventIdFor(merged, T).base, "b");
});

test("重复事件按 event_id 去重，不重复计数", () => {
  const a = ev("a", "select");
  const merged = mergeEvents([a, a, structuredClone(a)]);
  assert.equal(merged.events.length, 1);
  assert.equal(stateFor(merged, T).state, "selected");
});

test("同一 ID 不同内容被拒绝为错误", () => {
  const a = ev("a", "select");
  const b = ev("a", "unselect");
  const merged = mergeEvents([a, b]);
  assert.ok(merged.errors.some((e) => e.code === "E_EVENT_ID_COLLISION"));
});

test("两台设备对同一任务同向并发 → agreed，可写合并事件", () => {
  const a = ev("a", "select", { device: "d1" });
  const b = ev("b", "select", { device: "d2" });
  const merged = mergeEvents([a, b]);
  assert.equal(stateFor(merged, T).state, "agreed");
  assert.equal(stateFor(merged, T).conflict, false);
  const merge = makeMergeEvent({ taskId: T, op: "select", tipIds: ["a", "b"], deviceId: "d1", release: R, revision: 1 });
  const merged2 = mergeEvents([a, b, merge]);
  assert.equal(stateFor(merged2, T).state, "selected");
  assert.equal(stateFor(merged2, T).tips.length, 1);
});

test("两台设备反向并发 → conflict，合并事件 parents 解决", () => {
  const a = ev("a", "select", { device: "d1" });
  const b = ev("b", "unselect", { device: "d2" });
  const merged = mergeEvents([a, b]);
  assert.equal(stateFor(merged, T).state, "conflict");
  assert.equal(merged.conflicts.length, 1);
  assert.equal(baseEventIdFor(merged, T).ok, false);
  const merge = makeMergeEvent({ taskId: T, op: "unselect", tipIds: ["a", "b"], deviceId: "d3", release: R, revision: 1 });
  const merged2 = mergeEvents([a, b, merge]);
  assert.equal(stateFor(merged2, T).state, "unselected");
});

test("未知父事件 → unknown，不用时钟猜测", () => {
  const b = ev("b", "select", { base: "missing" });
  const merged = mergeEvents([b]);
  assert.equal(stateFor(merged, T).state, "unknown");
  assert.ok(merged.errors.some((e) => e.code === "E_UNKNOWN_PARENT"));
});

test("父事件属于另一任务 → 错误", () => {
  const a = ev("a", "select", { task: "other" });
  const b = ev("b", "select", { base: "a" });
  const merged = mergeEvents([a, b]);
  assert.equal(stateFor(merged, T).state, "unknown");
  assert.ok(merged.errors.some((e) => e.code === "E_PARENT_TASK"));
});

test("环形因果链 → unknown", () => {
  const a = ev("a", "select", { base: "b" });
  const b = ev("b", "select", { base: "a" });
  const merged = mergeEvents([a, b]);
  assert.equal(stateFor(merged, T).state, "unknown");
  assert.ok(merged.errors.some((e) => e.code === "E_CYCLE"));
});

test("不同任务互不影响", () => {
  const a = ev("a", "select", { task: "t1" });
  const b = ev("b", "select", { task: "t2" });
  const merged = mergeEvents([a, b]);
  assert.deepEqual(selectedTaskIds(merged), ["t1", "t2"]);
});

test("makeEvent 生成 UUID 与本地时间，base 正确", () => {
  const e = makeEvent({ taskId: T, op: "select", baseEventId: null, deviceId: "d1", release: 4, revision: 2 });
  assert.match(e.event_id, /^[0-9a-f-]{36}$/);
  assert.equal(e.normalized, undefined);
  assert.equal(e.base_event_id, null);
  assert.deepEqual(e.parents, []);
  assert.equal(e.task_revision, 2);
});
