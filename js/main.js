import { buildModel, resolveId, unitBook } from "./model.js";
import { setUnitTitles } from "./render.js?v=20261203";
import { mergeEvents, baseEventIdFor, makeEvent, makeMergeEvent, stateFor } from "./merge.js";
import { mergeAgreedIntents } from "./sync.js";
import { GitHubContentsStore, validateRepo } from "./sync.js";
import {
  addAcks,
  appendEvent,
  getAcks,
  getDeviceId,
  getEvents,
  getOutbox,
  getRemoteEvents,
  getUI,
  removeFromOutbox,
  saveRemoteEvents,
  setUI,
  getResolutions,
  setResolution,
} from "./store.js";
import { buildSelectionExport, selectionSummary, taskSelectionState } from "./export.js";
import { runSearch } from "./search.js";
import {
  h,
  clear,
  copyText,
  downloadJson,
  formatDate,
  markWideMath,
  toast,
  typeset,
  uuid,
} from "./util.js";
import {
  renderAbout,
  renderBook,
  renderHome,
  renderNotFound,
  renderRail,
  renderSearch,
  renderSelection,
  renderSidebar,
  renderTools,
  renderTopics,
  renderMemory,
  renderUnit,
  updateTaskCard,
} from "./render.js?v=20261203";

const state = {
  content: null,
  build: null,
  model: null,
  merged: null,
  acks: [],
  ui: getUI(),
  route: null,
  searchIndex: null,
  selectionCount: 0,
  deviceId: getDeviceId(),
  store: null,
  syncToken: "",
  lastFocus: null,
  observer: null,
};

const ctx = {
  get model() { return state.model; },
  get merged() { return state.merged; },
  get acks() { return state.acks; },
  get ui() { return state.ui; },
  get build() { return state.build; },
  get deviceId() { return state.deviceId; },
  get selectionCount() { return state.selectionCount; },
  navigate,
  toggleChapter,
  toggleTask,
  selectMany,
  clearMany,
  clearAll,
  resolveConflict,
  copyLink,
  reportIssue,
  toggleFind,
  findInPage,
  clearFind,
  exportSelection,
  syncConnect,
  syncPush,
  syncPull,
  uploadReceipt,
  clearToken,
  importReceipt,
  search: (q, type) => (state.searchIndex ? runSearch(state.searchIndex, q, type) : null),
};

/* ------------------------------- boot ------------------------------- */

boot().catch((err) => {
  console.error(err);
  const main = document.getElementById("main");
  if (main) {
    main.replaceChildren(
      h(
        "div",
        { class: "notice notice-danger", style: { margin: "40px auto", maxWidth: "680px" } },
        h("p", {}, h("strong", {}, "载入失败。"), "无法读取静态内容数据。请确认通过 HTTP 服务访问，而不是直接双击 index.html。"),
        h("p", { class: "small" }, String(err?.message || err))
      )
    );
  }
});

async function boot() {
  applyTheme(state.ui.theme || "system");
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    if ((state.ui.theme || "system") === "system") applyTheme("system");
  });

  const base = new URL("../", import.meta.url);
  const [content, build] = await Promise.all([
    fetchJson(new URL("data/content.json", base)),
    fetchJson(new URL("data/build.json", base)),
  ]);
  state.content = content;
  state.build = build;
  state.model = buildModel(content);
  setUnitTitles(state.model.unitMap);
  state.merged = recompute();
  state.acks = getAcks();

  bindShell();
  window.addEventListener("hashchange", renderRoute);
  await renderRoute();
  updateSelectionCount();

  window.requestIdleCallback?.(() => loadSearchIndex(), { timeout: 3000 });
}

async function fetchJson(url) {
  const res = await fetch(url, { cache: "no-cache" });
  if (!res.ok) throw new Error(`${url.pathname}: HTTP ${res.status}`);
  return res.json();
}

async function loadSearchIndex() {
  if (state.searchIndex) return state.searchIndex;
  const base = new URL("../", import.meta.url);
  try {
    const res = await fetch(new URL("data/search-index.json", base));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    state.searchIndex = await res.json();
    return state.searchIndex;
  } catch (err) {
    console.warn("搜索索引载入失败", err);
    return null;
  }
}

