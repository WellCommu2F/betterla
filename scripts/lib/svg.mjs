import fs from "node:fs";

const ALLOWED_TAGS = new Set([
  "svg",
  "g",
  "defs",
  "title",
  "desc",
  "path",
  "rect",
  "circle",
  "ellipse",
  "line",
  "polyline",
  "polygon",
  "text",
  "tspan",
  "marker",
  "linearGradient",
  "radialGradient",
  "stop",
  "clipPath",
  "mask",
  "pattern",
  "use",
  "symbol",
  // Author figures style themselves with a single <style> block. The site
  // serves them through <img>, where the document is isolated, so CSS cannot
  // reach the page; the block is still scanned for external references below.
  "style",
]);

const DANGEROUS_PATTERNS = [
  { re: /<!doctype/i, code: "E_SVG_DOCTYPE", msg: "禁止 DOCTYPE" },
  { re: /<!entity/i, code: "E_SVG_ENTITY", msg: "禁止 XML 实体" },
  { re: /<\?xml-stylesheet/i, code: "E_SVG_PI", msg: "禁止外部样式处理指令" },
  { re: /<script\b/i, code: "E_SVG_SCRIPT", msg: "禁止 script" },
  { re: /<foreignObject\b/i, code: "E_SVG_FOREIGNOBJECT", msg: "禁止 foreignObject" },
  { re: /<(iframe|object|embed|audio|video|canvas)\b/i, code: "E_SVG_EMBED", msg: "禁止嵌入元素" },
  { re: /\son[a-z]+\s*=/i, code: "E_SVG_EVENT", msg: "禁止事件属性" },
  { re: /javascript\s*:/i, code: "E_SVG_JSURL", msg: "禁止 javascript: URL" },
  { re: /data\s*:\s*text\/html/i, code: "E_SVG_DATAHTML", msg: "禁止 data:text/html" },
  { re: /<\?xml[^>]*href/i, code: "E_SVG_PI", msg: "禁止外部处理指令" },
];

/**
 * Validate an author SVG before it is copied into the public build.
 * The site also serves SVG through <img>, so scripts would be inert; this is
 * defence in depth and keeps the public content repository clean.
 */
export function validateSvg(text, name = "svg") {
  const errors = [];
  if (typeof text !== "string" || !text.trim()) {
    return [{ code: "E_SVG_EMPTY", msg: `${name}: SVG 为空` }];
  }
  if (Buffer.byteLength(text, "utf8") > 2 * 1024 * 1024) {
    errors.push({ code: "E_SVG_SIZE", msg: `${name}: SVG 超过 2MB` });
  }
  for (const p of DANGEROUS_PATTERNS) {
    if (p.re.test(text)) errors.push({ code: p.code, msg: `${name}: ${p.msg}` });
  }

  // The tag loop below cannot see inside <style>, so scan CSS separately.
  const styleRe = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  let sm;
  while ((sm = styleRe.exec(text))) {
    const css = sm[1];
    if (/@import/i.test(css)) errors.push({ code: "E_SVG_CSS_IMPORT", msg: `${name}: CSS 禁止 @import` });
    if (/@font-face/i.test(css)) errors.push({ code: "E_SVG_CSS_FONT", msg: `${name}: CSS 禁止 @font-face` });
    if (/expression\s*\(|javascript\s*:|behavior\s*:|-moz-binding/i.test(css)) {
      errors.push({ code: "E_SVG_CSS", msg: `${name}: CSS 含危险表达式` });
    }
    const urlRe = /url\s*\(\s*(['"]?)([^)'"]*)\1\s*\)/gi;
    let um;
    while ((um = urlRe.exec(css))) {
      if (!um[2].trim().startsWith("#")) {
        errors.push({ code: "E_SVG_CSS_URL", msg: `${name}: CSS 引用外部资源 ${um[2].trim().slice(0, 60)}` });
      }
    }
  }
  const root = text.match(/<svg\b([^>]*)>/i);
  if (!root) {
    errors.push({ code: "E_SVG_ROOT", msg: `${name}: 缺少 <svg> 根元素` });
  } else if (!/xmlns\s*=\s*["']http:\/\/www\.w3\.org\/2000\/svg["']/i.test(root[1])) {
    errors.push({ code: "E_SVG_XMLNS", msg: `${name}: 缺少 SVG xmlns` });
  }
  const tagRe = /<\/?\s*([a-zA-Z][\w:.-]*)\b([^>]*)>/g;
  let m;
  while ((m = tagRe.exec(text))) {
    const tag = m[1];
    const attrs = m[2] || "";
    const isClosing = m[0].startsWith("</");
    if (!ALLOWED_TAGS.has(tag)) {
      if (!isClosing) errors.push({ code: "E_SVG_TAG", msg: `${name}: 不允许的元素 <${tag}>` });
      continue;
    }
    const attrRe = /([a-zA-Z_:][-\w:.]*)\s*=\s*("[^"]*"|'[^']*')/g;
    let a;
    while ((a = attrRe.exec(attrs))) {
      const attr = a[1].toLowerCase();
      const raw = a[2].slice(1, -1);
      if (/^on/.test(attr)) {
        errors.push({ code: "E_SVG_EVENT", msg: `${name}: 事件属性 ${attr}` });
      }
      if (attr === "href" || attr === "xlink:href" || attr.endsWith(":href")) {
        if (!raw.startsWith("#")) {
          errors.push({ code: "E_SVG_HREF", msg: `${name}: 只允许内部 # 引用，发现 ${attr}="${raw.slice(0, 60)}"` });
        }
      }
      if (attr === "style") {
        if (/url\s*\(/i.test(raw) && !/url\s*\(\s*['"]?#/.test(raw)) {
          errors.push({ code: "E_SVG_STYLE_URL", msg: `${name}: style 中含外部 url()` });
        }
        if (/expression\s*\(|javascript\s*:|@import/i.test(raw)) {
          errors.push({ code: "E_SVG_STYLE", msg: `${name}: style 含危险表达式` });
        }
      }
      if (/url\s*\(/i.test(raw) && !/url\s*\(\s*['"]?#/.test(raw)) {
        errors.push({ code: "E_SVG_URL", msg: `${name}: 不允许外部 url() 引用` });
      }
      if (/https?:\/\//i.test(raw) && !["xmlns", "xmlns:xlink"].includes(attr)) {
        // xmlns values are handled above; other absolute URLs are external references.
        if (!/^http:\/\/www\.w3\.org\//.test(raw)) {
          errors.push({ code: "E_SVG_EXTERNAL", msg: `${name}: 外部 URL 属性 ${attr}` });
        }
      }
    }
  }
  return errors;
}

export function validateSvgFile(file, name = file) {
  let text = "";
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    return [{ code: "E_SVG_READ", msg: `${name}: 无法读取 (${err.message})` }];
  }
  return validateSvg(text, name);
}
