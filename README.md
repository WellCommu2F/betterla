# BetterLA Web V1 · 双教材线性代数在线知识库

把作者的线代草稿（94 篇正文 / 376 个候选任务 / 604 个学习目标）做成一个可直接部署到 GitHub Pages 的静态阅读站点，并配一套「选择 → 审批 → 导出 → Anki 储备」的离线链路。

**项目的硬边界**：数学内容全部来自作者的内容包，开发侧不生成、不摘要、不改写任何数学知识。站点只负责渲染、检索、导航、选择记录与导出；`dist/` 里的每个字都能追溯到 `content/knowledge.json` 的某个字段。

当前内容快照：`release 4`，`content_sha256 = 5b33f842e929659992920452167ab78e97c2b26a520859a08f1b5143a654f480`。

---

## 1. 这个仓库能做什么

| 能力 | 状态 | 说明 |
| --- | --- | --- |
| 双教材阅读与导航 | 可用 | Strang / 同济 双目录，章节只取 `modules` + `navigation`，不从公式编号猜测章节 |
| 全文检索 | 可用 | 构建期倒排索引（777 文档 / 19657 词条），支持中英同义词、定理编号、旧知识 ID、CJK 二元组 |
| 数学公式与图示 | 可用 | 自托管 MathJax 3.2.2（无 CDN、无第三方脚本），SVG 走白名单校验 |
| 关联跳转 / 主题索引 / 定理工具 | 可用 | 关联「只供查阅」，跳转不会替你勾选任务 |
| 任务默认未选 | 可用 | 所有 376 个任务默认未选，阅读不会触发勾选 |
| 内容增量导入 | 可用 | `npm run import` 默认预演，输出新增/修订/退役/冲突，`--apply --yes` 才落盘 |
| 逐任务审批绑定 | 可用（当前 0 条） | 审批绑定 `task_id + revision + task_content_sha256`；`approvals/approvals.json` 目前为空，因此**没有任何任务能进入正式导出** |
| 私有仓库同步 | 代码就绪，未在真实账号验证 | 仅 GitHub Contents API，令牌只存在于页面内存；事件因果合并（select/unselect、并发冲突）已在 Node 测试中覆盖 |
| Anki 插件（储备/释出） | 逻辑与界面就绪 | 26 个测试跑在真实临时集合上；真机 GUI（A06）尚未执行 |
| GitHub Pages 部署 | 工作流就绪，未真实上线 | 需要你的仓库与账号，见 `docs/部署说明.md` |

---

## 2. 快速开始

```bash
npm ci                    # 安装依赖（Node ≥ 20.10）
npm run validate          # 只读校验内容包：哈希、身份唯一性、引用完整性、SVG 白名单
npm run build             # 生成 dist/（含 data/content.json、检索索引、MathJax）
npm run preview           # 本地预览 http://127.0.0.1:4173/
```

本地预览要模拟 GitHub Pages 子路径时：

```bash
node scripts/serve.mjs --dir dist --port 4173 --base betterla-web
# 打开 http://127.0.0.1:4173/betterla-web/
```

---

## 3. 常用命令

| 命令 | 作用 |
| --- | --- |
| `npm run validate` | 校验 `content/` 内容包。退出码 0 通过 / 1 有错误 / 2 无法读取 |
| `npm run validate -- content --json` | 同上，输出机器可读报告 |
| `npm run import -- <zip或目录> --dry-run` | 预演内容更新，打印差异与冲突（默认行为，不写盘） |
| `npm run import -- <zip或目录> --apply --yes` | 应用内容更新；自动备份到 `imports/backups/`，归档原包，写 `imports/history.json` |
| `npm run approve -- --task <task_id>` | 显示完整题面、答案、评分点与内容哈希，供你人工确认 |
| `npm run approve -- --task <id> --confirm-hash <sha> --yes` | 写入审批（绑定 revision + 内容哈希） |
| `npm run approve -- --list` / `--revoke --task <id> --yes` | 查看 / 撤销审批 |
| `npm run test:node` | Node 单元与集成测试（68 项） |
| `npm run test:anki` | Anki 适配器测试（31 项，使用真实临时集合 + 安装形态校验） |
| `npm run pack:anki` | 打包 `dist-anki/betterla-importer.ankiaddon`（可双击安装） |
| `npm run install:anki` | 装进本机 `addons21/2026113015`，保留已有配置，不碰其它插件 |
| `npm run test:browser` | 先构建再跑 Playwright 端到端（桌面 + 移动端） |
| `npm run test:all` | 以上三套全跑 |
| `npm run verify` | 校验 → 构建 → Node 测试（提交前最小检查） |

---

## 4. 内容更新流程（不碰正文的自动化）