/* ------------------------------- 状态 ------------------------------- */

function recompute() {
  const local = getEvents();
  const remote = getRemoteEvents();
  let merged = mergeEvents([...remote, ...local]);
  const merges = mergeAgreedIntents(merged, {
    deviceId: state.deviceId,
    tasksById: (id) => state.model.taskMap.get(id),
    release: state.content?.release ?? null,
  });
  if (merges.length) {
    for (const event of merges) appendEvent(event);
    merged = mergeEvents([...getRemoteEvents(), ...getEvents()]);
  }
  state.selectionCount = selectionSummaryFor(merged);
  return merged;
}

function selectionSummaryFor(merged) {
  const s = selectionSummary(state.model, merged, state.acks);
  return s.selected + s.acknowledged + s.conflict;
}

function updateSelectionCount() {
  const s = selectionSummary(state.model, state.merged, state.acks);
  state.selectionCount = s.selected + s.acknowledged + s.conflict;
  const count = document.getElementById("selection-count");
  if (count) count.textContent = String(s.selected + s.acknowledged);
  const linkEl = document.querySelector(".selection-link");
  if (linkEl) linkEl.classList.toggle("has-selection", s.selected + s.acknowledged + s.conflict > 0);
}

/* ------------------------------- 路由 ------------------------------- */

