#!/usr/bin/env node
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadPackage, taskContentHash } from "./lib/validate.mjs";
import { loadApprovals, resolveApprovals, writeApproval } from "./lib/approvals.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const contentDir = path.join(root, "content");
const approvalFile = path.join(root, "approvals", "approvals.json");

const args = process.argv.slice(2);
const list = args.includes("--list");
const taskIdx = args.indexOf("--task");
const taskId = taskIdx >= 0 ? args[taskIdx + 1] : null;
const confirmIdx = args.indexOf("--confirm-hash");
const confirmHash = confirmIdx >= 0 ? args[confirmIdx + 1] : null;
const yes = args.includes("--yes");
const revoke = args.includes("--revoke");
const byIdx = args.indexOf("--by");
const by = byIdx >= 0 ? args[byIdx + 1] : "user";
const noteIdx = args.indexOf("--note");
const note = noteIdx >= 0 ? args[noteIdx + 1] : null;

const pkg = loadPackage(contentDir);
const { map, problems } = resolveApprovals(pkg.content, approvalFile);

if (list || !taskId) {
  const approved = Object.values(map).filter((a) => a.status === "approved").length;
  const stale = Object.values(map).filter((a) => a.status === "stale").length;
  console.log(`审批清单：${approvalFile}`);
  console.log(`已批准 ${approved} / 失效 ${stale} / 未批准 ${Object.keys(map).length - approved - stale}`);
  if (problems.length) {
    console.log("问题记录：");
    for (const p of problems) console.log(`  [${p.code}] ${p.task_id || ""} ${p.message}`);
  }
  const records = loadApprovals(approvalFile).approvals;
  for (const r of records) {
    const state = map[r.task_id]?.status ?? "orphan";
    console.log(`  ${r.task_id} r${r.revision} ${state} ${r.approved_at || ""}`);
  }
  if (!taskId) {
    console.log("\n查看单个任务：npm run approve -- --task <task_id>");
    console.log("写入审批：npm run approve -- --task <task_id> --confirm-hash <sha256> --yes");
    process.exit(0);
  }
}

const task = pkg.content.tasks.find((t) => t.task_id === taskId);
if (!task) {
  console.error(`任务不存在: ${taskId}`);
  process.exit(1);
}
const unit = pkg.content.units.find((u) => u.unit_id === task.unit_id);
const hash = taskContentHash(task);

if (revoke) {
  if (!yes) {
    console.error("撤销审批需要 --yes");
    process.exit(2);
  }
  const data = loadApprovals(approvalFile);
  data.approvals = data.approvals.filter((r) => r.task_id !== taskId);
  console.log(`已撤销 ${taskId} 的全部审批记录（内容与选择不受影响）。`);
  process.exit(0);
}

console.log(`任务：${task.task_id}`);
console.log(`单元：${task.unit_id} ${unit?.title || ""}`);
console.log(`类型：${task.kind}｜修订：r${task.revision}｜核查标记：${task.verification_state}`);
console.log(`评估键：${task.assessment_key}`);
console.log(`内容哈希：${hash}`);
console.log("\n题面：\n" + task.question);
console.log("\n答案：\n" + task.answer);
console.log("\n评分点：");
for (const g of task.grading_points || []) console.log(`  - ${g.text}`);
console.log("\n提示：");
for (const h of task.hints || []) {
  const text = typeof h === "string" ? h : h.text;
  console.log(`  - ${text}${typeof h === "object" && h.reveals_core ? "（含核心信息）" : ""}`);
}
console.log(`\n当前状态：${map[taskId]?.status || "none"}`);

if (!confirmHash) {
  console.log("\n未写入。确认上述题面、答案与评分点后，使用：");
  console.log(`npm run approve -- --task ${taskId} --confirm-hash ${hash} --yes`);
  process.exit(0);
}
if (confirmHash !== hash) {
  console.error(`确认哈希不匹配：期望 ${hash}，收到 ${confirmHash}。审批未写入。`);
  process.exit(1);
}
if (!yes) {
  console.error("缺少 --yes；审批未写入。");
  process.exit(2);
}

writeApproval(approvalFile, {
  task_id: taskId,
  revision: task.revision,
  task_content_sha256: hash,
  content_release: pkg.manifest.release_version,
  approved_at: new Date().toISOString(),
  approved_by: by,
  approval_id: `ap-${hash.slice(0, 12)}-r${task.revision}`,
  ...(note ? { note } : {}),
});
console.log(`已批准 ${taskId} r${task.revision}。`);
console.log("提醒：任何题面、答案、评分点或提示的改动都会使该审批失效；发布构建会重新校验。");
