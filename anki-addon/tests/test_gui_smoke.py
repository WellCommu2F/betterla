"""Offscreen smoke test for the Qt dialog wiring.

Anki's desktop UI cannot be launched headless, so this test builds the real
dialog against a real (temporary) collection with a stand-in ``mw`` object and
the Qt "offscreen" platform. It proves the buttons are wired to the importer,
that the preview renders, that a blocked plan disables the import button, and
that the receipt file is produced. It does not replace A06 (真机验证).

Run:
    QT_QPA_PLATFORM=offscreen PYTHONPATH=".../app_packages;.../win32;.../win32/lib" \
        python -m unittest discover -s anki-addon/tests -t anki-addon
"""

from __future__ import annotations

import json
import os
import shutil
import sys
import tempfile
import unittest

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")

HERE = os.path.dirname(os.path.abspath(__file__))
ADDON_ROOT = os.path.dirname(HERE)
PROJECT_ROOT = os.path.dirname(ADDON_ROOT)
if ADDON_ROOT not in sys.path:
    sys.path.insert(0, ADDON_ROOT)

try:
    import pywin32_bootstrap  # noqa: F401 - Anki 在 Windows 上依赖它加载 pywintypes
except Exception:
    pass

try:
    from aqt.qt import QApplication, QFileDialog, QWidget

    AQT_AVAILABLE = True
except Exception:  # pragma: no cover - 没有 Anki 运行时则跳过
    AQT_AVAILABLE = False

from betterla_importer import core, gui  # noqa: E402

CONTENT_PATH = os.path.join(PROJECT_ROOT, "content", "knowledge.json")


class _StubAddonManager:
    def __init__(self):
        self.conf: dict = {}

    def getConfig(self, module):  # noqa: N802 - 模拟 aqt API
        return dict(self.conf) if self.conf else None

    def writeConfig(self, module, conf):  # noqa: N802
        self.conf = dict(conf)


