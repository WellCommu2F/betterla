/**
 * Markdown → structured blocks.
 *
 * The author's bundles ship one `content.md` per unit using a deliberately
 * narrow Markdown subset: headings, paragraphs, pipe tables, ordered and
 * unordered lists, display math in `$$...$$`, inline math in `$...$`,
 * images, blockquotes, fenced code and horizontal rules.
 *
 * Parsing happens at build time. The browser receives plain data (no HTML
 * strings), so nothing from a content bundle can inject markup into the page.
 *
 * Body text keeps the site's legacy math delimiters (`\(...\)`, `\[...\]`)
 * so search indexing, the Anki exporter and the old fallback renderer keep
 * working unchanged.
 */

export const BLOCK = {
  heading: "h",
  paragraph: "p",
  list: "list",
  table: "table",
  math: "math",
  image: "img",
  quote: "quote",
  code: "code",
  hr: "hr",
};

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/;

function joinLines(a, b) {
  if (!a) return b;
  if (!b) return a;
  const left = a.slice(-1);
  const right = b.slice(0, 1);
  if (CJK.test(left) || CJK.test(right)) return a + b;
  return `${a} ${b}`;
}

/** `$x$` → `\(x\)` without touching escaped dollars or `$$`. */
export function toLegacyMath(text) {
  return String(text ?? "").replace(/(?<!\\)\$(?!\$)([^$\n]+?)(?<!\\)\$/g, (_m, inner) => `\\(${inner}\\)`);
}

function stripHeadingNumber(text) {
  return text.replace(/^\d+(?:\.\d+)*[.、]?\s*/, "").trim();
}

function splitRow(line) {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  const cells = [];
  let buf = "";
  let depth = 0;
  // 公式里的 | 不是单元格分隔符：绝对值 |x|、范数 \|A\|、\lvert 都靠竖线表达，
  // 按 | 直接切会把一条公式劈成几格，整行错位（作者表里有「$0<|1-\alpha\lambda_i|<1$」）。
  let inDollarMath = false;
  let inParenMath = false;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === "\\") {
      const next = trimmed[i + 1] ?? "";
      if (next === "(") inParenMath = true;
      else if (next === ")") inParenMath = false;
      buf += ch + next;
      i += 1;
      continue;
    }
    if (ch === "$" && !inParenMath) {
      inDollarMath = !inDollarMath;
      buf += ch;
      continue;
    }
    if (!inDollarMath) {
      if (ch === "{") depth += 1;
      else if (ch === "}") depth = Math.max(0, depth - 1);
    }
    if (ch === "|" && depth === 0 && !inDollarMath && !inParenMath) {
      cells.push(buf.trim());
      buf = "";
      continue;
    }
    buf += ch;
  }
  cells.push(buf.trim());
  return cells;
}

function alignOf(cell) {
  const s = cell.trim();
  const left = s.startsWith(":");
  const right = s.endsWith(":");
  if (left && right) return "center";
  if (right) return "right";
  if (left) return "left";
  return null;
}

function isTableSeparator(line) {
  return /^\s*\|?[\s:|-]*-[\s:|-]*\|?\s*$/.test(line) && line.includes("-");
}

function parseBullet(line) {
  const m = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
  if (!m) return null;
  const ordered = /\d/.test(m[2]);
  const indent = m[1].replace(/\t/g, "  ").length;
  return { ordered, level: Math.min(3, Math.floor(indent / 2)), text: m[3].trim() };
}

function parseImage(line) {
  const m = /^!\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)\s*$/.exec(line.trim());
  if (!m) return null;
  return { alt: m[1].trim(), src: m[2] };
}

/**
 * @param {string} source raw markdown
 * @param {{unitId?: string, title?: string, assetMap?: Map<string,string>}} options
 *   assetMap maps the basename used in the markdown to the final relative path.
 */
