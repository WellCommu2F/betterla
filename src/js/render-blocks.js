/**
 * 结构化正文块渲染。
 *
 * 内容包在构建期把 content.md 解析成 blocks（纯数据，不含 HTML 字符串），
 * 这里只负责把数据变成 DOM。所有文本走 textNode，任何来自内容包的字符串
 * 都不会被当成标签执行。
 *
 * 没有 blocks 的旧单元仍然走 util.renderRichText，两种形态可以共存。
 */
import { h, copyText, toast } from "./util.js";

/** 由 render.js 注入：unit_id → 标题，用于把机器 ID 显示成人话。 */
let unitTitles = new Map();
export function setUnitTitles(map) {
  unitTitles = map instanceof Map ? map : new Map();
}

function pushUnitLinks(out, text) {
  const re = /la\.unit\.[a-z0-9-]+/g;
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(document.createTextNode(text.slice(last, m.index)));
    const uid = m[0];
    const unit = unitTitles.get(uid);
    if (unit) {
      out.push(
        h(
          "a",
          { href: `#/unit/${encodeURIComponent(uid)}`, class: "inline-unit-link", title: uid },
          `《${unit.title}》`
        )
      );
    } else {
      out.push(document.createTextNode(uid));
    }
    last = re.lastIndex;
  }
  if (last < text.length) out.push(document.createTextNode(text.slice(last)));
}

/** 行内公式、加粗、行内代码 —— 内容包里实际用到的三种行内语法。 */
function inlineNodes(text) {
  const src = String(text ?? "");
  // $...$ → \(...\)：列表项和表格单元格里没有做这一步转换，统一在这里兜住。
  const normalized = src.replace(/(?<![\\$])\$([^$\n]+?)\$(?!\$)/g, "\\($1\\)");
  const parts = normalized.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g);
  const nodes = [];
  for (const part of parts) {
    if (!part) continue;
    if (/^\*\*[^*\n]+\*\*$/.test(part)) nodes.push(h("strong", {}, part.slice(2, -2)));
    else if (/^`[^`\n]+`$/.test(part)) {
      const inner = part.slice(1, -1);
      const uidMatch = inner.match(/^la\.unit\.[a-z0-9-]+$/);
      const unit = uidMatch ? unitTitles.get(uidMatch[0]) : null;
      if (unit) {
        nodes.push(
          h(
            "a",
            { href: `#/unit/${encodeURIComponent(uidMatch[0])}`, class: "inline-unit-link", title: uidMatch[0] },
            `《${unit.title}》`
          )
        );
      } else {
        nodes.push(h("code", { class: "code-inline" }, inner));
      }
    }
    else if (/la\.unit\.[a-z0-9-]/.test(part)) pushUnitLinks(nodes, part);
    else nodes.push(document.createTextNode(part));
  }
  return nodes;
}

function mathBlock(tex) {
  const box = h("div", { class: "math-block" });
  box.append(
    h(
      "button",
      {
        class: "math-copy",
        type: "button",
        title: "复制此公式的 TeX 源码",
        "aria-label": "复制公式源码",
        onclick: async () => {
          const ok = await copyText(tex.trim());
          toast(ok ? "已复制公式源码" : "复制失败，请手动选择");
        },
      },
      "复制 TeX"
    ),
    document.createTextNode(`\\[${tex}\\]`)
  );
  return box;
}

/** 图示：懒加载、可点击放大；文件缺失时给一句明确的占位说明，不留破图。 */
function figureBlock(block) {
  const src = `./${String(block.src || "").replace(/^\.?\//, "")}`;
  const alt = block.alt || "图示";
  const img = h("img", {
    class: "block-figure-img",
    src,
    alt,
    loading: "lazy",
    decoding: "async",
    onclick: () => openLightbox(src, alt),
    onerror: () => {
      const holder = img.closest(".block-figure");
      if (holder) {
        holder.classList.add("is-missing");
        img.remove();
      }
    },
  });
  return h(
    "figure",
    { class: "block-figure" },
    h("div", { class: "block-figure-plate" }, img),
    h("figcaption", { class: "block-figure-cap" }, alt)
  );
}

