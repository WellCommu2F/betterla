import { selectedTaskIds, stateFor } from "./merge.js";
import { uuid } from "./util.js";

export const ACK_OK = new Set(["created", "updated", "already", "exists"]);

export function approvalOf(task) {
  return task?._approval || { status: "none" };
}

export function approvalBadge(status) {
  if (status === "approved") return { label: "已批准", cls: "badge-approved" };
  if (status === "stale") return { label: "批准失效", cls: "badge-stale" };
  return { label: "未批准", cls: "badge-neutral" };
}

export function taskSelectionState(task, merged, acks) {
  const st = stateFor(merged, task.task_id);
  if (st.state === "conflict") return { state: "conflict", label: "并发冲突", cls: "badge-conflict", merged: st };
  if (st.state === "unknown" || st.state === "none") {
    return { state: "unselected", label: "未选", cls: "badge-neutral", merged: st };
  }
  const wantsSelect = st.op === "select";
  if (!wantsSelect) return { state: "unselected", label: "未选", cls: "badge-neutral", merged: st };

  const ack = (acks || []).find(
    (a) => a.task_id === task.task_id && a.event_id === st.tips[0] && a.revision === task.revision && ACK_OK.has(a.result)
  );
  if (ack) {
    return { state: "acknowledged", label: "已入储备", cls: "badge-approved", merged: st, ack };
  }
  const staleAck = (acks || []).find((a) => a.task_id === task.task_id && ACK_OK.has(a.result));
  return {
    state: "selected_pending",
    label: staleAck ? "已选 · 回执过期（修订已变）" : "已选 · 待批准",
    cls: "badge-checked",
    merged: st,
  };
}

export function selectionSummary(model, merged, acks) {
  const counts = { selected: 0, acknowledged: 0, conflict: 0, unselected: model.content.tasks.length };
  for (const task of model.content.tasks) {
    const s = taskSelectionState(task, merged, acks);
    if (s.state === "acknowledged") counts.acknowledged += 1;
    else if (s.state === "selected_pending") counts.selected += 1;
    else if (s.state === "conflict") counts.conflict += 1;
  }
  counts.unselected = model.content.tasks.length - counts.selected - counts.acknowledged - counts.conflict;
  return counts;
}

export function collectBlockers(model, merged, { requireApproval = true } = {}) {
  const blockers = [];
  const selected = new Set(selectedTaskIds(merged));
  for (const [taskId, st] of Object.entries(merged.tasks || {})) {
    if (st.state === "conflict" || st.state === "unknown") selected.add(taskId);
  }
  for (const taskId of selected) {
    const task = model.taskMap.get(taskId);
    if (!task) {
      blockers.push({ code: "B_MISSING", task_id: taskId, message: "任务已从内容快照中移除" });
      continue;
    }
    const st = stateFor(merged, taskId);
    if (st.state === "conflict") {
      blockers.push({ code: "B_CONFLICT", task_id: taskId, message: "存在并发冲突，未明确选择" });
      continue;
    }
    if (st.state !== "selected") {
      blockers.push({ code: "B_CAUSAL", task_id: taskId, message: "选择事件链未收敛（缺少父事件或存在环）" });
      continue;
    }
    if (model.content.retirements?.[taskId]) {
      blockers.push({ code: "B_RETIRED", task_id: taskId, message: "任务已退役，需人工审阅" });
      continue;
    }
    if (requireApproval && approvalOf(task).status !== "approved") {
      blockers.push({
        code: "B_UNAPPROVED",
        task_id: taskId,
        message:
          approvalOf(task).status === "stale"
            ? "审批已失效（修订或内容哈希变化）"
            : "任务尚未获得作者/用户批准",
      });
    }
  }
  return blockers;
}

/**
 * Build the manual exchange file. Formal export is all-or-nothing: a single
 * unapproved selected task blocks it rather than silently dropping tasks.
 */
export function buildSelectionExport({ model, merged, qa = false, collectionHint = null }) {
  const blockers = collectBlockers(model, merged, { requireApproval: !qa });
  const selected = selectedTaskIds(merged);
  const events = [];
  const approvals = [];
  const tasks = [];
  for (const taskId of selected) {
    const task = model.taskMap.get(taskId);
    if (!task) continue;
    const st = stateFor(merged, taskId);
    if (st.state !== "selected") continue;
    const tip = st.tip_events?.[0];
    if (tip) events.push(tip);
    tasks.push({
      task_id: task.task_id,
      revision: task.revision,
      unit_id: task.unit_id,
      title: task.question.slice(0, 80),
      approval_status: approvalOf(task).status,
    });
    if (approvalOf(task).status === "approved") {
      approvals.push({
        task_id: task.task_id,
        revision: task.revision,
        task_content_sha256: task._content_sha256 || approvalOf(task).content_sha256,
        approved_at: approvalOf(task).approved_at || null,
      });
    }
  }

  const data = {
    format: "betterla-selection",
    schema_version: 1,
    export_id: uuid(),
    generated_at: new Date().toISOString(),
    content_release: model.content.release ?? model.build?.release ?? null,
    content_sha256: model.content.content_sha256 || model.build?.content_sha256 || null,
    qa: Boolean(qa),
    formal: !qa,
    selection_events: events,
    selected_task_ids: tasks.map((t) => t.task_id).sort(),
    tasks,
    approvals: qa ? [] : approvals,
    ...(collectionHint ? { collection_hint: collectionHint } : {}),
  };
  return { ok: blockers.length === 0, blockers, data };
}

export function validateSelectionFile(data) {
  const errors = [];
  if (!data || data.format !== "betterla-selection") errors.push("format 必须为 betterla-selection");
  if (data?.schema_version !== 1) errors.push("schema_version 必须为 1");
  if (!data?.export_id) errors.push("缺少 export_id");
  if (!Array.isArray(data?.selection_events)) errors.push("selection_events 必须是数组");
  if (!Array.isArray(data?.selected_task_ids)) errors.push("selected_task_ids 必须是数组");
  if (!Number.isInteger(data?.content_release)) errors.push("content_release 必须是整数");
  if (!/^[a-f0-9]{64}$/.test(data?.content_sha256 || "")) errors.push("content_sha256 必须是 64 位十六进制");
  if (data?.qa) errors.push("QA 文件不能作为正式选择集");
  return { ok: errors.length === 0, errors };
}