```bash
# 1. 作者给新包后，先看差异
npm run import -- ../../线代在线知识库_新包.zip --dry-run

# 2. 确认无误再应用（会先备份 content/ 与 manifest）
npm run import -- ../../线代在线知识库_新包.zip --apply --yes

# 3. 逐篇/逐任务审批：审批绑定题面+答案+评分点的哈希
npm run approve -- --task la.task.independence.01

# 4. 重新构建
npm run build
```

`import` 的冲突码（出现即拒绝应用）：`C_TASK_SEMANTICS`（assessment_key 变更）、`C_REVISION_REQUIRED`（改了题面但没升 revision）、`C_UNIT_REMOVED` / `C_TASK_REMOVED`、`C_ALIAS_REMOVED` / `C_ALIAS_RETARGETED`、`C_RETIRE_TARGET`、`C_RELEASE_ORDER`。

---

## 5. 目录结构

```
content/           作者快照（manifest.json + knowledge.json + media/），只由 import 改写
approvals/         审批清单（绑定 revision 与内容哈希）
src/               站点源码（index.html / styles / js 模块，无构建框架）
scripts/           validate / import / approve / build / serve / test-anki
tests/node/        Node 测试（校验、差异、合并、检索导航、导出、同步、导入）
tests/browser/     Playwright 端到端（阅读、检索、选择、外壳、截图证据）
anki-addon/        Anki 插件（core.py 纯逻辑 / gui.py 界面 / config.json / tests）
docs/              部署、安全、验收对照、内容问题反馈
dist/              构建产物（不入库；CI 里生成后发布）
```

---

## 6. 版本兼容

- **Node**：≥ 20.10（`node:test`、ESM、`structuredClone`）；构建与测试在 Node 22.22 上通过。
- **Anki**：26.9.4（Python 3.13、PyQt6）。`anki-addon/betterla_importer/core.py` 只用稳定 API：`col.models.*`、`col.add_note`、`col.update_note`、`col.sched.suspend_cards/unsuspend_cards`、`col.find_notes`。Anki 2.1.60+ 的同类 API 语义一致，但更老的版本（`col.models.new_note` 时代）需要改一行。
- **MathJax**：3.2.2，`tex-svg.js` 自托管，离线可用。
- **浏览器**：正文内查找用到 CSS Custom Highlight API（Chrome/Edge 105+、Safari 17.2+、Firefox 140+）；不支持时该按钮不会高亮，但正文阅读与数学公式完全不受影响。
- **无 JavaScript 时**：站点不渲染正文（内容本身是静态 JSON，可直接下载），页面会显示明确提示。

---

## 7. 测试证据

| 套件 | 数量 | 覆盖 |
| --- | --- | --- |
| `npm run test:node` | 68 | 内容逐字段保真、包校验、差异与冲突码、事件因果合并、检索与导航、导出阻断、GitHub 同步（mock fetch）、增量导入、安全基线（CSP/令牌/无第三方脚本） |
| `npm run test:anki` | 26 | 哈希与 JS 实现逐字节一致、A01–A05、注册表丢失恢复、退役、Mute、每日额度、回执脱敏、GUI 离线冒烟 |
| `npm run test:browser` | 78 通过 / 4 跳过（桌面 + 移动端共 82 例） | 阅读路径、公式/图/折叠、复制公式、关联跳转、检索精度、选择持久化与导出阻断、双设备同步与权限错误、主题、键盘、移动端溢出与点击目标 |

截图证据在 `test-results/screenshots/`（构建后运行 `npm run test:browser` 生成）。

---

## 8. 已知未完成项

1. **未真实部署到 GitHub Pages**：本环境没有你的仓库凭据，工作流只做了本地等价验证（子路径 + 静态产物）。
2. **未对真实私有仓库跑通同步往返**：`src/js/sync.js` 的读写、409/422 重试、合并逻辑由 mock fetch 测试覆盖；真实 token 权限、私有仓库分支保护未验证。
3. **未在真实 Anki 桌面执行 A06**：插件界面用 Qt offscreen 冒烟测试覆盖了按钮接线与预览渲染，正反面排版、MathJax 在卡片里的表现、多设备同步后的状态需要你实机确认。
4. **默认没有任何已批准任务**：这不是缺陷，是合同要求——必须逐任务人工审批后才会进入正式复习。

数学内容层面的问题（缺结构化定理字段、目标未被任务引用等）单独汇总在 `docs/内容问题反馈.md`，我没有改动任何正文。

---

## 9. 文档索引

- `docs/部署说明.md` — GitHub Pages 部署、私有仓库初始化、PAT 最小权限、回滚
- `docs/Anki插件安装与使用.md` — 安装路径、设置项、状态机、释出额度、回执
- `docs/安全与隐私.md` — 令牌处理、CSP、数据边界
- `docs/验收对照.md` — 03_验收清单 A01–A07 的逐项对照与证据
- `docs/内容问题反馈.md` — 交给作者的数学内容问题清单
