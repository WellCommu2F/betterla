/**
 * Search normalisation and query parsing.
 * Shared by the build (index generation) and the browser (query expansion), so
 * the two never drift apart. This file contains no mathematical prose.
 */

const SYNONYMS = {
  nullspace: ["零空间", "n(a)", "核空间", "kernel", "零化空间"],
  "null space": ["零空间", "n(a)", "核空间"],
  kernel: ["零空间", "n(a)", "核空间"],
  rank: ["秩", "r(a)"],
  秩: ["rank"],
  极大无关组: ["最大无关组"],
  最大无关组: ["极大无关组"],
  基础解系: ["解集的基", "零空间的基"],
  "gram-schmidt": ["gram–schmidt", "施密特正交化", "正交化", "gram schmidt"],
  "gram–schmidt": ["gram-schmidt", "施密特正交化", "正交化"],
  "gram schmidt": ["gram-schmidt", "施密特正交化", "正交化"],
  施密特正交化: ["gram-schmidt", "正交化"],
  eigenvalue: ["特征值"],
  特征值: ["eigenvalue"],
  eigenvector: ["特征向量"],
  特征向量: ["eigenvector"],
  determinant: ["行列式"],
  行列式: ["determinant"],
  orthogonal: ["正交"],
  正交: ["orthogonal"],
  projection: ["投影"],
  投影: ["projection"],
  最小二乘: ["least squares", "最小平方"],
  svd: ["奇异值分解", "singular value"],
  奇异值: ["svd", "singular value"],
  "least squares": ["最小二乘"],
  transpose: ["转置"],
  转置: ["transpose"],
  逆矩阵: ["inverse"],
  inverse: ["逆矩阵"],
  basis: ["基"],
  span: ["生成空间", "张成"],
  生成空间: ["span"],
  "row space": ["行空间"],
  "column space": ["列空间"],
  "four subspaces": ["四个基本子空间"],
};

export function normalizeText(input) {
  let t = String(input ?? "");
  t = t.normalize("NFKC");
  t = t.replace(/\\\(([\s\S]*?)\\\)/g, " $1 ");
  t = t.replace(/\\\[([\s\S]*?)\\\]/g, " $1 ");
  t = t.replace(/\\operatorname\s*\{([^}]*)\}/g, " $1 ");
  t = t.replace(/\\mathrm\s*\{([^}]*)\}/g, " $1 ");
  t = t.replace(/\\text\s*\{([^}]*)\}/g, " $1 ");
  t = t.replace(/\\[a-zA-Z]+\*?/g, " ");
  t = t.replace(/\\\\/g, " ");
  t = t.replace(/[{}$]/g, " ");
  t = t.replace(/[–—−]/g, "-");
  t = t.replace(/[“”„]/g, '"').replace(/[‘’]/g, "'");
  t = t.replace(/\s+/g, " ").trim();
  return t;
}

export function plainText(input) {
  return normalizeText(input);
}

function isHan(ch) {
  return /[\u3400-\u9fff]/.test(ch);
}

/** Tokens for the inverted index: latin words, dotted identifiers and CJK bigrams. */
export function tokenize(input) {
  const text = normalizeText(input).toLowerCase();
  const tokens = new Set();
  const latin = text.match(/[a-z0-9]+(?:[.\-_/][a-z0-9]+)*/g) || [];
  for (const word of latin) {
    tokens.add(word);
    if (/[.\-_/]/.test(word)) {
      for (const part of word.split(/[.\-_/]+/)) if (part) tokens.add(part);
    }
  }
  const hanRuns = text.match(/[\u3400-\u9fff]+/g) || [];
  for (const run of hanRuns) {
    tokens.add(run);
    for (let i = 0; i < run.length; i += 1) {
      tokens.add(run[i]);
      if (i + 1 < run.length) tokens.add(run.slice(i, i + 2));
    }
  }
  const theorems = text.match(/定理\s*\d+/g) || [];
  for (const th of theorems) {
    const n = th.replace(/\s+/g, "").replace("定理", "");
    tokens.add("定理" + n);
    tokens.add("定理");
    tokens.add(n);
  }
  return [...tokens];
}

export function synonymTerms(token) {
  const key = token.toLowerCase();
  const out = SYNONYMS[key] || [];
  return out.map((x) => x.toLowerCase());
}

export function detectBook(text) {
  if (/同济|tongji/i.test(text)) return "同济";
  if (/strang|斯特朗/i.test(text)) return "Strang";
  return null;
}

export function detectTheorem(text) {
  const m = String(text).match(/(?:同济|strang|斯特朗)?\s*定理\s*(\d+(?:\.\d+)?)/i);
  return m ? m[1] : null;
}

/**
 * Expand a user query into retrieval terms. Original terms keep full weight;
 * synonyms and CJK sub-tokens get a lower weight.
 */
export function parseQuery(raw) {
  const text = normalizeText(raw);
  const lower = text.toLowerCase();
  const book = detectBook(text);
  const theorem = detectTheorem(text);
  const base = tokenize(text);
  const weighted = new Map();
  for (const t of base) weighted.set(t, Math.max(weighted.get(t) || 0, 1));
  for (const t of base) {
    for (const syn of synonymTerms(t)) {
      for (const st of tokenize(syn)) {
        weighted.set(st, Math.max(weighted.get(st) || 0, 0.55));
      }
    }
  }
  // Precision guard: a short query must contain every full phrase (or one of
  // its known synonyms). Otherwise a single CJK bigram would return the book.
  const must = [];
  const hanRuns = [...(text.match(/[\u3400-\u9fff]{2,}/g) || [])];
  const phrases = [
    ...hanRuns.filter((x) => !(theorem && x.includes("定理"))),
    ...(text.match(/[A-Za-z][A-Za-z0-9-]{2,}/g) || []),
    ...(book ? [book] : []),
    ...(theorem ? [`定理${theorem}`] : []),
  ];
  for (const phrase of [...new Set(phrases)]) {
    const alts = new Set([phrase.toLowerCase()]);
    for (const syn of synonymTerms(phrase)) alts.add(syn.toLowerCase());
    must.push([...alts]);
  }
  if (theorem) {
    weighted.set("定理" + theorem, Math.max(weighted.get("定理" + theorem) || 0, 1.2));
    if (book) {
      weighted.set(book.toLowerCase(), Math.max(weighted.get(book.toLowerCase()) || 0, 0.8));
    }
  }
  return {
    raw: String(raw ?? ""),
    text,
    lower,
    book,
    theorem,
    phrase: lower,
    terms: [...weighted.entries()].map(([term, weight]) => ({ term, weight })),
    must,
    highlight: [...new Set([
      ...(text.match(/[\u3400-\u9fff]{2,}/g) || []),
      ...(text.match(/[A-Za-z][A-Za-z0-9-]{1,}/g) || []),
      ...(theorem ? [`定理${theorem}`] : []),
      ...must.flat(),
    ])],
  };
}
