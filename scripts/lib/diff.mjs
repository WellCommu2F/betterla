import { sha256Text, stableStringify, taskContentHash } from "./validate.mjs";

export function indexById(items, key) {
  const map = new Map();
  for (const item of items || []) map.set(item[key], item);
  return map;
}

export function unitRevisionHash(unit) {
  const subset = {
    title: unit.title,
    primary_knowledge_ids: unit.primary_knowledge_ids,
    referenced_knowledge_ids: unit.referenced_knowledge_ids,
    sections: unit.sections,
    source_refs: unit.source_refs,
    relations: unit.relations,
    navigation: unit.navigation,
    priority: unit.priority,
  };
  return sha256Text(stableStringify(subset));
}

export function taskRevisionHash(task) {
  const subset = { ...task };
  delete subset.revision;
  delete subset.reading_revision;
  delete subset.verification_state;
  delete subset.scope;
  delete subset.priority;
  return sha256Text(stableStringify(subset));
}

export function objectiveHash(obj) {
  const subset = { ...obj };
  delete subset.verification_state;
  return sha256Text(stableStringify(subset));
}

function compareCollection(prevItems, nextItems, key, hashFn, label) {
  const prev = indexById(prevItems, key);
  const next = indexById(nextItems, key);
  const added = [];
  const removed = [];
  const changed = [];
  const revisionOnly = [];
  const unchanged = [];
  for (const [id, item] of next) {
    const old = prev.get(id);
    if (!old) {
      added.push(id);
      continue;
    }
    const oldHash = hashFn(old);
    const newHash = hashFn(item);
    if (oldHash === newHash) {
      unchanged.push(id);
    } else {
      changed.push({
        id,
        old_revision: old.revision,
        new_revision: item.revision,
        revision_not_bumped: item.revision <= (old.revision ?? 0),
        old_hash: oldHash,
        new_hash: newHash,
      });
    }
    if ((item.revision ?? 0) > (old.revision ?? 0) && oldHash === newHash) {
      revisionOnly.push(id);
    }
  }
  for (const id of prev.keys()) {
    if (!next.has(id)) removed.push(id);
  }
  return { type: label, added, removed, changed, revision_only: revisionOnly, unchanged: unchanged.length };
}

/**
 * Structural diff between the installed snapshot and a candidate package.
 * This is intentionally conservative: anything that would silently delete or
 * re-purpose an identity is reported as a blocking conflict.
 */
