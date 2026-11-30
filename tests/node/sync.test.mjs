import assert from "node:assert/strict";
import test from "node:test";
import { GitHubContentsStore, SyncError, mergeWithRemote, validateRepo } from "../../src/js/sync.js";

function b64(text) {
  return Buffer.from(text, "utf8").toString("base64");
}

function makeServer() {
  const files = new Map();
  const calls = [];
  const failures = [];
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url: String(url), method: opts.method || "GET", headers: opts.headers || {} });
    const failure = failures.shift();
    if (failure) return failure();
    const u = new URL(url);
    const marker = "/repos/owner/repo/contents/";
    const idx = u.pathname.indexOf(marker);
    const rel = decodeURIComponent(u.pathname.slice(idx + marker.length));
    if ((opts.method || "GET") === "GET") {
      if (!rel.endsWith(".json")) {
        const prefix = rel ? rel + "/" : "";
        const entries = [...files.entries()]
          .filter(([k]) => k.startsWith(prefix) && !k.slice(prefix.length).includes("/"))
          .map(([k, v]) => ({ name: k.slice(prefix.length), type: "file", sha: v.sha }));
        return response(200, entries);
      }
      const entry = files.get(rel);
      if (!entry) return response(404, { message: "Not Found" });
      return response(200, { content: b64(entry.text), sha: entry.sha, type: "file", name: rel.split("/").pop() });
    }
    const body = JSON.parse(opts.body);
    const existing = files.get(rel);
    if (existing && body.sha !== existing.sha) return response(409, { message: "sha does not match" });
    if (!existing && body.sha) return response(409, { message: "sha does not match" });
    const text = Buffer.from(body.content, "base64").toString("utf8");
    const sha = `sha-${files.size + 1}-${text.length}`;
    files.set(rel, { text, sha });
    return response(201, { content: { sha }, commit: { sha: "c1" } });
  };
  return { files, calls, failures, fetchImpl };
}

function response(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => (name.toLowerCase() === "x-ratelimit-remaining" ? null : null) },
    async json() {
      return body;
    },
  };
}

async function withFetch(server, fn) {
  const original = globalThis.fetch;
  globalThis.fetch = server.fetchImpl;
  try {
    return await fn();
  } finally {
    globalThis.fetch = original;
  }
}

test("仓库格式与 token 校验", () => {
  assert.equal(validateRepo("owner/repo"), true);
  assert.equal(validateRepo("https://github.com/owner/repo"), false);
  assert.throws(() => new GitHubContentsStore({ repo: "bad", token: "t" }), SyncError);
});

test("没有 token 时拒绝请求", async () => {
  const store = new GitHubContentsStore({ repo: "owner/repo", token: "" });
  await assert.rejects(() => store.listDir("events"), /尚未输入访问令牌/);
});

test("拉取事件与回执；请求只发往 api.github.com", async () => {
  const server = makeServer();
  server.files.set("events/d1.json", {
    sha: "s1",
    text: JSON.stringify({ events: [{ event_id: "e1", task_id: "t", op: "select" }] }),
  });
  server.files.set("acks/c1.json", {
    sha: "s2",
    text: JSON.stringify({ acks: [{ event_id: "e1", task_id: "t", revision: 1, result: "created" }] }),
  });
  await withFetch(server, async () => {
    const store = new GitHubContentsStore({ repo: "owner/repo", token: "secret-token" });
    const out = await store.pullAll();
    assert.equal(out.events.length, 1);
    assert.equal(out.acks.length, 1);
  });
  assert.ok(server.calls.every((c) => c.url.startsWith("https://api.github.com/")));
  assert.ok(server.calls.every((c) => !c.url.includes("secret-token")));
  assert.ok(server.calls.every((c) => c.headers.Authorization === "Bearer secret-token"));
});

