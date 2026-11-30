// 视觉证据：把关键页面按桌面/移动端、浅色/深色各截一张，供验收与人工复核。
// 只做展示，不断言像素，避免把排版误判成回归。

import fs from "node:fs";
import path from "node:path";
import { test } from "@playwright/test";
import { go, openUnit, unitWithFigure, unitWithTasks } from "./helpers.mjs";

const OUT = path.resolve("test-results", "screenshots");

async function shot(page, name) {
  fs.mkdirSync(OUT, { recursive: true });
  await page.waitForTimeout(250); // 等 MathJax 与图片稳定
  await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: true });
}

test.describe("视觉证据", () => {
  test("桌面端关键页面", async ({ page, isMobile }) => {
    test.skip(isMobile, "桌面端专用");
    fs.mkdirSync(OUT, { recursive: true });

    await go(page);
    await shot(page, "01-home-desktop");

    const unit = unitWithTasks();
    await openUnit(page, unit.unit_id);
    await shot(page, "02-unit-desktop");
    await page.locator(".task-answer summary").first().click();
    await page.locator(".task-answer").first().scrollIntoViewIfNeeded();
    await shot(page, "03-unit-task-expanded");

    const fig = unitWithFigure();
    await openUnit(page, fig.unit_id);
    await page.locator("figure").first().scrollIntoViewIfNeeded();
    await shot(page, "04-unit-figure");

    await page.evaluate(() => localStorage.clear());
    await openUnit(page, unit.unit_id);
    await page.locator(".task-card").first().locator(".task-check input").check();
    await go(page, "#/selection");
    await shot(page, "05-selection-blocked");

    await go(page, "#/search?q=最大无关组");
    await shot(page, "06-search");

    await go(page, "#/tools");
    await shot(page, "07-tools");

    await go(page);
    await page.locator("#theme-toggle").click();
    await shot(page, "08-home-dark");
  });

  test("移动端关键页面", async ({ page, isMobile }) => {
    test.skip(!isMobile, "移动端专用");
    fs.mkdirSync(OUT, { recursive: true });
    await go(page);
    await shot(page, "11-home-mobile");
    await openUnit(page, unitWithTasks().unit_id);
    await shot(page, "12-unit-mobile");
    await page.locator("#nav-toggle").click();
    await shot(page, "13-drawer-mobile");
  });
});