function parseRoute() {
  const raw = location.hash.replace(/^#/, "") || "/";
  const [pathPart, queryPart] = raw.split("?");
  const query = new URLSearchParams(queryPart || "");
  let segments;
  try {
    segments = pathPart.split("/").filter(Boolean).map(decodeURIComponent);
  } catch {
    segments = [];
  }
  const route = { name: "home", query, segments };

  if (!segments.length) return route;
  const [head, a, b] = segments;

  if (head === "memory") {
    route.name = "memory";
    return route;
  }

  if (head === "unit" && a) {
    const resolved = resolveId(state.model, a);
    // 允许直接粘贴知识 ID / 任务 ID / 目标 ID：都落到其主归属单元。
    const unit = resolved.type === "unit" ? resolved.unit : resolved.unit || null;
    if (unit) {
      route.name = "unit";
      route.unit = unit;
      route.book = unitBook(unit, state.ui.book || "Strang");
      route.locator = unit.navigation.find((n) => n.book === route.book)?.locator || null;
      if (resolved.type !== "unit") route.knowledge = a;
      return route;
    }
    return { name: "notfound", query, segments, message: `未知知识 ID：${a}` };
  }
  if (head === "k" && a) {
    const resolved = resolveId(state.model, a);
    const unit = resolved.type === "unit" ? resolved.unit : resolved.unit || null;
    if (unit) {
      route.name = "unit";
      route.unit = unit;
      route.book = unitBook(unit, state.ui.book || "Strang");
      route.knowledge = a;
      return route;
    }
    return { name: "notfound", query, segments, message: `知识 ID ${a} 没有主归属单元或别名。` };
  }
  if (head === "task" && a) {
    const task = state.model.taskMap.get(a);
    if (task) {
      route.name = "unit";
      route.unit = state.model.unitMap.get(task.unit_id);
      route.book = unitBook(route.unit, state.ui.book || "Strang");
      route.query.set("task", a);
      return route;
    }
    return { name: "notfound", query, segments, message: `未知任务 ID：${a}` };
  }
  if (head === "book" && a) {
    if (!["Strang", "同济"].includes(a)) return { name: "notfound", query, segments, message: `未知教材：${a}` };
    route.name = "book";
    route.book = a;
    route.locator = b || null;
    return route;
  }
  if (head === "search") return { name: "search", query, segments };
  if (head === "selection") return { name: "selection", query, segments };
  if (head === "topics") return { name: "topics", query, segments };
  if (head === "tools") return { name: "tools", query, segments };
  if (head === "about") return { name: "about", query, segments };
  return { name: "notfound", query, segments, message: "未知路径。" };
}

async function renderRoute() {
  const route = parseRoute();
  state.route = route;
  const main = document.getElementById("main");
  clear(main);
  document.body.classList.remove("drawer-open");
  document.getElementById("nav-toggle")?.setAttribute("aria-expanded", "false");
  const scrim = document.getElementById("scrim");
  if (scrim) scrim.hidden = true;

  if (route.name === "search" && route.query.get("q") && !state.searchIndex) {
    main.append(
      h(
        "div",
        { class: "page" },
        h("div", { class: "notice notice-info" }, h("p", {}, "正在载入全文检索索引…"))
      )
    );
    const loaded = await loadSearchIndex();
    if (!loaded) {
      main.replaceChildren(
        h("div", { class: "page" }, h("div", { class: "notice notice-danger" }, h("p", {}, "检索索引载入失败。请刷新页面或通过 HTTP 服务访问。")))
      );
      return;
    }
  }

  let view;
  if (route.name === "home") view = renderHome(state.model, ctx);
  else if (route.name === "unit") {
    view = renderUnit(state.model, route.unit, route, ctx);
    rememberReading(route.unit.unit_id, route.sec ?? 0);
  }
  else if (route.name === "book") {
    state.ui = setUI({ book: route.book });
    view = renderBook(state.model, route, ctx);
  } else if (route.name === "search") view = renderSearch(state.model, route, ctx);
  else if (route.name === "selection") view = renderSelection(state.model, route, ctx);
  else if (route.name === "memory") view = renderMemory(state.model, ctx);
  else if (route.name === "topics") view = renderTopics(state.model, ctx);
  else if (route.name === "tools") view = renderTools(state.model, ctx);
  else if (route.name === "about") view = renderAbout(state.model, ctx);
  else view = renderNotFound(ctx, route.message);

  main.append(view);
  if (route.name === "unit") {
    state.ui = setUI({ lastUnit: route.unit.unit_id, book: route.book });
  }
  renderSidebar(state.model, route, state.ui, ctx);
  renderRail(state.model, route, state.merged, state.acks, ctx);
  updateSelectionCount();
  setupFind();

  // 右栏「本页」和左栏目录里的节标题也可能带行内公式（已转成 \(...\)），
  // 只排版 main 会让它们露出反斜杠定界符，所以整页一起排。
  await typeset(document.body);
  markWideMath(main);
  scrollToTarget(route);
  setupScrollSpy(route);
}

function scrollToTarget(route) {
  if (route.name !== "unit") {
    window.scrollTo(0, 0);
    return;
  }
  const sec = route.query.get("sec");
  const taskId = route.query.get("task");
  const target = sec != null ? document.getElementById(`sec-${sec}`) : taskId ? document.getElementById(`task-${taskId}`) : null;
  if (target) {
    if (target.tagName === "DETAILS") target.open = true;
    target.scrollIntoView({ block: "start", behavior: "auto" });
    target.classList.add("flash");
    setTimeout(() => target.classList.remove("flash"), 1600);
    highlightSection(sec);
  } else {
    window.scrollTo({ top: 0 });
  }
}

function highlightSection(secIndex) {
  if (secIndex == null) return;
  const links = [...document.querySelectorAll(".rail-link[data-sec]")];
  for (const l of links) {
    const on = String(l.dataset.sec) === String(secIndex);
    l.classList.toggle("active", on);
  }
}

function rememberReading(unitId, secIndex) {
  try {
    const key = "betterla:last-reading";
    const prev = JSON.parse(localStorage.getItem(key) || "{}");
    localStorage.setItem(key, JSON.stringify({ unit: unitId, sec: secIndex ?? prev.sec ?? 0 }));
  } catch { /* 忽略隐私模式 */ }
}

function setupScrollSpy(route) {
  state.observer?.disconnect();
  if (route.name !== "unit") return;
  const links = [...document.querySelectorAll(".rail-link[data-sec]")];
  if (!links.length || !("IntersectionObserver" in window)) return;
  const map = new Map(links.map((l) => [l.dataset.sec, l]));
  state.observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const id = entry.target.id.replace("sec-", "");
        for (const l of links) l.classList.remove("active");
        map.get(id)?.classList.add("active");
      }
    },
    { rootMargin: "-90px 0px -70% 0px", threshold: 0.01 }
  );
  for (const el of document.querySelectorAll(".sec, .sec-fold")) state.observer.observe(el);
  // 观察器在滚动后才更新，先用当前路由里的 sec 兜底一次
  if (route.sec != null) highlightSection(route.sec);
}

