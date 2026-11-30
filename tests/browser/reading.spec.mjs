// 阅读路径：首页 → 教材 → 章节 → 单元 → 关联跳转 → 上一篇/下一篇。
// 断言的是「真实内容能读」，不是「页面能打开」：公式真的排版、图真的加载、
// 折叠块真的展开、关联链接真的落到目标单元。

import { test, expect } from "@playwright/test";
import { collectErrors, content, go, openUnit, unitById, unitHash, unitWithFigure, unitWithRelations, unitWithTasks, waitForMath } from "./helpers.mjs";

test.describe("阅读路径", () => {
  test("首页展示真实统计与双教材入口", async ({ page }) => {
    const errors = collectErrors(page);
    await go(page);
    await expect(page.locator("h1").first()).toBeVisible();

    const data = content();
    const body = await page.locator("main").innerText();
    expect(body).toContain(String(data.units.length));
    expect(body).toContain(String(data.tasks.length));
    expect(body).toMatch(/Strang/);
    expect(body).toMatch(/同济/);
    await expect(page.locator(".book-tabs")).toBeVisible();
    await errors.assertClean();
  });

  test("目录章节可展开并进入单元", async ({ page }) => {
    const errors = collectErrors(page);
    const target = unitWithTasks();
    await go(page);

    const sidebar = page.locator("#sidebar");
    await expect(sidebar.locator(".chapter").first()).toBeVisible();
    const chapters = sidebar.locator(".chapter");
    expect(await chapters.count()).toBeGreaterThan(3);

    await go(page, unitHash(target.unit_id));
    await expect(page.locator("h1.page-title")).toHaveText(target.title);
    await expect(sidebar.locator(".section-link.active").first()).toBeVisible();
    await errors.assertClean();
  });

  test("单元页公式真的渲染，节与任务齐备", async ({ page }) => {
    const errors = collectErrors(page);
    const target = unitWithTasks();
    await openUnit(page, target.unit_id);

    await waitForMath(page, 1);
    const mathCount = await page.locator("mjx-container").count();
    expect(mathCount, "正文应渲染出 MathJax 容器").toBeGreaterThan(0);

    const sections = page.locator(".sec, details.sec-fold");
    expect(await sections.count()).toBe(target.sections.length);

    const tasks = content().tasks.filter((t) => t.unit_id === target.unit_id);
    await expect(page.locator(".task-section .task-card")).toHaveCount(tasks.length);

    // 默认没有任何任务被勾选：选择必须是用户显式动作。
    const checked = await page.locator(".task-check input:checked").count();
    expect(checked, "候选任务默认不得被选中").toBe(0);

    await errors.assertClean();
  });

  test("答案与提示折叠块可展开并显示评分点", async ({ page }) => {
    const errors = collectErrors(page);
    const target = unitWithTasks();
    await openUnit(page, target.unit_id);

    const firstTask = page.locator(".task-card").first();
    const answer = firstTask.locator("details.task-answer");
    await answer.locator("summary").click();
    await expect(answer).toHaveAttribute("open", "");
    const answerText = (await answer.locator(".answer-body").innerText()).trim();
    expect(answerText.length).toBeGreaterThan(10);
    expect(await answer.locator(".grading li").count()).toBeGreaterThan(0);

    const hints = firstTask.locator("details.hint");
    if (await hints.count()) {
      await hints.first().locator("summary").click();
      await expect(hints.first()).toHaveAttribute("open", "");
    }
    await errors.assertClean();
  });

  test("图示资源真实加载（不是占位图）", async ({ page }) => {
    const errors = collectErrors(page);
    const unit = unitWithFigure();
    await openUnit(page, unit.unit_id);

    // 新正文用 .block-figure 渲染 content.md 里的插图，旧单元仍用 figure .plate，
    // 两种形态都要能加载出真实图片。图示可能落在默认收起的「例子/证明」节里，
    // 先展开所有折叠节再断言。
    await page.evaluate(() => document.querySelectorAll("details").forEach((d) => { d.open = true; }));
    const img = page.locator(".block-figure-img, figure .plate img").first();
    await img.scrollIntoViewIfNeeded();
    await expect(img).toBeVisible();
    const loaded = await img.evaluate((el) => el.complete && el.naturalWidth > 0);
    expect(loaded, "图示文件应能加载").toBe(true);
    await errors.assertClean();
  });

  test("关联知识可以跳转到目标单元", async ({ page }) => {
    const errors = collectErrors(page);
    const unit = unitWithRelations();
    const rel = unit.relations[0];
    await openUnit(page, unit.unit_id);

    const card = page.locator(".relation-card").first();
    await expect(card).toBeVisible();
    await expect(page.locator(".relations")).toContainText("关联只供查阅");

    await card.click();
    await expect(page).toHaveURL(new RegExp(`#/unit/${encodeURIComponent(rel.target)}`));
    await expect(page.locator("h1.page-title")).toHaveText(unitById(rel.target).title);
    // 关联跳转不得自动勾选任务。
    expect(await page.locator(".task-check input:checked").count()).toBe(0);
    await errors.assertClean();
  });

  test("知识 ID 可以直接定位到主归属单元", async ({ page }) => {
    const errors = collectErrors(page);
    const unit = content().units.find((u) => (u.primary_knowledge_ids || []).length);
    const kid = unit.primary_knowledge_ids[0];
    await go(page, `#/k/${encodeURIComponent(kid)}`);
    await expect(page.locator("h1.page-title")).toHaveText(unit.title);
    await errors.assertClean();
  });

  test("上一篇/下一篇在当前教材内连续推进", async ({ page }) => {
    const errors = collectErrors(page);
    const target = unitWithTasks();
    await openUnit(page, target.unit_id);
    const next = page.locator(".pager-link.next");
    if (await next.count()) {
      const before = await page.locator("h1.page-title").innerText();
      await next.click();
      await expect(page.locator("h1.page-title")).not.toHaveText(before);
    }
    await errors.assertClean();
  });

  test("教材切换改变节标签与编号口径", async ({ page, isMobile }) => {
    const errors = collectErrors(page);
    const target = unitWithTasks();
    await openUnit(page, target.unit_id);
    if (isMobile) await page.locator("#nav-toggle").click(); // 移动端目录在抽屉里
    const tab = page.locator("a.book-tab").filter({ hasText: "同济" }).first();
    await tab.click();
    // 切换教材先进入该书目的章节页，再回到同一单元时，节标签应改为同济口径。
    await expect(page.locator("h1.page-title")).toContainText("同济");
    await go(page, unitHash(target.unit_id));
    await expect(page.locator(".eyebrow")).toContainText("同济");
    await expect(page.locator("a.book-tab.active")).toContainText("同济");
    await errors.assertClean();
  });

  test("主题索引与工具页展示真实缺口说明", async ({ page }) => {
    const errors = collectErrors(page);
    await go(page, "#/topics");
    await expect(page.locator("h1").first()).toBeVisible();
    expect(await page.locator(".topic-group").count()).toBeGreaterThan(3);

    await go(page, "#/tools");
    await expect(page.locator("h1").first()).toBeVisible();
    await expect(page.locator("main")).toContainText(/缺口|缺少|未提供/);
    await errors.assertClean();
  });

  test("未知路径给出明确说明而不是空白页", async ({ page }) => {
    const errors = collectErrors(page);
    await go(page, "#/unit/la.unit.does-not-exist");
    await expect(page.locator("main")).toContainText(/未知|找不到/);
    await errors.assertClean();
  });
  test("复制公式写入剪贴板并给出提示", async ({ page, context }) => {
    const errors = collectErrors(page);
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await openUnit(page, unitWithTasks().unit_id);
    await waitForMath(page, 1);

    const block = page.locator(".math-block").first();
    await block.hover();
    await block.locator(".math-copy").click();
    await expect(page.locator("#toast")).toContainText("已复制");
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    expect(clip.length).toBeGreaterThan(4);
    expect(clip, "剪贴板里应是 TeX 源码").toMatch(/\|\^|_/);
    await errors.assertClean();
  });

  test("浏览器后退回到上一页而不是空白", async ({ page }) => {
    const errors = collectErrors(page);
    const unit = unitWithRelations();
    await openUnit(page, unit.unit_id);
    const first = await page.locator("h1.page-title").innerText();
    await page.locator(".relation-card").first().click();
    await expect(page.locator("h1.page-title")).not.toHaveText(first);
    await page.goBack();
    await expect(page.locator("h1.page-title")).toHaveText(first);
    await errors.assertClean();
  });
});
