import assert from "node:assert/strict";
import test from "node:test";
import { loadPackage } from "../../scripts/lib/validate.mjs";
import { buildSearchIndex } from "../../scripts/lib/search-index.mjs";
import { runSearch } from "../../src/js/search.js";
import { buildModel, resolveId } from "../../src/js/model.js";
import { CONTENT } from "./helpers.mjs";

const pkg = loadPackage(CONTENT);
const content = pkg.content;
const index = buildSearchIndex(content, { release: pkg.manifest.release_version });
const model = buildModel(content);

test("搜索：最大无关组命中同名单元", () => {
  const r = runSearch(index, "最大无关组");
  assert.ok(r.units.length > 0);
  // 2026-11-30 内容导入后，《求最大无关组》正文重写，标题直接含这个说法，
  // 因此排在第一的是 rank-groups，而不是旧版排第一的 column-basis。
  assert.equal(model.unitMap.get(r.units[0].unit_id).unit_id, "la.unit.rank-groups");
  const ids = r.units.map((x) => x.unit_id);
  assert.ok(ids.includes("la.unit.column-basis"), ids.slice(0, 5).join(","));
  // 上限只是防「全站命中」的护栏；正文扩写后相关篇目会变多，不要把数字压得太死。
  assert.ok(r.units.length <= 20, `命中 ${r.units.length} 篇`);
});

test("搜索：nullspace 经同义词命中零空间", () => {
  const r = runSearch(index, "nullspace");
  const ids = r.units.map((x) => x.unit_id);
  assert.ok(ids.includes("la.unit.nullspace"), ids.slice(0, 5).join(","));
});

test("搜索：同济定理7 命中基础解系单元", () => {
  const r = runSearch(index, "同济定理7");
  assert.ok(r.units.length >= 1);
  assert.equal(r.units[0].unit_id, "la.unit.kernel-basis");
});

test("搜索：Gram–Schmidt 命中同名单元", () => {
  const r = runSearch(index, "Gram–Schmidt");
  assert.equal(r.units[0].unit_id, "la.unit.gram-schmidt");
});

test("搜索：任务过滤只返回任务文档", () => {
  const r = runSearch(index, "线性相关", "task");
  assert.ok(r.units.length > 0);
  assert.ok(r.units.every((u) => u.best.k === "t"));
});

test("搜索：空查询不返回结果", () => {
  assert.equal(runSearch(index, "").units.length, 0);
});

test("三套导航指向同一 unit_id", () => {
  const unit = model.unitMap.get("la.unit.independence");
  for (const nav of unit.navigation) {
    const list = model.unitsByLocator.get(`${nav.book}|${nav.locator}`);
    assert.ok(list.some((u) => u.unit_id === unit.unit_id), `${nav.book} ${nav.locator}`);
  }
  assert.equal(resolveId(model, "sample.s01").unit.unit_id, "la.unit.independence");
  assert.equal(resolveId(model, "M06.independent").unit.unit_id, "la.unit.independence");
  assert.equal(resolveId(model, "la.task.independence.01").unit.unit_id, "la.unit.independence");
});

test("空 module_id 的导航仍可生成书目路径", () => {
  const withNull = content.units.filter((u) => (u.navigation || []).some((n) => n.module_id == null));
  assert.ok(withNull.length > 0);
  for (const unit of withNull.slice(0, 5)) {
    const book = unit.navigation.find((n) => n.module_id == null)?.book;
    const loc = unit.navigation.find((n) => n.module_id == null)?.locator;
    const list = model.unitsByLocator.get(`${book}|${loc}`);
    assert.ok(list?.some((u) => u.unit_id === unit.unit_id));
    const inBook = model.books[book].chapters.flatMap((c) => c.sections).some((s) => s.units.some((u) => u.unit_id === unit.unit_id));
    assert.ok(inBook, `${unit.unit_id} not in ${book} book tree`);
  }
});

test("尚未撰写的模块节出现在书目中但单元为空", () => {
  // 真实快照的 89 个模块目前都有至少一篇正文，因此用内存中的模块测试空节。
  const clone = structuredClone(content);
  clone.modules.push({ module_id: "la.st.9_9", book: "Strang", locator: "9.9", order: 999, scope: "active" });
  const m2 = buildModel(clone);
  const ch9 = m2.books.Strang.chapters.find((c) => c.key === "9");
  const sec = ch9.sections.find((s) => s.locator === "9.9");
  assert.ok(sec);
  assert.equal(sec.units.length, 0);
  assert.equal(sec.module.scope, "active");
});

test("阅读顺序唯一且可求前后篇", () => {
  const order = model.books.Strang.order.map((u) => u.unit_id);
  assert.equal(new Set(order).size, order.length);
  const nav = model.neighbors(order[3], "Strang");
  assert.equal(nav.prev.unit_id, order[2]);
  assert.equal(nav.next.unit_id, order[4]);
});

test("每个知识 ID 只有一个主归属（模型层）", () => {
  const seen = new Map();
  for (const unit of content.units) {
    for (const kid of unit.primary_knowledge_ids) {
      assert.ok(!seen.has(kid), kid);
      seen.set(kid, unit.unit_id);
    }
  }
  assert.equal(seen.size, content.known_knowledge_ids.length);
});
