import fs from "node:fs";
import { taskContentHash } from "./validate.mjs";

export function loadApprovals(file) {
  if (!fs.existsSync(file)) {
    return { format: "betterla-approvals", schema_version: 1, approvals: [] };
  }
  const data = JSON.parse(fs.readFileSync(file, "utf8"));
  if (data.format !== "betterla-approvals" || data.schema_version !== 1) {
    throw new Error("approvals.json 格式不正确");
  }
  if (!Array.isArray(data.approvals)) throw new Error("approvals 必须是数组");
  return data;
}

/**
 * Resolve approval state for every task. An approval is only valid when the
 * revision and the canonical content hash both match the current task.
 */
export function resolveApprovals(content, approvalFile) {
  const data = loadApprovals(approvalFile);
  const byTask = new Map();
  const problems = [];
  for (const record of data.approvals) {
    if (!record || !record.task_id) {
      problems.push({ code: "A_BAD_RECORD", message: "审批记录缺少 task_id" });
      continue;
    }
    byTask.set(record.task_id, record);
  }
  const map = {};
  for (const task of content.tasks) {
    const hash = taskContentHash(task);
    const record = byTask.get(task.task_id);
    if (!record) {
      map[task.task_id] = { status: "none", content_sha256: hash };
      continue;
    }
    if (record.revision !== task.revision) {
      map[task.task_id] = {
        status: "stale",
        reason: `审批针对 r${record.revision}，当前为 r${task.revision}`,
        content_sha256: hash,
        approved_at: record.approved_at ?? null,
      };
      continue;
    }
    if (record.task_content_sha256 !== hash) {
      map[task.task_id] = {
        status: "stale",
        reason: "审批绑定的内容哈希与当前任务不一致",
        content_sha256: hash,
        approved_at: record.approved_at ?? null,
      };
      continue;
    }
    map[task.task_id] = {
      status: "approved",
      content_sha256: hash,
      approved_at: record.approved_at ?? null,
      approval_id: record.approval_id ?? null,
      approved_by: record.approved_by ?? null,
      note: record.note ?? null,
    };
  }
  for (const record of data.approvals) {
    if (!content.tasks.some((t) => t.task_id === record.task_id)) {
      problems.push({ code: "A_ORPHAN", task_id: record.task_id, message: "审批指向不存在的任务" });
    }
  }
  return { map, problems, raw: data };
}

export function writeApproval(file, record) {
  const data = loadApprovals(file);
  data.approvals = data.approvals.filter((r) => !(r.task_id === record.task_id && r.revision === record.revision));
  data.approvals.push(record);
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n", "utf8");
  return data;
}
