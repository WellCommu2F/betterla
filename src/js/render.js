import {
  chapterLabel,
  chapterOf,
  sectionLabel,
  statusLabel,
  unitBook,
  unitLocators,
} from "./model.js";
import {
  approvalBadge,
  approvalOf,
  collectBlockers,
  selectionSummary,
  taskSelectionState,
} from "./export.js";
import { stateFor } from "./merge.js";
import { hasBlocks, renderBlocks, setUnitTitles } from "./render-blocks.js";
import { plainText } from "./search-core.js";
import {
  copyText,
  downloadJson,
  escapeRegExp,
  formatDate,
  h,
  renderRichText,
  setTitle,
  svgIcon,
  toast,
} from "./util.js";

const REL_LABELS = {
  application: "应用",
  reference: "参考",
  prerequisite: "前置",
  contrast: "辨析",
  equivalent: "等价",
  extension: "延伸",
  proof: "证明依赖",
};

export function badge(text, cls = "badge-neutral", title = null) {
  return h("span", { class: `badge ${cls}`, ...(title ? { title } : {}) }, text);
}

function metaChip(text, title) {
  return h("span", { class: "badge badge-meta", ...(title ? { title } : {}) }, text);
}

/** 一级前置：relations 里 definition_dependency / proof_dependency 指向本单元的那些单元。 */
function prereqChips(unit, model) {
  const kinds = new Set(["definition_dependency", "proof_dependency"]);
  const ids = new Set();
  for (const r of unit.relations || []) {
    if (!kinds.has(r.kind)) continue;
    const target = r.target;
    if (target && target !== unit.unit_id) ids.add(target);
  }
  const list = [...ids]
    .map((id) => model.unitMap.get(id))
    .filter(Boolean)
    .slice(0, 6);
  if (!list.length) return null;
  return h(
    "div",
    { class: "prereq-row" },
    h("span", { class: "prereq-label" }, "读这一篇之前最好先看："),
    ...list.map((u) =>
      h(
        "a",
        { class: "prereq-chip", href: `#/unit/${encodeURIComponent(u.unit_id)}`, title: u.unit_id },
        u.title
      )
    )
  );
}

function docStateBadge(unit) {
  return unit.verification_state === "draft"
    ? badge("待审草稿", "badge-draft", "未审定：可阅读预览，未经批准不会进入正式复习")
    : badge("历史核查标记", "badge-checked", "历史核查记录，不等于本次发布批准；导出仍需审批");
}

export function link(href, content, cls = null, attrs = {}) {
  return h("a", { href, ...(cls ? { class: cls } : {}), ...attrs }, content);
}

function pageWrap(...children) {
  return h("div", { class: "page" }, ...children);
}

function breadcrumb(items) {
  const frag = h("div", { class: "breadcrumb", "aria-label": "面包屑" });
  items.forEach((item, i) => {
    if (i) frag.append(h("span", { class: "sep" }, "›"));
    if (item.href) frag.append(link(item.href, item.label));
    else frag.append(h("span", {}, item.label));
  });
  return frag;
}

/* ------------------------------- 侧栏 ------------------------------- */

export function renderSidebar(model, route, ui, ctx) {
  const sidebar = document.getElementById("sidebar");
  sidebar.replaceChildren();
  const book = route.book || ui.book || "Strang";
  const activeUnitId = route.name === "unit" ? route.unit?.unit_id : null;
  const unitLocator = activeUnitId
    ? (model.unitMap.get(activeUnitId)?.navigation || []).find((n) => n.book === book)?.locator
    : null;
  const activeLocator = route.locator || unitLocator || null;
  const activeChapter = route.chapter || (activeLocator ? chapterOfLocator(activeLocator) : null);

  sidebar.append(
    h(
      "div",
      { class: "side-head" },
      h("span", { class: "side-title" }, "教材目录"),
      h("span", { class: "side-note" }, `${model.content.units.length} 篇`)
    )
  );

  const tabs = h("div", { class: "book-tabs", role: "tablist", "aria-label": "教材切换" });
  for (const b of ["Strang", "同济"]) {
    tabs.append(
      link(
        `#/book/${encodeURIComponent(b)}`,
        [b, h("small", {}, b === "Strang" ? "线性代数及其应用" : "工程数学·线性代数")],
        `book-tab${b === book ? " active" : ""}`
      )
    );
  }
  sidebar.append(tabs);
  sidebar.append(
    h(
      "p",
      { class: "side-note", style: { margin: "6px 2px 0", lineHeight: "1.5" } },
      "切换只改变目录的排列顺序；同一知识点在两本书里共用同一个 unit_id。"
    )
  );

  const sectionWrap = h("div", { class: "side-section" });
  sectionWrap.append(h("p", { class: "side-section-title" }, "阅读顺序"));
  const bookData = model.books[book];
  const openSet = new Set(ui.openChapters || []);
  for (const chapter of bookData.chapters) {
    const autoOpen = chapter.key === activeChapter || (!activeChapter && chapter.key === bookData.chapters[0]?.key);
    const openKey = `${book}:${chapter.key}`;
    const isOpen = autoOpen || openSet.has(openKey);
    const chapterEl = h("div", { class: "chapter", "data-open": String(isOpen) });
    const toggle = h(
      "button",
      {
        class: "chapter-toggle",
        type: "button",
        "aria-expanded": String(isOpen),
        onclick: () => ctx.toggleChapter(openKey, chapterEl),
      },
      h("span", { class: "chapter-label" }, chapter.label),
      h(
        "span",
        { class: "side-note" },
        chapter.unitCount ? `${chapter.unitCount} 篇` : "未撰写"
      ),
      h("span", { class: "chev", "aria-hidden": "true" })
    );
    chapterEl.append(toggle);
    const body = h("div", { class: "chapter-body" });
    if (chapter.overviewUnits?.length) {
      body.append(
        sectionRow(
          book,
          chapter.locator,
          "章总览",
          chapter.overviewUnits,
          activeLocator === chapter.locator,
          activeUnitId
        )
      );
    }
    for (const section of chapter.sections) {
      body.append(
        sectionRow(book, section.locator, sectionLabel(section.locator), section.units, activeLocator === section.locator, activeUnitId)
      );
    }
    chapterEl.append(body);
    sectionWrap.append(chapterEl);
  }
  sidebar.append(sectionWrap);

  sidebar.append(
    h(
      "div",
      { class: "side-footer" },
      navLink("#/memory", "list", "结论索引", route.name === "memory"),
      navLink("#/topics", "grid", "主题索引", route.name === "topics"),
      navLink("#/tools", "tool", "同济定理工具", route.name === "tools"),
      navLink("#/selection", "check", "选择与同步", route.name === "selection"),
      navLink("#/about", "info", "状态与说明", route.name === "about")
    )
  );
}

/* 目录行：章节下的小节分组。
   原先这里只显示「1.1 3」，想读某一篇得先进小节页再点一次。
   现在小节展开时直接把篇名铺出来，任意一篇从目录点一次就能进。 */
function sectionRow(book, locator, label, units, active, activeUnitId) {
  const href = `#/book/${encodeURIComponent(book)}/${encodeURIComponent(locator)}`;
  const isActive = active || units.some((u) => u.unit_id === activeUnitId);
  const row = link(href, [h("span", { class: "loc" }, label), h("span", {}, units.length ? `${units.length}` : "未撰写")], `section-link${isActive ? " active" : ""}${units.length ? "" : " unwritten"}`);
  if (!units.length) {
    row.setAttribute("aria-label", `${label}，尚未撰写`);
    row.lastChild.classList.add("unwritten-dot");
    row.lastChild.textContent = "";
  }
  const group = h("div", { class: "section-group" }, row);
  if (units.length) {
    const list = h("div", { class: "unit-list" });
    for (const unit of units) {
      list.append(
        link(
          `#/unit/${encodeURIComponent(unit.unit_id)}`,
          unit.title,
          `unit-link${unit.unit_id === activeUnitId ? " active" : ""}`
        )
      );
    }
    group.append(list);
  }
  return group;
}

function navLink(href, icon, text, active) {
  return link(href, [svgIcon(icon), text], active ? "active" : null);
}

/* ------------------------------- 右栏 ------------------------------- */

export function renderRail(model, route, merged, acks, ctx) {
  const rail = document.getElementById("rail");
  rail.replaceChildren();
  if (route.name === "unit") {
    const unit = route.unit;
    const tasks = model.tasksByUnit.get(unit.unit_id) || [];
    const summary = selectionSummary(
      { content: { tasks }, taskMap: model.taskMap, content_tasks: tasks },
      merged,
      acks
    );
    rail.append(h("div", { class: "rail-block" }, h("p", { class: "rail-title" }, "本页")));
    const toc = h("ul");
    unit.sections.forEach((sec, i) => {
      toc.append(
        h(
          "li",
          {},
          h(
            "a",
            {
              class: "rail-link",
              href: `#/unit/${encodeURIComponent(unit.unit_id)}?sec=${i}`,
              "data-sec": String(i),
            },
            headingText(sec.heading)
          )
        )
      );
    });
    rail.lastChild.append(toc);

    rail.append(
      h(
        "div",
        { class: "rail-block" },
        h("p", { class: "rail-title" }, "状态"),
        railStat("候选任务", tasks.length),
        railStat("已选", summary.selected + summary.acknowledged),
        railStat("已导出 · 待回执", summary.acknowledged),
        railStat("修订", `r${unit.revision}`)
      )
    );

    rail.append(
      h(
        "div",
        { class: "rail-block" },
        h("p", { class: "rail-title" }, "原书位置"),
        ...(unit.source_refs || []).map((ref) =>
          h(
            "div",
            { class: "source-item" },
            h("span", { class: "book" }, ref.source),
            richNode("span", { class: "loc" }, ref.locator),
            ref.pdf_pages?.length ? h("span", { class: "loc" }, `PDF 页 ${ref.pdf_pages.join(", ")}`) : null
          )
        )
      )
    );

    const actions = h("div", { class: "rail-block" }, h("p", { class: "rail-title" }, "操作"));
    const actionWrap = h("div", { class: "rail-actions" });
    actionWrap.append(
      h("button", { class: "rail-action", type: "button", onclick: () => ctx.copyLink() }, "复制本页链接"),
      h("button", { class: "rail-action", type: "button", onclick: () => ctx.toggleFind() }, "正文内查找"),
      h("button", { class: "rail-action", type: "button", onclick: () => ctx.reportIssue(unit) }, "导出内容问题反馈")
    );
    actions.append(actionWrap);
    rail.append(actions);
    return;
  }

  if (route.name === "home") {
    const s = selectionSummary(model, merged, acks);
    rail.append(
      h(
        "div",
        { class: "rail-block" },
        h("p", { class: "rail-title" }, "全书状态"),
        railStat("作者正文", model.content.units.length),
        railStat("候选任务", model.content.tasks.length),
        railStat("已批准", ctx.build?.approval_summary?.approved ?? 0),
        railStat("你的选择", s.selected + s.acknowledged)
      ),
      h(
        "div",
        { class: "rail-block" },
        h("p", { class: "rail-title" }, "阅读约定"),
        h("p", { class: "small muted" }, "左侧目录只取自作者的 modules / navigation。没有对应正文的节显示“尚未撰写”，不生成占位内容。"),
        h("p", { class: "small muted" }, "勾选任务表示希望储备，不等于已复习；正式导出需要审批。")
      ),
      h(
        "div",
        { class: "rail-block" },
        h("p", { class: "rail-title" }, "快速入口"),
        h("div", { class: "rail-actions" },
          h("a", { class: "rail-action", href: "#/topics" }, "主题索引"),
          h("a", { class: "rail-action", href: "#/tools" }, "同济定理工具"),
          h("a", { class: "rail-action", href: "#/about" }, "构建与内容状态")
        )
      )
    );
    return;
  }

  if (route.name === "search") {
    rail.append(
      h(
        "div",
        { class: "rail-block" },
        h("p", { class: "rail-title" }, "检索说明"),
        h("p", { class: "small muted" }, "索引只覆盖本站作者正文与候选任务，不访问网络。支持中英文术语、旧知识 ID、定理编号与常见同义词。"),
        h("p", { class: "small muted" }, "示例：nullspace → 零空间；同济定理7 → 同济定理编号定位。")
      )
    );
    return;
  }

  if (route.name === "selection") {
    rail.append(
      h(
        "div",
        { class: "rail-block" },
        h("p", { class: "rail-title" }, "状态不等价"),
        h("p", { class: "small muted" }, "网页的“已选”只表示你希望储备；Anki 的 reserve / released / muted 是另一套状态。回执只说明某个集合导入了该修订。"),
        h("p", { class: "small muted" }, "令牌只存在于当前页面的内存中，刷新即清除。")
      )
    );
    return;
  }

  rail.append(
    h(
      "div",
      { class: "rail-block" },
      h("p", { class: "rail-title" }, "关于本页" ),
      h("p", { class: "small muted" }, "界面只呈现作者快照中的字段。缺失正文显示为“尚未撰写”，不生成占位数学内容。")
    )
  );
}

