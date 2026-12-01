/**
 * Private-repository sync via the GitHub Contents API.
 *
 * Security rules implemented here:
 * - host is fixed to https://api.github.com; repository is validated as owner/name
 * - the token lives only in this object (JS memory) and is sent only to that host
 * - no token in URLs, localStorage, logs or error messages
 * - every write re-reads the current sha; 409/422 are retried, never force-overwritten
 */

import { mergeEvents, makeMergeEvent } from "./merge.js";

const API = "https://api.github.com";

export class SyncError extends Error {
  constructor(message, { code = "SYNC", status = 0, retryable = false } = {}) {
    super(message);
    this.name = "SyncError";
    this.code = code;
    this.status = status;
    this.retryable = retryable;
  }
}

export function validateRepo(repo) {
  return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(String(repo || "").trim());
}

function b64encode(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function b64decode(text) {
  const binary = atob(String(text || "").replace(/\s/g, ""));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

export class GitHubContentsStore {
  constructor({ repo, branch = "main", token }) {
    if (!validateRepo(repo)) throw new SyncError("仓库必须写成 owner/repo", { code: "REPO" });
    this.repo = repo.trim();
    this.branch = branch || "main";
    this._token = token || "";
  }

  setToken(token) {
    this._token = token || "";
  }

  hasToken() {
    return Boolean(this._token);
  }

  clearToken() {
    this._token = "";
  }

  async request(path, { method = "GET", body = null, allow404 = false, attempt = 0 } = {}) {
    if (!this._token) throw new SyncError("尚未输入访问令牌", { code: "NO_TOKEN" });
    const url = `${API}/repos/${this.repo}/contents/${path.split("/").map(encodeURIComponent).join("/")}`;
    let res;
    try {
      res = await fetch(url, {
        method,
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${this._token}`,
          "X-GitHub-Api-Version": "2022-11-28",
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        cache: "no-store",
        credentials: "omit",
      });
    } catch (err) {
      throw new SyncError("网络请求失败，选择事件仍保存在本地待同步队列", { code: "NETWORK", retryable: true });
    }

    if (res.status === 404 && allow404) return null;
    if (res.ok) {
      if (res.status === 204) return { sha: null };
      return res.json();
    }

    if (res.status === 401) {
      throw new SyncError("令牌无效或已过期。请重新输入，或改用离线 JSON 通道。", { code: "AUTH", status: 401 });
    }
    if (res.status === 403) {
      const remaining = res.headers.get("x-ratelimit-remaining");
      if (remaining === "0") {
        const reset = res.headers.get("x-ratelimit-reset");
        const when = reset ? new Date(Number(reset) * 1000).toLocaleTimeString("zh-CN") : "稍后";
        throw new SyncError(`触发 API 限流，请在 ${when} 后重试；本地事件不会丢失。`, { code: "RATE", status: 403, retryable: true });
      }
      throw new SyncError("令牌权限不足：只需要该私有仓库的 Contents 读写权限。", { code: "FORBIDDEN", status: 403 });
    }
    if (res.status === 429) {
      throw new SyncError("请求过于频繁，请稍后重试；本地事件仍在队列中。", { code: "RATE", status: 429, retryable: true });
    }
    let detail = "";
    try {
      const j = await res.json();
      detail = j?.message || "";
    } catch {
      detail = "";
    }
    throw new SyncError(`GitHub 返回 ${res.status}${detail ? `：${detail}` : ""}`, {
      code: "HTTP",
      status: res.status,
      retryable: res.status >= 500,
    });
  }

  async listDir(path) {
    const data = await this.request(path, { allow404: true });
    if (!data) return [];
    if (!Array.isArray(data)) throw new SyncError(`${path} 不是目录`, { code: "LAYOUT" });
    if (data.length >= 1000) {
      throw new SyncError("目录条目达到 GitHub Contents API 上限（1000）；请先归档旧设备文件。", { code: "DIR_LIMIT" });
    }
    return data.filter((x) => x.type === "file");
  }

  async readJson(path) {
    const data = await this.request(path, { allow404: true });
    if (!data) return null;
    if (!data.content) throw new SyncError(`无法读取 ${path}`, { code: "READ" });
    try {
      return { json: JSON.parse(b64decode(data.content)), sha: data.sha, path };
    } catch {
      throw new SyncError(`${path} 不是合法 JSON`, { code: "PARSE" });
    }
  }

  async writeJson(path, value, sha) {
    const body = {
      message: `betterla: update ${path}`,
      content: b64encode(JSON.stringify(value, null, 2) + "\n"),
      branch: this.branch,
      ...(sha ? { sha } : {}),
    };
    return this.request(path, { method: "PUT", body });
  }

  /**
   * Read-modify-write with conflict re-merge. A 409/422 means another client
   * wrote first; we re-read and apply the mutation to the fresh document rather
   * than forcing our stale payload over it.
   */
  async updateJson(path, mutate) {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const current = await this.readJson(path);
      const payload = mutate(current?.json ?? null);
      try {
        return await this.writeJson(path, payload, current?.sha);
      } catch (err) {
        if ((err.status === 409 || err.status === 422) && attempt < 3) continue;
        throw err;
      }
    }
    throw new SyncError("写入冲突重试失败，未覆盖远端内容", { code: "CONFLICT_WRITE" });
  }

  async pullAll() {
    const eventFiles = await this.listDir("events");
    const events = [];
    for (const file of eventFiles.slice(0, 50)) {
      const data = await this.readJson(`events/${file.name}`);
      if (!data) continue;
      if (Array.isArray(data.json?.events)) events.push(...data.json.events);
      else if (Array.isArray(data.json)) events.push(...data.json);
    }
    const ackFiles = await this.listDir("acks");
    const acks = [];
    for (const file of ackFiles.slice(0, 50)) {
      const data = await this.readJson(`acks/${file.name}`);
      if (data?.json?.acks) acks.push(...data.json.acks);
    }
    return { events, acks, eventFiles, ackFiles };
  }

  async pushEvents(deviceId, localEvents, outboxIds) {
    const path = `events/${deviceId}.json`;
    const pending = localEvents.filter((e) => outboxIds.includes(e.event_id));
    await this.updateJson(path, (existingDoc) => {
      const existing = Array.isArray(existingDoc?.events) ? existingDoc.events : [];
      const byId = new Map(existing.map((e) => [e.event_id, e]));
      for (const e of pending) {
        const old = byId.get(e.event_id);
        if (old && JSON.stringify(old) !== JSON.stringify(e)) {
          throw new SyncError("同一事件 ID 在远端存在不同内容，拒绝覆盖", { code: "EVENT_COLLISION" });
        }
        byId.set(e.event_id, e);
      }
      return {
        format: "betterla-events",
        schema_version: 1,
        device_id: deviceId,
        updated_at: new Date().toISOString(),
        events: [...byId.values()],
      };
    });
    return pending.map((e) => e.event_id);
  }

  async pushReceipt(receipt) {
    const collectionId = receipt.collection_id;
    if (!collectionId || !/^[A-Za-z0-9._-]+$/.test(collectionId)) {
      throw new SyncError("回执缺少合法 collection_id", { code: "RECEIPT" });
    }
    const path = `acks/${collectionId}.json`;
    await this.updateJson(path, (existingDoc) => {
      const records = new Map((existingDoc?.acks || []).map((a) => [`${a.event_id}:${a.revision}`, a]));
      for (const ack of receipt.acks || []) {
        records.set(`${ack.event_id}:${ack.revision}`, ack);
      }
      return {
        format: "betterla-ack",
        schema_version: 1,
        collection_id: collectionId,
        updated_at: new Date().toISOString(),
        content_release: receipt.content_release ?? null,
        content_sha256: receipt.content_sha256 ?? null,
        acks: [...records.values()],
      };
    });
    return path;
  }
}

/**
 * Write merge events for same-op concurrent tips. This is the only automatic
 * write, and it expresses the shared intent rather than choosing a side.
 */
export function mergeAgreedIntents(merged, { deviceId, tasksById, release }) {
  const created = [];
  for (const [taskId, st] of Object.entries(merged.tasks)) {
    if (st.state !== "agreed") continue;
    const task = tasksById?.(taskId);
    created.push(
      makeMergeEvent({
        taskId,
        op: st.op,
        tipIds: st.tips,
        deviceId,
        release,
        revision: task?.revision ?? st.tip_events?.[0]?.task_revision ?? null,
      })
    );
  }
  return created;
}

export function mergeWithRemote(localEvents, remoteEvents) {
  return mergeEvents([...(localEvents || []), ...(remoteEvents || [])]);
}