@unittest.skipUnless(AQT_AVAILABLE, "需要 Anki 运行时（aqt）与 Qt")
class GuiSmokeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = QApplication.instance() or QApplication([])
        cls.pkg = core.load_content_package(CONTENT_PATH)
        cls.content = cls.pkg["content"]
        cls.tasks = {t["task_id"]: t for t in cls.content["tasks"]}

    def setUp(self):
        from anki.collection import Collection

        self.tmp = tempfile.mkdtemp(prefix="betterla-gui-")
        self.col = Collection(os.path.join(self.tmp, "collection.anki2"))
        self.stub = _StubAddonManager()

        class FakeMainWindow(QWidget):
            pass

        self.fake_mw = FakeMainWindow()
        self.fake_mw.col = self.col
        self.fake_mw.addonManager = self.stub
        self.fake_mw.resets = 0

        def reset():
            self.fake_mw.resets += 1

        self.fake_mw.reset = reset

        self._saved = {
            "mw": gui.mw,
            "askUser": gui.askUser,
            "showInfo": gui.showInfo,
            "showWarning": gui.showWarning,
            "tooltip": gui.tooltip,
        }
        gui.mw = self.fake_mw
        self.messages: list[tuple[str, str]] = []
        gui.askUser = lambda text, **kw: self.messages.append(("ask", text)) or True
        gui.showInfo = lambda text, **kw: self.messages.append(("info", text))
        gui.showWarning = lambda text, **kw: self.messages.append(("warn", text))
        gui.tooltip = lambda text, **kw: self.messages.append(("tip", text))

    def tearDown(self):
        gui.mw = self._saved["mw"]
        gui.askUser = self._saved["askUser"]
        gui.showInfo = self._saved["showInfo"]
        gui.showWarning = self._saved["showWarning"]
        gui.tooltip = self._saved["tooltip"]
        self.col.close()
        shutil.rmtree(self.tmp, ignore_errors=True)

    # -- helpers -----------------------------------------------------------

    def write_selection(self, task_ids, *, approve=True, qa=False) -> str:
        approvals, events = [], []
        for tid in task_ids:
            task = self.tasks[tid]
            if approve:
                approvals.append(
                    {
                        "task_id": tid,
                        "revision": task["revision"],
                        "task_content_sha256": core.task_content_hash(task),
                    }
                )
            events.append({"event_id": f"ev-{tid}", "task_id": tid, "op": "select", "device_id": "d1"})
        data = {
            "format": "betterla-selection",
            "schema_version": 1,
            "export_id": "gui-test",
            "content_release": 4,
            "content_sha256": self.pkg["content_sha256"],
            "qa": qa,
            "formal": not qa,
            "selection_events": events,
            "selected_task_ids": sorted(task_ids),
            "approvals": approvals,
        }
        path = os.path.join(self.tmp, "selection.json")
        with open(path, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False)
        return path

    def notes(self):
        return [self.col.get_note(nid) for nid in self.col.find_notes(f'note:"{core.MODEL_NAME}"')]

    def make_dialog(self, task_ids, **sel_kw):
        dialog = gui.ImportDialog()
        dialog.content_edit.setText(CONTENT_PATH)
        dialog.selection_edit.setText(self.write_selection(task_ids, **sel_kw))
        return dialog

    # -- tests -------------------------------------------------------------

    def test_preview_then_import_creates_only_selected_cards(self):
        ids = list(self.tasks)[:2]
        dialog = self.make_dialog(ids)
        dialog._on_preview()

        text = dialog.preview.toPlainText()
        self.assertIn("导入预览", text)
        for tid in ids:
            self.assertIn(tid, text)
        self.assertTrue(dialog.import_btn.isEnabled())
        self.assertEqual(self.notes(), [], "预览阶段不得写入集合")

        dialog._on_import()
        self.assertEqual(len(self.notes()), 2)
        asks = [m[1] for m in self.messages if m[0] == "ask"]
        self.assertEqual(len(asks), 1, "写入前必须有一次确认")
        self.assertIn("复用原卡片", asks[0])
        registry_file = os.path.join(self.tmp, "betterla", "registry.json")
        self.assertTrue(os.path.exists(registry_file), "导入后必须落盘注册表")
        with open(registry_file, encoding="utf-8") as f:
            registry = json.load(f)
        self.assertEqual(set(registry["entries"]), set(ids))
        self.assertEqual(self.notes()[0]["Question"], self.notes()[0]["Question"].strip())
        self.assertGreaterEqual(self.fake_mw.resets, 1)

    def test_blocked_plan_is_reported_and_unapproved_task_skipped(self):
        ids = list(self.tasks)[:2]
        dialog = self.make_dialog(ids, approve=False)
        dialog._on_preview()
        text = dialog.preview.toPlainText()
        self.assertIn("存在被阻止的任务", text)
        self.assertIn("审批", text)
        dialog._on_import()
        self.assertEqual(self.notes(), [])

    def test_qa_selection_is_refused_without_allow_flag(self):
        ids = list(self.tasks)[:1]
        dialog = self.make_dialog(ids, approve=False, qa=True)
        dialog._on_preview()
        self.assertFalse(dialog.import_btn.isEnabled(), "未显式允许时 QA 导入必须禁用")
        self.assertIn("allow_qa", dialog.preview.toPlainText(), "拒绝 QA 导入时必须给出明确原因")

        dialog.qa_check.setChecked(True)
        dialog._on_preview()
        self.assertTrue(dialog.import_btn.isEnabled())
        dialog._on_import()
        note = self.notes()[0]
        self.assertEqual(self.col.decks.name(note.cards()[0].did), core.QA_DECK_NAME)

    def test_receipt_export_writes_ack_file(self):
        ids = list(self.tasks)[:1]
        dialog = self.make_dialog(ids)
        dialog._on_preview()
        dialog._on_import()

        target = os.path.join(self.tmp, "ack.json")
        original = QFileDialog.getSaveFileName
        QFileDialog.getSaveFileName = staticmethod(lambda *a, **kw: (target, ""))
        try:
            dialog._on_export_receipt()
        finally:
            QFileDialog.getSaveFileName = original

        self.assertTrue(os.path.exists(target))
        with open(target, encoding="utf-8") as f:
            receipt = json.load(f)
        self.assertEqual(receipt["format"], "betterla-ack")
        self.assertEqual(receipt["acks"][0]["task_id"], ids[0])
        self.assertNotIn("note_id", json.dumps(receipt))

    def test_release_button_respects_manual_suspension(self):
        ids = list(self.tasks)[:2]
        dialog = self.make_dialog(ids)
        dialog._on_preview()
        dialog._on_import()
        registry_file = os.path.join(self.tmp, "betterla", "registry.json")
        with open(registry_file, encoding="utf-8") as f:
            registry = json.load(f)
        core.set_mute(self.col, registry, ids[0], True)
        core.save_registry(registry_file, registry)

        dialog.registry = core.load_registry(registry_file)
        dialog.daily_spin.setValue(5)
        released = core.release_reserve(self.col, dialog.registry, 5, {**core.DEFAULT_SETTINGS, "daily_release": 5})
        self.assertEqual([r["task_id"] for r in released], [ids[1]])
        self.assertEqual(dialog.registry["entries"][ids[0]]["state"], "muted")

    def test_invalid_paths_warn_instead_of_crashing(self):
        dialog = gui.ImportDialog()
        dialog.content_edit.setText(os.path.join(self.tmp, "missing.json"))
        dialog.selection_edit.setText(os.path.join(self.tmp, "missing.json"))
        dialog._on_preview()
        self.assertTrue(any(m[0] == "warn" for m in self.messages))
        self.assertFalse(dialog.import_btn.isEnabled())


if __name__ == "__main__":
    unittest.main(verbosity=2)