function railStat(label, value) {
  return h("div", { class: "rail-stat" }, h("span", {}, label), h("b", {}, String(value)));
}

/* ------------------------------- 单元页 ------------------------------- */

export function renderUnit(model, unit, route, ctx) {
  const { merged, acks, ui } = ctx;
  const book = unitBook(unit, ui.book || "Strang");
  const locators = unitLocators(unit, book);
  const tasks = model.tasksByUnit.get(unit.unit_id) || [];
  const objectives = model.objectivesByUnit.get(unit.unit_id) || [];
  const summary = selectionSummary(
    { content: { tasks }, taskMap: model.taskMap },
    merged,
    acks
  );
  const nav = model.neighbors(unit.unit_id, book);

  const head = h(
    "header",
    { class: "page-head" },
    breadcrumb([
      { label: "阅读", href: `#/book/${encodeURIComponent(book)}` },
      { label: book, href: `#/book/${encodeURIComponent(book)}` },
      ...(locators[0] ? [{ label: sectionLabel(locators[0]), href: `#/book/${encodeURIComponent(book)}/${encodeURIComponent(locators[0])}` }] : []),
      { label: "正文" },
    ]),
    h("p", { class: "eyebrow" }, `${book} · ${locators.map(sectionLabel).join(" / ") || "索引"}`),
    h("h1", { class: "page-title" }, unit.title),
    prereqChips(unit, model),
    h(
      "details",
      { class: "maint-box" },
      h(
        "summary",
        {},
        `${(unit.primary_knowledge_ids || []).length} 个关联知识点 · 修订 r${unit.revision} · 维护信息`
      ),
      h(
        "div",
        { class: "meta-row", style: { marginTop: "10px" } },
        docStateBadge(unit),
        metaChip(`修订 r${unit.revision}`),
        badge(`作者优先级 ${unit.priority}`, "badge-priority", "作者元数据，不是启用开关"),
        ...(unit.primary_knowledge_ids || []).map((kid) =>
          link(`#/k/${encodeURIComponent(kid)}`, kid, "badge badge-meta")
        )
      )
    )
  );

  const actions = h(
    "div",
    { class: "task-toolbar", style: { marginTop: "14px" } },
    h("button", { class: "btn btn-small", type: "button", onclick: () => ctx.copyLink() }, svgIcon("copy"), "复制链接"),
    h("button", { class: "btn btn-small", type: "button", onclick: () => ctx.toggleFind() }, svgIcon("search"), "正文内查找"),
    h("button", { class: "btn btn-small", type: "button", onclick: () => ctx.reportIssue(unit) }, svgIcon("info"), "报告内容问题"),
    h("span", { class: "spacer" }),
    h("span", { class: "meta-note" }, `${unit.sections.length} 节 · ${tasks.length} 个候选任务`)
  );

  const findBar = h(
    "div",
    { class: "notice notice-info", id: "findbar", hidden: true, style: { marginTop: "10px" } },
    h(
      "div",
      { style: { display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" } },
      h("input", {
        id: "find-input",
        type: "search",
        placeholder: "在本页正文中查找…",
        style: { flex: "1", minWidth: "180px", padding: "6px 9px", border: "1px solid var(--line-strong)", borderRadius: "6px", background: "var(--surface)" },
        onkeydown: (e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            ctx.findInPage(e.target.value);
          }
        },
      }),
      h("button", { class: "btn btn-small", type: "button", onclick: () => ctx.findInPage(document.getElementById("find-input").value) }, "查找"),
      h("button", { class: "btn btn-small btn-ghost", type: "button", onclick: () => ctx.clearFind() }, "清除")
    )
  );

  const draftNotice =
    unit.verification_state === "draft"
      ? h(
          "div",
          { class: "notice notice-warn" },
          h("p", {}, h("strong", {}, "待审草稿。"), "正文与任务可阅读、可预览，但在获得与修订和内容哈希绑定的批准前，不会被正式导出，也不会自动创建 Anki 卡片。"),
          h("p", { class: "small" }, "阅读与选择是两件事：阅读本页不会勾选任何任务。")
        )
      : h(
          "div",
          { class: "notice notice-info" },
          h("p", {}, h("strong", {}, "历史核查标记。"), "这是作者的核查记录，不自动等于本次发布批准；正式导出仍按审批清单校验修订与内容哈希。")
        );

  const article = h("article", { class: "prose", id: "article" });
  unit.sections.forEach((sec, i) => {
    const foldable = isFoldable(sec.heading) && i > 0;
    const title = h("h2", { class: "sec-title" }, h("span", { class: "sec-num" }, `§${i + 1}`), headingText(sec.heading));
    const anchor = h(
      "a",
      {
        class: "anchor-link",
        href: `#/unit/${encodeURIComponent(unit.unit_id)}?sec=${i}`,
        title: "本节链接",
        "aria-label": `链接到 ${sec.heading}`,
      },
      "§"
    );
    const body = h("div");
    if (hasBlocks(sec)) renderBlocks(body, sec.blocks);
    else renderRichText(body, sec.body);
    if (sec.figure) {
      const fig = h(
        "figure",
        { class: "figure" },
        h("div", { class: "plate" }, h("img", { src: `./${sec.figure.asset}`, alt: sec.figure.alt, loading: "lazy" })),
        h("figcaption", { class: "figcaption" }, `${sec.figure.alt}${sec.figure.kind ? ` · 图示类型：${sec.figure.kind}` : ""}`)
      );
      body.append(fig);
    }
    if (foldable) {
      const details = h(
        "details",
        { class: "sec-fold", id: `sec-${i}` },
        h(
          "summary",
          {},
          h("span", {}, h("span", { class: "sec-num" }, `§${i + 1}`), headingText(sec.heading)),
          h("span", { class: "fold-tag" }, /例/.test(sec.heading) ? "例子 · 展开" : "证明/工具 · 展开")
        ),
        h("div", { class: "fold-body prose" }, body)
      );
      article.append(details);
    } else {
      const secEl = h("section", { class: "sec", id: `sec-${i}` }, h("div", { class: "sec-head" }, title, anchor), body);
      article.append(secEl);
    }
  });

  const relations = unit.relations?.length
    ? h(
        "section",
        { class: "relations" },
        h("div", { class: "section-heading" }, h("h2", {}, "关联知识"), h("span", { class: "count" }, `${unit.relations.length} 条`)),
        h("p", { class: "small muted", style: { margin: "0 0 12px" } }, "关联只供查阅；打开或阅读不会自动勾选依赖任务。"),
        h(
          "div",
          { class: "relation-grid" },
          ...unit.relations.map((rel) => {
            const target = model.unitMap.get(rel.target);
            return link(
              `#/unit/${encodeURIComponent(rel.target)}`,
              [
                h("div", { class: "rel-kind" }, REL_LABELS[rel.kind] || rel.kind),
                h("div", { class: "rel-title" }, target?.title || rel.target),
                rel.label ? h("div", { class: "rel-label" }, rel.label) : null,
              ],
              "relation-card"
            );
          })
        )
      )
    : null;

  const taskSection = h("section", { class: "task-section", id: "tasks" });
  taskSection.append(
    h(
      "div",
      { class: "section-heading" },
      h("h2", {}, "候选任务"),
      h("span", { class: "count" }, `${tasks.length} 个 · 默认未选`),
      badge(`已选 ${summary.selected + summary.acknowledged}`, summary.selected + summary.acknowledged ? "badge-checked" : "badge-neutral", "仅统计本页")
    ),
    h(
      "p",
      { class: "small muted", style: { margin: "0" } },
      "勾选表示你希望把该任务加入 Anki 储备库；它不会立即创建卡片，也不会写入复习记录。未审定任务在批准前不会正式导出。"
    ),
    h(
      "div",
      { class: "task-toolbar" },
      h("button", { class: "btn btn-small", type: "button", onclick: () => ctx.selectMany(tasks) }, "全选本页"),
      h("button", { class: "btn btn-small btn-ghost", type: "button", onclick: () => ctx.clearMany(tasks) }, "清空本页"),
      h("span", { class: "spacer" }),
      link("#/selection", "查看所有选择 →", "small")
    )
  );

  if (!tasks.length) {
    taskSection.append(
      h("div", { class: "notice notice-info" }, h("p", {}, "本单元没有候选任务。作者尚未提供，系统不会生成占位任务。"))
    );
  }
  for (const task of tasks) {
    taskSection.append(renderTaskCard(task, model, ctx));
  }

  const pager = h(
    "nav",
    { class: "pager", "aria-label": "上一篇/下一篇" },
    nav.prev
      ? link(`#/unit/${encodeURIComponent(nav.prev.unit_id)}`, [h("div", { class: "dir" }, "← 上一节（按 " + book + " 顺序）"), h("div", { class: "ttl" }, nav.prev.title)], "pager-link prev")
      : h("span", { class: "pager-link disabled" }),
    nav.next
      ? link(`#/unit/${encodeURIComponent(nav.next.unit_id)}`, [h("div", { class: "dir" }, "下一节（按 " + book + " 顺序）→"), h("div", { class: "ttl" }, nav.next.title)], "pager-link next")
      : h("span", { class: "pager-link disabled" })
  );

  // 长文第一屏就能看到「上一篇/下一篇」和篇内目录，不用滚到页底才发现有导航。
  const topPager = h(
    "div",
    { class: "top-pager" },
    nav.prev
      ? link(`#/unit/${encodeURIComponent(nav.prev.unit_id)}`, `← ${nav.prev.title}`, "top-pager-link")
      : h("span", { class: "top-pager-link disabled" }),
    nav.next
      ? link(`#/unit/${encodeURIComponent(nav.next.unit_id)}`, `${nav.next.title} →`, "top-pager-link next")
      : h("span", { class: "top-pager-link disabled next" })
  );

  const pageToc =
    unit.sections.length > 4
      ? h(
          "details",
          { class: "page-toc" },
          h("summary", {}, `本页目录 · ${unit.sections.length} 节`),
          h(
            "ol",
            { class: "page-toc-list" },
            ...unit.sections.map((sec, i) =>
              h(
                "li",
                {},
                h(
                  "button",
                  {
                    class: "page-toc-item",
                    type: "button",
                    onclick: () => document.getElementById(`sec-${i}`)?.scrollIntoView({ behavior: "smooth", block: "start" }),
                  },
                  h("span", { class: "page-toc-num" }, `${i + 1}`),
                  headingText(sec.heading)
                )
              )
            )
          )
        )
      : null;

  setTitle(unit.title);
  return pageWrap(head, actions, topPager, pageToc, findBar, draftNotice, article, relations, taskSection, pager);
}

/** 评分点、出处定位、提示这些字段里也会出现 $...$，走和正文一样的规则填内容。 */
function richNode(tag, attrs, text) {
  const el = h(tag, attrs);
  renderRichText(el, text);
  return el;
}

/**
 * 节标题里可能出现 `$...$`（作者有 8 个小节标题带行内公式，例如
 * 「基础解系为什么恰好包含 $n-r$ 个向量？」）。标题是纯文本插入的，
 * 不转换就会在页面上露出美元符号，所以统一换成 MathJax 的 \(...\) 定界符。
 * 只用于展示文本；用于搜索、判断、aria-label 的地方保留原文。
 */
function headingText(heading) {
  return String(heading ?? "").replace(/(?<![\\$])\$([^$\n]+?)\$(?!\$)/g, "\\($1\\)");
}

function isFoldable(heading) {
  const s = String(heading || "");
  return /^(完整)?证明|^例|^例题|^证明|^工具|^同济.*工具|^例子/.test(s);
}

function renderTaskCard(task, model, ctx) {
  const st = taskSelectionState(task, ctx.merged, ctx.acks);
  const appr = approvalOf(task);
  const objectives = (task.objective_ids || []).map((id) => model.objectiveMap.get(id)).filter(Boolean);
  const card = h("div", {
    class: `task-card state-${st.state}`,
    id: `task-${task.task_id}`,
    dataset: { taskId: task.task_id },
  });

  const checkbox = h("input", {
    type: "checkbox",
    checked: st.state === "selected_pending" || st.state === "acknowledged",
    "aria-label": `选择任务：${task.question.slice(0, 40)}`,
    onchange: (e) => ctx.toggleTask(task, e.target.checked, card),
  });

  const answer = h(
    "details",
    { class: "task-answer" },
    h("summary", {}, "答案与评分点"),
    h(
      "div",
      { class: "answer-body" },
      (() => {
        const body = h("div");
        renderRichText(body, task.answer);
        return body;
      })(),
      h(
        "ul",
        { class: "grading" },
        ...(task.grading_points || []).map((g) => richNode("li", {}, g.text))
      )
    )
  );

  const hints = (task.hints || []).length
    ? h(
        "div",
        { class: "hints" },
        ...task.hints.map((raw, i) => {
          const hint = typeof raw === "string" ? { text: raw, reveals_core: false } : raw;
          const body = h("div", { class: "hint-body" });
          renderRichText(body, hint.text);
          return h(
            "details",
            { class: "hint" },
            h("summary", {}, `提示 ${i + 1}`, hint.reveals_core ? h("span", { class: "core-flag" }, "含核心信息") : null),
            body
          );
        })
      )
    : null;

  const question = h("p", { class: "task-question" });
  renderRichText(question, task.question);

  card.append(
    h(
      "div",
      { class: "task-head" },
      h("span", { class: "task-check" }, checkbox),
      h(
        "div",
        { class: "task-main" },
        h(
          "div",
          { class: "task-meta" },
          badge(task.kind, "badge-neutral"),
          badge(st.label, st.cls, "网页选择状态"),
          badge(approvalBadge(appr.status).label, approvalBadge(appr.status).cls, appr.reason || "审批绑定题面、答案与评分点")
        ),
        question,
        objectives.length
          ? h(
              "p",
              { class: "task-goals" },
              "考查：",
              objectives.map((o) => h("span", {}, o.goal))
            )
          : null,
        answer,
        hints
      )
    ),
    h(
      "div",
      { class: "task-foot" },
      h("span", { class: "src" }, `r${task.revision}`),
      h("span", { class: "src" }, `优先级 ${task.priority}`),
      h("span", { class: "src" }, task.assessment_key),
      ...(task.source_refs || []).slice(0, 2).map((r) => richNode("span", { class: "src" }, `${r.source} ${r.locator}`)),
      h("span", { class: "state-chip " + (st.state === "acknowledged" ? "acknowledged" : st.state === "conflict" ? "conflict" : st.state === "selected_pending" ? "selected" : "") }, st.label)
    )
  );
  return card;
}

export function updateTaskCard(card, task, ctx) {
  if (!card) return;
  const st = taskSelectionState(task, ctx.merged, ctx.acks);
  card.className = `task-card state-${st.state}`;
  const input = card.querySelector(".task-check input");
  if (input) input.checked = st.state === "selected_pending" || st.state === "acknowledged";
  const badges = card.querySelectorAll(".task-meta .badge");
  const stateBadgeEl = badges[badges.length - 2];
  if (stateBadgeEl) {
    stateBadgeEl.textContent = st.label;
    stateBadgeEl.className = `badge ${st.cls}`;
  }
  const chip = card.querySelector(".state-chip");
  if (chip) {
    chip.textContent = st.label;
    chip.className = "state-chip " + (st.state === "acknowledged" ? "acknowledged" : st.state === "conflict" ? "conflict" : st.state === "selected_pending" ? "selected" : "");
  }
}

/* ------------------------------- 首页 ------------------------------- */

export function renderHome(model, ctx) {
  const build = ctx.build;
  const book = ctx.ui.book || "Strang";
  const bookData = model.books[book];
  const last = ctx.ui.lastUnit && model.unitMap.get(ctx.ui.lastUnit);
  const approvalCount = build?.approval_summary?.approved ?? 0;

  const hero = h(
    "section",
    { class: "hero" },
    h("p", { class: "eyebrow" }, "BetterLA · 双教材统合知识库"),
    h("h1", { class: "hero-title" }, ["两本教材，", h("em", {}, "一条"), "阅读路径。"]),
    h(
      "p",
      { class: "hero-lede" },
      "Strang 与同济并排索引，同一知识只对应一个单元。94 篇正文、598 个知识点；先读正文，需要复习时再从候选练习里挑。"
    ),
    h(
      "div",
      { class: "hero-actions" },
      (() => {
        let lastSec = 0;
        try {
          const saved = JSON.parse(localStorage.getItem("betterla:last-reading") || "{}");
          if (saved.unit === (last?.unit_id || "")) lastSec = saved.sec || 0;
        } catch { /* 忽略 */ }
        const href = `#/unit/${encodeURIComponent(last?.unit_id || bookData.order[0]?.unit_id || "")}${lastSec ? `?sec=${lastSec}` : ""}`;
        return link(href, last ? `继续阅读：${last.title}${lastSec ? `（§${lastSec + 1}）` : ""}` : "从第一篇开始", "btn btn-primary");
      })(),
      link("#/search", "搜索全书", "btn"),
      link("#/memory", "查公式与结论", "btn"),
      link("#/tools", "查同济定理", "btn"),
      link("#/selection", `选择与同步${ctx.selectionCount ? `（${ctx.selectionCount}）` : ""}`, "btn btn-ghost"),
      h("span", { class: "meta-note" }, `r${build?.release ?? "?"} · ${build?.content_sha256?.slice(0, 10) ?? ""}`)
    ),
    h(
      "div",
      { class: "stat-row" },
      stat(model.content.units.length, "篇作者正文"),
      stat(model.content.tasks.length, "个候选任务"),
      stat(model.content.known_knowledge_ids.length, "个知识 ID"),
      stat(model.content.units.filter((u) => (u.sections || []).length > 0).length, "篇可读正文")
    )
  );

  const readingPanel = h(
    "div",
    { class: "panel" },
    h(
      "div",
      { class: "panel-head" },
      h("h2", {}, `${book} 阅读路径`),
      link(`#/book/${encodeURIComponent(book)}`, "完整书目 →")
    ),
    h(
      "ul",
      { class: "reading-list" },
      ...bookData.chapters.map((chapter) =>
        h(
          "li",
          {},
          link(
            `#/book/${encodeURIComponent(book)}/${encodeURIComponent(chapter.locator || chapter.sections[0]?.locator || "")}`,
            [
              h("span", { class: "idx" }, chapter.key),
              h("span", { class: "ttl" }, chapter.label),
              h(
                "span",
                { class: "status" },
                chapter.unitCount ? badge(`${chapter.unitCount} 篇`, "badge-neutral") : badge("尚未撰写", "badge-draft")
              ),
            ],
            "reading-row"
          )
        )
      )
    )
  );

  const guide = h(
    "div",
    { class: "panel" },
    h("div", { class: "panel-head" }, h("h2", {}, "怎么用")),
    h(
      "ol",
      { class: "steps" },
      h("li", {}, h("strong", {}, "按书读，不按卡读。"), "左侧目录可切换 Strang / 同济；同一 unit 在两本书里的定位并列显示。"),
      h("li", {}, h("strong", {}, "先读正文，再决定是否储备。"), "每页正文先给定义、条件与结论；完整证明与例子可折叠。候选任务默认不选。"),
      h("li", {}, h("strong", {}, "选择不等于复习。"), "勾选只写入本地选择事件；正式导出需要审批，导入 Anki 后按你的每日额度释出。")
    ),
    h("p", { class: "small muted", style: { marginTop: "14px" } }, "快速检索："),
    h(
      "div",
      { class: "quick-tags" },
      ...["最大无关组", "nullspace", "同济定理7", "Gram–Schmidt"].map((q) =>
        link(`#/search?q=${encodeURIComponent(q)}`, q, "quick-tag")
      )
    )
  );

  const statusPanel = h(
    "div",
    { class: "panel" },
    h("div", { class: "panel-head" }, h("h2", {}, "内容状态"), link("#/about", "详情 →")),
    h(
      "p",
      { class: "small muted", style: { margin: "0 0 10px" } },
      `${build?.draft_units ?? "—"} / ${model.content.units.length} 篇为待审草稿；${build?.draft_tasks ?? "—"} / ${model.content.tasks.length} 个任务未审定。`
    ),
    h(
      "div",
      { class: "notice notice-warn", style: { margin: "0" } },
      h("p", {}, h("strong", {}, "0 个任务默认入复习。"), "未批准内容不会进入正式选择集；你可以在页面中预览题目与答案。")
    )
  );

  setTitle(null);
  return pageWrap(hero, h("div", { class: "home-grid" }, h("div", { class: "home-stack" }, readingPanel), h("div", { class: "home-stack" }, guide, statusPanel)));
}

function stat(value, label) {
  return h("div", { class: "stat" }, h("b", {}, String(value)), h("span", {}, label));
}

/* ------------------------------- 书目页 ------------------------------- */

/** 某一节定位下的正文：主读（equivalent / exact）排前，其余算交叉参考。 */
function splitSectionUnits(units, book, locator) {
  const rel = (u) => {
    const hit = (u.navigation || []).find((n) => n.book === book && String(n.locator) === String(locator));
    return hit?.relation || "";
  };
  const primary = units.filter((u) => ["equivalent", "exact"].includes(rel(u)));
  const secondary = units.filter((u) => !["equivalent", "exact"].includes(rel(u)));
  return { primary, secondary };
}

/** 节的主题名：取主读单元标题，截断到 24 字。 */
function sectionTopicName(units, book, locator) {
  const { primary, secondary } = splitSectionUnits(units, book, locator);
  const top = primary[0] || secondary[0];
  const name = top ? top.title : "";
  return name.length > 26 ? `${name.slice(0, 26)}…` : name;
}

export function renderBook(model, route, ctx) {
  const book = route.book || ctx.ui.book || "Strang";
  const bookData = model.books[book];
  if (route.locator) {
    const chapter = bookData.chapters.find((c) => c.key === chapterOfLocator(route.locator));
    const section = chapter?.sections.find((s) => s.locator === route.locator);
    const overview = chapter?.locator === route.locator ? chapter.overviewUnits || [] : null;
    const units = section?.units || overview || [];
    const isChapter = overview != null;
    const label = isChapter ? chapter.label : sectionLabel(route.locator);
    setTitle(`${book} ${label}`);
    const head = h(
      "header",
      { class: "page-head" },
      breadcrumb([
        { label: "阅读", href: `#/book/${encodeURIComponent(book)}` },
        { label: book, href: `#/book/${encodeURIComponent(book)}` },
        { label },
      ]),
      h("p", { class: "eyebrow" }, `${book} · ${isChapter ? "章" : "节"}`),
      h("h1", { class: "page-title" }, label),
      h(
        "p",
        { class: "page-sub" },
        isChapter
          ? `本章共 ${chapter.unitCount} 篇已写正文、${chapter.sections.length} 个节定位。`
          : units.length
            ? `本定位对应 ${units.length} 篇正文。共享正文，不重复任务。`
            : "作者快照中此定位尚无正文。"
      )
    );

    const body = h("div");
    if (!units.length) {
      body.append(
        h(
          "div",
          { class: "notice notice-warn" },
          h("p", {}, h("strong", {}, "尚未撰写。"), "这里没有占位正文，也没有自动生成的任务。你可以查看相邻的已写单元，或回到书目。")
        ),
        h(
          "div",
          { class: "unit-list" },
          ...neighborSections(bookData, route.locator).map((s) =>
            link(
              `#/book/${encodeURIComponent(book)}/${encodeURIComponent(s.locator)}`,
              [h("span", { class: "ttl" }, `${sectionLabel(s.locator)} · ${s.units.length} 篇`)],
              "unit-row"
            )
          )
        )
      );
    } else if (isChapter) {
      body.append(
        h("div", { class: "section-heading" }, h("h2", {}, "章内定位")),
        h(
          "div",
          { class: "unit-list" },
          ...(chapter.overviewUnits?.length
            ? chapter.overviewUnits.map((u) => unitRow(u, book, ctx))
            : []),
          ...chapter.sections.map((s) =>
            link(
              `#/book/${encodeURIComponent(book)}/${encodeURIComponent(s.locator)}`,
              [
                h("span", { class: "ttl" }, `${sectionLabel(s.locator)} · ${sectionTopicName(s.units, book, s.locator) || "尚未撰写"}`),
                h("span", { class: "meta" }, s.units.length ? `${s.units.length} 篇` : "尚未撰写"),
              ],
              "unit-row"
            )
          )
        )
      );
    } else {
      const { primary, secondary } = splitSectionUnits(units, book, route.locator);
      if (primary.length) {
        body.append(
          h("div", { class: "section-heading" }, h("h2", {}, "主读")),
          h("div", { class: "unit-list" }, ...primary.map((u) => unitRow(u, book, ctx)))
        );
      }
      if (secondary.length) {
        body.append(
          h("div", { class: "section-heading" }, h("h2", {}, "交叉参考")),
          h("div", { class: "unit-list" }, ...secondary.map((u) => unitRow(u, book, ctx)))
        );
      }
    }
    return pageWrap(head, body);
  }

  setTitle(book);
  return pageWrap(
    h(
      "header",
      { class: "page-head" },
      breadcrumb([{ label: "阅读" }, { label: book }]),
      h("p", { class: "eyebrow" }, "教材书目"),
      h("h1", { class: "page-title" }, book === "Strang" ? "Strang · 线性代数及其应用" : "同济 · 工程数学 线性代数"),
      h("p", { class: "page-sub" }, "目录只取自作者快照的 modules / navigation，不从正文公式号推断章节。没有对应正文的节显示为“尚未撰写”。")
    ),
    h(
      "div",
      { class: "table-wrap" },
      h(
        "table",
        { class: "table" },
        h("thead", {}, h("tr", {}, h("th", {}, "章"), h("th", {}, "节定位"), h("th", {}, "已写正文"), h("th", {}, ""))),
        h(
          "tbody",
          {},
          ...bookData.chapters.flatMap((chapter) => [
            h(
              "tr",
              {},
              h("td", {}, h("strong", {}, chapter.label)),
              h("td", {}, chapter.locator ? sectionLabel(chapter.locator) : "—"),
              h("td", {}, `${chapter.unitCount} 篇`),
              h("td", {}, chapter.locator ? link(`#/book/${encodeURIComponent(book)}/${encodeURIComponent(chapter.locator)}`, "打开 →") : null)
            ),
            ...chapter.sections.map((s) =>
              h(
                "tr",
                {},
                h("td", { class: "muted" }, ""),
                h("td", {}, sectionLabel(s.locator)),
                h("td", {}, s.units.length ? `${s.units.length} 篇` : h("span", { class: "muted" }, "尚未撰写")),
                h("td", {}, link(`#/book/${encodeURIComponent(book)}/${encodeURIComponent(s.locator)}`, s.units.length ? "打开 →" : "查看 →"))
              )
            ),
          ])
        )
      )
    )
  );
}

function chapterOfLocator(locator) {
  return /^A\d+$/.test(String(locator)) ? "A" : String(locator).split(".")[0];
}

function neighborSections(bookData, locator) {
  const all = bookData.chapters.flatMap((c) => c.sections).filter((s) => s.units.length);
  const idx = all.findIndex((s) => s.locator === locator);
  if (idx >= 0) return [all[idx - 1], all[idx + 1]].filter(Boolean);
  const num = parseFloat(locator);
  return all
    .map((s) => ({ s, d: Math.abs((parseFloat(s.locator) || 0) - num) }))
    .sort((a, b) => a.d - b.d)
    .slice(0, 3)
    .map((x) => x.s);
}

function unitRow(unit, book, ctx) {
  const locs = unitLocators(unit, book);
  return link(
    `#/unit/${encodeURIComponent(unit.unit_id)}`,
    [
      h("span", { class: "ttl" }, unit.title),
      h(
        "span",
        { class: "meta" },
        [statusLabel(unit), locs.length ? locs.map(sectionLabel).join(" / ") : ""].filter(Boolean).join(" · ")
      ),
    ],
    "unit-row"
  );
}

/* ------------------------------- 搜索页 ------------------------------- */

export function renderSearch(model, route, ctx) {
  const q = route.query.get("q") || "";
  const type = route.query.get("type") || "all";
  setTitle(q ? `搜索：${q}` : "搜索");
  const head = h(
    "header",
    { class: "page-head" },
    breadcrumb([{ label: "阅读", href: "#/" }, { label: "搜索" }]),
    h("p", { class: "eyebrow" }, "全文检索"),
    h("h1", { class: "page-title" }, "搜索"),
    h(
      "form",
      {
        class: "search-big",
        onsubmit: (e) => {
          e.preventDefault();
          const value = e.target.querySelector("input").value.trim();
          ctx.navigate(`#/search?q=${encodeURIComponent(value)}${type !== "all" ? `&type=${type}` : ""}`);
        },
      },
      h("input", { type: "search", value: q, placeholder: "最大无关组、nullspace、同济定理7、Gram–Schmidt…", "aria-label": "搜索关键词", autofocus: true }),
      h("button", { class: "btn btn-primary", type: "submit" }, "搜索")
    ),
    h(
      "p",
      { class: "search-summary" },
      "范围：94 篇正文、376 个任务、598 个知识 ID；支持同义词、定理编号与旧 ID。索引在构建时生成，查询不离开本机。"
    )
  );

  const body = h("div");
  if (!q.trim()) {
    body.append(
      h(
        "div",
        { class: "notice notice-info" },
        h("p", {}, "试试这些查询："),
        h(
          "div",
          { class: "quick-tags" },
          ...["最大无关组", "nullspace", "同济定理7", "Gram–Schmidt", "四个基本子空间", "特征值"].map((x) =>
            link(`#/search?q=${encodeURIComponent(x)}`, x, "quick-tag")
          )
        )
      )
    );
    return pageWrap(head, body);
  }

  const filters = h(
    "div",
    { class: "filter-row" },
    ...[
      ["all", "全部"],
      ["section", "正文"],
      ["task", "任务"],
      ["unit", "知识 ID / 标题"],
    ].map(([key, label]) =>
      link(`#/search?q=${encodeURIComponent(q)}&type=${key}`, label, `chip${type === key ? " active" : ""}`)
    )
  );
  body.append(filters);

  const results = ctx.search(q, type);
  if (!results || !results.units.length) {
    body.append(
      h(
        "div",
        { class: "search-empty" },
        h("h2", {}, "没有匹配"),
        h("p", {}, "换一个术语、检查错别字，或使用英文别名（如 nullspace / eigenvalue）。"),
        h(
          "div",
          { class: "quick-tags" },
          ...["零空间", "秩", "正交投影", "最小二乘", "奇异值分解"].map((x) =>
            link(`#/search?q=${encodeURIComponent(x)}`, x, "quick-tag")
          )
        )
      )
    );
    return pageWrap(head, body);
  }

  body.append(h("p", { class: "search-summary" }, `命中 ${results.units.length} 个知识单元（${results.totalDocs} 个文档片段）。`));
  const list = h("div", { class: "search-results" });
  // 结论条目排在前面：查定理/公式时先看到结论本身
  const orderedResults = [...results.units].sort(
    (a, b) => (b.best.k === "c" ? 1 : 0) - (a.best.k === "c" ? 1 : 0)
  );
  for (const item of orderedResults) {
    const unit = model.unitMap.get(item.unit_id);
    if (!unit) continue;
    const best = item.best;
    const secQuery = best.s != null ? "?sec=" + best.s : "";
    const href = best.k === "c"
      ? "#/unit/" + encodeURIComponent(unit.unit_id) + secQuery
      : best.k === "t"
      ? `#/unit/${encodeURIComponent(unit.unit_id)}?task=${encodeURIComponent(best.id)}`
      : `#/unit/${encodeURIComponent(unit.unit_id)}${best.k === "s" ? `?sec=${best.s}` : ""}`;
    list.append(
      link(
        href,
        [
          h("h2", { class: "result-title" }, best.k === "c" && best.h ? best.h : unit.title),
          h(
            "p",
            { class: "result-snippet" },
            highlightText(snippet(best.p, results.terms), results.terms)
          ),
          h(
            "div",
            { class: "result-meta" },
            badge(
              best.k === "c" ? "结论" : best.k === "t" ? "任务" : best.k === "s" ? "正文" : "知识 ID",
              "badge-neutral"
            ),
            docStateBadge(unit),
            ...(unit.navigation || []).slice(0, 3).map((n) => metaChip(`${n.book} ${n.locator}`)),
            item.docs.length > 1 ? h("span", {}, `另有 ${item.docs.length - 1} 处命中`) : null
          ),
        ],
        "result"
      )
    );
  }
  body.append(list);
  return pageWrap(head, body);
}

function snippet(text, terms) {
  const source = plainText(text);
  if (!source) return "";
  const lower = source.toLowerCase();
  let pos = -1;
  for (const term of terms) {
    const idx = lower.indexOf(term.toLowerCase());
    if (idx >= 0 && (pos < 0 || idx < pos)) pos = idx;
  }
  if (pos < 0) pos = 0;
  const start = Math.max(0, pos - 46);
  const end = Math.min(source.length, pos + 110);
  return `${start > 0 ? "…" : ""}${source.slice(start, end)}${end < source.length ? "…" : ""}`;
}

function highlightText(text, terms) {
  const frag = document.createDocumentFragment();
  if (!terms.length) {
    frag.append(document.createTextNode(text));
    return frag;
  }
  const sorted = [...terms].filter((t) => t.length > 1).sort((a, b) => b.length - a.length);
  if (!sorted.length) {
    frag.append(document.createTextNode(text));
    return frag;
  }
  const re = new RegExp(`(${sorted.map(escapeRegExp).join("|")})`, "gi");
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    if (m.index > last) frag.append(document.createTextNode(text.slice(last, m.index)));
    frag.append(h("mark", {}, m[0]));
    last = m.index + m[0].length;
    if (m[0].length === 0) re.lastIndex += 1;
  }
  if (last < text.length) frag.append(document.createTextNode(text.slice(last)));
  return frag;
}

