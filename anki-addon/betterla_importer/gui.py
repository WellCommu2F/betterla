"""BetterLA 选择导入 — 对话框与菜单注册（需要 Anki 运行时）。

设计要点：
- 预览与导入是两步：先 build_plan 生成计划并在表格里如实展示，再确认写入。
  被阻止（未审批 / 语义变化 / 版本降级）的任务不会静默跳过，一律列在预览里。
- 注册表与回执都是本地文件；回执不含调度、分数、数据库 ID。
- 所有耗时动作都用 QProgressDialog 包裹，避免导入中界面假死。
"""

from __future__ import annotations

import json
import os

from aqt import mw
from aqt.qt import *  # noqa: F401,F403 - Anki 统一从 aqt.qt 暴露 Qt 组件
from aqt.utils import askUser, showInfo, showWarning, tooltip

from . import core

ADDON_MODULE = __name__.rsplit(".", 1)[0] if "." in __name__ else __name__
LAST_DIR_KEY = "last_dir"


# ---------------------------------------------------------------- config ----

def get_config() -> dict:
    conf = mw.addonManager.getConfig(ADDON_MODULE) or {}
    merged = {**core.DEFAULT_SETTINGS, **conf}
    merged["daily_release"] = int(merged.get("daily_release") or 0)
    return merged


def save_config(values: dict) -> None:
    conf = mw.addonManager.getConfig(ADDON_MODULE) or {}
    conf.update(values)
    mw.addonManager.writeConfig(ADDON_MODULE, conf)


def registry_path() -> str:
    folder = os.path.join(os.path.dirname(mw.col.path), "betterla")
    return os.path.join(folder, "registry.json")


def load_registry() -> dict:
    return core.load_registry(registry_path())


def save_registry(registry: dict) -> None:
    core.save_registry(registry_path(), registry)


# ------------------------------------------------------------------ gui ----

