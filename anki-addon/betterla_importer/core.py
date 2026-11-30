"""BetterLA selection importer — core logic.

This module deliberately avoids importing aqt so it can be exercised against a
real Anki collection in tests. The GUI lives in gui.py.

Contract boundaries:
- only explicitly selected and approved tasks may be created or updated;
- existing TaskID -> note/card identity and scheduling are preserved;
- task -> note mapping is a persistent registry, never a delete/recreate;
- reserve is represented as a suspension reason, not as a scheduling reset;
- no review logs, scores or Anki database ids are written to receipts.
"""

from __future__ import annotations

import hashlib
import html
import json
import os
import re
import secrets
import zipfile
from dataclasses import dataclass, field
from datetime import date, datetime, timezone
from typing import Any, Callable

SCHEMA_VERSION = 1
MODEL_NAME = "BetterLA 任务"
DECK_NAME = "BetterLA 线代"
QA_DECK_NAME = "BetterLA QA（隔离）"
FIELDS = [
    "TaskID",
    "UnitID",
    "UnitTitle",
    "Kind",
    "Question",
    "Answer",
    "GradingPoints",
    "Hints",
    "Source",
    "KnowledgeLinks",
    "Revision",
    "AssessmentKey",
]

DEFAULT_SETTINGS = {
    "site_url": "",
    "daily_release": 0,
    "auto_release": False,
    "allow_qa": False,
    "model_name": MODEL_NAME,
    "deck_name": DECK_NAME,
    "qa_deck_name": QA_DECK_NAME,
}

RESERVE = "reserve"
USER_MANUAL = "user_manual"
SCOPE = "scope"
RETIREMENT = "retirement"
EXTERNAL = "external_change"
MUTE = "mute"


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _norm_hints(hints: Any) -> list[dict]:
    out = []
    for h in hints or []:
        if isinstance(h, str):
            out.append({"text": h, "reveals_core": False})
        else:
            out.append({"text": str(h.get("text", "")), "reveals_core": bool(h.get("reveals_core"))})
    return out


def task_content_hash(task: dict) -> str:
    """Must match scripts/lib/validate.mjs taskContentHash byte-for-byte."""
    grading = [g if isinstance(g, str) else str(g.get("text", "")) for g in task.get("grading_points", [])]
    parts = [
        "betterla-task-v1",
        str(task.get("task_id", "")),
        str(task.get("unit_id", "")),
        str(task.get("kind", "")),
        str(task.get("question", "")),
        str(task.get("answer", "")),
        json.dumps(grading, ensure_ascii=False, separators=(",", ":")),
        json.dumps(_norm_hints(task.get("hints")), ensure_ascii=False, separators=(",", ":")),
        str(task.get("assessment_key", "")),
        json.dumps(task.get("objective_ids", []), ensure_ascii=False, separators=(",", ":")),
        "" if task.get("proof_depth") is None else str(task.get("proof_depth")),
    ]
    return sha256_bytes("\n".join(parts).encode("utf-8"))


def load_content_package(path: str) -> dict:
    """Load a content ZIP or knowledge.json and verify its declared hash."""
    path = os.path.abspath(path)
    if path.lower().endswith(".zip"):
        with zipfile.ZipFile(path) as zf:
            names = zf.namelist()
            for name in names:
                if name.startswith("/") or ".." in name.split("/") or "\\" in name:
                    raise ValueError(f"ZIP 含不安全路径: {name}")
            manifest_name = _find_manifest(names)
            if not manifest_name:
                raise ValueError("ZIP 中未找到 manifest.json")
            root = os.path.dirname(manifest_name)
            manifest = json.loads(zf.read(manifest_name).decode("utf-8"))
            content_name = _join_zip(root, manifest.get("content_file", "knowledge.json"))
            raw = zf.read(content_name)
            asset_names = names
    else:
        with open(path, "rb") as f:
            raw = f.read()
        content = json.loads(raw.decode("utf-8"))
        manifest_path = os.path.join(os.path.dirname(path), "manifest.json")
        manifest = {}
        if os.path.exists(manifest_path):
            with open(manifest_path, encoding="utf-8") as f:
                manifest = json.load(f)
        asset_names = []
        actual = sha256_bytes(raw)
        if manifest.get("content_sha256") and manifest["content_sha256"] != actual:
            raise ValueError("knowledge.json 的 SHA256 与 manifest 不一致")
        return {
            "content": content,
            "manifest": manifest,
            "content_sha256": actual,
            "path": path,
            "assets": asset_names,
        }

    actual = sha256_bytes(raw)
    if manifest.get("content_sha256") != actual:
        raise ValueError("knowledge.json 的 SHA256 与 manifest 不一致")
    if manifest.get("format") != "betterla-web-content":
        raise ValueError("manifest.format 不是 betterla-web-content")
    return {
        "content": json.loads(raw.decode("utf-8")),
        "manifest": manifest,
        "content_sha256": actual,
        "path": path,
        "assets": asset_names,
    }


