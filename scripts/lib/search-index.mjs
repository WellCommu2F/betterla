import { plainText, tokenize } from "../../src/js/search-core.js";

function addDoc(docs, postings, doc, fields) {
  const idx = docs.length;
  docs.push(doc);
  const seen = new Set();
  for (const field of fields) {
    for (const token of tokenize(field)) {
      if (seen.has(token)) continue;
      seen.add(token);
      let list = postings.get(token);
      if (!list) {
        list = [];
        postings.set(token, list);
      }
      list.push(idx);
    }
  }
}

export function buildSearchIndex(content, meta = {}) {
  const docs = [];
  const postings = new Map();
  const unitById = new Map(content.units.map((u) => [u.unit_id, u]));

  for (const unit of content.units) {
    const locators = (unit.navigation || []).map((n) => `${n.book} ${n.locator}`).join(" ");
    const relations = (unit.relations || []).map((r) => `${r.kind} ${r.label || ""}`).join(" ");
    const sources = (unit.source_refs || []).map((r) => `${r.source} ${r.locator} ${r.evidence || ""}`).join(" ");
    const ids = [...(unit.primary_knowledge_ids || []), ...(unit.referenced_knowledge_ids || [])].join(" ");
    const display = `${unit.title} ${ids}`;
    addDoc(
      docs,
      postings,
      {
        k: "u",
        u: unit.unit_id,
        h: unit.title,
        p: display,
        x: normalizeForIndex(`${display} ${locators} ${relations} ${sources}`),
      },
      [`${display} ${locators} ${relations} ${sources} ${unit.unit_id}`]
    );

    unit.sections.forEach((section, index) => {
      const p = plainText(section.body);
      addDoc(
        docs,
        postings,
        {
          k: "s",
          u: unit.unit_id,
          s: index,
          h: section.heading,
          p,
          x: normalizeForIndex(`${section.heading} ${p}`),
        },
        [`${section.heading} ${section.body} ${unit.title}`]
      );
    });
  }

  for (const task of content.tasks) {
    const unit = unitById.get(task.unit_id);
    const p = plainText(task.question);
    addDoc(
      docs,
      postings,
      {
        k: "t",
        u: task.unit_id,
        id: task.task_id,
        h: task.question.slice(0, 120),
        p,
        x: normalizeForIndex(
          `${task.question} ${task.answer} ${task.kind} ${task.assessment_key} ${unit?.title || ""} ${task.task_id}`
        ),
      },
      [
        `${task.question} ${task.answer} ${task.kind} ${task.assessment_key} ${unit?.title || ""} ${task.task_id}`,
      ]
    );
  }

  const postingObj = {};
  for (const [token, list] of postings) {
    postingObj[token] = [...new Set(list)].sort((a, b) => a - b);
  }

  // 结论条目：让搜索能直接命中「某条定理/定义」本身
  for (const c of content.conclusions?.conclusions || []) {
    const unit = unitById.get(c.unit_id);
    if (!unit) continue;
    const body = [c.name, c.statement || ""].join(" ");
    addDoc(
      docs,
      postings,
      {
        k: "c",
        u: c.unit_id,
        s: c.section_index ?? null,
        h: c.name,
        p: body,
        x: normalizeForIndex(body),
      },
      [c.name, c.statement || "", c.kind, c.level, unit.title]
    );
  }

  return {
    format: "betterla-search-index",
    schema_version: 1,
    release: meta.release ?? null,
    content_sha256: meta.content_sha256 ?? null,
    doc_count: docs.length,
    docs,
    postings: postingObj,
  };
}

function normalizeForIndex(text) {
  return plainText(text).toLowerCase();
}
