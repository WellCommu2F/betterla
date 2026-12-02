import { parseQuery } from "./search-core.js";

/** Client-side scoring over the build-time inverted index. */
export function runSearch(index, raw, type = "all") {
  const q = parseQuery(raw);
  if (!index || !q.terms.length) return { units: [], totalDocs: 0, terms: q.highlight, query: q };

  const docs = index.docs;
  const scores = new Map();
  const N = Math.max(1, docs.length);
  const allow = (doc) => {
    if (type === "task") return doc.k === "t";
    if (type === "section") return doc.k === "s" || doc.k === "u";
    if (type === "unit") return doc.k === "u";
    return true;
  };

  for (const { term, weight } of q.terms) {
    const postings = index.postings[term];
    if (!postings?.length) continue;
    const idf = Math.log(1 + N / postings.length);
    for (const idx of postings) {
      const doc = docs[idx];
      if (!allow(doc)) continue;
      let boost = doc.k === "u" ? (q.theorem ? 1.0 : 2.1) : doc.k === "s" ? 1 : 0.75;
      if (doc.h && doc.h.toLowerCase().includes(term)) boost *= 1.8;
      const prev = scores.get(idx) || 0;
      scores.set(idx, prev + weight * idf * boost);
    }
  }

  const phrase = q.phrase;
  for (const [idx, score] of scores) {
    const doc = docs[idx];
    if (q.must?.length) {
      const hitAll = q.must.every((alts) => alts.some((alt) => doc.x.includes(alt)));
      if (!hitAll) {
        scores.delete(idx);
        continue;
      }
    }
    if (phrase.length > 1 && doc.x.includes(phrase)) scores.set(idx, score + 9);
    if (q.theorem) {
      const th = `定理${q.theorem}`;
      const at = doc.x.indexOf(th);
      if (at >= 0) {
        const occurrences = doc.x.split(th).length - 1;
        let bonus = 5 + Math.min(6, occurrences * 1.5);
        if (doc.k === "s") bonus += 2;
        if (q.book) {
          const near = doc.x.lastIndexOf(q.book.toLowerCase(), at);
          if (near >= 0 && at - near < 90) bonus += 3;
        }
        scores.set(idx, scores.get(idx) + bonus);
      } else {
        scores.set(idx, scores.get(idx) - 6);
      }
    }
    if (q.book) {
      const bookKey = q.book.toLowerCase();
      if (doc.x.includes(bookKey)) scores.set(idx, scores.get(idx) + 2.2);
    }
  }

  const byUnit = new Map();
  let totalDocs = 0;
  for (const [idx, score] of scores) {
    if (score <= 0) continue;
    const doc = docs[idx];
    totalDocs += 1;
    let group = byUnit.get(doc.u);
    if (!group) {
      group = { unit_id: doc.u, best: doc, bestScore: score, docs: [] };
      byUnit.set(doc.u, group);
    }
    if (score > group.bestScore) {
      group.best = doc;
      group.bestScore = score;
    }
    group.docs.push({ doc, score });
  }

  const units = [...byUnit.values()]
    .map((g) => {
      g.docs.sort((a, b) => b.score - a.score);
      const seen = new Set();
      g.docs = g.docs.filter((d) => {
        const key = `${d.doc.k}:${d.doc.s ?? ""}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      return g;
    })
    .sort((a, b) => b.bestScore - a.bestScore);

  return { units, totalDocs, terms: q.highlight, query: q };
}