def _find_manifest(names: list[str]) -> str | None:
    candidates = [n for n in names if n == "manifest.json" or n.endswith("/manifest.json")]
    if not candidates:
        return None
    candidates.sort(key=len)
    return candidates[0]


def _join_zip(root: str, name: str) -> str:
    return f"{root}/{name}" if root else name


def load_json(path: str) -> dict:
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def validate_selection(selection: dict, content_sha256: str) -> list[str]:
    errors = []
    if selection.get("format") != "betterla-selection":
        errors.append("format 必须为 betterla-selection")
    if selection.get("schema_version") != 1:
        errors.append("schema_version 必须为 1")
    if not selection.get("export_id"):
        errors.append("缺少 export_id")
    if selection.get("content_sha256") != content_sha256:
        errors.append("选择集的内容哈希与当前内容包不一致；请使用同一 release 的导出与内容包")
    ids = selection.get("selected_task_ids")
    if not isinstance(ids, list):
        errors.append("selected_task_ids 必须是数组")
    events = selection.get("selection_events")
    if not isinstance(events, list):
        errors.append("selection_events 必须是数组")
    if selection.get("qa") and not selection.get("qa"):
        errors.append("QA 标记非法")
    return errors


def selected_event_map(selection: dict) -> dict[str, dict]:
    out: dict[str, dict] = {}
    for event in selection.get("selection_events", []):
        if event.get("op") != "select":
            continue
        tid = event.get("task_id")
        if tid:
            out[tid] = event
    return out


def approvals_map(selection: dict) -> dict[str, dict]:
    out = {}
    for record in selection.get("approvals", []) or []:
        if record.get("task_id"):
            out[record["task_id"]] = record
    return out


def find_note_by_task_id(col: Any, model_name: str, task_id: str) -> Any | None:
    """Scan notes of our notetype. Used only as a recovery path if the registry
    is missing; normal operation goes through the registry."""
    try:
        nids = col.find_notes(f'note:"{model_name}"')
    except Exception:
        nids = []
    for nid in nids:
        try:
            note = col.get_note(nid)
        except Exception:
            continue
        if note["TaskID"] == task_id:
            return note
    return None


def _card_ids(note: Any) -> list[int]:
    try:
        return [c.id for c in note.cards()]
    except Exception:
        return []


def _card_state(col: Any, cid: int) -> tuple[int, int]:
    card = col.get_card(cid)
    return int(card.queue), int(card.mod)


