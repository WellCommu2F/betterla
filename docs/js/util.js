/** Small DOM / platform helpers. No third-party code. */

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value == null || value === false) continue;
    if (key === "class") el.className = value;
    else if (key === "text") el.textContent = value;
    else if (key === "html") el.innerHTML = value;
    else if (key === "dataset") Object.assign(el.dataset, value);
    else if (key === "style") Object.assign(el.style, value);
    else if (key.startsWith("on") && typeof value === "function") {
      el.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key === "checked" || key === "disabled" || key === "open" || key === "hidden") {
      el[key] = Boolean(value);
    } else {
      el.setAttribute(key, value === true ? "" : String(value));
    }
  }
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

export function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

export function svgIcon(name) {
  const icons = {
    search: '<circle cx="8.5" cy="8.5" r="5.5"></circle><path d="M12.8 12.8 17 17"></path>',
    book: '<path d="M3 4.5A1.5 1.5 0 0 1 4.5 3H9v14H4.5A1.5 1.5 0 0 0 3 18.5Z"></path><path d="M17 4.5A1.5 1.5 0 0 0 15.5 3H11v14h4.5A1.5 1.5 0 0 1 17 18.5Z"></path>',
    grid: '<rect x="3" y="3" width="6" height="6" rx="1"></rect><rect x="11" y="3" width="6" height="6" rx="1"></rect><rect x="3" y="11" width="6" height="6" rx="1"></rect><rect x="11" y="11" width="6" height="6" rx="1"></rect>',
    tool: '<path d="M14.5 3.5a4 4 0 0 0-4.6 5.3L4 14.7 6.3 17l5.9-5.9a4 4 0 0 0 5.3-4.6l-2.4 2.4-2.7-.7-.7-2.7Z"></path>',
    check: '<path d="m4 10 4 4 8-8"></path>',
    cloud: '<path d="M7 17h9a3.5 3.5 0 0 0 .4-7A5 5 0 0 0 7 9.5 3.8 3.8 0 0 0 7 17Z"></path>',
    info: '<circle cx="10" cy="10" r="7"></circle><path d="M10 9v5M10 6.5v.5"></path>',
    copy: '<rect x="7" y="7" width="9" height="9" rx="1.5"></rect><path d="M13 7V5.5A1.5 1.5 0 0 0 11.5 4H5.5A1.5 1.5 0 0 0 4 5.5v6A1.5 1.5 0 0 0 5.5 13H7"></path>',
    arrow: '<path d="M4 10h11M11 6l4 4-4 4"></path>',
  };
  const wrapper = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  wrapper.setAttribute("viewBox", "0 0 20 20");
  wrapper.setAttribute("aria-hidden", "true");
  wrapper.innerHTML = icons[name] || "";
  return wrapper;
}

export function debounce(fn, ms = 160) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    area.remove();
    return ok;
  }
}