export function parseUnitMarkdown(source, options = {}) {
  const { assetMap } = options;
  const lines = String(source ?? "").replace(/\r\n?/g, "\n").split("\n");

  const sections = [];
  const warnings = [];
  let current = null;
  let pendingTitle = options.title || "";

  let para = [];
  let listItems = [];
  let listOrdered = null;
  let tableLines = [];
  let codeLines = null;
  let codeLang = "";
  let inMath = false;
  let mathBuf = [];
  let stopped = false;

  const stats = { h2: 0, h3: 0, h4: 0, tables: 0, lists: 0, images: 0, mathBlocks: 0, inlineMath: 0 };

  const pushBlock = (block) => {
    if (!current) {
      current = { heading: "", blocks: [] };
      sections.push(current);
    }
    current.blocks.push(block);
  };

  const flushPara = () => {
    if (!para.length) return;
    const text = para.reduce((acc, line) => joinLines(acc, line.trim()), "");
    para = [];
    if (text) pushBlock({ t: BLOCK.paragraph, text });
  };

  const flushList = () => {
    if (!listItems.length) return;
    pushBlock({ t: BLOCK.list, ordered: listOrdered, items: listItems });
    listItems = [];
    listOrdered = null;
    stats.lists += 1;
  };

  const flushTable = () => {
    if (!tableLines.length) return;
    if (tableLines.length < 2 || !isTableSeparator(tableLines[1])) {
      warnings.push(`表格缺少分隔行，已按段落处理：${tableLines[0].slice(0, 60)}`);
      const text = tableLines.join("\n");
      tableLines = [];
      pushBlock({ t: BLOCK.paragraph, text });
      return;
    }
    const head = splitRow(tableLines[0]);
    const align = splitRow(tableLines[1]).map(alignOf);
    const rows = tableLines.slice(2).map(splitRow).filter((r) => r.some((c) => c !== ""));
    tableLines = [];
    pushBlock({ t: BLOCK.table, head, rows, align });
    stats.tables += 1;
    for (const row of [head, ...rows]) {
      for (const cell of row) {
        if (/\\[a-zA-Z]/.test(cell) && !cell.includes("$")) {
          warnings.push(`表格单元格含未包裹公式：${cell.slice(0, 40)}`);
        }
      }
    }
  };

  const flushAll = () => {
    flushPara();
    flushList();
    flushTable();
  };

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const line = raw.replace(/\s+$/, "");

    // fenced code
    if (codeLines !== null) {
      if (/^\s*```/.test(line)) {
        pushBlock({ t: BLOCK.code, text: codeLines.join("\n"), lang: codeLang });
        codeLines = null;
        codeLang = "";
      } else {
        codeLines.push(raw);
      }
      continue;
    }
    if (/^\s*```/.test(line)) {
      flushAll();
      codeLines = [];
      codeLang = line.replace(/^\s*```/, "").trim();
      continue;
    }

    // display math
    if (inMath) {
      if (/\$\$\s*$/.test(line)) {
        const head = line.replace(/\$\$\s*$/, "");
        if (head.trim()) mathBuf.push(head);
        const tex = mathBuf.join("\n").trim();
        if (tex) {
          pushBlock({ t: BLOCK.math, tex });
          stats.mathBlocks += 1;
        }
        mathBuf = [];
        inMath = false;
      } else {
        mathBuf.push(line);
      }
      continue;
    }
    if (/^\s*\$\$\s*$/.test(line)) {
      flushAll();
      inMath = true;
      mathBuf = [];
      continue;
    }
    const inlineDisplay = /^\s*\$\$(.+?)\$\$\s*$/.exec(line);
    if (inlineDisplay) {
      flushAll();
      pushBlock({ t: BLOCK.math, tex: inlineDisplay[1].trim() });
      stats.mathBlocks += 1;
      continue;
    }

    if (!line.trim()) {
      flushAll();
      continue;
    }

    // headings
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      flushAll();
      const level = h[1].length;
      const text = h[2].trim();
      if (level === 1) {
        if (!pendingTitle) pendingTitle = text;
        continue;
      }
      if (level === 2) {
        if (/^候选回忆任务/.test(text)) {
          stopped = true;
          continue;
        }
        const heading = stripHeadingNumber(text);
        current = { heading, blocks: [] };
        sections.push(current);
        stats.h2 += 1;
        continue;
      }
      if (stopped) continue;
      if (level === 3) stats.h3 += 1;
      if (level === 4) stats.h4 += 1;
      pushBlock({ t: BLOCK.heading, level, text });
      continue;
    }

    if (stopped) continue;

    // horizontal rule
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      flushAll();
      pushBlock({ t: BLOCK.hr });
      continue;
    }

    // image on its own line
    const img = parseImage(line);
    if (img) {
      flushAll();
      let src = img.src;
      if (assetMap) {
        const base = src.split("/").pop();
        src = assetMap.get(base) || assetMap.get(src) || src;
      }
      pushBlock({ t: BLOCK.image, src, alt: img.alt });
      stats.images += 1;
      continue;
    }

    // table
    if (/^\s*\|/.test(line)) {
      flushPara();
      flushList();
      tableLines.push(line);
      continue;
    }
    if (tableLines.length) flushTable();

    // blockquote
    const q = /^\s*>\s?(.*)$/.exec(line);
    if (q) {
      flushPara();
      flushList();
      pushBlock({ t: BLOCK.quote, text: q[1].trim() });
      continue;
    }

    // list
    const bullet = parseBullet(line);
    if (bullet) {
      flushPara();
      if (listOrdered === null) listOrdered = bullet.ordered;
      else if (listOrdered !== bullet.ordered) {
        flushList();
        listOrdered = bullet.ordered;
      }
      listItems.push({ level: bullet.level, text: bullet.text });
      continue;
    }

    // paragraph continuation
    flushList();
    flushTable();
    para.push(line);
  }

  flushAll();
  if (inMath) warnings.push("行间公式未闭合（缺少结束 $$）");
  if (codeLines !== null) warnings.push("代码块未闭合（缺少结束 ```）");

  // Drop the accumulator that only carries the h1 preamble if it is empty.
  const cleaned = sections.filter((s) => s.heading || s.blocks.length);
  for (const sec of cleaned) {
    if (!sec.heading) sec.heading = "速览";
  }

  for (const sec of cleaned) {
    for (const block of sec.blocks) {
      if (block.t === BLOCK.paragraph) {
        stats.inlineMath += (block.text.match(/(?<!\\)\$(?!\$)/g) || []).length / 2;
      }
    }
  }

  return {
    title: pendingTitle,
    sections: cleaned,
    warnings,
    stats,
    truncatedAtTaskSection: stopped,
  };
}

/** Plain-text projection used for search, export and the legacy renderer. */
export function blocksToBody(blocks) {
  const out = [];
  for (const block of blocks) {
    switch (block.t) {
      case BLOCK.heading:
        out.push(block.text);
        break;
      case BLOCK.paragraph:
        out.push(toLegacyMath(block.text));
        break;
      case BLOCK.list:
        out.push(block.items.map((it) => `${"  ".repeat(it.level)}- ${toLegacyMath(it.text)}`).join("\n"));
        break;
      case BLOCK.table:
        out.push([block.head, ...block.rows].map((r) => r.join(" | ")).join("\n"));
        break;
      case BLOCK.math:
        out.push(`\\[${block.tex}\\]`);
        break;
      case BLOCK.image:
        out.push(block.alt);
        break;
      case BLOCK.quote:
        out.push(block.text);
        break;
      case BLOCK.code:
        out.push(block.text);
        break;
      default:
        break;
    }
  }
  return out.filter(Boolean).join("\n\n").trim();
}

/** Rough word count used for the bundle report (CJK chars + latin words). */
export function countChars(text) {
  const s = String(text ?? "");
  const cjk = (s.match(/[\u3400-\u4dbf\u4e00-\u9fff]/g) || []).length;
  const latin = (s.match(/[A-Za-z0-9]+/g) || []).length;
  return cjk + latin;
}