def build_plan(
    col: Any,
    content: dict,
    selection: dict,
    registry: dict,
    settings: dict,
    *,
    allow_qa: bool | None = None,
) -> dict:
    """Compute a preview plan without modifying the collection."""
    settings = {**DEFAULT_SETTINGS, **(settings or {})}
    allow_qa = settings.get("allow_qa") if allow_qa is None else allow_qa
    qa = bool(selection.get("qa"))
    errors: list[str] = []
    if qa and not allow_qa:
        errors.append("这是 QA 隔离文件，但设置中未显式开启 allow_qa；拒绝导入。")

    tasks = {t["task_id"]: t for t in content.get("tasks", [])}
    units = {u["unit_id"]: u for u in content.get("units", [])}
    selected = [tid for tid in selection.get("selected_task_ids", []) if tid in tasks]
    missing_ids = [tid for tid in selection.get("selected_task_ids", []) if tid not in tasks]
    approvals = approvals_map(selection)
    events = selected_event_map(selection)
    entries = registry.setdefault("entries", {})
    model_name = settings.get("model_name", MODEL_NAME)

    items: list[dict] = []
    blocked = False

    for tid in missing_ids:
        items.append({"task_id": tid, "action": "skip", "reason": "任务不在当前内容包中", "blocked": True})
        blocked = True

    for tid in selected:
        task = tasks[tid]
        unit = units.get(task.get("unit_id"), {})
        rev = int(task.get("revision", 0))
        chash = task_content_hash(task)
        appr = approvals.get(tid)
        approved = bool(
            appr
            and int(appr.get("revision", -1)) == rev
            and appr.get("task_content_sha256") == chash
        )
        if not qa and not approved:
            items.append(
                {
                    "task_id": tid,
                    "action": "skip",
                    "reason": "未获得与当前 revision/内容哈希绑定的审批",
                    "blocked": True,
                    "question": task.get("question", ""),
                }
            )
            blocked = True
            continue

        retirements = content.get("retirements") or {}
        if tid in retirements:
            items.append({"task_id": tid, "action": "retire", "reason": "作者已退役该任务", "question": task.get("question", "")})
            continue

        entry = entries.get(tid)
        note = None
        if entry and entry.get("note_id"):
            try:
                note = col.get_note(int(entry["note_id"]))
            except Exception:
                note = None
        if note is None:
            note = find_note_by_task_id(col, model_name, tid)
        action = "create"
        reason = ""
        state = (entry or {}).get("state", "new")
        if entry and entry.get("reasons") and MUTE in entry["reasons"]:
            state = "muted"
        if note is not None:
            if entry and int(entry.get("revision", 0)) == rev and entry.get("content_hash") == chash:
                action = "noop"
                reason = "已是最新修订"
            elif entry and int(entry.get("revision", 0)) > rev:
                action = "skip"
                reason = f"本地记录 r{entry.get('revision')} 高于选择集 r{rev}"
                blocked = True
            elif entry and entry.get("assessment_key") != task.get("assessment_key"):
                action = "skip"
                reason = "assessment_key 变化：语义改变必须使用新 task_id"
                blocked = True
            else:
                action = "update"
                reason = "原地更新字段，保留卡片与调度"
        elif entry and entry.get("state") in ("reserve", "released", "muted"):
            action = "skip"
            reason = "注册表指向的笔记已不存在；不会在未确认时重建"
            blocked = True

        items.append(
            {
                "task_id": tid,
                "unit_id": task.get("unit_id"),
                "action": action,
                "reason": reason,
                "question": task.get("question", ""),
                "revision": rev,
                "content_hash": chash,
                "approved": approved,
                "qa": qa,
                "note_id": getattr(note, "id", None) if note is not None else None,
                "state": state,
                "event_id": (events.get(tid) or {}).get("event_id"),
            }
        )

    selected_set = set(selected)
    for tid, entry in list(entries.items()):
        if tid in selected_set:
            continue
        task = tasks.get(tid)
        if task is None:
            items.append({"task_id": tid, "action": "skip", "reason": "内容中已无此任务；保留现有卡片，需人工审阅"})
            continue
        state = entry.get("state")
        if state == "reserve":
            items.append(
                {
                    "task_id": tid,
                    "action": "unselect_reserve",
                    "reason": "取消选择：仅解除 reserve 暂停原因，保留卡片与身份",
                    "question": task.get("question", ""),
                    "revision": task.get("revision"),
                    "event_id": (events.get(tid) or {}).get("event_id"),
                }
            )
        elif state in ("released", "unselected"):
            items.append(
                {
                    "task_id": tid,
                    "action": "unselect_keep",
                    "reason": "取消选择：不自动暂停已释出卡片",
                    "question": task.get("question", ""),
                    "revision": task.get("revision"),
                }
            )
        elif state == "muted":
            items.append({"task_id": tid, "action": "unselect_keep", "reason": "保留用户 Mute", "question": task.get("question", "")})

    summary = {}
    for item in items:
        summary[item["action"]] = summary.get(item["action"], 0) + 1
    return {
        "items": items,
        "summary": summary,
        "blocked": blocked,
        "qa": qa,
        "content_sha256": selection.get("content_sha256"),
        "release": selection.get("content_release"),
        "errors": errors,
    }


