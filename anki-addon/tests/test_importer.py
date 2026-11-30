"""Integration tests for the BetterLA Anki importer.

These tests run against a real Anki collection (temporary file, never the user's
collection) so that note GUIDs, card ids, suspension queue values and scheduling
fields are exercised for real. Run with:

    PYTHONPATH="D:/Anki/app_packages" python -m unittest discover -s anki-addon/tests -t anki-addon

The mapping to the acceptance checklist (03_验收清单) is:

    A01  test_a01_*   only selected+approved tasks are created; nothing else appears
    A02  test_a02_*   re-import keeps GUID / card ids / scheduling / revlog
    A03  test_a03_*   in-place content update; semantic change needs a new task id
    A04  test_a04_*   reserve is one suspension reason among several; mute survives
    A05  test_a05_*   per-task daily release quota; user pause is never resumed
"""

from __future__ import annotations

import json
import os
import shutil
import sys
import tempfile
import time
import unittest
from datetime import date, timedelta

HERE = os.path.dirname(os.path.abspath(__file__))
ADDON_ROOT = os.path.dirname(HERE)
PROJECT_ROOT = os.path.dirname(ADDON_ROOT)
if ADDON_ROOT not in sys.path:
    sys.path.insert(0, ADDON_ROOT)

from anki.collection import Collection  # noqa: E402

from betterla_importer import core  # noqa: E402

CONTENT_DIR = os.path.join(PROJECT_ROOT, "content")


def _load_content() -> tuple[dict, str]:
    pkg = core.load_content_package(os.path.join(CONTENT_DIR, "knowledge.json"))
    return pkg["content"], pkg["content_sha256"]


def _clone(obj):
    return json.loads(json.dumps(obj))


