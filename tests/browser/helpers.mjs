// Shared helpers for the browser end-to-end suite.
//
// The specs read the built content package directly from disk so that selectors
// and expectations follow the real 94-unit / 376-task snapshot instead of
// hard-coded ids that would rot after an import.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "@playwright/test";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export function content() {
  const file = path.join(ROOT, "dist", "data", "content.json");
  if (!fs.existsSync(file)) {
    throw new Error("缺少 dist/data/content.json，请先运行 npm run build");
  }
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

export function unitById(id) {
  const unit = content().units.find((u) => u.unit_id === id);
  if (!unit) throw new Error(`找不到单元 ${id}`);
  return unit;
}

/** 第一个带图示的单元（用于图片断言）。
 *  旧单元把图放在 section.figure，新正文把图作为 img 块放在 section.blocks 里，两种都算。 */
export function unitWithFigure() {
  const found = content().units.find((u) =>
    (u.sections || []).some(
      (s) => s.figure || (s.blocks || []).some((b) => b.t === "img")
    )
  );
  if (!found) throw new Error("内容中没有图示单元");
  return found;
}

/** 一个同时有任务、有公式的单元。 */
export function unitWithTasks() {
  const data = content();
  const taskUnitIds = new Set(data.tasks.map((t) => t.unit_id));
  const found = data.units.find((u) => taskUnitIds.has(u.unit_id) && (u.sections || []).length >= 3);
  if (!found) throw new Error("内容中没有同时含任务与多节的单元");
  return found;
}

/** 第一个有 relations 的单元。 */
export function unitWithRelations() {
  const found = content().units.find((u) => (u.relations || []).length > 0);
  if (!found) throw new Error("内容中没有含关联的单元");
  return found;
}

export const unitHash = (id) => `#/unit/${encodeURIComponent(id)}`;

/**
 * 在部署子路径下打开某个 hash 路由。
 * baseURL 是 .../betterla-web/，绝对路径 "/" 会跳出子路径，因此统一用相对路径。
 */
export async function go(page, hash = "") {
  await page.goto("./" + (hash.startsWith("#") ? hash : `#${hash || "/"}`));
}

/**
 * 收集控制台错误与未捕获异常。每个用例结束时调用 assertClean 断言页面无错误。
 */
export function collectErrors(page) {
  const errors = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(`console: ${msg.text()}`);
  });
  page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
  page.on("requestfailed", (req) => {
    // 只关心本站资源；网络被沙箱禁止时不应把外部请求算作站点缺陷。
    if (req.url().startsWith("http://127.0.0.1")) {
      errors.push(`requestfailed: ${req.url()} ${req.failure()?.errorText || ""}`);
    }
  });
  return {
    errors,
    async assertClean() {
      expect(errors, "页面不应出现控制台错误或未捕获异常").toEqual([]);
    },
  };
}

/** 等待 MathJax 完成排版（只有真正渲染出 mjx-container 才算成功）。 */
export async function waitForMath(page, min = 1) {
  await page.waitForFunction(
    (n) => document.querySelectorAll("mjx-container").length >= n,
    min,
    { timeout: 20_000 }
  );
}

/** 打开单元页并等待正文渲染完成。 */
export async function openUnit(page, unitId) {
  await go(page, unitHash(unitId));
  await expect(page.locator("h1.page-title")).toBeVisible();
  await page.waitForSelector(".sec, details.sec-fold, .task-card", { timeout: 15_000 });
}