def _html_text(text: str) -> str:
    return html.escape(str(text or ""), quote=False).replace("\n", "<br>")


def _site_link(base: str, unit_id: str, label: str) -> str:
    base = (base or "").strip()
    if not re.match(r"^https?://", base):
        return _html_text(label)
    base = base.split("#")[0].rstrip("/")
    return f'<a href="{html.escape(base)}/#/unit/{html.escape(unit_id, quote=True)}">{html.escape(label)}</a>'


def build_fields(content: dict, task: dict, settings: dict) -> dict[str, str]:
    units = {u["unit_id"]: u for u in content.get("units", [])}
    unit = units.get(task.get("unit_id"), {})
    site = settings.get("site_url", "")
    grading = "".join(f"<li>{_html_text(g if isinstance(g, str) else g.get('text', ''))}</li>" for g in task.get("grading_points", []))
    hints = "".join(
        f'<div class="bl-hint"><span class="bl-hint-n">{i + 1}</span>'
        f'{_html_text(h.get("text", ""))}{" <em>（含核心信息）</em>" if h.get("reveals_core") else ""}</div>'
        for i, h in enumerate(_norm_hints(task.get("hints")))
    )
    sources = "<br>".join(
        f'{_html_text(r.get("source", ""))} · {_html_text(r.get("locator", ""))}' for r in task.get("source_refs", [])
    )
    links = [_site_link(site, unit.get("unit_id", ""), f"先在网站阅读：{unit.get('title', '本单元')}")]
    for rel in unit.get("relations", []) or []:
        target = units.get(rel.get("target"), {})
        label = f"{rel.get('label') or '关联'}：{target.get('title', rel.get('target', ''))}"
        links.append(_site_link(site, rel.get("target", ""), label))
    return {
        "TaskID": task.get("task_id", ""),
        "UnitID": task.get("unit_id", ""),
        "UnitTitle": unit.get("title", ""),
        "Kind": task.get("kind", ""),
        "Question": _html_text(task.get("question", "")),
        "Answer": _html_text(task.get("answer", "")),
        "GradingPoints": f"<ul>{grading}</ul>" if grading else "",
        "Hints": hints,
        "Source": sources,
        "KnowledgeLinks": "<br>".join(links),
        "Revision": str(task.get("revision", "")),
        "AssessmentKey": task.get("assessment_key", ""),
    }


def ensure_schema(col: Any, settings: dict) -> tuple[Any, Any]:
    model_name = settings.get("model_name", MODEL_NAME)
    model = col.models.by_name(model_name)
    if model is not None:
        # 用户集合里可能已经有同名的自定义模板（或旧版插件留下的半成品）。
        # 这类模板可能正被别的笔记使用，绝不能就地改字段，只能明确报错让用户换名字。
        existing = [f["name"] for f in model["flds"]]
        missing = [name for name in FIELDS if name not in existing]
        if missing:
            raise ValueError(
                f"notetype_field_mismatch: 已有模板「{model_name}」缺少字段 {', '.join(missing)}；"
                "请在插件配置里把 model_name 改成一个新名字，或先手动删除那个模板。"
            )
    if model is None:
        model = col.models.new(model_name)
        for name in FIELDS:
            col.models.add_field(model, col.models.new_field(name))
        template = col.models.new_template("任务卡")
        template["qfmt"] = (
            '<div class="bl-card">'
            '<div class="bl-meta">{{Kind}} · <span class="bl-rev">r{{Revision}}</span></div>'
            '<div class="bl-question">{{Question}}</div>'
            "{{#Hints}}<details class=\"bl-hints\"><summary>提示</summary>{{Hints}}</details>{{/Hints}}"
            '<div class="bl-unit">{{UnitTitle}}</div>'
            "</div>"
        )
        template["afmt"] = (
            "{{FrontSide}}<hr id=\"answer\">"
            '<div class="bl-card">'
            '<div class="bl-label">答案</div><div class="bl-answer">{{Answer}}</div>'
            '<div class="bl-label">评分点</div><div class="bl-grading">{{GradingPoints}}</div>'
            '<div class="bl-source">{{Source}}</div>'
            '<div class="bl-links">{{KnowledgeLinks}}</div>'
            '<div class="bl-foot">任务 {{TaskID}} · 修订 r{{Revision}} · 只在网站选择；调度由 Anki 负责</div>'
            "</div>"
        )
        template["css"] = CARD_CSS
        col.models.add_template(model, template)
        col.models.add(model)
    deck_name = settings.get("qa_deck_name", QA_DECK_NAME) if settings.get("_qa") else settings.get("deck_name", DECK_NAME)
    deck_id = col.decks.id(deck_name)
    return model, deck_id