test("首次上传创建文件，重复上传按 event_id 幂等", async () => {
  const server = makeServer();
  await withFetch(server, async () => {
    const store = new GitHubContentsStore({ repo: "owner/repo", token: "t" });
    const e1 = { event_id: "e1", device_id: "d1", task_id: "t", op: "select", parents: [] };
    const ids = await store.pushEvents("d1", [e1], ["e1"]);
    assert.deepEqual(ids, ["e1"]);
    const first = JSON.parse(server.files.get("events/d1.json").text);
    assert.equal(first.events.length, 1);
    const ids2 = await store.pushEvents("d1", [e1], ["e1"]);
    assert.deepEqual(ids2, ["e1"]);
    const second = JSON.parse(server.files.get("events/d1.json").text);
    assert.equal(second.events.length, 1);
  });
});

test("同一 event_id 不同内容拒绝覆盖", async () => {
  const server = makeServer();
  server.files.set("events/d1.json", {
    sha: "s1",
    text: JSON.stringify({ events: [{ event_id: "e1", device_id: "d1", task_id: "t", op: "select", parents: [] }] }),
  });
  await withFetch(server, async () => {
    const store = new GitHubContentsStore({ repo: "owner/repo", token: "t" });
    const changed = { event_id: "e1", device_id: "d1", task_id: "t", op: "unselect", parents: [] };
    await assert.rejects(() => store.pushEvents("d1", [changed], ["e1"]), /拒绝覆盖/);
  });
});

test("写入 409 时重新读取 sha 并重试，不强行覆盖", async () => {
  const server = makeServer();
  server.files.set("acks/c1.json", { sha: "old", text: JSON.stringify({ acks: [] }) });
  let puts = 0;
  const original = server.fetchImpl;
  server.fetchImpl = async (url, opts = {}) => {
    if (opts.method === "PUT") {
      puts += 1;
      if (puts === 1) {
        // Simulate another client writing between our read and write.
        server.files.set("acks/c1.json", { sha: "new", text: JSON.stringify({ acks: [{ event_id: "x" }] }) });
        return response(409, { message: "sha does not match" });
      }
    }
    return original(url, opts);
  };
  await withFetch(server, async () => {
    const store = new GitHubContentsStore({ repo: "owner/repo", token: "t" });
    await store.pushReceipt({
      collection_id: "c1",
      content_release: 4,
      acks: [{ event_id: "e1", task_id: "t", revision: 1, result: "created" }],
    });
  });
  assert.ok(puts >= 2);
  const saved = JSON.parse(server.files.get("acks/c1.json").text);
  assert.equal(saved.acks.length, 2);
});

test("429 限流给出可重试错误，不丢本地事件", async () => {
  const server = makeServer();
  server.fetchImpl = async () =>
    ({
      ok: false,
      status: 429,
      headers: { get: () => null },
      async json() {
        return { message: "rate limited" };
      },
    });
  await withFetch(server, async () => {
    const store = new GitHubContentsStore({ repo: "owner/repo", token: "t" });
    await assert.rejects(() => store.pullAll(), (err) => err.code === "RATE" && err.retryable === true);
  });
});

test("目录条目达到 1000 时停止并提示", async () => {
  const server = makeServer();
  server.fetchImpl = async () =>
    response(
      200,
      Array.from({ length: 1000 }, (_, i) => ({ name: `f${i}.json`, type: "file", sha: String(i) }))
    );
  await withFetch(server, async () => {
    const store = new GitHubContentsStore({ repo: "owner/repo", token: "t" });
    await assert.rejects(() => store.listDir("events"), /上限/);
  });
});

test("本地与远端事件合并：双设备互不覆盖，反向并发成冲突", () => {
  const local = [
    { event_id: "a", device_id: "d1", task_id: "t1", op: "select", base_event_id: null, parents: [] },
    { event_id: "b", device_id: "d1", task_id: "t2", op: "select", base_event_id: null, parents: [] },
  ];
  const remote = [
    { event_id: "c", device_id: "d2", task_id: "t1", op: "unselect", base_event_id: null, parents: [] },
    { event_id: "d", device_id: "d2", task_id: "t3", op: "select", base_event_id: null, parents: [] },
  ];
  const merged = mergeWithRemote(local, remote);
  assert.equal(merged.tasks.t1.state, "conflict");
  assert.equal(merged.tasks.t2.state, "selected");
  assert.equal(merged.tasks.t3.state, "selected");
});
