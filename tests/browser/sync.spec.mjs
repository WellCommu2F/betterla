// 私有仓库同步的端到端验证：用拦截的 GitHub Contents API 模拟一个私有仓库，
// 两个独立浏览器上下文代表两台设备，走真实 UI（连接、上传、拉取）验证：
//   - 互不覆盖：两台设备各自的选择都保留；
//   - 重复拉取不产生重复事件；
//   - 令牌不落盘，刷新后需要重新输入。
// 因果冲突（相反操作）由 tests/node/merge.test.mjs 覆盖，这里不重复造状态。

import { test, expect } from "@playwright/test";
import { content, go, openUnit, unitWithTasks } from "./helpers.mjs";

/** 极简 Contents API：内存里按路径存 JSON，支持目录列举、读写与 sha 冲突。 */
function createRemote() {
  const files = new Map();
  let counter = 0;
  return {
    files,
    handler: async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      const match = url.pathname.match(/^\/repos\/[^/]+\/[^/]+\/contents\/(.*)$/);
      if (!match) return route.fulfill({ status: 404, contentType: "application/json", body: "{}" });
      const filePath = decodeURIComponent(match[1]);

      if (req.method() === "GET" && !files.has(filePath)) {
        const prefix = `${filePath.replace(/\/$/, "")}/`;
        const children = [...files.keys()].filter(
          (k) => k.startsWith(prefix) && !k.slice(prefix.length).includes("/")
        );
        if (children.length) {
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify(
              children.map((k) => ({ name: k.slice(prefix.length), path: k, sha: files.get(k).sha, type: "file", size: 1 }))
            ),
          });
        }
        return route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ message: "Not Found" }) });
      }

      if (req.method() === "GET") {
        const entry = files.get(filePath);
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            name: filePath,
            path: filePath,
            sha: entry.sha,
            encoding: "base64",
            content: Buffer.from(entry.text, "utf8").toString("base64"),
          }),
        });
      }

      if (req.method() === "PUT") {
        const body = JSON.parse(req.postData() || "{}");
        const existing = files.get(filePath);
        if (body.sha && existing?.sha !== body.sha) {
          return route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ message: "sha mismatch" }) });
        }
        counter += 1;
        const text = Buffer.from(body.content || "", "base64").toString("utf8");
        const sha = `s${counter}${filePath.length}`;
        files.set(filePath, { text, sha });
        return route.fulfill({
          status: 201,
          contentType: "application/json",
          body: JSON.stringify({ content: { path: filePath, sha } }),
        });
      }

      return route.fulfill({ status: 405, contentType: "application/json", body: "{}" });
    },
  };
}

async function connect(page, context, remote, token = "github_pat_test_only") {
  await context.route("https://api.github.com/**", remote.handler);
  await go(page, "#/selection");
  await page.locator("#sync-repo").fill("owner/private-state");
  await page.locator("#sync-branch").fill("main");
  await page.locator("#sync-token").fill(token);
  await page.getByRole("button", { name: "连接并拉取" }).click();
  await expect(page.locator("#sync-text")).toContainText("已拉取", { timeout: 15_000 });
}

async function selectOnUnit(page, taskId) {
  const task = content().tasks.find((t) => t.task_id === taskId);
  await openUnit(page, task.unit_id);
  await page.locator(`.task-card[data-task-id="${taskId}"] .task-check input`).check();
  await expect(page.locator(`.task-card[data-task-id="${taskId}"]`)).toHaveClass(/state-selected_pending/);
}

test.describe("私有仓库同步", () => {
  test("两台设备的选择互不覆盖", async ({ browser }) => {
    const remote = createRemote();
    const tasks = content().tasks;
    const [taskA, taskB] = [tasks[0], tasks[1]];

    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();

    await connect(pageA, ctxA, remote);
    await selectOnUnit(pageA, taskA.task_id);
    await go(pageA, "#/selection");
    await pageA.getByRole("button", { name: "上传待同步事件" }).click();
    await expect(pageA.locator("#sync-text")).toContainText("已上传", { timeout: 15_000 });

    await connect(pageB, ctxB, remote);
    await expect(pageB.locator("#selection-count")).toHaveText("1");
    await selectOnUnit(pageB, taskB.task_id);
    await go(pageB, "#/selection");
    await pageB.getByRole("button", { name: "上传待同步事件" }).click();
    await expect(pageB.locator("#sync-text")).toContainText("已上传", { timeout: 15_000 });

    // A 拉取后应同时拥有两个任务的选择。
    await go(pageA, "#/selection");
    await pageA.getByRole("button", { name: "仅拉取并合并" }).click();
    await expect(pageA.locator("#sync-text")).toContainText("已拉取", { timeout: 15_000 });
    await expect(pageA.locator("#selection-count")).toHaveText("2");
    await expect(pageA.locator(".summary-card b").first()).toHaveText("2");

    // B 再拉一次：事件去重，不会翻倍。
    await go(pageB, "#/selection");
    await pageB.getByRole("button", { name: "仅拉取并合并" }).click();
    await expect(pageB.locator("#sync-text")).toContainText("已拉取", { timeout: 15_000 });
    await expect(pageB.locator("#selection-count")).toHaveText("2");

    // 远端只应有 2 个设备文件，且事件总数为 2（各一条选择）。
    const eventFiles = [...remote.files.keys()].filter((k) => k.startsWith("events/"));
    expect(eventFiles.length).toBe(2);
    const allEvents = eventFiles.flatMap((k) => JSON.parse(remote.files.get(k).text).events);
    expect(allEvents.length).toBe(2);
    expect(new Set(allEvents.map((e) => e.event_id)).size).toBe(2);

    await ctxA.close();
    await ctxB.close();
  });

  test("刷新后令牌失效，需要重新输入", async ({ page, context }) => {
    const remote = createRemote();
    await connect(page, context, remote);
    await page.reload();
    await expect(page.locator("#sync-text")).toHaveText("未连接");
    await page.getByRole("button", { name: "上传待同步事件" }).click();
    await expect(page.locator("#toast")).toContainText("请先连接私有仓库");
    const dump = await page.evaluate(() => JSON.stringify(localStorage));
    expect(dump).not.toContain("github_pat_test_only");
  });

  test("权限不足时给出可执行提示，不静默失败", async ({ page, context }) => {
    await context.route("https://api.github.com/**", (route) =>
      route.fulfill({ status: 403, contentType: "application/json", headers: { "x-ratelimit-remaining": "42" }, body: JSON.stringify({ message: "Forbidden" }) })
    );
    await go(page, "#/selection");
    await page.locator("#sync-repo").fill("owner/private-state");
    await page.locator("#sync-token").fill("github_pat_low_scope");
    await page.getByRole("button", { name: "连接并拉取" }).click();
    await expect(page.locator("#sync-text")).toContainText("权限不足");
    await expect(page.locator("#toast")).toContainText("权限不足");
  });
});