/* ------------------------------- 选择页 ------------------------------- */

export function renderSelection(model, route, ctx) {
  setTitle("选择与同步");
  const { merged, acks } = ctx;
  const summary = selectionSummary(model, merged, acks);
  const blockers = collectBlockers(model, merged, { requireApproval: true });
  const selectedIds = Object.keys(merged.tasks).filter((id) => {
    const st = stateFor(merged, id);
    return st.state === "selected" || st.state === "agreed" || st.state === "conflict";
  });
  const selectedTasks = selectedIds.map((id) => model.taskMap.get(id)).filter(Boolean);

  const head = h(
    "header",
    { class: "page-head" },
    breadcrumb([{ label: "阅读", href: "#/" }, { label: "选择与同步" }]),
    h("p", { class: "eyebrow" }, "选择 · 批准 · 同步"),
    h("h1", { class: "page-title" }, "选择与同步"),
    h(
      "p",
      { class: "page-sub" },
      "网页只记录“你希望储备哪些任务”，不写复习日志、不运行 FSRS。正式导出需要逐任务审批；Anki 适配器负责建卡、暂停与按额度释出。"
    )
  );

  const summaryGrid = h(
    "div",
    { class: "summary-grid" },
    h("div", { class: "summary-card accent" }, h("b", {}, summary.selected), h("span", {}, "已选 · 待批准")),
    h("div", { class: "summary-card ok" }, h("b", {}, summary.acknowledged), h("span", {}, "已导出 · 待回执")),
    h("div", { class: "summary-card warn" }, h("b", {}, summary.conflict), h("span", {}, "并发冲突")),
    h("div", { class: "summary-card" }, h("b", {}, summary.unselected), h("span", {}, "默认未选"))
  );

  const gate =
    selectedIds.length === 0
      ? h(
          "div",
          { class: "notice notice-info" },
          h("p", {}, h("strong", {}, "尚未选择任何任务。"), "这是默认状态：部署新版本或导入新章节都不会自动增加复习任务。"),
          h("p", { class: "small" }, "到单元页手动勾选后，任务进入「已选 · 待批准」。批准由作者在本地审批清单完成（与 task_id + revision + 内容哈希绑定），批准后变为「已批准 · 可导出」，导出并回传回执后才是「已导出 · 待回执」。")
        )
      : h(
          "div",
          { class: `notice ${blockers.length ? "notice-warn" : "notice-info"}` },
          h("p", {}, h("strong", {}, blockers.length ? `已批准 · 可导出：还差 ${blockers.length} 项。` : "已批准 · 可导出：当前选择集可以正式导出。")),
          blockers.length
            ? h(
                "ul",
                { class: "security-list" },
                ...blockers.slice(0, 8).map((b) => h("li", {}, `${b.task_id}：${b.message}`)),
                blockers.length > 8 ? h("li", {}, `……另有 ${blockers.length - 8} 项`) : null
              )
            : h("p", { class: "small" }, "所有选中任务均已批准，且修订与内容哈希匹配。")
        );

  const actions = h(
    "div",
    { class: "task-toolbar" },
    h("button", {
      class: "btn btn-primary",
      type: "button",
      disabled: blockers.length > 0 || selectedIds.length === 0,
      onclick: () => ctx.exportSelection(false),
    }, "导出 Anki 导入包（JSON）"),

    link("#/search", "继续查找任务", "btn btn-ghost"),
    h("span", { class: "spacer" }),
    h("button", { class: "btn btn-danger btn-small", type: "button", onclick: () => ctx.clearAll() }, "清空全部选择")
  );

  const list = h("div");
  if (!selectedTasks.length) {
    list.append(
      h(
        "div",
        { class: "empty" },
        h("h2", {}, "还没有选择任何任务"),
        h("p", {}, "这是默认状态。阅读正文不会自动勾选；在单元页手动勾选后，任务才会出现在这里。"),
        link("#/", "回到阅读", "btn")
      )
    );
  } else {
    for (const task of selectedTasks) {
      const st = taskSelectionState(task, merged, acks);
      const appr = approvalOf(task);
      list.append(
        h(
          "div",
          { class: "sel-item" },
          h(
            "div",
            { class: "sel-main" },
            h("p", { class: "sel-title" }, task.question),
            h(
              "div",
              { class: "sel-meta" },
              [
                task.task_id,
                `r${task.revision}`,
                task.kind,
                st.label,
                approvalBadge(appr.status).label,
              ].join(" · ")
            )
          ),
          h(
            "div",
            { class: "sel-actions" },
            link(`#/unit/${encodeURIComponent(task.unit_id)}?task=${encodeURIComponent(task.task_id)}`, "查看", "btn btn-small"),
            h(
              "button",
              { class: "btn btn-small btn-ghost", type: "button", onclick: () => ctx.toggleTask(task, false) },
              "取消"
            )
          )
        )
      );
    }
  }

  const syncPanel = renderSyncPanel(ctx, model);
  const conflicts = renderConflicts(model, merged, ctx);
  return pageWrap(head, summaryGrid, gate, actions, list, conflicts, syncPanel);
}