async function copyLink() {
  const ok = await copyText(location.href);
  toast(ok ? "已复制本页链接" : "复制失败，请手动复制地址栏");
}

function navigate(href) {
  const target = href.startsWith("#") ? href : `#${href}`;
  if (location.hash === target) renderRoute();
  else location.hash = target;
}

function toggleChapter(openKey, chapterEl) {
  const open = chapterEl.dataset.open !== "true";
  chapterEl.dataset.open = String(open);
  const btn = chapterEl.querySelector(".chapter-toggle");
  btn?.setAttribute("aria-expanded", String(open));
  const set = new Set(state.ui.openChapters || []);
  if (open) set.add(openKey);
  else set.delete(openKey);
  state.ui = setUI({ openChapters: [...set] });
}

/* ------------------------------- 选择 ------------------------------- */

function setSelection(task, want) {
  const st = stateFor(state.merged, task.task_id);
  const isSelected = (st.state === "selected" || st.state === "agreed") && st.op === "select";
  if (isSelected === want) return false;
  if (st.state === "conflict" || st.state === "unknown") {
    toast(st.state === "conflict" ? "该任务存在并发冲突，请先在“选择与同步”中明确选择" : "该任务的事件链尚未同步，暂不能继续操作");
    return false;
  }
  const base = baseEventIdFor(state.merged, task.task_id);
  if (!base.ok) {
    toast(base.reason);
    return false;
  }
  const event = makeEvent({
    taskId: task.task_id,
    op: want ? "select" : "unselect",
    baseEventId: base.base,
    deviceId: state.deviceId,
    release: state.content.release,
    revision: task.revision,
  });
  appendEvent(event);
  return true;
}

function toggleTask(task, checked, card) {
  const changed = setSelection(task, checked);
  if (!changed) {
    updateTaskCard(card, task, ctx);
    return;
  }
  state.merged = recompute();
  state.acks = getAcks();
  updateSelectionCount();
  if (card) updateTaskCard(card, task, ctx);
  if (state.route?.name === "selection") renderRoute();
  else renderRail(state.model, state.route, state.merged, state.acks, ctx);
  if (checked && task._approval?.status !== "approved") {
    toast("已加入待同步选择；该任务未批准，正式导出会被阻止");
  } else {
    toast(checked ? "已选择，等待同步" : "已取消选择");
  }
}

function selectMany(tasks) {
  let n = 0;
  for (const task of tasks) {
    if (setSelection(task, true)) n += 1;
  }
  if (!n) {
    toast("本页任务都已选择");
    return;
  }
  state.merged = recompute();
  state.acks = getAcks();
  updateSelectionCount();
  renderRoute();
  toast(`已选择本页 ${n} 个任务（待同步）`);
}

function clearMany(tasks) {
  const selected = tasks.filter((t) => {
    const st = stateFor(state.merged, t.task_id);
    return (st.state === "selected" || st.state === "agreed") && st.op === "select";
  });
  if (!selected.length) {
    toast("本页没有已选任务");
    return;
  }
  if (!window.confirm(`取消本页 ${selected.length} 个任务的选择？\n这只会移除网页选择；Anki 中已释出的卡片不会被自动暂停。`)) return;
  for (const task of selected) setSelection(task, false);
  state.merged = recompute();
  state.acks = getAcks();
  updateSelectionCount();
  renderRoute();
  toast(`已取消本页 ${selected.length} 个任务`);
}

function clearAll() {
  const selected = state.model.content.tasks.filter((t) => {
    const st = stateFor(state.merged, t.task_id);
    return (st.state === "selected" || st.state === "agreed") && st.op === "select";
  });
  if (!selected.length) {
    toast("没有可清空的选择");
    return;
  }
  if (!window.confirm(`清空全部 ${selected.length} 个任务的选择？\n会为每个任务写入“取消选择”事件；Anki 中已释出的卡片不会被自动暂停。`)) return;
  for (const task of selected) setSelection(task, false);
  state.merged = recompute();
  state.acks = getAcks();
  updateSelectionCount();
  renderRoute();
  toast("已清空网页选择");
}