CARD_CSS = """
.card { font-family: "Source Han Serif SC", "Songti SC", Georgia, serif; font-size: 19px; line-height: 1.75; color: #22201c; background: #fbf8f2; text-align: left; }
.bl-card { max-width: 720px; margin: 0 auto; padding: 6px 2px; }
.bl-meta { font-family: -apple-system, "Segoe UI", sans-serif; font-size: 11px; letter-spacing: .08em; color: #8a6a3f; text-transform: uppercase; margin-bottom: 10px; }
.bl-question { font-size: 20px; line-height: 1.8; }
.bl-unit { margin-top: 18px; font-family: -apple-system, "Segoe UI", sans-serif; font-size: 12px; color: #6f6a61; }
.bl-label { font-family: -apple-system, "Segoe UI", sans-serif; font-size: 11px; letter-spacing: .12em; color: #1f5f58; margin: 14px 0 4px; text-transform: uppercase; }
.bl-answer { padding: 12px 14px; background: #f2ece0; border-left: 3px solid #1f5f58; border-radius: 4px; }
.bl-grading ul { margin: 4px 0 0 18px; padding: 0; font-size: 16px; }
.bl-grading li { margin: 3px 0; }
.bl-source { margin-top: 14px; font-family: -apple-system, "Segoe UI", sans-serif; font-size: 11px; color: #6f6a61; }
.bl-links { margin-top: 10px; font-family: -apple-system, "Segoe UI", sans-serif; font-size: 12px; line-height: 1.7; }
.bl-foot { margin-top: 18px; padding-top: 8px; border-top: 1px solid #e0d8c9; font-family: -apple-system, "Segoe UI", sans-serif; font-size: 10px; color: #9c9588; }
.bl-hints { margin-top: 12px; font-family: -apple-system, "Segoe UI", sans-serif; font-size: 13px; color: #6f6a61; }
.bl-hint { padding: 4px 0 4px 10px; border-left: 2px solid #c9a96a; margin: 4px 0; }
.bl-hint-n { color: #a3542f; margin-right: 6px; }
hr#answer { border: 0; border-top: 1px solid #e0d8c9; margin: 18px 0; }
.nightMode .card, .nightMode.card { background: #1d1b18; color: #ece5d8; }
.nightMode .bl-answer { background: #2a2621; border-left-color: #83bdb2; }
.nightMode .bl-source, .nightMode .bl-unit, .nightMode .bl-foot { color: #a79e8f; }
.nightMode .bl-label { color: #83bdb2; }
"""


def _deterministic_guid(task_id: str) -> str:
    return "bl" + hashlib.sha1(task_id.encode("utf-8")).hexdigest()[:8]


def _set_fields(note: Any, values: dict[str, str]) -> None:
    for name, value in values.items():
        if name in note.keys():
            note[name] = value


def _add_tags(note: Any, tags: list[str]) -> None:
    existing = set(note.tags)
    for tag in tags:
        if tag not in existing:
            note.tags.append(tag)
            existing.add(tag)