function renderConflicts(model, merged, ctx) {
  if (!merged.conflicts.length) return h("div");
  const wrap = h(
    "section",
    { class: "sync-panel" },
    h("div", { class: "section-heading" }, h("h2", {}, "并发冲突"), h("span", { class: "count" }, `${merged.conflicts.length} 项`)),
    h("p", { class: "small muted" }, "两台设备对同一任务做了相反的末端选择。系统不会用时间猜测；请明确选择一侧，写入带 parents 的合并事件。")
  );
  for (const c of merged.conflicts) {
    const task = model.taskMap.get(c.task_id);
    const box = h(
      "div",
      { class: "task-card state-conflict" },
      h("p", { class: "task-question" }, task?.question || c.task_id),
      h(
        "div",
        { class: "task-meta" },
        ...c.tips.map((t) =>
          badge(`${t.op === "select" ? "选择" : "取消"} · ${t.device_id.slice(0, 8)} · ${formatDate(t.client_time)}`, "badge-neutral")
        )
      ),
      h(
        "div",
        { class: "task-toolbar" },
        h("button", { class: "btn btn-small btn-primary", type: "button", onclick: () => ctx.resolveConflict(c, "select") }, "采用“选择”"),
        h("button", { class: "btn btn-small", type: "button", onclick: () => ctx.resolveConflict(c, "unselect") }, "采用“取消”"),
        link(`#/unit/${encodeURIComponent(task?.unit_id || "")}`, "查看单元", "btn btn-small btn-ghost")
      )
    );
    wrap.append(box);
  }
  return wrap;
}