/** 全屏看图。公式图在手机上缩到正文宽度会看不清，必须能放大。 */
export function openLightbox(src, alt) {
  const existing = document.getElementById("figure-lightbox");
  if (existing) existing.remove();
  const img = h("img", { src, alt, class: "lightbox-img" });
  const box = h(
    "div",
    { id: "figure-lightbox", class: "lightbox", role: "dialog", "aria-label": alt, onclick: (e) => { if (e.target === box) close(); } },
    h("button", { class: "lightbox-close", type: "button", "aria-label": "关闭", onclick: close }, "×"),
    img
  );
  function close() {
    box.remove();
    document.removeEventListener("keydown", onKey);
  }
  function onKey(e) {
    if (e.key === "Escape") close();
  }
  document.addEventListener("keydown", onKey);
  document.body.append(box);
}

function listBlock(block) {
  const tag = block.ordered ? "ol" : "ul";
  const list = h(tag, { class: "block-list" });
  for (const item of block.items || []) {
    const level = Math.max(0, Math.min(3, Number(item.level) || 0));
    const li = h("li", { class: `lv-${level}` }, ...inlineNodes(item.text));
    if (level > 0) li.style.marginLeft = `${level * 1.15}rem`;
    if (item.checked === true) li.classList.add("is-checked");
    list.append(li);
  }
  return list;
}

function tableBlock(block) {
  const align = block.align || [];
  const cell = (tag, text, i, head) =>
    h(
      tag,
      { class: head ? "th" : "", style: align[i] ? { textAlign: align[i] } : {} },
      ...inlineNodes(text)
    );
  const table = h(
    "table",
    { class: "block-table" },
    h("thead", {}, h("tr", {}, ...(block.head || []).map((c, i) => cell("th", c, i, true)))),
    h(
      "tbody",
      {},
      ...(block.rows || []).map((row) => h("tr", {}, ...row.map((c, i) => cell("td", c, i, false))))
    )
  );
  // 表格比正文宽是常态，套一层横向滚动容器，宁可局部滚动也不让整页横移。
  return h("div", { class: "block-table-wrap", tabindex: "0" }, table);
}

function headingBlock(block) {
  // 篇内 h1 已由页面标题承担，正文里的层级从 h3 起，避免和 <h2> 节标题打架。
  const level = Math.min(5, Math.max(3, (Number(block.level) || 2) + 1));
  return h(`h${level}`, { class: `block-h block-h${level}` }, ...inlineNodes(block.text));
}

/** 把一组 blocks 渲染进容器。 */
export function renderBlocks(container, blocks) {
  for (const block of blocks || []) {
    switch (block.t) {
      case "h":
        container.append(headingBlock(block));
        break;
      case "p":
        container.append(h("p", { class: "block-p" }, ...inlineNodes(block.text)));
        break;
      case "list":
        container.append(listBlock(block));
        break;
      case "table":
        container.append(tableBlock(block));
        break;
      case "math":
        container.append(mathBlock(block.tex || ""));
        break;
      case "img":
        container.append(figureBlock(block));
        break;
      case "quote":
        container.append(h("blockquote", { class: "block-quote" }, ...inlineNodes(block.text)));
        break;
      case "code":
        container.append(
          h("pre", { class: "block-code" }, h("code", {}, String(block.text ?? "")))
        );
        break;
      case "hr":
        container.append(h("hr", { class: "block-hr" }));
        break;
      default:
        break;
    }
  }
  return container;
}

/** 是否有可渲染的结构化块。 */
export function hasBlocks(section) {
  return Boolean(section && Array.isArray(section.blocks) && section.blocks.length);
}