def _remove_tags(note: Any, tags: list[str]) -> None:
    drop = set(tags)
    note.tags = [t for t in note.tags if t not in drop]


def _suspend(col: Any, note: Any) -> None:
    cids = _card_ids(note)
    if cids:
        col.sched.suspend_cards(cids)


def _unsuspend(col: Any, note: Any) -> None:
    cids = _card_ids(note)
    if cids:
        col.sched.unsuspend_cards(cids)


def _entry_from_note(note: Any, task: dict, state: str, reasons: list[str]) -> dict:
    cids = _card_ids(note)
    last_mod = 0
    if cids:
        try:
            last_mod = max(int(c.mod) for c in note.cards())
        except Exception:
            last_mod = 0
    return {
        "guid": note.guid,
        "note_id": int(note.id),
        "card_ids": [int(c) for c in cids],
        "revision": int(task.get("revision", 0)),
        "assessment_key": task.get("assessment_key", ""),
        "content_hash": task_content_hash(task),
        "state": state,
        "reasons": reasons,
        "last_mod": last_mod,
        "imported_at": utc_now(),
    }


def apply_plan(
    col: Any,
    content: dict,
    plan: dict,
    registry: dict,
    settings: dict,
    *,
    progress: Callable[[str], None] | None = None,
) -> dict:
    settings = {**DEFAULT_SETTINGS, **(settings or {}), "_qa": bool(plan.get("qa"))}
    model, deck_id = ensure_schema(col, settings)
    tasks = {t["task_id"]: t for t in content.get("tasks", [])}
    entries = registry.setdefault("entries", {})
    results = []

    for item in plan.get("items", []):
        tid = item["task_id"]
        action = item["action"]
        task = tasks.get(tid)
        if progress:
            progress(tid)
        if action == "skip":
            results.append({**item, "result": "skipped"})
            continue
        if task is None:
            results.append({**item, "result": "skipped", "reason": "任务已不存在"})
            continue

        entry = entries.get(tid)
        note = None
        if entry and entry.get("note_id"):
            try:
                note = col.get_note(int(entry["note_id"]))
            except Exception:
                note = None
        if note is None:
            note = find_note_by_task_id(col, settings["model_name"], tid)

        if action in ("create", "update"):
            values = build_fields(content, task, settings)
            if note is None:
                note = col.new_note(model)
                note.guid = _deterministic_guid(tid)
                _set_fields(note, values)
                _add_tags(note, ["betterla", "betterla::reserve"])
                col.add_note(note, deck_id)
                _suspend(col, note)
                entries[tid] = _entry_from_note(note, task, "reserve", [RESERVE])
                results.append({**item, "result": "created"})
            else:
                _set_fields(note, values)
                _add_tags(note, ["betterla"])
                col.update_note(note)
                prior = entries.get(tid, {})
                state = prior.get("state", "released")
                reasons = list(prior.get("reasons", []))
                if state == "reserve":
                    _add_tags(note, ["betterla::reserve"])
                    if RESERVE not in reasons:
                        reasons.append(RESERVE)
                entries[tid] = {
                    **_entry_from_note(note, task, state, reasons),
                    "imported_at": prior.get("imported_at", utc_now()),
                }
                results.append({**item, "result": "updated"})
            continue

        if action == "retire":
            if note is not None:
                _add_tags(note, ["betterla", "betterla::retired"])
                _suspend(col, note)
                col.update_note(note)
                prior = entries.get(tid, {})
                reasons = [r for r in prior.get("reasons", []) if r != RESERVE]
                if RETIREMENT not in reasons:
                    reasons.append(RETIREMENT)
                entries[tid] = {**_entry_from_note(note, task, "retired", reasons)}
            results.append({**item, "result": "retired"})
            continue

        if action == "unselect_reserve":
            if note is None:
                results.append({**item, "result": "skipped", "reason": "笔记不存在"})
                continue
            prior = entries.get(tid, {})
            reasons = [r for r in prior.get("reasons", []) if r != RESERVE]
            _remove_tags(note, ["betterla::reserve"])
            _add_tags(note, ["betterla::unselected"])
            col.update_note(note)
            if not reasons:
                _unsuspend(col, note)
            entries[tid] = {**_entry_from_note(note, task, "unselected", reasons), "imported_at": prior.get("imported_at", utc_now())}
            results.append({**item, "result": "unselected"})
            continue

        if action == "unselect_keep":
            if note is None:
                results.append({**item, "result": "skipped", "reason": "笔记不存在"})
                continue
            prior = entries.get(tid, {})
            reasons = [r for r in prior.get("reasons", []) if r != RESERVE]
            _remove_tags(note, ["betterla::reserve"])
            _add_tags(note, ["betterla::unselected"])
            col.update_note(note)
            entries[tid] = {**_entry_from_note(note, task, prior.get("state", "unselected") if MUTE in reasons else "unselected", reasons), "imported_at": prior.get("imported_at", utc_now())}
            results.append({**item, "result": "unselected"})
            continue

        if action == "noop":
            if note is not None:
                prior = entries.get(tid, {})
                entries[tid] = {**_entry_from_note(note, task, prior.get("state", "released"), list(prior.get("reasons", []))), "imported_at": prior.get("imported_at", utc_now())}
            results.append({**item, "result": "already"})
            continue

        results.append({**item, "result": "skipped", "reason": f"未知动作 {action}"})

    return {"results": results}