function renderSyncPanel(ctx, model) {
  const ui = ctx.ui;
  const wrap = h(
    "section",
    { class: "sync-panel", id: "sync" },
    h("div", { class: "section-heading" }, h("h2", {}, "私有仓库同步"), h("span", { class: "count" }, "可选")),
    h(
      "p",
      { class: "small muted" },
      "只同步选择事件与导入回执到你的私有仓库；不上传教材、复习日志、Anki 数据库、姓名或设备信息。令牌仅保存在当前页面内存，刷新即失效。"
    )
  );

  const status = h("div", { id: "sync-status" });
  const repoInput = h("input", {
    id: "sync-repo",
    placeholder: "owner/private-repo",
    value: ui.syncRepo || "",
    autocomplete: "off",
    spellcheck: "false",
  });
  const branchInput = h("input", {
    id: "sync-branch",
    placeholder: "main",
    value: ui.syncBranch || "main",
    autocomplete: "off",
    spellcheck: "false",
  });
  const tokenInput = h("input", {
    id: "sync-token",
    type: "password",
    placeholder: "github_pat_…（仅当前页面）",
    autocomplete: "new-password",
    spellcheck: "false",
    "data-1p-ignore": "true",
    "data-lpignore": "true",
  });

  const grid = h(
    "div",
    { class: "panel" },
    h(
      "div",
      { class: "sync-grid" },
      h("div", { class: "field" }, h("label", { for: "sync-repo" }, "私有状态仓库"), repoInput),
      h("div", { class: "field" }, h("label", { for: "sync-branch" }, "分支"), branchInput)
    ),
    h(
      "div",
      { class: "field token-field" },
      h("label", { for: "sync-token" }, "Fine-grained PAT（仅 Contents 读写）"),
      tokenInput,
      h("button", { class: "btn btn-small", type: "button", onclick: () => { tokenInput.value = ""; ctx.clearToken(); } }, "清除令牌")
    ),
    h(
      "div",
      { class: "task-toolbar" },
      h("button", { class: "btn btn-primary btn-small", type: "button", onclick: () => ctx.syncConnect(repoInput.value, branchInput.value, tokenInput.value) }, "连接并拉取"),
      h("button", { class: "btn btn-small", type: "button", onclick: () => ctx.syncPush() }, "上传导出事件"),
      h("span", { class: "spacer" }),
      h("span", { class: "status-line" }, h("span", { class: "status-dot", id: "sync-dot" }), h("span", { id: "sync-text" }, "未连接"))
    ),
    h(
      "div",
      { class: "field" },
      h("label", { for: "receipt-file" }, "导入 Anki 回执（仅更新“已入储备”，不写复习日志）"),
      h("input", {
        id: "receipt-file",
        type: "file",
        accept: ".json,application/json",
        onchange: (e) => ctx.importReceipt(e.target.files?.[0]),
      }),
      h("span", { class: "hint-text" }, "回执由适配器生成，包含 collection_id 与 event_id；缺失回执不等于未导入，适配器会以本地注册表为准。")
    ),
    h(
      "div",
      { class: "task-toolbar" },
      h("button", { class: "btn btn-small", type: "button", onclick: () => ctx.uploadReceipt(document.getElementById("receipt-file")?.files?.[0]) }, "上传回执到私有仓库"),
      h("button", { class: "btn btn-small btn-ghost", type: "button", onclick: () => ctx.syncPull() }, "仅拉取并合并")
    ),
    h(
      "p",
      { class: "small muted", style: { marginTop: "10px" } },
      "设备 ID：",
      h("span", { class: "mono" }, ctx.deviceId),
      " · ",
      h("button", { class: "btn btn-small btn-ghost", type: "button", onclick: async () => { await copyText(ctx.deviceId); toast("已复制设备 ID"); } }, "复制")
    ),
    h(
      "details",
      { style: { marginTop: "10px" } },
      h("summary", { class: "small muted" }, "安全与最小权限说明"),
      h(
        "ul",
        { class: "security-list" },
        h("li", {}, "令牌不会写入 localStorage / sessionStorage / URL / 日志 / 构建产物。"),
        h("li", {}, "请求只发往 api.github.com，且仅限该私有仓库的 Contents。"),
        h("li", {}, "撤销或过期时，页面提示并保留离线 JSON 导出通道。"),
        h("li", {}, "不要把 PAT 交给公开仓库；公开内容仓库与私有状态仓库必须分开。")
      )
    )
  );

  wrap.append(grid, status);
  return wrap;
}

