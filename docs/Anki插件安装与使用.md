# Anki 插件：安装与使用

插件目录：`anki-addon/betterla_importer/`

```
__init__.py       Anki 入口（菜单注册、启动时可选自动释出）
core.py           纯逻辑：计划、写入、释出、Mute、回执（不 import aqt，可单测）
gui.py            对话框：预览 → 确认 → 导入 → 回执
config.json       默认配置（Anki 会以此为模板）
tests/            test_importer.py（A01–A05）、test_gui_smoke.py（Qt offscreen）
```

---

## 1. 安装

### 方式 A：一条命令（推荐）

```bash
npm run install:anki            # 装到本机 addons21/2026113015，保留已有配置
npm run install:anki -- --id 1234567890   # 换一个目录名，避免与将来的 AnkiWeb 插件撞号
node scripts/install-anki.mjs --print      # 只打印安装路径，先看清楚再装
```

脚本只会写 `addons21/<id>/` 这一个子目录：覆盖 4 个代码文件，保留你已有的 `config.json`（路径、日额度）与启用/禁用状态，不碰其它插件目录。设置 `ANKI_ADDONS=/path/to/addons21` 可以指定非默认位置。

### 方式 B：双击 `.ankiaddon`

```bash
npm run pack:anki               # 产出 dist-anki/betterla-importer.ankiaddon
```

在文件管理器里双击该文件，Anki 会询问是否安装。包内是扁平结构（`__init__.py` 在压缩包根目录），Anki 才能识别。

### 方式 C：手工复制

1. 打开 Anki → **工具 → 插件 → 查看文件**（会打开 `addons21` 目录）。
2. 把整个 `betterla_importer` 文件夹复制进去，得到 `<profile>/addons21/betterla_importer/__init__.py`。
3. 重启 Anki。菜单出现 **工具 → BetterLA 选择导入…** 即安装成功。

> 三种方式的差别只在目录名：`addons21/<目录名>/` 就是 Anki 眼里的「插件包名」，相对导入与 `addonManager.getConfig()` 都按这个名字走，所以**升级时不要改目录名**，否则配置与注册表会读不到。

> 升级插件时不要删除同目录下的 `registry.json`——它记录 TaskID ↔ note/card 身份，丢了会触发「注册表丢失恢复」路径（能靠 TaskID 认领回已有卡片，但会多一次全文扫描）。

> 若集合里已存在同名模板 `BetterLA 任务` 但字段对不上（例如你自己建过同名模板），插件会报 `notetype_field_mismatch` 并停下，而不是就地改字段。改 `model_name` 换个名字即可。

**首次使用前请备份集合**（Anki → 文件 → 导出 → 包含调度信息的 `.colpkg`）。插件不会删除任何笔记，但备份是唯一可靠的后悔药。

---

## 2. 设置

设置来自 `config.json`，可在 Anki 里 **工具 → 插件 → BetterLA → 配置** 修改（也可在对话框里改，保存时写回）。

| 键 | 默认 | 含义 |
| --- | --- | --- |
| `site_url` | `""` | 站点地址。填了以后，卡片背面会出现「先在网站阅读：<单元标题>」及关联链接；留空则只显示纯文本 |
| `daily_release` | `0` | 每日最多释出多少个**任务**（不是知识点）。0 表示不自动释出 |
| `auto_release` | `false` | 打开 Anki 时按每日额度自动释出一批 |
| `allow_qa` | `false` | 是否允许导入 `qa: true` 的隔离文件。**默认关闭**，QA 卡片进独立牌组 |
| `content_path` / `selection_path` | `""` | 上次使用的内容包与选择集路径，仅用于回填 |
| `last_dir` | `""` | 文件对话框的起始目录 |

牌组与笔记类型名称固定在 `core.py`：`BetterLA 线代` / `BetterLA 任务`（QA 为 `BetterLA QA（隔离）`）。改名会让插件找不到自己的卡片，不建议修改。

---

## 3. 使用流程

1. 在网站 `#/selection` 页导出 `betterla-selection-r4-YYYY-MM-DD.json`（正式导出要求每个选中任务都已审批）。
2. Anki → 工具 → **BetterLA 选择导入…**
3. 选内容包（`knowledge.json` 或含 `manifest.json` 的 ZIP；插件会校验 `content_sha256`）与选择集。
4. 点 **预览**：表格逐条列出 `create / update / noop / unselect_* / skip / retire` 与原因；被阻止的任务会红字标出，导入不会静默跳过。
5. 点 **导入**：确认框列出将写入的变更（含 QA 警告）→ 写入 → 注册表落盘 → 「导出回执」按钮变为可用。
6. **导出回执**：生成 `betterla-ack.json`，回网站的「选择集」页导入，任务状态变为「已入储备」。

### 卡片长什么样

- 正面：`Kind · r<revision>`、题面、可折叠提示、单元标题。
- 背面：答案、评分点列表、来源（原书位置）、「先在网站阅读」与关联链接、任务 ID 与修订号。
- 卡片标题里明确写着「只在网站选择；调度由 Anki 负责」——插件不会替你改调度。