def release_reserve(
    col: Any,
    registry: dict,
    count: int,
    settings: dict | None = None,
    *,
    today: str | None = None,
    force: bool = False,
) -> list[dict]:
    """Release at most `count` reserve tasks, by task (not by knowledge unit)."""
    settings = {**DEFAULT_SETTINGS, **(settings or {})}
    today = today or date.today().isoformat()
    if registry.get("release_date") != today:
        registry["release_date"] = today
        registry["released_today"] = 0
    quota = int(count)
    if not force:
        remaining = max(0, int(settings.get("daily_release", 0)) - int(registry.get("released_today", 0)))
        quota = min(quota, remaining)
    released = []
    entries = registry.setdefault("entries", {})
    for tid, entry in list(entries.items()):
        if len(released) >= quota:
            break
        if entry.get("state") != "reserve":
            continue
        reasons = list(entry.get("reasons", []))
        if any(r != RESERVE for r in reasons):
            continue
        try:
            note = col.get_note(int(entry["note_id"]))
        except Exception:
            continue
        if any(tag.endswith("::mute") for tag in note.tags):
            entry["reasons"] = reasons + [MUTE]
            entry["state"] = "muted"
            continue
        cids = _card_ids(note)
        if not cids:
            continue
        card = col.get_card(cids[0])
        if int(card.queue) != -1:
            # The card is already out of suspension: the user resumed or reviewed it
            # outside this add-on, so reserve no longer owns the pause. Never re-suspend.
            entry["state"] = "released"
            entry["reasons"] = [r for r in entry.get("reasons", []) if r != RESERVE]
            entry["released_at"] = utc_now()
            entry["last_mod"] = int(card.mod)
            _remove_tags(note, ["betterla::reserve"])
            _add_tags(note, ["betterla::released"])
            col.update_note(note)
            released.append({"task_id": tid, "result": "already_unsuspended"})
            registry["released_today"] = int(registry.get("released_today", 0)) + 1
            continue
        if int(card.mod) != int(entry.get("last_mod", 0)):
            # Still suspended, but changed outside the importer (manual suspend/edit):
            # keep the pause and record the reason instead of silently resuming.
            if EXTERNAL not in entry["reasons"]:
                entry["reasons"].append(EXTERNAL)
            continue
        col.sched.unsuspend_cards(cids)
        _remove_tags(note, ["betterla::reserve"])
        _add_tags(note, ["betterla::released"])
        col.update_note(note)
        entry["state"] = "released"
        entry["reasons"] = [r for r in entry.get("reasons", []) if r != RESERVE]
        entry["released_at"] = utc_now()
        entry["last_mod"] = max(int(c.mod) for c in note.cards())
        released.append({"task_id": tid, "result": "released"})
        registry["released_today"] = int(registry.get("released_today", 0)) + 1
    return released


