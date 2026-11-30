// 选择与同步：默认未选、勾选持久化、正式导出被审批阻断、QA 导出可用、
// 回执导入、令牌不留痕。

import { test, expect } from "@playwright/test";
import { collectErrors, content, go, openUnit, unitWithTasks } from "./helpers.mjs";

const pill = (page) => page.locator("#selection-count");

test.describe("任务选择", () => {
  test("默认未选：新访客的选择集为空且导出被禁用", async ({ page }) => {
    const errors = collectErrors(page);
    await go(page, "#/selection");
    await expect(page.locator(".page-title")).toHaveText("选择与同步");
    await expect(pill(page)).toHaveText("0");
    await expect(page.locator(".summary-card b").first()).toHaveText("0");
    await expect(page.locator("main")).toContainText("尚未选择任何任务");
    const exportBtn = page.getByRole("button", { name: "导出正式选择 JSON" });
    await expect(exportBtn).toBeDisabled();
    await errors.assertClean();
  });

  test("勾选任务后计数与持久化生效", async ({ page }) => {
    const errors = collectErrors(page);
    const unit = unitWithTasks();
    await openUnit(page, unit.unit_id);

    const first = page.locator(".task-card").first();
    const box = first.locator(".task-check input");
    await box.check();
    await expect(pill(page)).toHaveText("1");
    await expect(first).toHaveClass(/state-selected_pending/);

    await page.reload();
    await expect(page.locator(".task-card").first().locator(".task-check input")).toBeChecked();
    await expect(pill(page)).toHaveText("1");
    await errors.assertClean();
  });

  test("全选/清空本页按钮作用于本页任务", async ({ page }) => {
    const errors = collectErrors(page);
    const unit = unitWithTasks();
    const taskCount = content().tasks.filter((t) => t.unit_id === unit.unit_id).length;
    await openUnit(page, unit.unit_id);

    page.on("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "全选本页" }).click();
    await expect(pill(page)).toHaveText(String(taskCount));
    await page.getByRole("button", { name: "清空本页" }).click();
    await expect(pill(page)).toHaveText("0");
    await errors.assertClean();
  });

  test("未审批的选择无法正式导出，但可导出 QA 隔离文件", async ({ page }) => {
    const errors = collectErrors(page);
    const unit = unitWithTasks();
    await openUnit(page, unit.unit_id);
    await page.locator(".task-card").first().locator(".task-check input").check();

    await go(page, "#/selection");
    await expect(page.locator("main")).toContainText("正式导出被阻止");
    const formal = page.getByRole("button", { name: "导出正式选择 JSON" });
    await expect(formal).toBeDisabled();

    page.on("dialog", (dialog) => dialog.accept());
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "导出 QA 隔离文件" }).click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/\.json$/);
    const path = await download.path();
    const fs = await import("node:fs");
    const payload = JSON.parse(fs.readFileSync(path, "utf8"));
    expect(payload.format).toBe("betterla-selection");
    expect(payload.qa).toBe(true);
    expect(payload.formal).toBe(false);
    expect(payload.selected_task_ids.length).toBe(1);
    expect(payload.approvals).toEqual([]);
    await errors.assertClean();
  });

  test("清空全部选择回到默认状态", async ({ page }) => {
    const errors = collectErrors(page);
    const unit = unitWithTasks();
    await openUnit(page, unit.unit_id);
    await page.locator(".task-card").first().locator(".task-check input").check();
    await expect(pill(page)).toHaveText("1");

    await go(page, "#/selection");
    page.on("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "清空全部选择" }).click();
    await expect(pill(page)).toHaveText("0");
    await expect(page.locator("main")).toContainText("尚未选择任何任务");
    await errors.assertClean();
  });

  test("任务深链接直接定位到卡片", async ({ page }) => {
    const errors = collectErrors(page);
    const unit = unitWithTasks();
    const task = content().tasks.find((t) => t.unit_id === unit.unit_id);
    await go(page, `#/task/${encodeURIComponent(task.task_id)}`);
    await expect(page.locator(".page-title")).toHaveText(unit.title);
    const card = page.locator(`.task-card[data-task-id="${task.task_id}"]`);
    await expect(card).toBeVisible();
    await errors.assertClean();
  });

  test("同步面板不落盘令牌", async ({ page }) => {
    const errors = collectErrors(page);
    await go(page, "#/selection");
    const token = page.locator("#sync-token");
    await expect(token).toHaveAttribute("type", "password");
    await token.fill("github_pat_11ABCDEFG_secret_value");
    await expect(page.locator(".sync-panel")).toContainText("令牌仅保存在当前页面内存");

    const keys = await page.evaluate(() => Object.keys(localStorage));
    const dump = await page.evaluate(() => JSON.stringify(localStorage));
    expect(dump).not.toContain("github_pat_11ABCDEFG_secret_value");
    expect(keys.every((k) => k.startsWith("betterla."))).toBe(true);
    await errors.assertClean();
  });
});
