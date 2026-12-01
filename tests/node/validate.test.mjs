import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  loadPackage,
  sha256File,
  taskContentHash,
  validatePackage,
} from "../../scripts/lib/validate.mjs";
import { validateSvg } from "../../scripts/lib/svg.mjs";
import { copyContent, makeNextPackage, tempDir, writePackage, CONTENT } from "./helpers.mjs";

test("正式快照通过校验：数量与清单一致", () => {
  const pkg = loadPackage(CONTENT);
  const report = validatePackage(pkg);
  assert.equal(report.ok, true, JSON.stringify(report.errors.slice(0, 3)));
  // 数量断言跟随清单，不再写死具体数字：内容包每导入一批新正文，任务和目标
  // 数都会变，写死会让「内容更新」被误判成「代码回归」。
  assert.equal(report.stats.units, pkg.manifest.counts.units);
  assert.equal(report.stats.tasks, pkg.manifest.counts.tasks);
  assert.equal(report.stats.objectives, pkg.manifest.counts.objectives);
  // 同时保留下限，防止空包或大面积丢内容也能通过。
  assert.ok(report.stats.units >= 94, `单元数 ${report.stats.units}`);
  assert.ok(report.stats.tasks >= 300, `任务数 ${report.stats.tasks}`);
  assert.ok(report.stats.objectives >= 400, `目标数 ${report.stats.objectives}`);
  // draft 计数必须与内容里的 verification_state 对得上。
  // 不断言「一定存在 draft」：作者按批把正文升到 math_checked 是合法状态
  // （manifest.review_policy 已声明这是作者的核验记录，不是发布审批），
  // 断言 >0 会把整批审定误判成代码回归。
  const mathChecked = pkg.content.units.filter((u) => u.verification_state === "math_checked").length;
  assert.equal(
    report.stats.units - report.stats.drafts.units,
    mathChecked,
    `draft 计数 ${report.stats.drafts.units} 与 math_checked 单元数 ${mathChecked} 不一致`
  );
  assert.equal(report.stats.package_id, pkg.manifest.package_id);
});

test("内容 SHA 被篡改时拒绝", () => {
  const dir = tempDir();
  copyContent(dir);
  const file = path.join(dir, "knowledge.json");
  const data = JSON.parse(fs.readFileSync(file, "utf8"));
  data.units[0].title += "（篡改）";
  fs.writeFileSync(file, JSON.stringify(data));
  const report = validatePackage(loadPackage(dir));
  assert.equal(report.ok, false);
  assert.ok(report.errors.some((e) => e.code === "E_SHA"));
});

test("重复单元 ID 被拒绝", () => {
  const { dir, content, manifest } = makeNextPackage();
  content.units.push(structuredClone(content.units[0]));
  writePackage(dir, manifest, content);
  const report = validatePackage(loadPackage(dir));
  assert.equal(report.ok, false);
  assert.ok(report.errors.some((e) => e.code === "E_DUP"));
});

test("任务引用不存在的目标被拒绝", () => {
  const { dir, content, manifest } = makeNextPackage();
  content.tasks[0].objective_ids = ["does.not.exist"];
  writePackage(dir, manifest, content);
  const report = validatePackage(loadPackage(dir));
  assert.equal(report.ok, false);
  assert.ok(report.errors.some((e) => e.code === "E_TASK" && e.message.includes("不存在的目标")));
});

test("manifest 资源路径穿越被拒绝", () => {
  const { dir, manifest } = makeNextPackage();
  manifest.assets = [{ path: "../package.json", sha256: "0".repeat(64) }];
  const pkg = loadPackage(dir);
  pkg.manifest = manifest;
  const report = validatePackage(pkg);
  assert.equal(report.ok, false);
  assert.ok(report.errors.some((e) => e.code === "E_ASSET"));
});

test("恶意 SVG：script / 事件 / foreignObject / 外链", () => {
  const cases = [
    ['<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', "E_SVG_SCRIPT"],
    ['<svg xmlns="http://www.w3.org/2000/svg"><rect onload="x()" /></svg>', "E_SVG_EVENT"],
    ['<svg xmlns="http://www.w3.org/2000/svg"><foreignObject></foreignObject></svg>', "E_SVG_FOREIGNOBJECT"],
    ['<svg xmlns="http://www.w3.org/2000/svg"><image href="https://evil.example/x.png"/></svg>', "E_SVG_TAG"],
    ['<svg xmlns="http://www.w3.org/2000/svg"><a href="#x">ok</a></svg>', "E_SVG_TAG"],
  ];
  for (const [svg, code] of cases) {
    const errors = validateSvg(svg, "test.svg");
    assert.ok(errors.length > 0, svg);
    assert.ok(errors.some((e) => e.code === code), `${code} not in ${JSON.stringify(errors)}`);
  }
  const ok = validateSvg(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><defs><marker id="a"><path d="M0 0L1 1"/></marker></defs><rect width="10" height="10" fill="#fff"/></svg>',
    "ok.svg"
  );
  assert.deepEqual(ok, []);
});

test("内容哈希绑定题面/答案/评分点/提示", () => {
  const task = {
    task_id: "t",
    unit_id: "u",
    kind: "定义",
    question: "q",
    answer: "a",
    grading_points: [{ text: "g" }],
    hints: [{ text: "h", reveals_core: false }],
    assessment_key: "k",
    objective_ids: ["o"],
  };
  const base = taskContentHash(task);
  assert.equal(base, taskContentHash(structuredClone(task)));
  const variants = [
    { ...task, question: "q2" },
    { ...task, answer: "a2" },
    { ...task, grading_points: [{ text: "g2" }] },
    { ...task, hints: [{ text: "h2", reveals_core: false }] },
    { ...task, assessment_key: "k2" },
  ];
  for (const v of variants) assert.notEqual(base, taskContentHash(v));
});
