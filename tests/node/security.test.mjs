// 安全基线：这些断言把「令牌不落盘、无第三方脚本、CSP 收口」变成可回归的检查，
// 而不是只写在文档里。

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SRC = path.join(ROOT, "src");

function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (/\.(js|html|css)$/.test(entry.name)) out.push(full);
  }
  return out;
}

const files = walk(SRC).map((file) => ({
  file,
  rel: path.relative(ROOT, file),
  text: fs.readFileSync(file, "utf8"),
}));

test("源码只允许与 api.github.com 通信", () => {
  // SVG 命名空间是标识符，不会发起请求，单独放行。
  const allowed = new Set(["https://api.github.com", "http://www.w3.org/2000/svg"]);
  const offenders = [];
  for (const { rel, text } of files) {
    for (const match of text.matchAll(/https?:\/\/[^\s"'`)]+/g)) {
      const url = match[0];
      if (![...allowed].some((host) => url.startsWith(host))) offenders.push(`${rel}: ${url}`);
    }
  }
  assert.deepEqual(offenders, [], "出现未预期的外部地址");
});

test("没有第三方脚本、没有 eval", () => {
  for (const { rel, text } of files) {
    assert.ok(!/<script[^>]+src="https?:/.test(text), `${rel} 引入了外部脚本`);
    assert.ok(!/\beval\s*\(/.test(text), `${rel} 使用了 eval`);
    assert.ok(!/new\s+Function\s*\(/.test(text), `${rel} 使用了 new Function`);
  }
});

test("localStorage 键清单里没有令牌位", () => {
  const store = files.find((f) => f.rel.endsWith("store.js"));
  assert.ok(store, "缺少 store.js");
  const keys = [...store.text.matchAll(/P \+ "([a-z-]+)"/g)].map((m) => m[1]);
  assert.ok(keys.length >= 5, "键清单异常");
  assert.ok(!keys.some((k) => /token|secret|pat/i.test(k)), `键清单里出现了敏感键：${keys.join(",")}`);
  // 令牌只允许出现在内存状态里，不允许进入写入函数
  assert.ok(!/setToken|writeToken/.test(store.text), "store.js 不应处理令牌");
});

test("CSP 收口：脚本仅同源、connect-src 限定、禁止 object", () => {
  const html = files.find((f) => f.rel.endsWith("index.html")).text;
  const csp = html.match(/Content-Security-Policy"\s+content="([^"]+)"/s)?.[1] || "";
  assert.ok(csp, "缺少 CSP");
  for (const directive of [
    "default-src 'self'",
    "script-src 'self'",
    "connect-src 'self' https://api.github.com",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ]) {
    assert.ok(csp.includes(directive), `CSP 缺少：${directive}`);
  }
  assert.ok(!csp.includes("unsafe-eval"), "CSP 不应允许 unsafe-eval");
  assert.ok(!/script-src[^;]*unsafe-inline/.test(csp), "CSP 不应允许内联脚本");
});

test("同步请求主机不可被参数覆盖", () => {
  const sync = files.find((f) => f.rel.endsWith("sync.js")).text;
  assert.ok(/const API = "https:\/\/api\.github\.com"/.test(sync), "API 主机应是常量");
  assert.ok(!/baseUrl|apiBase(?!\s*=)/.test(sync), "不应支持自定义 API 主机");
  assert.ok(/token/.test(sync), "同步模块应显式处理令牌（内存态）");
});

test("构建产物（若存在）不含敏感目录", () => {
  const dist = path.join(ROOT, "dist");
  if (!fs.existsSync(dist)) return;
  for (const bad of ["approvals", "imports", "reference", "node_modules", ".git", "anki-addon"]) {
    assert.ok(!fs.existsSync(path.join(dist, bad)), `dist 中出现禁止目录：${bad}`);
  }
  const html = fs.readFileSync(path.join(dist, "index.html"), "utf8");
  assert.ok(!/github_pat_[A-Za-z0-9_]{10,}/.test(html), "产物里出现了形似令牌的字符串");
});