function resolveConflict(conflict, op) {
  const task = state.model.taskMap.get(conflict.task_id);
  const event = makeMergeEvent({
    taskId: conflict.task_id,
    op,
    tipIds: conflict.tips.map((t) => t.event_id),
    deviceId: state.deviceId,
    release: state.content.release,
    revision: task?.revision ?? null,
  });
  appendEvent(event);
  setResolution(conflict.task_id, { op, at: new Date().toISOString(), parents: event.parents });
  state.merged = recompute();
  state.acks = getAcks();
  updateSelectionCount();
  renderRoute();
  toast(op === "select" ? "已采用“选择”，等待同步" : "已采用“取消”");
}

/* ------------------------------- 导出 ------------------------------- */

function exportSelection(qa) {
  if (qa && !window.confirm("QA 文件仅用于隔离测试，标记为 qa=true，不能作为正式选择集。继续导出？")) return;
  const result = buildSelectionExport({ model: state.model, merged: state.merged, qa });
  if (!result.ok) {
    toast(qa ? "存在冲突或退役任务，不能导出 QA 文件" : "正式导出被阻止：请查看上方待处理项");
    return;
  }
  if (!result.data.selected_task_ids.length) {
    toast("没有已选任务");
    return;
  }
  const stamp = new Date().toISOString().slice(0, 10);
  downloadJson(`betterla-selection-r${state.content.release}-${stamp}${qa ? "-QA" : ""}.json`, result.data);
  toast(qa ? "已导出 QA 隔离文件" : "已导出正式选择集（仅含已批准任务）");
}

/* ------------------------------- 内容问题反馈 ------------------------------- */

function reportIssue(unit) {
  const data = {
    format: "betterla-content-issue",
    schema_version: 1,
    created_at: new Date().toISOString(),
    unit_id: unit.unit_id,
    unit_title: unit.title,
    unit_revision: unit.revision,
    content_release: state.content.release,
    content_sha256: state.content.content_sha256,
    sections: unit.sections.map((s, i) => ({ index: i, heading: s.heading })),
    source_refs: unit.source_refs,
    issue: "",
    note: "这是交给作者的反馈模板，未修改任何正文。请填写 issue 后发送给作者。",
  };
  downloadJson(`content-issue-${unit.unit_id}-${Date.now()}.json`, data);
  toast("已导出问题反馈 JSON（未修改正文）");
}

/* ------------------------------- 页内查找 ------------------------------- */

let findRanges = [];

function setupFind() {
  findRanges = [];
  if (globalThis.CSS?.highlights) CSS.highlights.delete("betterla-find");
}

function toggleFind() {
  const bar = document.getElementById("findbar");
  if (!bar) return;
  bar.hidden = !bar.hidden;
  if (!bar.hidden) {
    document.getElementById("find-input")?.focus();
  } else {
    clearFind();
  }
}

function clearFind() {
  if (globalThis.CSS?.highlights) CSS.highlights.delete("betterla-find");
  findRanges = [];
}