def set_mute(col: Any, registry: dict, task_id: str, muted: bool) -> dict:
    entry = registry.get("entries", {}).get(task_id)
    if not entry:
        raise KeyError(task_id)
    note = col.get_note(int(entry["note_id"]))
    reasons = list(entry.get("reasons", []))
    if muted:
        _add_tags(note, ["betterla::mute"])
        if MUTE not in reasons:
            reasons.append(MUTE)
        entry["state"] = "muted"
    else:
        _remove_tags(note, ["betterla::mute"])
        reasons = [r for r in reasons if r != MUTE]
        entry["state"] = "reserve" if int(note.cards()[0].queue) == -1 else "released"
    entry["reasons"] = reasons
    col.update_note(note)
    return entry


def load_registry(path: str) -> dict:
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
        data.setdefault("entries", {})
        data.setdefault("schema_version", SCHEMA_VERSION)
        if not data.get("collection_id"):
            data["collection_id"] = secrets.token_hex(8)
        return data
    return {
        "schema_version": SCHEMA_VERSION,
        "collection_id": secrets.token_hex(8),
        "created_at": utc_now(),
        "entries": {},
        "release_date": None,
        "released_today": 0,
    }


def save_registry(path: str, registry: dict) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(registry, f, ensure_ascii=False, indent=2)
        f.write("\n")
    os.replace(tmp, path)


def build_receipt(plan: dict, results: dict, registry: dict, content_sha256: str, release: Any) -> dict:
    acks = []
    for row in results.get("results", []):
        acks.append(
            {
                "event_id": row.get("event_id"),
                "task_id": row.get("task_id"),
                "revision": row.get("revision"),
                "result": row.get("result"),
                **({"reason": row.get("reason")} if row.get("reason") else {}),
            }
        )
    return {
        "format": "betterla-ack",
        "schema_version": 1,
        "collection_id": registry.get("collection_id"),
        "generated_at": utc_now(),
        "content_release": release,
        "content_sha256": content_sha256,
        "acks": acks,
        "note": "仅记录导入回执；不含调度、分数、数据库 ID、令牌或个人信息。",
    }


def preview_html(content: dict, plan: dict) -> str:
    tasks = {t["task_id"]: t for t in content.get("tasks", [])}
    rows = []
    labels = {
        "create": "新建并暂停（reserve）",
        "update": "原地更新字段",
        "noop": "已是最新",
        "unselect_reserve": "解除 reserve 暂停",
        "unselect_keep": "取消选择（不动调度）",
        "skip": "跳过",
        "retire": "退役并暂停",
    }
    for item in plan.get("items", []):
        task = tasks.get(item["task_id"], {})
        q = html.escape((task.get("question") or item.get("question") or "")[:110])
        rows.append(
            "<tr>"
            f'<td>{html.escape(item["task_id"])}</td>'
            f"<td>{q}</td>"
            f'<td>{labels.get(item["action"], item["action"])}</td>'
            f'<td>{html.escape(item.get("reason") or "")}</td>'
            "</tr>"
        )
    summary = " · ".join(f"{labels.get(k, k)} {v}" for k, v in plan.get("summary", {}).items())
    errors = "".join(f"<li>{html.escape(e)}</li>" for e in plan.get("errors", []))
    warning = ""
    if plan.get("blocked"):
        warning = '<p style="color:#9c3a30"><b>存在被阻止的任务；正式导入不会包含它们。</b></p>'
    if plan.get("qa"):
        warning += '<p style="color:#9c3a30"><b>QA 隔离文件：仅用于测试，不得进入正式复习集合。</b></p>'
    return (
        f"<h2>导入预览</h2><p>{html.escape(summary)}</p>{warning}"
        f"{'<ul>' + errors + '</ul>' if errors else ''}"
        '<table width="100%" cellspacing="0" cellpadding="4" border="1">'
        "<tr><th>TaskID</th><th>题面</th><th>动作</th><th>说明</th></tr>"
        + "".join(rows)
        + "</table>"
    )
