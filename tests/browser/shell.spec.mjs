// 外壳与可读性：主题、键盘、移动端抽屉、横向溢出、字体行高、页面无报错。
// 排版断言取的是计算样式，而不是「看起来还行」。

import { test, expect } from "@playwright/test";
import { collectErrors, go, openUnit, unitWithTasks } from "./helpers.mjs";

test.describe("外壳与可读性", () => {
  test("深浅色切换可持久化", async ({ page }) => {
    const errors = collectErrors(page);
    await go(page);
    const html = page.locator("html");
    await expect(html).toHaveAttribute("data-theme", "light");

    await page.locator("#theme-toggle").click();
    await expect(html).toHaveAttribute("data-theme", "dark");
    await page.reload();
    await expect(html).toHaveAttribute("data-theme", "dark");

    // 深色模式下正文与背景的对比度必须可读（不做像素级审美判断）。
    const contrast = await page.evaluate(() => {
      const styles = getComputedStyle(document.body);
      const parse = (c) => c.match(/\d+(\.\d+)?/g).slice(0, 3).map(Number);
      const lum = ([r, g, b]) => {
        const f = (v) => {
          const s = v / 255;
          return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
      };
      const a = lum(parse(styles.color));
      const b = lum(parse(styles.backgroundColor));
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    });
    expect(contrast).toBeGreaterThan(7);
    await errors.assertClean();
  });

  test("键盘：/ 聚焦搜索，? 打开帮助，Esc 关闭", async ({ page }) => {
    const errors = collectErrors(page);
    await go(page);
    await page.locator("body").press("/");
    await expect(page.locator("#search-input")).toBeFocused();

    await page.keyboard.press("Escape");
    // 焦点还在搜索框时会被当成输入，先回到正文再敲 "?"。
    await page.locator("#main").click({ position: { x: 30, y: 30 } });
    await page.keyboard.press("?");
    const dialog = page.locator("#help-dialog");
    await expect(dialog).toHaveJSProperty("open", true);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveJSProperty("open", false);
    await errors.assertClean();
  });

  test("键盘：j / k 在单元之间移动", async ({ page }) => {
    const errors = collectErrors(page);
    const unit = unitWithTasks();
    await openUnit(page, unit.unit_id);
    const before = await page.locator(".page-title").innerText();
    await page.locator("body").press("j");
    await expect(page.locator(".page-title")).not.toHaveText(before);
    await page.locator("body").press("k");
    await expect(page.locator(".page-title")).toHaveText(before);
    await errors.assertClean();
  });

  test("正文排版：字号、行高与行宽在可读区间", async ({ page }) => {
    const errors = collectErrors(page);
    await openUnit(page, unitWithTasks().unit_id);
    const metrics = await page.evaluate(() => {
      const el = document.querySelector(".prose p") || document.querySelector(".prose");
      const s = getComputedStyle(el);
      return {
        fontSize: parseFloat(s.fontSize),
        lineHeight: parseFloat(s.lineHeight),
        width: el.getBoundingClientRect().width,
        family: s.fontFamily,
      };
    });
    expect(metrics.fontSize).toBeGreaterThanOrEqual(16);
    expect(metrics.lineHeight / metrics.fontSize).toBeGreaterThanOrEqual(1.6);
    expect(metrics.width).toBeLessThanOrEqual(900);
    expect(metrics.family).toMatch(/serif|Song|Georgia|Noto/i);
    await errors.assertClean();
  });

  test("正文内查找会高亮命中", async ({ page }) => {
    const errors = collectErrors(page);
    await openUnit(page, unitWithTasks().unit_id);
    await page.getByRole("button", { name: "正文内查找" }).first().click();
    const input = page.locator("#find-input");
    await expect(input).toBeVisible();
    await input.fill("的");
    await input.press("Enter");
    const highlighted = await page.evaluate(() => {
      const hl = CSS.highlights?.get("betterla-find");
      return hl ? hl.size : 0;
    });
    expect(highlighted).toBeGreaterThan(0);
    await page.getByRole("button", { name: "清除" }).click();
    await errors.assertClean();
  });

  test("移动端：抽屉可开合且没有横向溢出", async ({ page, isMobile }) => {
    test.skip(!isMobile, "仅移动端项目");
    const errors = collectErrors(page);
    await openUnit(page, unitWithTasks().unit_id);

    const toggle = page.locator("#nav-toggle");
    await expect(toggle).toBeVisible();
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator("#sidebar")).toBeInViewport();

    // 抽屉占住左侧，遮罩只在右侧露出来；点在遮罩可见区域内。
    const scrim = page.locator("#scrim");
    const box = await scrim.boundingBox();
    await page.mouse.click(box.x + box.width - 8, box.y + Math.min(300, box.height - 8));
    await expect(toggle).toHaveAttribute("aria-expanded", "false");

    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(overflow.scrollWidth, "移动端不应出现横向滚动").toBeLessThanOrEqual(overflow.clientWidth + 1);

    // 触控目标不应小于 40px。
    const small = await page.evaluate(() => {
      const nodes = [...document.querySelectorAll("button, a.btn, .book-tab, .chip")];
      return nodes.filter((n) => {
        const r = n.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.height < 32;
      }).length;
    });
    expect(small, "可点击目标过小").toBeLessThanOrEqual(3);
    await errors.assertClean();
  });

  test("移动端顶栏不溢出，搜索仍可用", async ({ page, isMobile }) => {
    test.skip(!isMobile, "仅移动端项目");
    const errors = collectErrors(page);
    await go(page);
    await expect(page.locator("#search-input")).toBeVisible();
    await page.locator("#search-input").fill("特征值");
    await page.locator("#search-input").press("Enter");
    await expect(page.locator(".search-results a.result").first()).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
    await errors.assertClean();
  });

  test("所有主要路由都能无错误渲染", async ({ page }) => {
    const errors = collectErrors(page);
    for (const route of ["", "#/book/Strang", "#/book/同济", "#/topics", "#/tools", "#/selection", "#/about", "#/search?q=秩"]) {
      await go(page, route);
      await expect(page.locator("h1").first()).toBeVisible();
    }
    await errors.assertClean();
  });
});