export function downloadJson(filename, data) {
  const blob = new Blob([JSON.stringify(data, null, 2) + "\n"], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function toast(message, ms = 2600) {
  const node = document.getElementById("toast");
  if (!node) return;
  node.textContent = message;
  node.classList.add("show");
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => node.classList.remove("show"), ms);
}

export function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function formatDate(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("zh-CN", { hour12: false });
}

export function timeAgo(iso) {
  if (!iso) return "";
  const diff = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(diff)) return "";
  const min = Math.round(diff / 60000);
  if (min < 1) return "刚刚";
  if (min < 60) return `${min} 分钟前`;
  const hours = Math.round(min / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days} 天前`;
  return formatDate(iso);
}

export function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Render author text without ever interpreting it as HTML. Display math is
 * wrapped so it can scroll independently and expose a copy-source button.
 * Inline math keeps its delimiters for MathJax.
 *
 * 作者在正文里统一用 \( \) / \[ \]，但任务题面、答案、评分点、提示这些字段
 * 是 Markdown 习惯的 $ $ / $$ $$。之前只认反斜杠定界符，导致 96 个任务字段
 * 和 31 个旧格式小节把公式原样当成文字显示（一串没有空格的 TeX 还会把整页撑宽）。
 * 这里四种定界符一起认，顺序上 $$ 必须排在 $ 前面。
 */
export function renderRichText(container, text) {
  const source = String(text ?? "");
  const re = /\\\[([\s\S]*?)\\\]|\$\$([\s\S]*?)\$\$|\\\(([\s\S]*?)\\\)|(?<![\\$])\$([^$\n]+?)\$(?!\$)/g;
  let last = 0;
  let match;
  while ((match = re.exec(source))) {
    if (match.index > last) {
      container.append(document.createTextNode(source.slice(last, match.index)));
    }
    const display = match[1] != null || match[2] != null;
    const body = match[1] ?? match[2] ?? match[3] ?? match[4];
    if (display) {
      const block = h("div", { class: "math-block" });
      const btn = h(
        "button",
        {
          class: "math-copy",
          type: "button",
          title: "复制此公式的 TeX 源码",
          "aria-label": "复制公式源码",
          onclick: async () => {
            const ok = await copyText(body.trim());
            toast(ok ? "已复制公式源码" : "复制失败，请手动选择");
          },
        },
        "复制 TeX"
      );
      block.append(btn, document.createTextNode(`\\[${body}\\]`));
      container.append(block);
    } else {
      container.append(document.createTextNode(`\\(${body}\\)`));
    }
    last = re.lastIndex;
  }
  if (last < source.length) container.append(document.createTextNode(source.slice(last)));
}

export async function typeset(root = document.body) {
  let mj = window.MathJax;
  for (let i = 0; i < 100 && !mj?.startup?.promise; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 40));
    mj = window.MathJax;
  }
  if (!mj?.startup?.promise) return false;
  try {
    await mj.startup.promise;
    if (typeof mj.typesetPromise === "function") {
      await mj.typesetPromise([root]);
    } else if (typeof mj.typeset === "function") {
      mj.typeset([root]);
    }
    return true;
  } catch (err) {
    console.warn("MathJax 排版失败", err);
    return false;
  }
}

/**
 * 排版之后标出横向放不下的行间公式。
 *
 * mjx-container 本身能横向滚动，但移动端没有可见滚动条，
 * 长公式（例如带一长串 \text 中文的方框公式）看起来就像被截断了。
 * 这里测量实际溢出量，给外层加 is-wide，由 CSS 画一条右侧渐隐，
 * 滚动到末端再换成 is-scrolled-end 把提示收掉。
 */
export function markWideMath(root = document.body) {
  for (const box of root.querySelectorAll(".math-block")) {
    const holder = box.querySelector('mjx-container[display="true"]') || box.querySelector("mjx-container");
    if (!holder) continue;
    const over = holder.scrollWidth - holder.clientWidth;
    const wide = over > 4;
    box.classList.toggle("is-wide", wide);
    box.classList.toggle("is-scrolled-end", false);
    if (!wide) continue;
    holder.addEventListener(
      "scroll",
      () => {
        box.classList.toggle("is-scrolled-end", holder.scrollLeft + holder.clientWidth >= holder.scrollWidth - 6);
      },
      { passive: true }
    );
  }

  // 行内公式是 display:inline，max-width 对它无效，MathJax 也不支持行内断行。
  // 一旦某条行内公式比所在段落还宽，它会把整页撑出横向滚动。
  // 这里找出这种段落，让它自己局部滚动，页面的宽度保持不动。
  for (const holder of root.querySelectorAll("mjx-container")) {
    if (holder.closest(".math-block")) continue;
    const box = holder.parentElement;
    if (!box || !box.clientWidth) continue;
    if (holder.getBoundingClientRect().width > box.clientWidth + 2) box.classList.add("has-wide-inline");
  }
}

export function setTitle(text) {
  document.title = text ? `${text} · BetterLA` : "BetterLA · 双教材线性代数知识库";
}
