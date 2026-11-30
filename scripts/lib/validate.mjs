import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const BOOKS = ["Strang", "同济"];
export const VERIFICATION_STATES = ["draft", "math_checked"];
export const PRIORITIES = ["A", "B", "C"];
export const SCOPES = ["active", "pending", "reference"];

export function sha256Buffer(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

export function sha256File(file) {
  return sha256Buffer(fs.readFileSync(file));
}

export function sha256Text(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function readJson(file) {
  const raw = fs.readFileSync(file, "utf8");
  try {
    return JSON.parse(raw);
  } catch (err) {
    const e = new Error(`JSON 解析失败: ${file}: ${err.message}`);
    e.code = "E_JSON";
    throw e;
  }
}

export function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * Canonical task content used by approvals. Kept deliberately small and stable:
 * it binds the question, answer, grading points, hints and assessment identity,
 * and must be reproducible in Node, Python (Anki add-on) and tests.
 */
export function normalizeHints(hints) {
  return (hints || []).map((h) =>
    typeof h === "string"
      ? { text: h, reveals_core: false }
      : { text: String(h?.text ?? ""), reveals_core: Boolean(h?.reveals_core) }
  );
}

export function taskContentCanonical(task) {
  const grading = (task.grading_points || []).map((g) =>
    typeof g === "string" ? g : String(g?.text ?? "")
  );
  const parts = [
    "betterla-task-v1",
    String(task.task_id ?? ""),
    String(task.unit_id ?? ""),
    String(task.kind ?? ""),
    String(task.question ?? ""),
    String(task.answer ?? ""),
    JSON.stringify(grading),
    JSON.stringify(normalizeHints(task.hints)),
    String(task.assessment_key ?? ""),
    JSON.stringify(task.objective_ids || []),
    task.proof_depth == null ? "" : String(task.proof_depth),
  ];
  return parts.join("\n");
}

export function taskContentHash(task) {
  return sha256Text(taskContentCanonical(task));
}

export function isSafeRelPath(p) {
  if (typeof p !== "string" || !p.trim()) return false;
  if (p.includes("\\") || p.includes("\0")) return false;
  if (p.startsWith("/") || /^[a-zA-Z]:/.test(p)) return false;
  const parts = p.split("/");
  return parts.every((part) => part && part !== "." && part !== "..");
}

export function loadPackage(dir) {
  const manifestPath = path.join(dir, "manifest.json");
  const manifest = readJson(manifestPath);
  if (!manifest || typeof manifest !== "object") {
    throw new Error("manifest.json 不是对象");
  }
  const contentRel = manifest.content_file;
  if (!isSafeRelPath(contentRel)) {
    throw new Error(`content_file 路径不安全: ${contentRel}`);
  }
  const contentPath = path.join(dir, contentRel);
  const raw = fs.readFileSync(contentPath);
  const content = JSON.parse(raw.toString("utf8"));
  return {
    dir,
    manifestPath,
    manifest,
    contentPath,
    raw,
    content,
    contentSha256: sha256Buffer(raw),
  };
}

function pushError(errors, code, where, message, id) {
  errors.push({ code, where, message, ...(id ? { id } : {}) });
}

function isStr(v) {
  return typeof v === "string";
}

function isInt(v) {
  return Number.isInteger(v);
}

function checkSourceRefs(refs, where, errors, { required = false } = {}) {
  if (!Array.isArray(refs)) {
    if (required) pushError(errors, "E_REF", where, "source_refs 必须是数组");
    return;
  }
  refs.forEach((ref, i) => {
    const w = `${where}.source_refs[${i}]`;
    if (!ref || typeof ref !== "object") {
      pushError(errors, "E_REF", w, "来源必须是对象");
      return;
    }
    if (!BOOKS.includes(ref.source)) {
      pushError(errors, "E_REF", w, `未知教材来源: ${ref.source}`);
    }
    if (!isStr(ref.locator) || !ref.locator.trim()) {
      pushError(errors, "E_REF", w, "缺少 locator");
    }
    if (ref.pdf_pages != null && (!Array.isArray(ref.pdf_pages) || !ref.pdf_pages.every(isInt))) {
      pushError(errors, "E_REF", w, "pdf_pages 必须是整数数组");
    }
  });
}

/**
 * Read-only validation of an author content package.
 * Returns { ok, errors, warnings, stats } and never writes to the package.
 */
export function validatePackage(pkg, options = {}) {
  const errors = [];
  const warnings = [];
  const { manifest, content } = pkg;
  const allowDraft = options.allowDraft !== false;

  if (manifest.format !== "betterla-web-content") {
    pushError(errors, "E_MANIFEST", "manifest.format", "format 必须为 betterla-web-content");
  }
  if (manifest.schema_version !== 1) {
    pushError(errors, "E_MANIFEST", "manifest.schema_version", "仅支持 schema_version=1");
  }
  if (manifest.mode !== "snapshot") {
    pushError(errors, "E_MANIFEST", "manifest.mode", "V1 仅支持 snapshot 模式");
  }
  if (manifest.default_selection !== "unselected") {
    pushError(errors, "E_MANIFEST", "manifest.default_selection", "默认选择必须为 unselected");
  }
  if (!isStr(manifest.package_id) || !/^[A-Za-z0-9._-]+$/.test(manifest.package_id)) {
    pushError(errors, "E_MANIFEST", "manifest.package_id", "package_id 缺失或含非法字符");
  }
  if (!isInt(manifest.release_version) || manifest.release_version < 1) {
    pushError(errors, "E_MANIFEST", "manifest.release_version", "release_version 必须是正整数");
  }
  if (manifest.content_sha256 !== pkg.contentSha256) {
    pushError(
      errors,
      "E_SHA",
      "manifest.content_sha256",
      `内容哈希不匹配：manifest=${manifest.content_sha256} 实际=${pkg.contentSha256}`
    );
  }

  const assets = Array.isArray(manifest.assets) ? manifest.assets : [];
  if (!Array.isArray(manifest.assets)) {
    pushError(errors, "E_MANIFEST", "manifest.assets", "assets 必须是数组");
  }
  const assetMap = new Map();
  assets.forEach((asset, i) => {
    const w = `manifest.assets[${i}]`;
    if (!asset || !isSafeRelPath(asset.path)) {
      pushError(errors, "E_ASSET", w, "资源路径不安全或为空");
      return;
    }
    if (!asset.path.startsWith("media/")) {
      pushError(errors, "E_ASSET", w, "资源必须位于 media/ 下");
    }
    if (assetMap.has(asset.path)) {
      pushError(errors, "E_ASSET", w, `重复资源: ${asset.path}`);
    }
    assetMap.set(asset.path, asset);
    const full = path.join(pkg.dir, asset.path);
    if (!fs.existsSync(full)) {
      pushError(errors, "E_ASSET", w, `资源不存在: ${asset.path}`);
      return;
    }
    const actual = sha256File(full);
    if (asset.sha256 !== actual) {
      pushError(errors, "E_ASSET", w, `资源哈希不匹配: ${asset.path}`);
    }
  });

  const knownIds = content.known_knowledge_ids;
  if (!Array.isArray(knownIds) || knownIds.some((x) => !isStr(x) || !x.trim())) {
    pushError(errors, "E_SCHEMA", "known_knowledge_ids", "必须是字符串数组");
  }
  const knownSet = new Set(Array.isArray(knownIds) ? knownIds : []);
  if (knownSet.size !== (knownIds || []).length) {
    pushError(errors, "E_DUP", "known_knowledge_ids", "知识 ID 存在重复");
  }

  const units = Array.isArray(content.units) ? content.units : [];
  const tasks = Array.isArray(content.tasks) ? content.tasks : [];
  const objectives = Array.isArray(content.objectives) ? content.objectives : [];
  const modules = Array.isArray(content.modules) ? content.modules : [];
  if (!Array.isArray(content.units)) pushError(errors, "E_SCHEMA", "units", "必须是数组");
  if (!Array.isArray(content.tasks)) pushError(errors, "E_SCHEMA", "tasks", "必须是数组");
  if (!Array.isArray(content.objectives)) pushError(errors, "E_SCHEMA", "objectives", "必须是数组");
  if (!Array.isArray(content.modules)) pushError(errors, "E_SCHEMA", "modules", "必须是数组");

  const unitMap = new Map();
  const unitIds = new Set();
  const taskIds = new Set();
  const objectiveIds = new Set();
  const moduleIds = new Set();
  const primaryCount = new Map();
  const referenced = new Set();

  units.forEach((unit, i) => {
    const w = `units[${i}]`;
    if (!unit || typeof unit !== "object") {
      pushError(errors, "E_UNIT", w, "单元必须是对象");
      return;
    }
    if (!isStr(unit.unit_id) || !unit.unit_id) {
      pushError(errors, "E_UNIT", w, "缺少 unit_id");
      return;
    }
    if (unitIds.has(unit.unit_id)) {
      pushError(errors, "E_DUP", w, `重复 unit_id: ${unit.unit_id}`, unit.unit_id);
    }
    unitIds.add(unit.unit_id);
    unitMap.set(unit.unit_id, unit);
    if (!isStr(unit.title) || !unit.title.trim()) {
      pushError(errors, "E_UNIT", w, "缺少标题", unit.unit_id);
    }
    if (!isInt(unit.revision) || unit.revision < 1) {
      pushError(errors, "E_REV", w, "revision 必须是正整数", unit.unit_id);
    }
    if (!VERIFICATION_STATES.includes(unit.verification_state)) {
      pushError(errors, "E_STATE", w, `未知 verification_state: ${unit.verification_state}`, unit.unit_id);
    }
    if (!Array.isArray(unit.sections) || unit.sections.length === 0) {
      pushError(errors, "E_UNIT", w, "sections 不能为空（未撰写应通过索引占位表达，而不是空正文）", unit.unit_id);
    } else {
      unit.sections.forEach((sec, j) => {
        const sw = `${w}.sections[${j}]`;
        if (!sec || typeof sec !== "object") {
          pushError(errors, "E_SECTION", sw, "章节必须是对象", unit.unit_id);
          return;
        }
        if (!isStr(sec.heading) || !sec.heading.trim()) {
          pushError(errors, "E_SECTION", sw, "缺少 heading", unit.unit_id);
        }
        if (!isStr(sec.body) || !sec.body.trim()) {
          pushError(errors, "E_SECTION", sw, "正文为空", unit.unit_id);
        } else {
          // LaTeX 里的换行加间距写法 `\\[4pt]` 会被朴素正则误认成 `\[` 定界符，
          // 所以这里手工数：只认「前面不是反斜杠」的那个反斜杠。
          const countDelim = (text, next) => {
            let n = 0;
            for (let i = 0; i < text.length - 1; i++) {
              if (text[i] !== "\\") continue;
              if (i > 0 && text[i - 1] === "\\") continue;
              if (text[i + 1] === next) n++;
            }
            return n;
          };
          const opensInline = countDelim(sec.body, "(");
          const closesInline = countDelim(sec.body, ")");
          const opensDisplay = countDelim(sec.body, "[");
          const closesDisplay = countDelim(sec.body, "]");
          if (opensInline !== closesInline || opensDisplay !== closesDisplay) {
            warnings.push({
              code: "W_TEX_UNBALANCED",
              where: sw,
              message: `TeX 定界符数量不平衡（inline ${opensInline}/${closesInline}，display ${opensDisplay}/${closesDisplay}）`,
              id: unit.unit_id,
            });
          }
        }
        if (sec.figure != null) {
          const f = sec.figure;
          if (!f || !isStr(f.asset) || !isSafeRelPath(f.asset)) {
            pushError(errors, "E_FIGURE", sw, "figure.asset 路径非法", unit.unit_id);
          } else if (!assetMap.has(f.asset)) {
            pushError(errors, "E_FIGURE", sw, `图示未在 manifest.assets 中声明: ${f.asset}`, unit.unit_id);
          }
          if (!f || !isStr(f.alt) || !f.alt.trim()) {
            pushError(errors, "E_FIGURE", sw, "图示缺少 alt 文本", unit.unit_id);
          }
        }
      });
    }

    if (!Array.isArray(unit.primary_knowledge_ids)) {
      pushError(errors, "E_KNOW", w, "primary_knowledge_ids 必须是数组", unit.unit_id);
    } else {
      unit.primary_knowledge_ids.forEach((kid) => {
        if (!knownSet.has(kid)) {
          pushError(errors, "E_KNOW", w, `未知知识 ID: ${kid}`, unit.unit_id);
        }
        primaryCount.set(kid, (primaryCount.get(kid) || 0) + 1);
        referenced.add(kid);
      });
    }
    if (!Array.isArray(unit.referenced_knowledge_ids)) {
      pushError(errors, "E_KNOW", w, "referenced_knowledge_ids 必须是数组", unit.unit_id);
    } else {
      unit.referenced_knowledge_ids.forEach((kid) => {
        if (!knownSet.has(kid)) {
          pushError(errors, "E_KNOW", w, `未知知识 ID: ${kid}`, unit.unit_id);
        }
        referenced.add(kid);
      });
    }

    if (!Array.isArray(unit.navigation) || unit.navigation.length === 0) {
      pushError(errors, "E_NAV", w, "navigation 不能为空", unit.unit_id);
    } else {
      unit.navigation.forEach((nav, j) => {
        const nw = `${w}.navigation[${j}]`;
        if (!nav || !BOOKS.includes(nav.book) || !isStr(nav.locator) || !nav.locator.trim()) {
          pushError(errors, "E_NAV", nw, "导航项需要合法 book 与 locator", unit.unit_id);
        }
        if (nav && nav.module_id != null && !isStr(nav.module_id)) {
          pushError(errors, "E_NAV", nw, "module_id 必须是字符串或 null", unit.unit_id);
        }
      });
    }

    if (!Array.isArray(unit.relations)) {
      pushError(errors, "E_REL", w, "relations 必须是数组", unit.unit_id);
    } else {
      unit.relations.forEach((rel, j) => {
        const rw = `${w}.relations[${j}]`;
        if (!rel || !isStr(rel.target) || !rel.target) {
          pushError(errors, "E_REL", rw, "关联缺少 target", unit.unit_id);
        }
        if (!rel || !isStr(rel.kind) || !rel.kind) {
          pushError(errors, "E_REL", rw, "关联缺少 kind", unit.unit_id);
        }
      });
    }
    checkSourceRefs(unit.source_refs, w, errors, { required: true });
    if (!PRIORITIES.includes(unit.priority)) {
      pushError(errors, "E_PRIORITY", w, `未知 priority: ${unit.priority}`, unit.unit_id);
    }
    if (!allowDraft && unit.verification_state === "draft") {
      pushError(errors, "E_DRAFT", w, "正式发布不能包含 draft 单元", unit.unit_id);
    }
  });

  modules.forEach((mod, i) => {
    const w = `modules[${i}]`;
    if (!mod || !isStr(mod.module_id) || !mod.module_id) {
      pushError(errors, "E_MODULE", w, "缺少 module_id");
      return;
    }
    if (moduleIds.has(mod.module_id)) {
      pushError(errors, "E_DUP", w, `重复 module_id: ${mod.module_id}`, mod.module_id);
    }
    moduleIds.add(mod.module_id);
    if (!BOOKS.includes(mod.book)) pushError(errors, "E_MODULE", w, "未知 book", mod.module_id);
    if (!isStr(mod.locator) || !mod.locator.trim()) {
      pushError(errors, "E_MODULE", w, "缺少 locator", mod.module_id);
    }
    if (!isInt(mod.order)) pushError(errors, "E_MODULE", w, "order 必须是整数", mod.module_id);
  });

  units.forEach((unit) => {
    (unit.navigation || []).forEach((nav) => {
      if (nav?.module_id && !moduleIds.has(nav.module_id)) {
        pushError(
          errors,
          "E_NAV",
          `unit ${unit.unit_id}`,
          `导航引用不存在的 module_id: ${nav.module_id}`,
          unit.unit_id
        );
      }
    });
    (unit.relations || []).forEach((rel) => {
      if (rel?.target && !unitIds.has(rel.target)) {
        pushError(errors, "E_REL", `unit ${unit.unit_id}`, `关联目标不存在: ${rel.target}`, unit.unit_id);
      }
    });
  });

  objectives.forEach((obj, i) => {
    const w = `objectives[${i}]`;
    if (!obj || !isStr(obj.objective_id) || !obj.objective_id) {
      pushError(errors, "E_OBJ", w, "缺少 objective_id");
      return;
    }
    if (objectiveIds.has(obj.objective_id)) {
      pushError(errors, "E_DUP", w, `重复 objective_id: ${obj.objective_id}`, obj.objective_id);
    }
    objectiveIds.add(obj.objective_id);
    if (!unitIds.has(obj.unit_id)) {
      pushError(errors, "E_OBJ", w, `目标指向不存在的单元: ${obj.unit_id}`, obj.objective_id);
    }
    if (!isStr(obj.goal) || !obj.goal.trim()) {
      pushError(errors, "E_OBJ", w, "缺少 goal", obj.objective_id);
    }
    if (!Array.isArray(obj.knowledge_ids) || obj.knowledge_ids.some((k) => !knownSet.has(k))) {
      pushError(errors, "E_OBJ", w, "knowledge_ids 含未知知识 ID", obj.objective_id);
    }
    if (!Array.isArray(obj.task_ids)) {
      pushError(errors, "E_OBJ", w, "task_ids 必须是数组", obj.objective_id);
    }
    if (!["A", "B", "C"].includes(obj.importance)) {
      pushError(errors, "E_OBJ", w, `未知 importance: ${obj.importance}`, obj.objective_id);
    }
    checkSourceRefs(obj.source_refs, w, errors);
  });

  tasks.forEach((task, i) => {
    const w = `tasks[${i}]`;
    if (!task || !isStr(task.task_id) || !task.task_id) {
      pushError(errors, "E_TASK", w, "缺少 task_id");
      return;
    }
    if (taskIds.has(task.task_id)) {
      pushError(errors, "E_DUP", w, `重复 task_id: ${task.task_id}`, task.task_id);
    }
    taskIds.add(task.task_id);
    if (!unitIds.has(task.unit_id)) {
      pushError(errors, "E_TASK", w, `任务指向不存在的单元: ${task.unit_id}`, task.task_id);
    }
    if (!isStr(task.question) || !task.question.trim()) {
      pushError(errors, "E_TASK", w, "题面为空", task.task_id);
    }
    if (!isStr(task.answer) || !task.answer.trim()) {
      pushError(errors, "E_TASK", w, "答案为空", task.task_id);
    }
    if (!isStr(task.assessment_key) || !task.assessment_key.trim()) {
      pushError(errors, "E_TASK", w, "缺少 assessment_key", task.task_id);
    }
    if (!isInt(task.revision) || task.revision < 1) {
      pushError(errors, "E_REV", w, "revision 必须是正整数", task.task_id);
    }
    if (!VERIFICATION_STATES.includes(task.verification_state)) {
      pushError(errors, "E_STATE", w, `未知 verification_state: ${task.verification_state}`, task.task_id);
    }
    if (!PRIORITIES.includes(task.priority)) {
      pushError(errors, "E_PRIORITY", w, `未知 priority: ${task.priority}`, task.task_id);
    }
    if (task.scope != null && !SCOPES.includes(task.scope)) {
      pushError(errors, "E_SCOPE", w, `未知 scope: ${task.scope}`, task.task_id);
    }
    if (!Array.isArray(task.objective_ids) || task.objective_ids.length === 0) {
      pushError(errors, "E_TASK", w, "objective_ids 不能为空", task.task_id);
    } else {
      task.objective_ids.forEach((oid) => {
        if (!objectiveIds.has(oid)) {
          pushError(errors, "E_TASK", w, `引用不存在的目标: ${oid}`, task.task_id);
        }
      });
    }
    if (!Array.isArray(task.grading_points) || task.grading_points.length === 0) {
      pushError(errors, "E_TASK", w, "缺少评分点", task.task_id);
    } else {
      task.grading_points.forEach((g, j) => {
        if (!g || !isStr(g.text) || !g.text.trim()) {
          pushError(errors, "E_TASK", `${w}.grading_points[${j}]`, "评分点为空", task.task_id);
        }
      });
    }
    if (
      task.hints != null &&
      (!Array.isArray(task.hints) ||
        task.hints.some(
          (h) =>
            !(
              isStr(h) ||
              (h && typeof h === "object" && isStr(h.text) && h.text.trim())
            )
        ))
    ) {
      pushError(errors, "E_TASK", w, "hints 必须是字符串或 {text, reveals_core} 数组", task.task_id);
    }
    if (!isStr(task.kind) || !task.kind.trim()) {
      pushError(errors, "E_TASK", w, "缺少 kind", task.task_id);
    }
    checkSourceRefs(task.source_refs, w, errors);
    if (!allowDraft && task.verification_state === "draft") {
      pushError(errors, "E_DRAFT", w, "正式发布不能包含 draft 任务", task.task_id);
    }
  });

  objectives.forEach((obj) => {
    (obj.task_ids || []).forEach((tid) => {
      if (!taskIds.has(tid)) {
        pushError(errors, "E_OBJ", `objective ${obj.objective_id}`, `引用不存在的任务: ${tid}`, obj.objective_id);
      }
    });
  });

  const aliases = content.aliases;
  if (aliases != null && (typeof aliases !== "object" || Array.isArray(aliases))) {
    pushError(errors, "E_ALIAS", "aliases", "aliases 必须是对象");
  } else if (aliases) {
    const aliasKeys = new Set();
    for (const [alias, target] of Object.entries(aliases)) {
      if (!isStr(target)) {
        pushError(errors, "E_ALIAS", `aliases.${alias}`, "别名目标必须是字符串");
        continue;
      }
      if (aliasKeys.has(alias)) {
        pushError(errors, "E_ALIAS", `aliases.${alias}`, "别名重复");
      }
      aliasKeys.add(alias);
      if (unitIds.has(alias) || taskIds.has(alias) || objectiveIds.has(alias) || knownSet.has(alias)) {
        pushError(errors, "E_ALIAS", `aliases.${alias}`, "别名与真实 ID 冲突", alias);
      }
      let cur = target;
      const seen = new Set([alias]);
      let hops = 0;
      while (aliases[cur] != null && hops < 8) {
        if (seen.has(cur)) {
          pushError(errors, "E_ALIAS", `aliases.${alias}`, "别名链存在环", alias);
          cur = null;
          break;
        }
        seen.add(cur);
        cur = aliases[cur];
        hops += 1;
      }
      if (cur == null) continue;
      if (!(unitIds.has(cur) || taskIds.has(cur) || objectiveIds.has(cur) || knownSet.has(cur))) {
        pushError(errors, "E_ALIAS", `aliases.${alias}`, `别名目标不存在: ${cur}`, alias);
      }
    }
  }

  const retirements = content.retirements;
  if (retirements != null && (typeof retirements !== "object" || Array.isArray(retirements))) {
    pushError(errors, "E_RETIRE", "retirements", "retirements 必须是对象");
  } else if (retirements) {
    for (const [id, rec] of Object.entries(retirements)) {
      if (!isStr(id) || !id) {
        pushError(errors, "E_RETIRE", "retirements", "退役 ID 非法");
      }
      if (rec != null && typeof rec !== "object") {
        pushError(errors, "E_RETIRE", `retirements.${id}`, "退役记录必须是对象", id);
      }
      if (rec && rec.replacement_id && !isStr(rec.replacement_id)) {
        pushError(errors, "E_RETIRE", `retirements.${id}`, "replacement_id 必须是字符串", id);
      }
    }
  }

  for (const kid of knownSet) {
    const count = primaryCount.get(kid) || 0;
    if (count === 0) {
      pushError(errors, "E_KNOW", "known_knowledge_ids", `知识 ID 没有主归属单元: ${kid}`, kid);
    } else if (count > 1) {
      pushError(errors, "E_KNOW", "known_knowledge_ids", `知识 ID 有多个主归属单元: ${kid}`, kid);
    }
  }

  if (manifest.counts) {
    const expected = { units: units.length, tasks: tasks.length, objectives: objectives.length };
    for (const [k, v] of Object.entries(expected)) {
      if (manifest.counts[k] !== v) {
        pushError(errors, "E_COUNTS", `manifest.counts.${k}`, `计数不符：manifest=${manifest.counts[k]} 实际=${v}`);
      }
    }
  } else {
    pushError(errors, "E_MANIFEST", "manifest.counts", "缺少 counts");
  }

  const questions = new Map();
  tasks.forEach((task) => {
    const key = `${task.question}\u0000${task.answer}`;
    if (questions.has(key)) {
      warnings.push({
        code: "W_DUP_TASK_TEXT",
        where: `task ${task.task_id}`,
        message: `与 ${questions.get(key)} 的题面及答案完全相同`,
        id: task.task_id,
      });
    } else {
      questions.set(key, task.task_id);
    }
  });

  const stats = {
    package_id: manifest.package_id,
    release_version: manifest.release_version,
    content_sha256: pkg.contentSha256,
    units: units.length,
    tasks: tasks.length,
    objectives: objectives.length,
    modules: modules.length,
    known: knownSet.size,
    drafts: {
      units: units.filter((u) => u.verification_state === "draft").length,
      tasks: tasks.filter((t) => t.verification_state === "draft").length,
    },
    assets: assets.length,
    aliases: aliases ? Object.keys(aliases).length : 0,
    retirements: retirements ? Object.keys(retirements).length : 0,
  };

  return { ok: errors.length === 0, errors, warnings, stats };
}

export function formatReport(report) {
  const lines = [];
  if (report.errors.length) {
    lines.push(`校验失败：${report.errors.length} 个错误`);
    for (const e of report.errors) {
      lines.push(`  [${e.code}] ${e.where}: ${e.message}`);
    }
  } else {
    lines.push("校验通过：0 个错误");
  }
  if (report.warnings.length) {
    lines.push(`警告：${report.warnings.length} 项`);
    for (const w of report.warnings.slice(0, 30)) {
      lines.push(`  [${w.code}] ${w.where}: ${w.message}`);
    }
    if (report.warnings.length > 30) lines.push(`  ……另有 ${report.warnings.length - 30} 项警告`);
  }
  const s = report.stats;
  if (s) {
    lines.push(
      `统计：release ${s.release_version}，${s.units} 单元 / ${s.tasks} 任务 / ${s.objectives} 目标；` +
        `draft 单元 ${s.drafts.units}，draft 任务 ${s.drafts.tasks}；资源 ${s.assets}`
    );
  }
  return lines.join("\n");
}