/* ------------------------------- 结论索引 ------------------------------- */

const KIND_ORDER = ["定义", "定理", "公式", "命题", "推论", "性质", "引理", "结论"];

function unitLocatorFor(unit, book) {
  const nav = unit?.navigation || [];
  const hit = nav.find((n) => n.book === book);
  return hit?.locator || "";
}

/** 「必记 / 会用 / 查阅」落到一句可执行的要求。 */
const LEVEL_REQUIREMENT = {
  必记: "能陈述条件与结论，并独立算出典型题",
  会用: "能识别条件并正确调用（不必逐字背）",
  查阅: "知道它存在与用途，用时能查到"
};

function levelRequirement(c) {
  if (c.kind === "引理" || c.kind === "推论") return "能复现证明要点";
  if (c.kind === "公式" || c.kind === "算法") return "能默写公式并独立算一题";
  return LEVEL_REQUIREMENT[c.level] || "";
}

/** 结论的教材来源：每本书的对应章节 + 精确到小节的原文链接。 */
function conclusionSources(c, model) {
  const unit = model.unitMap.get(c.unit_id);
  const nav = unit?.navigation || [];
  const secQuery = c.section_index != null ? `?sec=${c.section_index}` : "";
  const href = `#/unit/${encodeURIComponent(c.unit_id)}${secQuery}`;
  const rows = nav.map((n) =>
    h(
      "span",
      { class: "cidx-src-item" },
      h("span", { class: "cidx-src-book" }, n.book),
      n.locator ? h("span", { class: "cidx-src-loc" }, sectionLabel(n.locator)) : null
    )
  );
  if (!rows.length) rows.push(h("span", { class: "cidx-src-item" }, "来源：作者正文"));
  rows.push(
    h(
      "span",
      { class: "cidx-src-item" },
      h("a", { class: "cidx-link", href }, c.section_index != null ? `打开推导所在小节${c.section ? "：" + c.section : ""}` : "打开对应文章")
    )
  );
  if ((c.also_in || []).length) {
    rows.push(
      h(
        "span",
        { class: "cidx-src-item" },
        h("span", { class: "cidx-src-book" }, `另见 ${c.also_in.length} 篇`)
      )
    );
  }
  return rows;
}

function levelChip(level) {
  return h("span", { class: `cidx-level lv-${level}` }, level);
}

function kindChip(kind) {
  return h("span", { class: "cidx-kind" }, kind);
}

function conclusionArticle(c, model, ctx) {
  const textBlock = h("div", { class: "cidx-statement" });
  const parts = Array.isArray(c.parts) ? c.parts : [];
  if (parts.length) {
    const rendered = new Set();
    for (const part of parts) {
      const chunk = h("div", { class: part[0] === "math" ? "cidx-math" : "cidx-text" });
      if (part[0] === "math") renderRichText(chunk, part[1]);
      else renderCidxStatement(chunk, part[1]);
      textBlock.append(chunk);
      if (part[0] === "math") rendered.add(part[1].trim());
    }
    for (const m of c.math || []) {
      if (rendered.has(String(m).trim())) continue;
      const chunk = h("div", { class: "cidx-math" });
      renderRichText(chunk, m);
      textBlock.append(chunk);
    }
  } else if (c.statement) {
    renderCidxStatement(textBlock, c.statement);
    for (const m of c.math || []) renderRichText(textBlock, m);
  }

  const contextBox = c.needs_context && c.context_math
    ? (() => {
        const box = h("div", { class: "cidx-context" });
        box.append(h("p", { class: "cidx-context-label" }, "上文（原文紧邻处）："));
        const m = h("div", { class: "cidx-math" });
        renderRichText(m, c.context_math);
        box.append(m);
        return box;
      })()
    : null;

  const formulaOnly = !String(c.statement || "").trim() && (c.math || []).length
    ? h("p", { class: "cidx-req" }, "原文此处只以公式给出。")
    : null;

  const noteLine = c.note
    ? h("p", { class: "cidx-note" }, h("strong", {}, "适用条件："), c.note.replace(/^适用条件：/, ""))
    : null;

  const details = h(
    "details",
    { class: "cidx-more" },
    h("summary", {}, "来源与推导"),
    h("div", { class: "cidx-src-row" }, ...conclusionSources(c, model))
  );

  const examples = (c.examples || []).filter(Boolean);
  const exampleBox = examples.length
    ? h(
        "details",
        { class: "cidx-more" },
        h("summary", {}, "使用例与易错点"),
        h("ul", { class: "cidx-examples" }, ...examples.map((x) => h("li", {}, x)))
      )
    : null;

  return h(
    "article",
    { class: "cidx-item", id: c.id },
    h(
      "div",
      { class: "cidx-head" },
      kindChip(c.kind),
      levelChip(c.level),
      h("h3", { class: "cidx-name" }, c.name),
      h(
        "span",
        { class: "cidx-tags" },
        ...(c.book_tags || []).map((b) => h("span", { class: `cidx-tag tag-${b === "Strang" ? "st" : "tj"}` }, b)),
        c.needs_review ? h("span", { class: "cidx-tag tag-review", title: "由小节标题回退生成，尚未逐条校对" }, "待核查") : null
      )
    ),
    h("p", { class: "cidx-req" }, `要求：${levelRequirement(c)}`),
    contextBox,
    formulaOnly,
    noteLine,
    textBlock,
    details,
    exampleBox
  );
}