export function diffContent(prevContent, nextContent) {
  const units = compareCollection(prevContent.units, nextContent.units, "unit_id", unitRevisionHash, "unit");
  const tasks = compareCollection(prevContent.tasks, nextContent.tasks, "task_id", taskRevisionHash, "task");
  const objectives = compareCollection(
    prevContent.objectives,
    nextContent.objectives,
    "objective_id",
    objectiveHash,
    "objective"
  );

  const prevTasks = indexById(prevContent.tasks, "task_id");
  const nextTasks = indexById(nextContent.tasks, "task_id");
  const conflicts = [];
  const warnings = [];

  const retirements = { ...(prevContent.retirements || {}), ...(nextContent.retirements || {}) };
  const isRetired = (id) => Boolean(retirements[id]);

  for (const c of tasks.changed) {
    const old = prevTasks.get(c.id);
    const next = nextTasks.get(c.id);
    if (old.assessment_key !== next.assessment_key) {
      conflicts.push({
        code: "C_TASK_SEMANTICS",
        id: c.id,
        message: `assessment_key 改变（${old.assessment_key} → ${next.assessment_key}）；语义改变必须使用新 task_id 并登记退役映射`,
      });
    }
    if (c.revision_not_bumped) {
      conflicts.push({
        code: "C_REVISION_REQUIRED",
        id: c.id,
        message: `题面/答案/评分点已变化但 revision 未增加（${old.revision} → ${next.revision}）`,
      });
    }
  }
  for (const c of units.changed) {
    if (c.revision_not_bumped) {
      conflicts.push({
        code: "C_REVISION_REQUIRED",
        id: c.id,
        message: `正文已变化但 unit revision 未增加（${c.old_revision} → ${c.new_revision}）`,
      });
    }
  }

  for (const id of units.removed) {
    if (!isRetired(id)) {
      conflicts.push({
        code: "C_UNIT_REMOVED",
        id,
        message: "候选快照删除了既有单元但没有退役记录；禁止默默删除",
      });
    }
  }
  for (const id of tasks.removed) {
    if (!isRetired(id)) {
      conflicts.push({
        code: "C_TASK_REMOVED",
        id,
        message: "候选快照删除了既有任务但没有退役记录；禁止默默删除",
      });
    }
  }
  for (const id of objectives.removed) {
    if (!isRetired(id)) {
      warnings.push({
        code: "W_OBJECTIVE_REMOVED",
        id,
        message: "候选快照移除了学习目标（旧任务引用需复查）",
      });
    }
  }

  const prevAliases = prevContent.aliases || {};
  const nextAliases = nextContent.aliases || {};
  for (const [alias, target] of Object.entries(prevAliases)) {
    if (!(alias in nextAliases)) {
      conflicts.push({
        code: "C_ALIAS_REMOVED",
        id: alias,
        message: `既有别名被删除（→ ${target}）；旧链接与旧身份会失效`,
      });
    } else if (nextAliases[alias] !== target) {
      conflicts.push({
        code: "C_ALIAS_RETARGETED",
        id: alias,
        message: `别名被重定向（${target} → ${nextAliases[alias]}）；协议禁止`,
      });
    }
  }

  for (const [id, rec] of Object.entries(nextContent.retirements || {})) {
    if (rec?.replacement_id && !nextTasks.has(rec.replacement_id) && !indexById(nextContent.units, "unit_id").has(rec.replacement_id)) {
      conflicts.push({
        code: "C_RETIRE_TARGET",
        id,
        message: `退役映射的 replacement_id 不存在: ${rec.replacement_id}`,
      });
    }
  }

  const prevRelease = prevContent.__release ?? 0;
  if (nextContent.__release != null && nextContent.__release <= prevRelease) {
    conflicts.push({
      code: "C_RELEASE_ORDER",
      id: String(nextContent.__release),
      message: `新发布号必须大于当前发布号 ${prevRelease}`,
    });
  }

  const counts = {
    units: units.added.length,
    tasks: tasks.added.length,
    objectives: objectives.added.length,
    removed_units: units.removed.length,
    removed_tasks: tasks.removed.length,
    changed_units: units.changed.length,
    changed_tasks: tasks.changed.length,
    unchanged_tasks: tasks.unchanged,
    revision_only_tasks: tasks.revision_only.length,
    new_relations: nextContent.units.reduce((n, u) => n + (u.relations || []).length, 0) -
      prevContent.units.reduce((n, u) => n + (u.relations || []).length, 0),
  };

  return {
    ok: conflicts.length === 0,
    units,
    tasks,
    objectives,
    conflicts,
    warnings,
    counts,
    approvals_invalidated: tasks.changed.map((c) => c.id),
    task_content_hashes: Object.fromEntries(nextContent.tasks.map((t) => [t.task_id, taskContentHash(t)])),
  };
}

export function formatDiff(diff, currentRelease, nextRelease) {
  const lines = [];
  lines.push(`内容差异：当前 release ${currentRelease} → 候选 release ${nextRelease}`);
  lines.push(
    `新增：${diff.counts.units} 单元 / ${diff.counts.tasks} 任务 / ${diff.counts.objectives} 目标；` +
      `修改：${diff.counts.changed_units} 单元 / ${diff.counts.changed_tasks} 任务；` +
      `删除：${diff.counts.removed_units} 单元 / ${diff.counts.removed_tasks} 任务`
  );
  if (diff.units.added.length) lines.push(`  新单元：${diff.units.added.slice(0, 12).join(", ")}${diff.units.added.length > 12 ? " …" : ""}`);
  if (diff.tasks.added.length) lines.push(`  新任务：${diff.tasks.added.slice(0, 12).join(", ")}${diff.tasks.added.length > 12 ? " …" : ""}`);
  if (diff.tasks.changed.length) {
    lines.push("  修订任务：");
    for (const c of diff.tasks.changed.slice(0, 20)) {
      lines.push(`    ${c.id}  r${c.old_revision} → r${c.new_revision}${c.revision_not_bumped ? "  [revision 未增加]" : ""}`);
    }
  }
  if (diff.conflicts.length) {
    lines.push(`阻断冲突：${diff.conflicts.length} 项`);
    for (const c of diff.conflicts) lines.push(`  [${c.code}] ${c.id}: ${c.message}`);
  } else {
    lines.push("阻断冲突：0 项");
  }
  if (diff.warnings.length) {
    lines.push(`警告：${diff.warnings.length} 项`);
    for (const w of diff.warnings) lines.push(`  [${w.code}] ${w.id}: ${w.message}`);
  }
  lines.push("新任务默认未选；旧审批不会继承到新 revision/hash。");
  return lines.join("\n");
}