class ImporterTestCase(unittest.TestCase):
    """Boots a throw-away collection and a real content package for every test."""

    @classmethod
    def setUpClass(cls):
        cls.content, cls.content_sha = _load_content()
        cls.tasks = {t["task_id"]: t for t in cls.content["tasks"]}
        assert len(cls.tasks) >= 20, "content package looks empty"

    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="betterla-anki-")
        self.col = Collection(os.path.join(self.tmp, "collection.anki2"))
        self.registry_path = os.path.join(self.tmp, "registry.json")
        self.registry = core.load_registry(self.registry_path)
        self.settings = {**core.DEFAULT_SETTINGS, "site_url": "https://example.github.io/betterla-web/"}

    def tearDown(self):
        try:
            self.col.close()
        finally:
            shutil.rmtree(self.tmp, ignore_errors=True)

    # ---- helpers ---------------------------------------------------------

    def pick_tasks(self, n: int, *, start: int = 0) -> list[str]:
        ids = [t for t in self.tasks if t.startswith("la.task.")][start : start + n]
        self.assertEqual(len(ids), n)
        return ids

    def selection(self, task_ids, *, approve=True, qa=False, content=None, sha=None):
        content = content or self.content
        tasks = {t["task_id"]: t for t in content["tasks"]}
        approvals = []
        events = []
        for tid in task_ids:
            task = tasks[tid]
            if approve:
                approvals.append(
                    {
                        "task_id": tid,
                        "revision": task["revision"],
                        "task_content_sha256": core.task_content_hash(task),
                        "approved_at": "2025-01-01T00:00:00Z",
                    }
                )
            events.append(
                {
                    "event_id": f"ev-{tid}",
                    "device_id": "dev-test",
                    "task_id": tid,
                    "op": "select",
                    "client_time": "2025-01-01T00:00:00Z",
                }
            )
        return {
            "format": "betterla-selection",
            "schema_version": 1,
            "export_id": "test-export",
            "generated_at": "2025-01-01T00:00:00Z",
            "content_release": 4,
            "content_sha256": sha or self.content_sha,
            "qa": qa,
            "formal": not qa,
            "selection_events": events,
            "selected_task_ids": sorted(task_ids),
            "tasks": [
                {
                    "task_id": tid,
                    "revision": tasks[tid]["revision"],
                    "unit_id": tasks[tid]["unit_id"],
                    "title": tasks[tid]["question"][:80],
                }
                for tid in sorted(task_ids)
            ],
            "approvals": approvals,
        }

    def plan(self, selection, *, content=None, settings=None):
        return core.build_plan(
            self.col,
            content or self.content,
            selection,
            self.registry,
            settings or self.settings,
        )

    def apply(self, selection, *, content=None, settings=None):
        content = content or self.content
        plan = self.plan(selection, content=content, settings=settings)
        result = core.apply_plan(self.col, content, plan, self.registry, settings or self.settings)
        return plan, result

    def notes(self):
        return [self.col.get_note(nid) for nid in self.col.find_notes(f'note:"{core.MODEL_NAME}"')]

    def note_for(self, task_id):
        for note in self.notes():
            if note["TaskID"] == task_id:
                return note
        return None

    def card_of(self, note):
        cids = [c.id for c in note.cards()]
        self.assertEqual(len(cids), 1, "each BetterLA note should own exactly one card")
        return self.col.get_card(cids[0])

    def snapshot(self, note):
        card = self.card_of(note)
        return {
            "note_id": note.id,
            "guid": note.guid,
            "card_id": card.id,
            "queue": card.queue,
            "type": card.type,
            "due": card.due,
            "ivl": card.ivl,
            "reps": card.reps,
            "lapses": card.lapses,
            "mod": card.mod,
            "revlog": self.revlog_count(),
        }

    def revlog_count(self):
        return self.col.db.scalar("select count() from revlog")

    def simulate_review(self, note) -> None:
        """Mark the card as reviewed without touching the importer's code paths."""
        card = self.card_of(note)
        if card.queue == -1:
            self.col.sched.unsuspend_cards([card.id])
        card = self.col.get_card(card.id)
        card.type = 2
        card.queue = 2
        card.ivl = 21
        card.due = 4321
        card.reps = 3
        card.lapses = 1
        card.mod = int(time.time()) + 10
        self.col.update_card(card)

    def touch_card(self, card_id: int, mod: int | None = None) -> int:
        """Simulate an external edit to a card without changing its queue state.

        Anki rewrites ``mod`` to "now" on update_card, which makes second-granularity
        comparisons flaky, so the mod stamp is written directly.
        """
        mod = int(time.time()) + 60 if mod is None else mod
        self.col.db.execute("update cards set mod = ? where id = ?", mod, card_id)
        return mod

    # ---- hash parity -----------------------------------------------------

    def test_foreign_notetype_with_same_name_is_not_mutated(self):
        """同名但字段不同的既有模板必须拒绝，而不是就地改坏别人的卡片。"""
        foreign = self.col.models.new(core.MODEL_NAME)
        self.col.models.add_field(foreign, self.col.models.new_field("Front"))
        tpl = self.col.models.new_template("Card 1")
        tpl["qfmt"] = "{{Front}}"
        tpl["afmt"] = "{{FrontSide}}"
        self.col.models.add_template(foreign, tpl)
        self.col.models.add(foreign)

        with self.assertRaises(ValueError) as ctx:
            core.ensure_schema(self.col, self.settings)
        self.assertIn("notetype_field_mismatch", str(ctx.exception))

        # 原模板保持不变，且没有被塞进 BetterLA 的字段
        again = self.col.models.by_name(core.MODEL_NAME)
        self.assertEqual([f["name"] for f in again["flds"]], ["Front"])

    def test_hash_matches_javascript_implementation(self):
        with open(os.path.join(HERE, "fixtures", "task-hashes.json"), encoding="utf-8") as f:
            fixture = json.load(f)
        self.assertEqual(fixture["content_sha256"], self.content_sha)
        checked = 0
        for vector in fixture["vectors"]:
            task = self.tasks[vector["task_id"]]
            self.assertEqual(
                core.task_content_hash(task),
                vector["content_sha256"],
                f"task_content_hash 与 JS 实现不一致：{vector['task_id']} ({vector['why']})",
            )
            checked += 1
        self.assertGreaterEqual(checked, 6)

    # ---- A01 -------------------------------------------------------------

    def test_a01_only_selected_and_approved_tasks_created(self):
        ids = self.pick_tasks(3)
        selection = self.selection(ids[:2])  # 第三个任务不在选择集内
        plan, result = self.apply(selection)

        self.assertEqual(plan["summary"].get("create"), 2)
        self.assertFalse(plan["blocked"])
        created = [n for n in self.notes() if n["TaskID"] in ids[:2]]
        self.assertEqual(len(created), 2)
        self.assertIsNone(self.note_for(ids[2]), "未选中的任务不得创建卡片")

        for note in created:
            card = self.card_of(note)
            self.assertEqual(card.queue, -1, "储备任务必须是暂停状态")
            self.assertIn("betterla::reserve", note.tags)
            self.assertTrue(note["Question"])
            self.assertTrue(note["Answer"])
            self.assertIn("先在网站阅读", note["KnowledgeLinks"])

    def test_a01_unapproved_selected_task_is_blocked_not_created(self):
        ids = self.pick_tasks(2)
        selection = self.selection([ids[0]])
        selection["selected_task_ids"] = sorted(ids)  # 第二个任务被选中但没有审批
        plan = self.plan(selection)

        actions = {item["task_id"]: item["action"] for item in plan["items"]}
        self.assertEqual(actions[ids[0]], "create")
        self.assertEqual(actions[ids[1]], "skip")
        self.assertTrue(plan["blocked"])
        skip = [i for i in plan["items"] if i["task_id"] == ids[1]][0]
        self.assertIn("审批", skip["reason"])

        core.apply_plan(self.col, self.content, plan, self.registry, self.settings)
        self.assertIsNone(self.note_for(ids[1]))
        self.assertEqual(len(self.notes()), 1)

    def test_a01_qa_file_requires_explicit_allow(self):
        ids = self.pick_tasks(1)
        qa = self.selection(ids, approve=False, qa=True)
        plan = self.plan(qa)
        self.assertTrue(plan["errors"])
        self.assertTrue(any("allow_qa" in e for e in plan["errors"]))

        allowed = {**self.settings, "allow_qa": True}
        plan = core.build_plan(self.col, self.content, qa, self.registry, allowed)
        self.assertFalse(plan["errors"])
        core.apply_plan(self.col, self.content, plan, self.registry, allowed)
        note = self.note_for(ids[0])
        self.assertIsNotNone(note)
        deck = self.col.decks.name(self.card_of(note).did)
        self.assertEqual(deck, core.QA_DECK_NAME, "QA 文件必须进入隔离牌组")

    def test_a01_rejects_selection_from_another_release(self):
        selection = self.selection(self.pick_tasks(1), sha="0" * 64)
        errors = core.validate_selection(selection, self.content_sha)
        self.assertTrue(any("哈希" in e for e in errors))

    # ---- A02 -------------------------------------------------------------

    def test_a02_reimport_keeps_identity_scheduling_and_revlog(self):
        ids = self.pick_tasks(2)
        selection = self.selection(ids)
        self.apply(selection)
        note = self.note_for(ids[0])
        self.simulate_review(note)
        before = self.snapshot(note)
        notes_before = len(self.notes())

        plan = self.plan(selection)
        self.assertEqual(plan["summary"].get("noop"), 2, "相同 revision/内容哈希应判定为 noop")
        self.apply(selection)

        after = self.snapshot(self.note_for(ids[0]))
        self.assertEqual(len(self.notes()), notes_before, "重复导入不得产生新笔记")
        for key in ("note_id", "guid", "card_id", "queue", "type", "due", "ivl", "reps", "lapses", "mod", "revlog"):
            self.assertEqual(before[key], after[key], f"重复导入后 {key} 发生变化")
        self.assertEqual(after["revlog"], 0)

    def test_a02_reimport_after_registry_loss_recovers_by_task_id(self):
        ids = self.pick_tasks(1)
        selection = self.selection(ids)
        self.apply(selection)
        note = self.note_for(ids[0])
        before = self.snapshot(note)

        # Registry is gone (e.g. add-on reinstalled) but the collection still has the note.
        self.registry["entries"] = {}
        plan = self.plan(selection)
        self.assertEqual(plan["items"][0]["action"], "update", "应通过 TaskID 认领已有笔记")
        core.apply_plan(self.col, self.content, plan, self.registry, self.settings)

        self.assertEqual(len(self.notes()), 1, "不得重建第二条笔记")
        after = self.snapshot(self.note_for(ids[0]))
        self.assertEqual(before["note_id"], after["note_id"])
        self.assertEqual(before["guid"], after["guid"])
        self.assertIn(ids[0], self.registry["entries"])

    # ---- A03 -------------------------------------------------------------

    def test_a03_revision_content_update_is_in_place(self):
        ids = self.pick_tasks(1)
        selection = self.selection(ids)
        self.apply(selection)
        note = self.note_for(ids[0])
        self.simulate_review(note)
        before = self.snapshot(note)

        updated = _clone(self.content)
        for task in updated["tasks"]:
            if task["task_id"] == ids[0]:
                task["revision"] = 2
                task["answer"] = task["answer"] + "（修订：补充评分点说明）"
                break
        new_selection = self.selection(ids, content=updated, sha="x")
        new_selection["content_sha256"] = "x"
        plan = core.build_plan(self.col, updated, new_selection, self.registry, self.settings)
        self.assertEqual(plan["items"][0]["action"], "update", "旧任务应原地更新")
        core.apply_plan(self.col, updated, plan, self.registry, self.settings)

        after_note = self.note_for(ids[0])
        after = self.snapshot(after_note)
        self.assertEqual(before["note_id"], after["note_id"])
        self.assertEqual(before["card_id"], after["card_id"])
        self.assertIn("补充评分点说明", after_note["Answer"])
        self.assertEqual(after_note["Revision"], "2")
        for key in ("queue", "type", "due", "ivl", "reps", "lapses"):
            self.assertEqual(before[key], after[key], f"内容更新不得改变 {key}")

    def test_a03_semantic_change_requires_new_task_id(self):
        ids = self.pick_tasks(1)
        self.apply(self.selection(ids))

        changed = _clone(self.content)
        for task in changed["tasks"]:
            if task["task_id"] == ids[0]:
                task["revision"] = 2
                task["assessment_key"] = "changed::semantics"
                break
        # Even when the new revision is re-approved, the importer must refuse to
        # rewrite a card whose assessment semantics changed under the same TaskID.
        plan = core.build_plan(self.col, changed, self.selection(ids, content=changed), self.registry, self.settings)
        item = plan["items"][0]
        self.assertEqual(item["action"], "skip")
        self.assertIn("assessment_key", item["reason"])
        self.assertTrue(plan["blocked"])

    def test_a03_revision_downgrade_is_blocked(self):
        ids = self.pick_tasks(1)
        self.apply(self.selection(ids))
        self.registry["entries"][ids[0]]["revision"] = 5
        plan = self.plan(self.selection(ids))
        item = plan["items"][0]
        self.assertEqual(item["action"], "skip")
        self.assertIn("高于", item["reason"])

    def test_a03_retired_task_is_suspended_not_deleted(self):
        ids = self.pick_tasks(1)
        self.apply(self.selection(ids))
        note = self.note_for(ids[0])
        before = self.snapshot(note)

        retired = _clone(self.content)
        retired["retirements"] = {ids[0]: {"reason": "作者修订后合并到新任务", "replacement": None}}
        plan = core.build_plan(self.col, retired, self.selection(ids), self.registry, self.settings)
        self.assertEqual(plan["items"][0]["action"], "retire")
        core.apply_plan(self.col, retired, plan, self.registry, self.settings)

        note = self.note_for(ids[0])
        self.assertIsNotNone(note, "退役任务保留卡片，不删除")
        self.assertIn("betterla::retired", note.tags)
        self.assertEqual(self.card_of(note).queue, -1)
        self.assertEqual(before["card_id"], self.card_of(note).id)
        self.assertEqual(self.registry["entries"][ids[0]]["state"], "retired")

    # ---- A04 -------------------------------------------------------------

    def test_a04_mute_survives_release_and_unselect(self):
        ids = self.pick_tasks(1)
        self.apply(self.selection(ids))
        note = self.note_for(ids[0])

        core.set_mute(self.col, self.registry, ids[0], True)
        entry = self.registry["entries"][ids[0]]
        self.assertEqual(entry["state"], "muted")
        self.assertIn(core.MUTE, entry["reasons"])

        released = core.release_reserve(self.col, self.registry, 10, {**self.settings, "daily_release": 10})
        self.assertEqual(released, [], "手动 Mute 的任务不得被自动释出")
        self.assertEqual(self.card_of(self.note_for(ids[0])).queue, -1)

        # Deselecting a muted task must keep the pause and the mute tag.
        plan = self.plan(self.selection([], approve=False))
        action = {i["task_id"]: i["action"] for i in plan["items"]}[ids[0]]
        self.assertEqual(action, "unselect_keep")
        core.apply_plan(self.col, self.content, plan, self.registry, self.settings)
        note = self.note_for(ids[0])
        self.assertEqual(self.card_of(note).queue, -1, "取消选择不得恢复用户 Mute 的卡片")
        self.assertIn("betterla::mute", note.tags)
        self.assertIn(core.MUTE, self.registry["entries"][ids[0]]["reasons"])

    def test_a04_release_only_drops_reserve_reason(self):
        ids = self.pick_tasks(1)
        self.apply(self.selection(ids))
        entry = self.registry["entries"][ids[0]]
        entry["reasons"] = [core.RESERVE, core.SCOPE]

        released = core.release_reserve(self.col, self.registry, 10, {**self.settings, "daily_release": 10})
        self.assertEqual(released, [])
        self.assertEqual(self.card_of(self.note_for(ids[0])).queue, -1, "scope 仍在，不得解除暂停")

        self.registry["entries"][ids[0]]["reasons"] = [core.RESERVE]
        released = core.release_reserve(self.col, self.registry, 10, {**self.settings, "daily_release": 10})
        self.assertEqual([r["result"] for r in released], ["released"])
        self.assertEqual(self.registry["entries"][ids[0]]["reasons"], [])
        self.assertEqual(self.card_of(self.note_for(ids[0])).queue, 0)

    def test_a04_unselect_does_not_suspend_released_card(self):
        ids = self.pick_tasks(1)
        self.apply(self.selection(ids))
        core.release_reserve(self.col, self.registry, 1, {**self.settings, "daily_release": 5})
        note = self.note_for(ids[0])
        self.assertEqual(self.card_of(note).queue, 0)

        plan = self.plan(self.selection([], approve=False))
        action = {i["task_id"]: i["action"] for i in plan["items"]}[ids[0]]
        self.assertEqual(action, "unselect_keep")
        self.assertIn("不自动暂停", next(i for i in plan["items"] if i["task_id"] == ids[0])["reason"])
        core.apply_plan(self.col, self.content, plan, self.registry, self.settings)
        self.assertEqual(self.card_of(self.note_for(ids[0])).queue, 0, "已释出卡片取消选择后不得暂停")
        self.assertIn("betterla::unselected", self.note_for(ids[0]).tags)

    # ---- A05 -------------------------------------------------------------

    def test_a05_release_respects_daily_quota_by_task(self):
        ids = self.pick_tasks(5)
        self.apply(self.selection(ids))
        settings = {**self.settings, "daily_release": 2}

        first = core.release_reserve(self.col, self.registry, 99, settings)
        self.assertEqual(len(first), 2, "每日额度按任务计数")
        self.assertEqual(self.registry["released_today"], 2)

        second = core.release_reserve(self.col, self.registry, 99, settings)
        self.assertEqual(second, [], "同一天不得超出每日额度")

        tomorrow = (date.today() + timedelta(days=1)).isoformat()
        third = core.release_reserve(self.col, self.registry, 99, settings, today=tomorrow)
        self.assertEqual(len(third), 2, "次日额度重新计算")
        self.assertEqual(self.registry["released_today"], 2)

        suspended = [tid for tid, e in self.registry["entries"].items() if e["state"] == "reserve"]
        self.assertEqual(len(suspended), 1)
        self.assertEqual(self.card_of(self.note_for(suspended[0])).queue, -1)

    def test_a05_user_suspension_is_not_auto_resumed(self):
        ids = self.pick_tasks(1)
        self.apply(self.selection(ids))
        note = self.note_for(ids[0])
        card = self.card_of(note)
        new_mod = self.touch_card(card.id)  # 用户在 Anki 里动过这张卡（手动暂停/编辑）
        self.assertNotEqual(new_mod, self.registry["entries"][ids[0]]["last_mod"])

        released = core.release_reserve(self.col, self.registry, 5, {**self.settings, "daily_release": 5})
        self.assertEqual(released, [])
        self.assertIn(core.EXTERNAL, self.registry["entries"][ids[0]]["reasons"])
        self.assertEqual(self.card_of(note).queue, -1)

    def test_a05_already_resumed_card_is_marked_released(self):
        ids = self.pick_tasks(1)
        self.apply(self.selection(ids))
        note = self.note_for(ids[0])
        card = self.card_of(note)
        self.col.sched.unsuspend_cards([card.id])
        self.registry["entries"][ids[0]]["last_mod"] = int(self.col.get_card(card.id).mod)

        released = core.release_reserve(self.col, self.registry, 5, {**self.settings, "daily_release": 5})
        self.assertEqual([r["result"] for r in released], ["already_unsuspended"])
        self.assertEqual(self.registry["entries"][ids[0]]["state"], "released")
        self.assertEqual(self.registry["entries"][ids[0]]["reasons"], [])
        self.assertEqual(self.card_of(note).queue, 0)

    def test_a05_importer_never_touches_the_network(self):
        with open(os.path.join(ADDON_ROOT, "betterla_importer", "core.py"), encoding="utf-8") as f:
            source = f.read()
        for forbidden in ("import urllib", "import requests", "import socket", "from urllib", "http.client"):
            self.assertNotIn(forbidden, source, "导入器必须完全离线")

    # ---- receipts --------------------------------------------------------

    def test_receipt_contains_no_scheduling_or_identity_data(self):
        ids = self.pick_tasks(1)
        selection = self.selection(ids)
        plan, result = self.apply(selection)
        receipt = core.build_receipt(plan, result, self.registry, self.content_sha, 4)
        self.assertEqual(receipt["format"], "betterla-ack")
        self.assertEqual(receipt["schema_version"], 1)
        self.assertEqual(len(receipt["acks"]), 1)
        ack = receipt["acks"][0]
        self.assertEqual(set(ack) - {"reason"}, {"event_id", "task_id", "revision", "result"})
        text = json.dumps(receipt, ensure_ascii=False)
        for forbidden in ("note_id", "card_id", '"due"', '"ivl"', "ease_factor", "score", "token", "guid"):
            self.assertNotIn(forbidden, text)

    def test_preview_html_lists_every_planned_action(self):
        ids = self.pick_tasks(2)
        plan = self.plan(self.selection(ids))
        html = core.preview_html(self.content, plan)
        self.assertIn("导入预览", html)
        for tid in ids:
            self.assertIn(tid, html)


if __name__ == "__main__":
    unittest.main(verbosity=2)