/** 索引内搜索的归一化：忽略连字符/破折号/空格/大小写，并把常见中文人名映射到英文。 */
const CIDX_ALIAS = {
  施密特: "schmidt", 格拉姆: "gram", 傅里叶: "fourier", 柯西: "cauchy",
  舒尔: "schur", 范德蒙: "vandermonde", 范德蒙德: "vandermonde", 拉格朗日: "lagrange",
  埃尔米特: "hermitian", 泰勒: "taylor", 豪斯霍尔德: "householder", 雅可比: "jacobi"
};

function cidxNormalize(s) {
  let out = String(s || "").toLowerCase();
  for (const [zh, en] of Object.entries(CIDX_ALIAS)) out = out.split(zh).join(" " + en + " ");
  return out
    .replace(/[\u2010-\u2015\-–—\s]+/g, "")
    .replace(/[（）()\[\]{}「」『』,，.。;；:：]/g, "");
}

/** 多条件陈述（≥3 个分号）按行列出，避免挤成一段。 */
function renderCidxStatement(box, text) {
  const s = String(text || "");
  if (s.split("；").length >= 4) {
    const ul = h("ul", { class: "cidx-cond-list" });
    for (const piece of s.split("；")) {
      const one = piece.trim();
      if (one) {
        const li = h("li", {});
        renderRichText(li, piece);
        ul.append(li);
      }
    }
    box.append(ul);
    return;
  }
  renderRichText(box, s);
}

export function renderMemory(model, ctx) {
  setTitle("结论索引");
  const data = model.content.conclusions;
  const all = (data?.conclusions || []).filter((c) => c && c.name);
  const topics = data?.topics || [];
  const topicMap = new Map(topics.map((t) => [t.topic_id, t]));

  const qs = new URLSearchParams(location.hash.split("?")[1] || "");
  const bookFilter = qs.get("book") || "all";
  const levelFilter = qs.get("level") || "all";
  const kindFilter = qs.get("kind") || "all";
  const mathOnly = qs.get("math") === "1";
  const levels = ["必记", "会用", "查阅"];
  const kinds = KIND_ORDER.filter((k) => all.some((c) => c.kind === k));

  const shown = all.filter(
    (c) =>
      (bookFilter === "all" || (c.book_tags || []).includes(bookFilter)) &&
      (levelFilter === "all" || c.level === levelFilter) &&
      (kindFilter === "all" || c.kind === kindFilter) &&
      (!mathOnly || c.has_math)
  );

  const counts = {};
  for (const lv of levels) counts[lv] = all.filter((c) => c.level === lv).length;

  const go = (next) => {
    const q = new URLSearchParams({
      book: next.book ?? bookFilter,
      level: next.level ?? levelFilter,
      kind: next.kind ?? kindFilter
    });
    const keyword = (document.querySelector(".cidx-search")?.value || "").trim();
    if (keyword) q.set("q", keyword);
    if ((next.math ?? mathOnly) ? true : false) q.set("math", "1");
    ctx.navigate(`/memory?${q.toString()}`);
  };

  const chips = h(
    "div",
    { class: "cidx-filters" },
    h("span", { class: "cidx-filter-label" }, "教材"),
    ...["all", "Strang", "同济"].map((k) =>
      h("button", { class: `chip${bookFilter === k ? " chip-active" : ""}`, type: "button", onclick: () => go({ book: k }) }, k === "all" ? "全部" : k)
    ),
    h(
      "span",
      { class: "cidx-filter-hint", title: "左侧目录的教材切换只改变阅读顺序；这里的教材筛选只筛结论范围" },
      "（只筛结论；左侧目录的切换控制阅读顺序）"
    ),
    h("span", { class: "cidx-filter-label" }, "掌握"),
    h("button", { class: `chip${levelFilter === "all" ? " chip-active" : ""}`, type: "button", onclick: () => go({ level: "all" }) }, `全部 ${all.length}`),
    ...levels.map((lv) =>
      h("button", { class: `chip${levelFilter === lv ? " chip-active" : ""}`, type: "button", onclick: () => go({ level: lv }) }, `${lv} ${counts[lv] || 0}`)
    ),
    h("span", { class: "cidx-filter-label" }, "类型"),
    h("button", { class: `chip${kindFilter === "all" ? " chip-active" : ""}`, type: "button", onclick: () => go({ kind: "all" }) }, "全部"),
    ...kinds.map((k) =>
      h("button", { class: `chip${kindFilter === k ? " chip-active" : ""}`, type: "button", onclick: () => go({ kind: k }) }, k)
    ),
    h(
      "button",
      { class: `chip${mathOnly ? " chip-active" : ""}`, type: "button", onclick: () => go({ math: !mathOnly }) },
      "只看含公式"
    )
  );

  // 按「教材 · 章」→ 主题分组
  const groups = new Map();
  for (const c of shown) {
    const t = topicMap.get(c.unit_id) || { topic_id: c.unit_id, title: c.name, chapter: "", book: "其他", locator: "" };
    const unit = model.unitMap.get(c.unit_id);
    const book = bookFilter === "all" ? t.book || "其他" : bookFilter;
    const loc = bookFilter === "all" ? t.locator : unitLocatorFor(unit, bookFilter);
    const chapter = chapterOf(loc || t.locator || "");
    const key = `${book}|${chapter}`;
    if (!groups.has(key)) groups.set(key, { book, chapter, topics: new Map() });
    const g = groups.get(key);
    if (!g.topics.has(t.topic_id)) g.topics.set(t.topic_id, { topic: t, items: [] });
    g.topics.get(t.topic_id).items.push(c);
  }

  const chapterSort = (a, b) => {
    const na = /^\d+$/.test(a) ? Number(a) : 999;
    const nb = /^\d+$/.test(b) ? Number(b) : 999;
    return na - nb || String(a).localeCompare(String(b));
  };
  const groupList = [...groups.values()].sort(
    (x, y) => String(x.book).localeCompare(String(y.book)) || chapterSort(x.chapter, y.chapter)
  );

  // 章节跳转
  const jump = groupList.length
    ? h(
        "div",
        { class: "cidx-jump" },
        h("span", { class: "cidx-filter-label" }, "跳到"),
        ...groupList.map((g) =>
          h(
            "button",
            {
              class: "cidx-jump-link",
              type: "button",
              onclick: () => {
                const el = document.getElementById(`cidx-${encodeURIComponent(g.book + "-" + g.chapter)}`);
                if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
              }
            },
            `${g.book === "其他" ? "" : g.book + " "}${chapterLabel(g.chapter)}`
          )
        )
      )
    : null;

  const body = groupList.map((g) =>
    h(
      "section",
      { class: "cidx-chapter", id: `cidx-${encodeURIComponent(g.book + "-" + g.chapter)}` },
      h(
        "h2",
        { class: "cidx-chapter-title" },
        `${g.book === "其他" ? "" : g.book + " · "}${chapterLabel(g.chapter)}`,
        h("span", { class: "cidx-chapter-count" }, `${[...g.topics.values()].reduce((n, x) => n + x.items.length, 0)} 条结论`)
      ),
      ...[...g.topics.values()].map(({ topic, items }) =>
        h(
          "div",
          { class: "cidx-topic" },
          h(
            "h3",
            { class: "cidx-topic-title" },
            h("a", { href: `#/unit/${encodeURIComponent(topic.topic_id)}` }, topic.title),
            h("span", { class: "cidx-topic-count" }, `${items.length} 条`)
          ),
          ...items.map((c) => conclusionArticle(c, model, ctx))
        )
      )
    )
  );

  const searchBox = h("input", {
    class: "cidx-search",
    type: "search",
    placeholder: "在结论里搜索：名称、条件、公式文字…",
    "aria-label": "在结论索引内搜索",
    oninput: (ev) => {
      const q = cidxNormalize(ev.target.value);
      const root = document.querySelector(".cidx-body");
      if (!root) return;
      let hit = 0;
      for (const item of root.querySelectorAll(".cidx-item")) {
        const text = cidxNormalize(item.textContent);
        const ok = !q || text.includes(q);
        item.style.display = ok ? "" : "none";
        if (ok) hit += 1;
      }
      for (const topic of root.querySelectorAll(".cidx-topic")) {
        const any = [...topic.querySelectorAll(".cidx-item")].some((x) => x.style.display !== "none");
        topic.style.display = any ? "" : "none";
      }
      for (const ch of root.querySelectorAll(".cidx-chapter")) {
        const any = [...ch.querySelectorAll(".cidx-item")].some((x) => x.style.display !== "none");
        ch.style.display = any ? "" : "none";
      }
      const out = document.getElementById("cidx-hit");
      if (out) out.textContent = `当前显示 ${hit} 条`;
    }
  });

  const initialQuery = qs.get("q") || "";
  const scrollKey = `cidx-scroll:${location.hash}`;

  const view = pageWrap(
    h(
      "header",
      { class: "page-head" },
      breadcrumb([{ label: "阅读", href: "#/" }, { label: "结论索引" }]),
      h("p", { class: "eyebrow" }, "重要结论 · 定义 · 定理 · 公式"),
      h("h1", { class: "page-title" }, "线性代数结论索引"),
      h(
        "p",
        { class: "page-sub" },
        "按知识主题列出两本教材与扩展内容中的重要结论。每条都能展开看来源与推导、跳回原文；掌握程度是学习提示，不影响查阅。"
      ),
      h(
        "p",
        { class: "cidx-legend" },
        h("strong", {}, "掌握等级："),
        "必记＝能陈述条件与结论并独立算一题；会用＝能识别条件并调用；查阅＝知道存在与用途、用时能查。"
      ),
      h(
        "p",
        { class: "cidx-summary" },
        `共 ${all.length} 条结论 · ${topics.length} 个主题 · 必记 ${counts["必记"] || 0} · 会用 ${counts["会用"] || 0} · 查阅 ${counts["查阅"] || 0}`
      ),
      h("div", { class: "cidx-searchrow" }, searchBox, h("span", { class: "cidx-hit", id: "cidx-hit" }, `当前显示 ${shown.length} 条`)),
      chips,
      jump
    ),
    shown.length ? h("div", { class: "cidx-body" }, ...body) : h("p", { class: "page-sub" }, "当前筛选下没有结论。")
  );

  // 恢复：关键词回填 + 重新过滤 + 滚动位置
  requestAnimationFrame(() => {
    const box = view.querySelector(".cidx-search");
    if (box && initialQuery) {
      box.value = initialQuery;
      box.dispatchEvent(new Event("input"));
    }
    const saved = sessionStorage.getItem(scrollKey);
    if (saved) window.scrollTo({ top: Number(saved) || 0, behavior: "auto" });
    const onScroll = () => sessionStorage.setItem(scrollKey, String(window.scrollY));
    window.addEventListener("scroll", onScroll, { passive: true });
  });

  return view;
}