class ImportDialog(QDialog):
    def __init__(self, parent=None):
        super().__init__(parent or mw)
        self.setWindowTitle("BetterLA 选择导入")
        self.setMinimumWidth(860)
        self.config = get_config()
        self.registry = load_registry()
        self.content_package = None  # core.load_content_package 的返回值
        self.selection = None
        self.plan = None
        self.last_plan = None
        self.last_result = None
        self._build_ui()
        self._restore_paths()
        self._refresh_counts()

    # -- layout ------------------------------------------------------------

    def _build_ui(self) -> None:
        layout = QVBoxLayout(self)
        layout.setSpacing(10)

        form = QFormLayout()
        form.setLabelAlignment(Qt.AlignmentFlag.AlignRight)

        self.content_edit = QLineEdit()
        self.content_edit.setPlaceholderText("knowledge.json 或内容包 .zip")
        content_row = QHBoxLayout()
        content_row.addWidget(self.content_edit, 1)
        content_row.addWidget(self._button("选择…", self._pick_content))
        content_wrap = QWidget()
        content_wrap.setLayout(content_row)
        form.addRow("内容包", content_wrap)

        self.selection_edit = QLineEdit()
        self.selection_edit.setPlaceholderText("网站导出的 betterla-selection.json")
        selection_row = QHBoxLayout()
        selection_row.addWidget(self.selection_edit, 1)
        selection_row.addWidget(self._button("选择…", self._pick_selection))
        selection_wrap = QWidget()
        selection_wrap.setLayout(selection_row)
        form.addRow("选择集", selection_wrap)
        layout.addLayout(form)

        self.summary = QLabel("尚未载入内容包与选择集。")
        self.summary.setWordWrap(True)
        self.summary.setStyleSheet("color: palette(mid);")
        layout.addWidget(self.summary)

        self.preview = QTextBrowser()
        self.preview.setMinimumHeight(260)
        self.preview.setOpenExternalLinks(False)
        self.preview.setHtml(
            "<p>先选择内容包与选择集，然后点「预览」。预览不会修改集合。</p>"
        )
        layout.addWidget(self.preview, 1)

        options = QHBoxLayout()
        self.qa_check = QCheckBox("允许 QA 隔离导入")
        self.qa_check.setToolTip("仅用于测试；QA 任务进入独立牌组，不得当作正式复习内容。")
        self.qa_check.setChecked(bool(self.config.get("allow_qa")))
        options.addWidget(self.qa_check)
        options.addSpacing(12)
        options.addWidget(QLabel("每日释出"))
        self.daily_spin = QSpinBox()
        self.daily_spin.setRange(0, 200)
        self.daily_spin.setValue(int(self.config.get("daily_release") or 0))
        self.daily_spin.setToolTip("0 表示不自动释出；释出按任务计数，不按知识点。")
        options.addWidget(self.daily_spin)
        options.addSpacing(12)
        options.addWidget(QLabel("站点地址"))
        self.site_edit = QLineEdit(str(self.config.get("site_url") or ""))
        self.site_edit.setPlaceholderText("https://<user>.github.io/betterla-web/（可留空）")
        options.addWidget(self.site_edit, 1)
        layout.addLayout(options)

        self.log = QPlainTextEdit()
        self.log.setReadOnly(True)
        self.log.setMaximumHeight(90)
        self.log.setPlaceholderText("操作记录")
        layout.addWidget(self.log)

        buttons = QHBoxLayout()
        self.preview_btn = self._button("预览", self._on_preview)
        self.import_btn = self._button("导入", self._on_import)
        self.import_btn.setEnabled(False)
        self.release_btn = self._button("释出储备…", self._on_release)
        self.receipt_btn = self._button("导出回执", self._on_export_receipt)
        self.receipt_btn.setEnabled(False)
        self.mute_btn = self._button("Mute / 解除…", self._on_mute)
        close_btn = self._button("关闭", self.reject)
        buttons.addWidget(self.preview_btn)
        buttons.addWidget(self.import_btn)
        buttons.addSpacing(8)
        buttons.addWidget(self.release_btn)
        buttons.addWidget(self.mute_btn)
        buttons.addWidget(self.receipt_btn)
        buttons.addStretch(1)
        buttons.addWidget(close_btn)
        layout.addLayout(buttons)

    def _button(self, text: str, slot) -> QPushButton:
        btn = QPushButton(text)
        btn.clicked.connect(slot)
        return btn

    def _restore_paths(self) -> None:
        conf = mw.addonManager.getConfig(ADDON_MODULE) or {}
        if conf.get("content_path"):
            self.content_edit.setText(conf["content_path"])
        if conf.get("selection_path"):
            self.selection_edit.setText(conf["selection_path"])

    def _remember_paths(self) -> None:
        save_config(
            {
                "content_path": self.content_edit.text().strip(),
                "selection_path": self.selection_edit.text().strip(),
                "allow_qa": self.qa_check.isChecked(),
                "daily_release": int(self.daily_spin.value()),
                "site_url": self.site_edit.text().strip(),
            }
        )

    # -- helpers -----------------------------------------------------------

    def _note(self, text: str) -> None:
        self.log.appendPlainText(text)

    def _pick_content(self) -> None:
        path, _ = QFileDialog.getOpenFileName(
            self, "选择内容包", self._start_dir(), "内容包 (*.json *.zip);;所有文件 (*)"
        )
        if path:
            self.content_edit.setText(path)

    def _pick_selection(self) -> None:
        path, _ = QFileDialog.getOpenFileName(
            self, "选择选择集", self._start_dir(), "选择集 (*.json);;所有文件 (*)"
        )
        if path:
            self.selection_edit.setText(path)

    def _start_dir(self) -> str:
        conf = mw.addonManager.getConfig(ADDON_MODULE) or {}
        return conf.get(LAST_DIR_KEY) or QStandardPaths.writableLocation(
            QStandardPaths.StandardLocation.DownloadLocation
        )

    def _load(self) -> bool:
        content_path = self.content_edit.text().strip()
        selection_path = self.selection_edit.text().strip()
        if not content_path or not os.path.exists(content_path):
            showWarning("请选择有效的内容包文件。", parent=self)
            return False
        if not selection_path or not os.path.exists(selection_path):
            showWarning("请选择有效的选择集文件。", parent=self)
            return False
        try:
            self.content_package = core.load_content_package(content_path)
        except Exception as exc:
            showWarning(f"内容包读取失败：{exc}", parent=self)
            return False
        try:
            selection = core.load_json(selection_path)
        except Exception as exc:
            showWarning(f"选择集读取失败：{exc}", parent=self)
            return False
        errors = core.validate_selection(selection, self.content_package["content_sha256"])
        if errors:
            showWarning("选择集不可用：\n\n" + "\n".join(f"· {e}" for e in errors), parent=self)
            self.selection = None
            self.import_btn.setEnabled(False)
            return False
        self.selection = selection
        save_config({LAST_DIR_KEY: os.path.dirname(selection_path)})
        conf = mw.addonManager.getConfig(ADDON_MODULE) or {}
        conf.setdefault("content_path", content_path)
        mw.addonManager.writeConfig(ADDON_MODULE, {**conf, "content_path": content_path})
        return True

    def _settings(self) -> dict:
        return {
            **get_config(),
            "daily_release": int(self.daily_spin.value()),
            "allow_qa": self.qa_check.isChecked(),
            "site_url": self.site_edit.text().strip(),
        }

    def _refresh_counts(self) -> None:
        entries = len(self.registry.get("entries", {}))
        reserve = sum(1 for e in self.registry.get("entries", {}).values() if e.get("state") == "reserve")
        self.summary.setText(
            f"注册表：{entries} 条任务记录，其中储备 {reserve} 条 · "
            f"今日已释出 {self.registry.get('released_today', 0)} 条"
        )

    # -- actions -----------------------------------------------------------

    def _on_preview(self) -> None:
        if not self._load():
            return
        content = self.content_package["content"]
        settings = self._settings()
        self.plan = core.build_plan(
            mw.col, content, self.selection, self.registry, settings, allow_qa=settings["allow_qa"]
        )
        self.preview.setHtml(core.preview_html(content, self.plan))
        blocked = self.plan.get("blocked")
        self.import_btn.setEnabled(not self.plan.get("errors") and bool(self.plan.get("items")))
        summary = " · ".join(f"{k} {v}" for k, v in self.plan.get("summary", {}).items())
        self._note(f"预览：{summary or '无动作'}" + ("（含被阻止项）" if blocked else ""))
        self._refresh_counts()

    def _on_import(self) -> None:
        if self.plan is None:
            self._on_preview()
            if self.plan is None:
                return
        if self.plan.get("errors"):
            showWarning("计划存在错误，已停止导入：\n\n" + "\n".join(self.plan["errors"]), parent=self)
            return
        content = self.content_package["content"]
        settings = self._settings()
        actionable = [i for i in self.plan["items"] if i["action"] not in ("skip", "noop")]
        if not actionable:
            showInfo("没有需要写入的变更。", parent=self)
            return
        lines = "\n".join(
            f"· {i['task_id']}：{i['action']}（{i.get('reason') or '—'}）" for i in actionable[:20]
        )
        more = "" if len(actionable) <= 20 else f"\n…共 {len(actionable)} 项"
        if self.plan.get("qa"):
            lines = "【QA 隔离文件】本次写入进入隔离牌组，不作为正式复习内容。\n" + lines
        if not askUser(
            f"即将写入 {len(actionable)} 项变更：\n\n{lines}{more}\n\n"
            "同一 TaskID 会复用原卡片并保留调度，不会删除任何笔记。继续？",
            parent=self,
        ):
            return

        progress = QProgressDialog("正在写入…", None, 0, len(actionable), self)
        progress.setWindowModality(Qt.WindowModality.WindowModal)
        progress.setMinimumDuration(0)

        def on_progress(task_id: str) -> None:
            progress.setLabelText(f"正在处理 {task_id}")
            progress.setValue(progress.value() + 1)
            QApplication.processEvents()

        try:
            self.last_result = core.apply_plan(
                mw.col, content, self.plan, self.registry, settings, progress=on_progress
            )
        finally:
            progress.close()

        save_registry(self.registry)
        counts = {}
        for row in self.last_result["results"]:
            counts[row["result"]] = counts.get(row["result"], 0) + 1
        self._note("导入完成：" + " · ".join(f"{k} {v}" for k, v in counts.items()))
        self.last_plan = self.plan
        self.receipt_btn.setEnabled(True)
        self._refresh_counts()
        self.plan = None
        self.import_btn.setEnabled(False)
        tooltip("BetterLA 导入完成")
        mw.reset()

    def _on_release(self) -> None:
        settings = self._settings()
        quota_default = int(settings.get("daily_release") or 0) or 10
        count, ok = QInputDialog.getInt(
            self,
            "释出储备任务",
            "本次最多释出多少个任务？\n（按任务计数；手动暂停或 Mute 的任务不会被释出）",
            quota_default,
            1,
            200,
        )
        if not ok:
            return
        released = core.release_reserve(mw.col, self.registry, int(count), settings)
        save_registry(self.registry)
        if not released:
            showInfo("没有可释出的储备任务（可能已达每日额度或全部被其他原因暂停）。", parent=self)
        else:
            detail = "\n".join(f"· {r['task_id']}：{r['result']}" for r in released)
            showInfo(f"已处理 {len(released)} 个任务：\n\n{detail}", parent=self)
        self._note(f"释出：{len(released)} 个任务")
        self._refresh_counts()
        mw.reset()

    def _on_export_receipt(self) -> None:
        if self.last_result is None or self.last_plan is None:
            showWarning("请先完成一次导入，再导出对应回执。", parent=self)
            return
        receipt = core.build_receipt(
            self.last_plan,
            self.last_result,
            self.registry,
            self.content_package["content_sha256"],
            self.selection.get("content_release"),
        )
        path, _ = QFileDialog.getSaveFileName(
            self, "保存回执", os.path.join(self._start_dir(), "betterla-ack.json"), "回执 (*.json)"
        )
        if not path:
            return
        with open(path, "w", encoding="utf-8") as f:
            json.dump(receipt, f, ensure_ascii=False, indent=2)
            f.write("\n")
        self._note(f"回执已保存：{path}")
        showInfo("回执已保存；请回网站「选择集」页导入该文件以标记已接收。", parent=self)

    def _on_mute(self) -> None:
        entries = self.registry.get("entries", {})
        if not entries:
            showInfo("注册表为空，没有可操作的任务。", parent=self)
            return
        items = sorted(entries)
        task_id, ok = QInputDialog.getItem(
            self, "Mute / 解除 Mute", "选择任务（Mute 后不会被自动释出）：", items, 0, True
        )
        if not ok or not task_id:
            return
        entry = entries.get(task_id)
        muted = core.MUTE in entry.get("reasons", [])
        action = "解除 Mute" if muted else "Mute"
        if not askUser(f"对 {task_id} 执行「{action}」？", parent=self):
            return
        try:
            core.set_mute(mw.col, self.registry, task_id, not muted)
        except Exception as exc:
            showWarning(f"操作失败：{exc}", parent=self)
            return
        save_registry(self.registry)
        self._note(f"{task_id}：{action} 完成")
        self._refresh_counts()
        mw.reset()


# ------------------------------------------------------------- bootstrap ----

_dialog = None


def open_dialog() -> None:
    global _dialog
    if mw.col is None:
        showWarning("请先打开一个用户配置（profile）再使用该插件。")
        return
    _dialog = ImportDialog(mw)
    _dialog.exec()
    _dialog = None


def auto_release_on_start() -> None:
    """配置开启 auto_release 时，启动后按每日额度释出一批储备任务。"""
    conf = get_config()
    if not conf.get("auto_release") or int(conf.get("daily_release") or 0) <= 0:
        return
    if mw.col is None:
        return
    registry = load_registry()
    released = core.release_reserve(mw.col, registry, int(conf["daily_release"]), conf)
    if released:
        save_registry(registry)
        tooltip(f"BetterLA：今日已释出 {len(released)} 个储备任务")
        mw.reset()


def setup() -> None:
    action = QAction("BetterLA 选择导入…", mw)
    action.triggered.connect(open_dialog)
    mw.form.menuTools.addAction(action)
    from aqt import gui_hooks

    gui_hooks.main_window_did_init.append(auto_release_on_start)