function findInPage(query) {
  const q = String(query || "").trim();
  if (!q) return clearFind();
  const root = document.getElementById("article");
  if (!root) return;
  clearFind();
  if (!globalThis.CSS?.highlights || typeof Highlight === "undefined") {
    const found = window.find(q, false, false, true);
    toast(found ? "已定位到匹配文本" : "未找到匹配文本");
    return;
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
      if (node.parentElement?.closest("mjx-container, button, summary, .math-copy")) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const lower = q.toLowerCase();
  const ranges = [];
  let node;
  while ((node = walker.nextNode())) {
    const text = node.nodeValue;
    const hay = text.toLowerCase();
    let pos = 0;
    while ((pos = hay.indexOf(lower, pos)) >= 0) {
      const r = new Range();
      r.setStart(node, pos);
      r.setEnd(node, pos + q.length);
      ranges.push(r);
      pos += q.length;
    }
  }
  findRanges = ranges;
  if (!ranges.length) {
    toast("正文中没有找到该文本");
    return;
  }
  CSS.highlights.set("betterla-find", new Highlight(...ranges));
  ranges[0].startContainer.parentElement?.scrollIntoView({ block: "center", behavior: "smooth" });
  toast(`找到 ${ranges.length} 处`);
}

/* ------------------------------- 同步 ------------------------------- */

function setSyncStatus(text, kind = "") {
  const dot = document.getElementById("sync-dot");
  const label = document.getElementById("sync-text");
  if (dot) dot.className = `status-dot ${kind}`;
  if (label) label.textContent = text;
}

async function syncConnect(repo, branch, token) {
  if (!validateRepo(repo)) {
    toast("仓库格式应为 owner/repo");
    return;
  }
  if (!token.trim()) {
    toast("请输入 Fine-grained PAT（仅 Contents 读写）");
    return;
  }
  state.syncToken = token.trim();
  state.store = new GitHubContentsStore({ repo, branch: branch || "main", token: state.syncToken });
  state.ui = setUI({ syncRepo: repo.trim(), syncBranch: branch || "main" });
  setSyncStatus("正在读取私有仓库…", "warn");
  try {
    const { events, acks } = await state.store.pullAll();
    saveRemoteEvents(events);
    addAcks(acks);
    state.acks = getAcks();
    state.merged = recompute();
    updateSelectionCount();
    await renderRoute();
    setSyncStatus(`已拉取 ${events.length} 个事件、${acks.length} 条回执`, "ok");
    toast("已与私有仓库合并；本地待上传事件仍在 outbox");
  } catch (err) {
    setSyncStatus(err.message || "同步失败", "err");
    toast(err.message || "同步失败；本地事件未丢失");
  }
}

async function syncPush() {
  if (!state.store?.hasToken()) {
    toast("请先连接私有仓库");
    return;
  }
  setSyncStatus("合并远端后上传…", "warn");
  try {
    const { events, acks } = await state.store.pullAll();
    saveRemoteEvents(events);
    addAcks(acks);
    state.acks = getAcks();
    state.merged = recompute();
    const outbox = getOutbox();
    if (!outbox.length) {
      await renderRoute();
      setSyncStatus("没有待上传事件", "ok");
      return;
    }
    const uploaded = await state.store.pushEvents(state.deviceId, getEvents(), outbox);
    removeFromOutbox(uploaded);
    await renderRoute();
    setSyncStatus(`已上传 ${uploaded.length} 个事件`, "ok");
    toast(`已上传 ${uploaded.length} 个选择事件`);
  } catch (err) {
    setSyncStatus(err.message || "上传失败", "err");
    toast(err.message || "上传失败；事件仍在 outbox，可重试");
  }
}

function clearToken() {
  state.store?.clearToken();
  state.store = null;
  state.syncToken = "";
  setSyncStatus("令牌已从内存清除", "");
  toast("令牌已清除；离线 JSON 通道仍可用");
}

async function syncPull() {
  if (!state.store?.hasToken()) {
    toast("请先连接私有仓库");
    return;
  }
  setSyncStatus("正在拉取并合并…", "warn");
  try {
    const { events, acks } = await state.store.pullAll();
    saveRemoteEvents(events);
    addAcks(acks);
    state.acks = getAcks();
    state.merged = recompute();
    updateSelectionCount();
    await renderRoute();
    setSyncStatus(`已拉取 ${events.length} 个事件、${acks.length} 条回执`, "ok");
    toast("已合并远端状态；本地 outbox 保留");
  } catch (err) {
    setSyncStatus(err.message || "拉取失败", "err");
    toast(err.message || "拉取失败；本地事件未丢失");
  }
}

async function uploadReceipt(file) {
  if (!file) {
    toast("请先选择回执 JSON 文件");
    return;
  }
  if (!state.store?.hasToken()) {
    toast("请先连接私有仓库（需要 Contents 读写）");
    return;
  }
  try {
    const data = JSON.parse(await file.text());
    if (data.format !== "betterla-ack" || !Array.isArray(data.acks) || !data.collection_id) {
      throw new Error("不是合法的 betterla-ack 回执");
    }
    const path = await state.store.pushReceipt(data);
    addAcks(data.acks.map((a) => ({ ...a, collection_id: data.collection_id })));
    state.acks = getAcks();
    updateSelectionCount();
    await renderRoute();
    setSyncStatus(`回执已上传：${path}`, "ok");
    toast("回执已写入私有仓库 acks/");
  } catch (err) {
    setSyncStatus(err.message || "回执上传失败", "err");
    toast(err.message || "回执上传失败；本地状态未变");
  }
}

async function importReceipt(file) {
  if (!file) return;
  try {
    const text = await file.text();
    const data = JSON.parse(text);
    if (data.format !== "betterla-ack" || !Array.isArray(data.acks)) {
      throw new Error("不是 betterla-ack 回执");
    }
    if (!data.collection_id) throw new Error("回执缺少 collection_id");
    addAcks(data.acks.map((a) => ({ ...a, collection_id: data.collection_id })));
    state.acks = getAcks();
    updateSelectionCount();
    await renderRoute();
    toast(`已导入 ${data.acks.length} 条回执（仅更新网页状态）`);
  } catch (err) {
    toast(`回执导入失败：${err.message}`);
  }
}

/* ------------------------------- 交互 ------------------------------- */

function bindShell() {
  const form = document.getElementById("search-form");
  form?.addEventListener("submit", (e) => {
    e.preventDefault();
    const q = document.getElementById("search-input").value.trim();
    navigate(`#/search${q ? `?q=${encodeURIComponent(q)}` : ""}`);
  });
  document.getElementById("theme-toggle")?.addEventListener("click", () => {
    const current = document.documentElement.dataset.theme;
    const next = current === "dark" ? "light" : "dark";
    state.ui = setUI({ theme: next });
    applyTheme(next);
  });
  document.getElementById("nav-toggle")?.addEventListener("click", () => {
    const open = !document.body.classList.contains("drawer-open");
    document.body.classList.toggle("drawer-open", open);
    document.getElementById("nav-toggle").setAttribute("aria-expanded", String(open));
    const scrim = document.getElementById("scrim");
    if (scrim) scrim.hidden = !open;
  });
  document.getElementById("scrim")?.addEventListener("click", () => {
    document.body.classList.remove("drawer-open");
    document.getElementById("nav-toggle").setAttribute("aria-expanded", "false");
    document.getElementById("scrim").hidden = true;
  });
  document.getElementById("help-dialog")?.addEventListener("click", (e) => {
    if (e.target === e.currentTarget) e.currentTarget.close();
  });
  document.addEventListener("keydown", onKeydown);
  document.addEventListener("click", (e) => {
    const a = e.target.closest("a[href^='#/']");
    if (a && document.body.classList.contains("drawer-open")) {
      document.body.classList.remove("drawer-open");
      document.getElementById("nav-toggle")?.setAttribute("aria-expanded", "false");
      const scrim = document.getElementById("scrim");
      if (scrim) scrim.hidden = true;
    }
  });
}

function onKeydown(e) {
  const tag = e.target.tagName;
  const typing = ["INPUT", "TEXTAREA", "SELECT"].includes(tag) || e.target.isContentEditable;
  if (e.key === "/" && !typing) {
    e.preventDefault();
    document.getElementById("search-input")?.focus();
    return;
  }
  if (e.key === "Escape") {
    document.body.classList.remove("drawer-open");
    document.getElementById("scrim") && (document.getElementById("scrim").hidden = true);
    document.getElementById("findbar") && (document.getElementById("findbar").hidden = true);
    return;
  }
  if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === "?") {
    e.preventDefault();
    document.getElementById("help-dialog")?.showModal();
  } else if (e.key.toLowerCase() === "t") {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    state.ui = setUI({ theme: next });
    applyTheme(next);
  } else if ((e.key.toLowerCase() === "j" || e.key.toLowerCase() === "k") && state.route?.name === "unit") {
    const nav = state.model.neighbors(state.route.unit.unit_id, state.route.book);
    const target = e.key.toLowerCase() === "j" ? nav.next : nav.prev;
    if (target) navigate(`#/unit/${encodeURIComponent(target.unit_id)}`);
  }
}

function applyTheme(mode) {
  const systemDark = window.matchMedia?.("(prefers-color-scheme: dark)").matches;
  const actual = mode === "system" ? (systemDark ? "dark" : "light") : mode;
  document.documentElement.dataset.theme = actual === "dark" ? "dark" : "light";
}