/* ------------------------------- 主题索引 ------------------------------- */

/** 知识编号域 → 主题名。名称取自该域下正文标题的共同主题，编号保留为次要信息。 */
const DOMAIN_NAMES = {
  M01: "向量与线性组合",
  M02: "矩阵与矩阵运算",
  M03: "行列式",
  M04: "逆矩阵",
  M05: "消元与矩阵等价",
  M06: "矩阵的秩",
  M07: "向量空间与基",
  M08: "线性方程组的解",
  M09: "四个基本子空间与 CR 分解",
  M10: "内积与正交性",
  M11: "正交投影与最小二乘",
  M12: "正交化与 QR 分解",
  M14: "有限差分与图",
  M15: "广义逆",
  M16: "特征值与对角化",
  M17: "二次型、谱定理与正定性",
  M18: "复数域与傅里叶",
  M19: "数值特征值计算与稳定性",
  M20: "奇异值分解与低秩",
  M21: "抽象空间与线性映射",
  M22: "Jordan 标准形与函数空间",
  M23: "优化与梯度方法",
  M24: "约束优化与半定规划",
  M25: "概率、学习与泛化",
  M26: "条件数、分解总览与马尔可夫"
};

export function renderTopics(model, ctx) {
  setTitle("主题索引");
  const groups = new Map();
  for (const unit of model.content.units) {
    for (const kid of unit.primary_knowledge_ids || []) {
      const domain = String(kid).split(".")[0] || "其他";
      if (!groups.has(domain)) groups.set(domain, new Map());
      const units = groups.get(domain);
      if (!units.has(unit.unit_id)) units.set(unit.unit_id, { unit, kids: [] });
      units.get(unit.unit_id).kids.push(kid);
    }
  }
  const keys = [...groups.keys()].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  return pageWrap(
    h(
      "header",
      { class: "page-head" },
      breadcrumb([{ label: "阅读", href: "#/" }, { label: "主题索引" }]),
      h("p", { class: "eyebrow" }, "按知识编号"),
      h("h1", { class: "page-title" }, "主题索引"),
      h(
        "p",
        { class: "page-sub" },
        "按知识编号域分组，每组给出一个主题名（取自该组正文标题的共同主题）。单元标题与知识 ID 保持原样，便于与作者台账对照。"
      )
    ),
    ...keys.map((key) => {
      const units = [...groups.get(key).values()];
      const kidCount = units.reduce((n, x) => n + x.kids.length, 0);
      return h(
        "section",
        { class: "topic-group" },
        h(
          "div",
          { class: "topic-head" },
          h("h2", {}, DOMAIN_NAMES[key] || key),
          h("span", {}, `${key} · ${kidCount} 个知识 ID · ${units.length} 篇正文`)
        ),
        h(
          "div",
          { class: "topic-units" },
          ...units.map(({ unit, kids }) =>
            link(
              `#/unit/${encodeURIComponent(unit.unit_id)}`,
              [
                h("div", { class: "t" }, unit.title),
                h(
                  "div",
                  { class: "k" },
                  kids.slice(0, 3).join(" · ") + (kids.length > 3 ? ` · +${kids.length - 3}` : "")
                ),
              ],
              "topic-unit"
            )
          )
        )
      );
    })
  );
}

/* ------------------------------- 同济定理工具 ------------------------------- */

export function renderTools(model, ctx) {
  setTitle("同济定理工具");
  const entries = [];
  for (const unit of model.content.units) {
    const tj = (unit.source_refs || []).filter((r) => r.source === "同济");
    if (!tj.length) continue;
    unit.sections.forEach((sec, index) => {
      const text = `${sec.heading} ${sec.body}`;
      const labels = [...new Set((text.match(/定理\s*\d+/g) || []).map((x) => x.replace(/\s+/g, "")))];
      if (!labels.length) return;
      const relevantRefs = tj.filter((r) => labels.some((label) => String(r.locator).replace(/\s+/g, "").includes(label)));
      entries.push({
        unit,
        sec,
        index,
        labels,
        tj: (relevantRefs.length ? relevantRefs : tj.slice(0, 1)).slice(0, 3),
        tasks: (model.tasksByUnit.get(unit.unit_id) || []).filter(
          (t) => t.kind.includes("定理") && labels.some((label) => `${t.question} ${t.assessment_key}`.includes(label))
        ),
      });
    });
  }
  entries.sort((a, b) => String(a.tj[0]?.locator).localeCompare(String(b.tj[0]?.locator), "zh", { numeric: true }));

  return pageWrap(
    h(
      "header",
      { class: "page-head" },
      breadcrumb([{ label: "阅读", href: "#/" }, { label: "同济定理工具" }]),
      h("p", { class: "eyebrow" }, "条件 · 结论 · 用法 · 原书位置"),
      h("h1", { class: "page-title" }, "同济定理工具索引"),
      h(
        "p",
        { class: "page-sub" },
        "按作者正文中出现的「定理 N」与同济来源定位索引。索引不代拟条件、结论或用法：原稿没有结构化拆分这些字段，任何补写都会变成开发侧生产数学内容。"
      ),
      h(
        "div",
        { class: "notice notice-warn" },
        h("p", {}, h("strong", {}, "已知内容缺口。"), "合同要求的条件/结论/用法三列在作者 JSON 中没有对应字段。本页提供原文入口、原书位置和作者任务；如需结构化工具表，应由作者补充字段后重新导入。")
      )
    ),
    h(
      "div",
      { class: "table-wrap" },
      h(
        "table",
        { class: "table" },
        h(
          "thead",
          {},
          h("tr", {}, h("th", {}, "定理/工具"), h("th", {}, "原书位置"), h("th", {}, "正文"), h("th", {}, "相关任务"))
        ),
        h(
          "tbody",
          {},
          ...entries.map((e) =>
            h(
              "tr",
              {},
              h("td", {}, ...e.labels.map((x) => badge(x, "badge-checked"))),
              h("td", { class: "small" }, ...e.tj.map((r) => richNode("div", {}, r.locator))),
              h(
                "td",
                {},
                link(`#/unit/${encodeURIComponent(e.unit.unit_id)}?sec=${e.index}`, headingText(e.sec.heading), "small"),
                h("div", { class: "small muted" }, e.unit.title)
              ),
              h(
                "td",
                { class: "small" },
                e.tasks.length
                  ? link(`#/unit/${encodeURIComponent(e.unit.unit_id)}#tasks`, `${e.tasks.length} 个定理类任务`, "small")
                  : h("span", { class: "muted" }, "—")
              )
            )
          )
        )
      )
    ),
    h("p", { class: "small muted", style: { marginTop: "12px" } }, `共 ${entries.length} 条索引（同一单元可能多节）。`)
  );
}

/* ------------------------------- 关于 ------------------------------- */

export function renderAbout(model, ctx) {
  setTitle("状态与说明");
  const b = ctx.build;
  return pageWrap(
    h(
      "header",
      { class: "page-head" },
      breadcrumb([{ label: "阅读", href: "#/" }, { label: "状态与说明" }]),
      h("p", { class: "eyebrow" }, "构建 · 审批 · 边界"),
      h("h1", { class: "page-title" }, "状态与说明"),
      h("p", { class: "page-sub" }, "这个页面只报告可验证的构建事实，不宣称未实测的功能。")
    ),
    h(
      "div",
      { class: "panel" },
      h("div", { class: "panel-head" }, h("h2", {}, "构建")),
      h(
        "table",
        { class: "table" },
        h(
          "tbody",
          {},
          row("构建 ID", b?.build_id),
          row("内容包", `${b?.package_id} · release ${b?.release}`),
          row("内容 SHA256", b?.content_sha256),
          row("构建时间", formatDate(b?.built_at)),
          row("单元 / 任务 / 目标", `${b?.counts?.units} / ${b?.counts?.tasks} / ${b?.counts?.objectives}`),
          row("审批", `已批准 ${b?.approval_summary?.approved} · 失效 ${b?.approval_summary?.stale} · 未批准 ${b?.approval_summary?.none}`)
        )
      )
    ),
    h(
      "div",
      { class: "panel", style: { marginTop: "18px" } },
      h("div", { class: "panel-head" }, h("h2", {}, "内容边界")),
      h(
        "ul",
        { class: "security-list" },
        h("li", {}, `待审草稿：${b?.draft_units} 个单元、${b?.draft_tasks} 个任务。`),
        h("li", {}, "未审定内容可阅读预览；正式导出需要与 task_id + revision + 内容哈希绑定的审批。"),
        h("li", {}, "缺失正文只显示“尚未撰写”，不生成占位数学内容。"),
        h("li", {}, "开发侧不改写数学正文、不新增任务、不重排证明逻辑。"),
        h("li", {}, "数学问题请用单元页的“报告内容问题”导出 JSON，交给作者处理。")
      )
    ),
    h(
      "div",
      { class: "panel", style: { marginTop: "18px" } },
      h("div", { class: "panel-head" }, h("h2", {}, "同步与隐私")),
      h(
        "ul",
        { class: "security-list" },
        h("li", {}, "公开站点只包含作者正文、候选任务与静态资源；不包含教材扫描件、reference/ 或审批令牌。"),
        h("li", {}, "PAT 仅存在内存；请求限定 api.github.com 与该私有仓库 Contents。"),
        h("li", {}, "选择事件先进入本地 outbox；拉取合并成功后才上传，成功才移除。"),
        h("li", {}, "网页不写复习日志、不运行 FSRS；调度完全由 Anki 负责。")
      )
    ),
    h(
      "div",
      { class: "notice notice-info", style: { marginTop: "18px" } },
      h("p", {}, h("strong", {}, "测试状态。"), "静态站点、导入 CLI、合并算法与浏览器行为有自动化测试；Anki 适配器在隔离集合上验证，未触碰正式集合。真机 GUI 验收（A06）需在 Anki 桌面按文档执行。")
    )
  );
}

function row(k, v) {
  return h("tr", {}, h("th", { style: { width: "180px" } }, k), h("td", { class: "mono" }, v ?? "—"));
}

/* ------------------------------- 未找到 ------------------------------- */

export function renderNotFound(ctx, message) {
  setTitle("未找到");
  return pageWrap(
    h(
      "div",
      { class: "empty" },
      h("h2", {}, "没有这个页面"),
      h("p", {}, message || "链接可能来自旧 ID 或已退役对象。可以尝试搜索，或回到书目。"),
      h(
        "div",
        { class: "hero-actions", style: { justifyContent: "center" } },
        link("#/search", "搜索", "btn btn-primary"),
        link("#/", "回到首页", "btn")
      )
    )
  );
}


export { setUnitTitles };
