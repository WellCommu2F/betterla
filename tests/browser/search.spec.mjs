// 全文检索：同义词、定理编号、精确短语保护、结果类型过滤、跳转落点。
// 这些断言对应构建期倒排索引的真实行为，而不是「搜索框存在」。

import { test, expect } from "@playwright/test";
import { collectErrors, go } from "./helpers.mjs";

const results = (page) => page.locator(".search-results a.result");

async function search(page, query, type = null) {
  const suffix = type ? `&type=${type}` : "";
  await go(page, `#/search?q=${encodeURIComponent(query)}${suffix}`);
  await page.waitForSelector(".search-results, .search-empty", { timeout: 15_000 });
}

test.describe("全文检索", () => {
  test("顶栏搜索提交后进入结果页", async ({ page }) => {
    const errors = collectErrors(page);
    await go(page);
    await page.locator("#search-input").fill("零空间");
    await page.locator("#search-input").press("Enter");
    await expect(page).toHaveURL(/#\/search\?q=/);
    await expect(page.locator(".page-title")).toHaveText("搜索");
    await expect(results(page).first()).toBeVisible();
    await errors.assertClean();
  });

  test("中文术语命中并高亮", async ({ page }) => {
    const errors = collectErrors(page);
    await search(page, "零空间");
    expect(await results(page).count()).toBeGreaterThan(2);
    await expect(page.locator(".result-snippet mark").first()).toBeVisible();
    const summary = await page.locator(".search-summary").last().innerText();
    expect(summary).toMatch(/命中 \d+ 个知识单元/);
    await errors.assertClean();
  });

  test("英文别名走同义词表（nullspace → 零空间）", async ({ page }) => {
    const errors = collectErrors(page);
    await search(page, "nullspace");
    const titles = await page.locator(".result-title").allInnerTexts();
    expect(titles.length).toBeGreaterThan(2);
    expect(titles.join(" ")).toMatch(/零空间|核|kernel|列空间/);
    await errors.assertClean();
  });

  test("定理编号查询优先返回对应定理条目", async ({ page }) => {
    const errors = collectErrors(page);
    await search(page, "同济定理7");
    const count = await results(page).count();
    expect(count).toBeGreaterThan(0);
    expect(count, "带定理编号的查询应被收紧，而不是全文泛匹配").toBeLessThanOrEqual(12);
    const first = await results(page).first().innerText();
    // 「同济定理7」对应基础解系/解的结构，内容重写后该单元标题里不再出现“定理”二字，
    // 所以断言它落在解系这一族说法上，而不是死磕标题字面。
    expect(first).toMatch(/基础解系|解系|定理|秩|无关|极大/);
    await errors.assertClean();
  });

  test("精确短语查询不会被拆成单字泛匹配", async ({ page }) => {
    const errors = collectErrors(page);
    await search(page, "最大无关组");
    const phraseCount = await results(page).count();
    await search(page, "无关");
    const looseCount = await results(page).count();
    expect(phraseCount).toBeGreaterThan(0);
    expect(phraseCount).toBeLessThan(looseCount);
    await errors.assertClean();
  });

  test("按类型过滤只看任务", async ({ page }) => {
    const errors = collectErrors(page);
    await search(page, "秩", "task");
    const items = results(page);
    const count = await items.count();
    expect(count).toBeGreaterThan(0);
    for (let i = 0; i < count; i += 1) {
      // 每条结果的第一个徽章标记命中类型；论文状态徽章排在后面，不参与判断。
      const kind = await items.nth(i).locator(".result-meta .badge").first().innerText();
      expect(kind.trim(), "任务过滤下不应混入正文/知识 ID 命中").toBe("任务");
    }
    await errors.assertClean();
  });

  test("结果可跳转到命中位置", async ({ page }) => {
    const errors = collectErrors(page);
    await search(page, "Gram–Schmidt");
    const first = results(page).first();
    const title = (await first.locator(".result-title").innerText()).trim();
    await first.click();
    await expect(page.locator(".page-title")).toHaveText(title);
    await expect(page).toHaveURL(/#\/unit\//);
    await errors.assertClean();
  });

  test("无结果时给出可操作的替代建议", async ({ page }) => {
    const errors = collectErrors(page);
    await search(page, "zzzz-not-a-term-zzzz");
    await expect(page.locator(".search-empty")).toBeVisible();
    await expect(page.locator(".search-empty")).toContainText("没有匹配");
    expect(await page.locator(".search-empty .quick-tag").count()).toBeGreaterThan(2);
    await errors.assertClean();
  });
});