---

## 4. 状态机（重要）

网站侧状态：`unselected`（默认）/ `selected_pending` / `conflict` / `acknowledged`（有回执）。
Anki 侧状态：`not_created` / `reserve` / `released` / `muted` / `retired`。

**暂停原因是集合，不是布尔值。** 一条记录可以同时有 `reserve`、`user_manual`、`mute`、`scope`、`retirement`、`external_change`。

- 新建卡片必然是 `reserve`：建卡后立即 `suspend_cards`，不写任何复习记录，不设到期日。
- **释出只移除 `reserve` 这一个原因**。只要还有别的原因（手动暂停、Mute、范围外、退役、检测到外部改动），卡片保持暂停。
- 已释出（`queue != -1`）的卡片，取消选择时**不会被自动暂停**（`unselect_keep`）。
- 内容更新是**原地更新字段**：note id、guid、card id、`due`/`ivl`/`type`/`reps`/`lapses` 全部不动，`revlog` 不新增。
- `assessment_key` 变化视为语义改变：插件拒绝原地改写，要求作者用新 `task_id`（`skip` + 阻止）。
- 作者退役的任务：保留卡片，追加 `betterla::retired` 标签并暂停（`retire`），不删除。

---

## 5. 释出与 Mute

- 「释出储备…」按任务计数，受 `daily_release` 每日额度约束；额度跨零点重置（`release_date` 记日期）。
- 释出前会检查卡片 `mod` 是否被外部改动：
  - 卡片已不在暂停（你自己放开或复习过）→ 记为 `released`，不会再被自动暂停；
  - 仍暂停但 `mod` 变了（你手动暂停/编辑过）→ 记 `external_change`，保持暂停，不自动恢复。
- 带 `betterla::mute` 标签或 `mute` 原因的任务永远不会被自动释出。
- 「Mute / 解除…」手动切换；解除时若卡片仍暂停则回到 `reserve`，否则回到 `released`。

---

## 6. 回执里有什么

```json
{
  "format": "betterla-ack",
  "schema_version": 1,
  "collection_id": "…",
  "content_release": 4,
  "content_sha256": "…",
  "acks": [{ "event_id": "…", "task_id": "…", "revision": 1, "result": "created" }]
}
```

**只有**导入结果的确认。不含 note id、card id、调度字段、分数、`ease`、任何令牌或个人信息（有测试断言这一点）。

---

## 7. 常见问题

| 现象 | 原因 / 处理 |
| --- | --- |
| 预览全是 `skip`，原因「未获得审批」 | 网站里该任务还没审批。用 `npm run approve` 逐条审批后重新导出 |
| 「选择集不可用：内容哈希与当前内容包不一致」 | 选择集与内容包不是同一 release。重新导出，或换用对应版本的内容包 |
| 「注册表指向的笔记已不存在」 | 你在 Anki 里删过卡片。插件不会在未确认时重建；先人工确认，再删掉 `registry.json` 里该条记录重新导入 |
| 导入后卡片没出现 | 大概率进了 QA 牌组，或筛选器只显示到期卡片。检查牌组与「卡片浏览器」里的 `betterla` 标签 |
| 卡片数学公式不渲染 | Anki 桌面默认支持 MathJax；若你在卡片模板里禁用过，恢复默认模板 |
| 想彻底移除 | 删除 `addons21/betterla_importer` 与牌组即可；卡片本身不会被自动删除 |

---

## 8. 版本兼容

在 **Anki 26.9.4 / Python 3.13 / PyQt6** 上编写并测试。用到的 API：

`col.models.by_name/new/add_field/new_field/new_template/add_template/add`、`col.new_note`、`col.add_note`、`col.update_note`、`col.get_note`、`col.find_notes`、`col.get_card`、`col.sched.suspend_cards/unsuspend_cards`、`mw.addonManager.getConfig/writeConfig`、`mw.form.menuTools`、`gui_hooks.main_window_did_init`。

- Anki 2.1.50–2.1.65 的 `new_note` 在 `col.models` 上而不是 `col` 上；`core.py` 里只有一处调用，迁移时改一行即可（`_create_note` 一行）。
- 更老的 2.1.4x（PyQt5、`aqt.qt` 仍可用）需要把 `col.get_note`/`find_notes` 换成旧版 API，不建议。

---

## 9. 如何跑插件测试

```bash
npm run test:anki
# 等价于：
ANKI_HOME="D:/Anki" node scripts/test-anki.mjs
```

脚本会自动拼出 `PYTHONPATH`（`app_packages` + pywin32 的 `win32`/`win32/lib`/`pythonwin`），用 `QT_QPA_PLATFORM=offscreen` 跑 Qt 冒烟测试。每个用例都在临时目录创建一次性集合，**不会打开你的真实牌组**。

测试对照：`test_importer.py` 覆盖 A01–A05 与哈希一致性；`test_gui_smoke.py` 覆盖对话框接线（预览渲染、阻止项提示、QA 隔离、回执落盘、Mute 不被释出、错误路径不崩）。
