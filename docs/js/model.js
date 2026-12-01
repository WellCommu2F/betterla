/** Indexes derived from the author snapshot. No content is invented here. */

export const BOOKS = ["Strang", "同济"];

export function chapterOf(locator) {
  const s = String(locator || "");
  if (/^A\d*$/.test(s)) return "A";
  return s.split(".")[0] || s;
}

export function chapterLabel(key) {
  if (key === "A") return "附录";
  if (/^\d+$/.test(key)) return `第 ${key} 章`;
  return key;
}

export function sectionLabel(locator) {
  const s = String(locator || "");
  if (/^A\d+$/.test(s)) return s;
  return `§${s}`;
}

export function buildModel(content) {
  const unitMap = new Map(content.units.map((u) => [u.unit_id, u]));
  const taskMap = new Map(content.tasks.map((t) => [t.task_id, t]));
  const objectiveMap = new Map(content.objectives.map((o) => [o.objective_id, o]));
  const moduleMap = new Map(content.modules.map((m) => [m.module_id, m]));
  const aliasMap = new Map(Object.entries(content.aliases || {}));

  const knowledgeToUnit = new Map();
  const tasksByUnit = new Map();
  const objectivesByUnit = new Map();
  const unitsByLocator = new Map();

  for (const unit of content.units) {
    for (const kid of unit.primary_knowledge_ids || []) knowledgeToUnit.set(kid, unit);
    tasksByUnit.set(unit.unit_id, []);
    objectivesByUnit.set(unit.unit_id, []);
    for (const nav of unit.navigation || []) {
      const key = `${nav.book}|${nav.locator}`;
      if (!unitsByLocator.has(key)) unitsByLocator.set(key, []);
      const list = unitsByLocator.get(key);
      if (!list.includes(unit)) list.push(unit);
    }
  }
  for (const task of content.tasks) {
    tasksByUnit.get(task.unit_id)?.push(task);
  }
  for (const obj of content.objectives) {
    objectivesByUnit.get(obj.unit_id)?.push(obj);
  }

  const books = {};
  for (const book of BOOKS) {
    const modules = content.modules.filter((m) => m.book === book).sort((a, b) => a.order - b.order);
    const chapters = new Map();
    const seenUnits = new Set();
    const order = [];

    const ensureChapter = (key) => {
      if (!chapters.has(key)) {
        chapters.set(key, { key, label: chapterLabel(key), sections: [] });
      }
      return chapters.get(key);
    };

    for (const mod of modules) {
      const loc = String(mod.locator);
      const isChapter = /^\d+$/.test(loc) || /^A\d*$/.test(loc);
      const key = chapterOf(loc);
      const chapter = ensureChapter(key);
      if (isChapter) {
        chapter.module = mod;
        chapter.locator = loc;
        chapter.overviewUnits = unitsByLocator.get(`${book}|${loc}`) || [];
        for (const unit of chapter.overviewUnits) {
          if (!seenUnits.has(unit.unit_id)) {
            seenUnits.add(unit.unit_id);
            order.push(unit);
          }
        }
        continue;
      }
      const units = unitsByLocator.get(`${book}|${loc}`) || [];
      chapter.sections.push({ locator: loc, module: mod, units });
      for (const unit of units) {
        if (!seenUnits.has(unit.unit_id)) {
          seenUnits.add(unit.unit_id);
          order.push(unit);
        }
      }
    }

    // A unit can point at a locator that has no module row (legacy null module_id).
    for (const unit of content.units) {
      for (const nav of unit.navigation || []) {
        if (nav.book !== book) continue;
        const loc = String(nav.locator);
        if (modules.some((m) => String(m.locator) === loc)) continue;
        const key = chapterOf(loc);
        const chapter = ensureChapter(key);
        chapter.sections.push({ locator: loc, module: null, units: [unit] });
        if (!seenUnits.has(unit.unit_id)) {
          seenUnits.add(unit.unit_id);
          order.push(unit);
        }
      }
    }

    const chapterList = [...chapters.values()].sort((a, b) => {
      const ao = a.module?.order ?? minOrder(a.sections);
      const bo = b.module?.order ?? minOrder(b.sections);
      return ao - bo;
    });
    for (const chapter of chapterList) {
      chapter.sections.sort((a, b) => {
        const ao = a.module?.order ?? minOrder([a]);
        const bo = b.module?.order ?? minOrder([b]);
        return ao - bo;
      });
      chapter.unitCount = new Set(
        [...chapter.sections.flatMap((s) => s.units.map((u) => u.unit_id)), ...(chapter.overviewUnits || []).map((u) => u.unit_id)]
      ).size;
    }
    const orderIndex = new Map(order.map((u, i) => [u.unit_id, i]));
    books[book] = { book, chapters: chapterList, order, orderIndex };
  }

  const model = {
    content,
    unitMap,
    taskMap,
    objectiveMap,
    moduleMap,
    aliasMap,
    knowledgeToUnit,
    tasksByUnit,
    objectivesByUnit,
    unitsByLocator,
    books,
    build: content.build,
  };
  model.resolveId = (raw) => resolveId(model, raw);
  model.neighbors = (unitId, book) => neighbors(model, unitId, book);
  return model;
}

function minOrder(sections) {
  let min = Number.MAX_SAFE_INTEGER;
  for (const s of sections) {
    const o = s.module?.order;
    if (typeof o === "number" && o < min) min = o;
  }
  return min === Number.MAX_SAFE_INTEGER ? 0 : min;
}

export function resolveId(model, raw) {
  let id = decodeURIComponent(String(raw || ""));
  const seen = new Set();
  for (let i = 0; i < 8 && model.aliasMap.has(id); i += 1) {
    if (seen.has(id)) break;
    seen.add(id);
    id = model.aliasMap.get(id);
  }
  if (model.unitMap.has(id)) return { type: "unit", unit: model.unitMap.get(id) };
  if (model.taskMap.has(id)) {
    const task = model.taskMap.get(id);
    return { type: "task", task, unit: model.unitMap.get(task.unit_id) };
  }
  if (model.objectiveMap.has(id)) {
    const obj = model.objectiveMap.get(id);
    return { type: "objective", objective: obj, unit: model.unitMap.get(obj.unit_id) };
  }
  if (model.knowledgeToUnit.has(id)) {
    return { type: "knowledge", knowledge_id: id, unit: model.knowledgeToUnit.get(id) };
  }
  return { type: "unknown", id };
}

export function unitBook(unit, preferred = "Strang") {
  const books = [...new Set((unit?.navigation || []).map((n) => n.book))];
  if (books.includes(preferred)) return preferred;
  return books[0] || preferred;
}

export function unitLocators(unit, book) {
  return (unit?.navigation || []).filter((n) => n.book === book).map((n) => n.locator);
}

export function neighbors(model, unitId, book) {
  const list = model.books[book]?.order || [];
  const idx = list.findIndex((u) => u.unit_id === unitId);
  if (idx < 0) return { prev: null, next: null };
  return { prev: list[idx - 1] || null, next: list[idx + 1] || null };
}

export function statusLabel(unit) {
  return unit.verification_state === "math_checked" ? "历史核查标记" : "待审草稿";
}
