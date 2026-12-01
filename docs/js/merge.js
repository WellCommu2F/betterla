/**
 * Selection event merge.
 *
 * Contract: per task, build the causal chain of base_event_id / parents.
 * The unique event without successors is the effective selection. If there are
 * several concurrent tips with the same op, the intent is shared and a merge
 * event is written; with different ops it is a conflict that must be resolved
 * explicitly. Clocks never decide the winner.
 */

function canon(event) {
  return JSON.stringify({
    event_id: event.event_id,
    device_id: event.device_id,
    task_id: event.task_id,
    op: event.op,
    base_event_id: event.base_event_id ?? null,
    parents: [...(event.parents || [])].sort(),
    content_release: event.content_release ?? null,
    task_revision: event.task_revision ?? null,
  });
}

export function normalizeEvent(raw) {
  return {
    event_id: String(raw.event_id || ""),
    device_id: String(raw.device_id || ""),
    task_id: String(raw.task_id || ""),
    op: raw.op === "select" ? "select" : raw.op === "unselect" ? "unselect" : String(raw.op || ""),
    base_event_id: raw.base_event_id == null ? null : String(raw.base_event_id),
    parents: Array.isArray(raw.parents) ? raw.parents.map(String) : [],
    client_time: raw.client_time || null,
    content_release: raw.content_release ?? null,
    task_revision: raw.task_revision ?? null,
  };
}

export function mergeEvents(rawEvents) {
  const errors = [];
  const byId = new Map();

  for (const raw of rawEvents || []) {
    const event = normalizeEvent(raw);
    if (!event.event_id || !event.task_id) {
      errors.push({ code: "E_EVENT_FIELDS", message: "事件缺少 event_id 或 task_id", event_id: event.event_id });
      continue;
    }
    if (!["select", "unselect"].includes(event.op)) {
      errors.push({ code: "E_EVENT_OP", message: `未知操作: ${event.op}`, event_id: event.event_id });
      continue;
    }
    if (!event.device_id) {
      errors.push({ code: "E_EVENT_DEVICE", message: "事件缺少 device_id", event_id: event.event_id });
    }
    const existing = byId.get(event.event_id);
    if (existing) {
      if (canon(existing) !== canon(event)) {
        errors.push({
          code: "E_EVENT_ID_COLLISION",
          message: "同一 event_id 出现不同内容；拒绝猜测",
          event_id: event.event_id,
        });
      }
      continue;
    }
    byId.set(event.event_id, event);
  }

  const byTask = new Map();
  for (const event of byId.values()) {
    if (!byTask.has(event.task_id)) byTask.set(event.task_id, []);
    byTask.get(event.task_id).push(event);
  }

  const tasks = {};
  const conflicts = [];

  for (const [taskId, events] of byTask) {
    const unresolved = [];
    const taskErrors = [];
    const children = new Map();
    for (const e of events) {
      const parents = [...new Set([...(e.base_event_id ? [e.base_event_id] : []), ...e.parents])];
      for (const pid of parents) {
        const parent = byId.get(pid);
        if (!parent) {
          taskErrors.push({ code: "E_UNKNOWN_PARENT", message: `父事件尚未同步: ${pid}`, event_id: e.event_id });
          unresolved.push(e.event_id);
          continue;
        }
        if (parent.task_id !== taskId) {
          taskErrors.push({ code: "E_PARENT_TASK", message: `父事件属于另一任务: ${pid}`, event_id: e.event_id });
          unresolved.push(e.event_id);
          continue;
        }
        if (!children.has(pid)) children.set(pid, new Set());
        children.get(pid).add(e.event_id);
      }
    }

    // Cycle detection over parent -> child edges.
    const color = new Map();
    const cyclic = new Set();
    const dfs = (id, stack) => {
      if (color.get(id) === 1) {
        for (const node of stack) cyclic.add(node);
        return;
      }
      if (color.get(id) === 2) return;
      color.set(id, 1);
      stack.push(id);
      for (const child of children.get(id) || []) dfs(child, stack);
      stack.pop();
      color.set(id, 2);
    };
    for (const e of events) dfs(e.event_id, []);
    for (const id of cyclic) {
      taskErrors.push({ code: "E_CYCLE", message: "事件因果链存在环", event_id: id });
      unresolved.push(id);
    }

    const tips = events.filter((e) => !(children.get(e.event_id)?.size > 0) && !cyclic.has(e.event_id));
    let state;
    let op = null;
    if (unresolved.length) {
      state = "unknown";
    } else if (tips.length === 0) {
      state = "unknown";
      taskErrors.push({ code: "E_NO_TIP", message: "没有可判定的末端事件" });
    } else if (tips.length === 1) {
      op = tips[0].op;
      state = op === "select" ? "selected" : "unselected";
    } else {
      const ops = new Set(tips.map((t) => t.op));
      if (ops.size === 1) {
        op = tips[0].op;
        state = "agreed";
      } else {
        state = "conflict";
      }
    }

    const result = {
      state,
      op,
      tips: tips.map((t) => t.event_id),
      tip_events: tips,
      conflict: state === "conflict",
      unresolved: state === "unknown",
      merged_intent: state === "agreed",
      errors: taskErrors,
    };
    tasks[taskId] = result;
    if (state === "conflict") {
      conflicts.push({ task_id: taskId, tips: result.tip_events });
    }
    errors.push(...taskErrors);
  }

  return { tasks, conflicts, errors, events: [...byId.values()] };
}

export function stateFor(merged, taskId) {
  return (
    merged.tasks[taskId] || {
      state: "none",
      op: null,
      tips: [],
      tip_events: [],
      conflict: false,
      unresolved: false,
      merged_intent: false,
      errors: [],
    }
  );
}

/** Stable base for the next user action. Returns null when the chain must be resolved first. */
export function baseEventIdFor(merged, taskId) {
  const st = stateFor(merged, taskId);
  if (st.state === "none") return { base: null, ok: true };
  if (st.state === "selected" || st.state === "unselected") return { base: st.tips[0], ok: true };
  return { base: null, ok: false, reason: st.state === "conflict" ? "存在并发冲突，请先明确选择" : st.state === "agreed" ? "存在同向并发末端，需先写入合并事件" : "存在未同步的父事件，请先同步" };
}

export function selectedTaskIds(merged) {
  const out = [];
  for (const [taskId, st] of Object.entries(merged.tasks)) {
    if ((st.state === "selected" || st.state === "agreed") && st.op === "select") out.push(taskId);
  }
  return out.sort();
}

export function makeEvent({ taskId, op, baseEventId = null, parents = [], deviceId, release, revision }) {
  return {
    event_id: crypto.randomUUID ? crypto.randomUUID() : makeUuid(),
    device_id: deviceId,
    task_id: taskId,
    op,
    base_event_id: baseEventId,
    parents: [...parents],
    client_time: new Date().toISOString(),
    content_release: release,
    task_revision: revision,
  };
}

function makeUuid() {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Merge event for same-op concurrent tips, or for an explicit conflict resolution. */
export function makeMergeEvent({ taskId, op, tipIds, deviceId, release, revision }) {
  return makeEvent({
    taskId,
    op,
    baseEventId: null,
    parents: [...tipIds].sort(),
    deviceId,
    release,
    revision,
  });
}
