"""校验「安装到 Anki addons21 之后」的形态，而不是源码目录的形态。

打包/安装最容易坏的地方不是逻辑，而是目录结构：Anki 直接 import 文件夹本身，
所以 __init__.py 必须在包根、相对导入必须成立、meta.json 与 config.json 必须是
合法 JSON。这里按 Anki 的方式把目标目录当成包加载一次。

没有安装过插件（或没有 Anki）时自动跳过，不影响 CI。
"""

from __future__ import annotations

import importlib.util
import json
import os
import sys
import types
import unittest

ADDON_ID = os.environ.get("BETTERLA_ADDON_ID", "2026113015")


def addons_dir() -> str | None:
    explicit = os.environ.get("ANKI_ADDONS")
    if explicit:
        return explicit
    appdata = os.environ.get("APPDATA")
    if appdata:
        path = os.path.join(appdata, "Anki2", "addons21")
        if os.path.isdir(path):
            return path
    return None


class InstalledLayoutTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        base = addons_dir()
        if not base:
            raise unittest.SkipTest("没有 Anki addons21 目录")
        cls.target = os.path.join(base, ADDON_ID)
        if not os.path.isdir(cls.target):
            raise unittest.SkipTest(f"未安装插件：{cls.target}")

    def test_entry_files_present(self):
        for name in ("__init__.py", "core.py", "gui.py", "config.json", "meta.json"):
            self.assertTrue(os.path.isfile(os.path.join(self.target, name)), name)

    def test_metadata_is_valid_json(self):
        meta = json.load(open(os.path.join(self.target, "meta.json"), encoding="utf-8"))
        self.assertEqual(meta["name"], "BetterLA 选择导入")
        self.assertIsInstance(meta.get("mod"), int)
        conf = json.load(open(os.path.join(self.target, "config.json"), encoding="utf-8"))
        for key in ("site_url", "content_path", "selection_path", "daily_release", "allow_qa"):
            self.assertIn(key, conf)

    def test_package_imports_like_anki_does(self):
        # Anki 在 GUI 就绪前加载插件，这时 aqt.mw 还不存在；插件必须能安全降级。
        if "aqt" not in sys.modules:
            stub = types.ModuleType("aqt")
            stub.mw = None
            sys.modules["aqt"] = stub
        spec = importlib.util.spec_from_file_location(
            ADDON_ID,
            os.path.join(self.target, "__init__.py"),
            submodule_search_locations=[self.target],
        )
        module = importlib.util.module_from_spec(spec)
        sys.modules[ADDON_ID] = module
        spec.loader.exec_module(module)

        self.assertEqual(module.core.MODEL_NAME, "BetterLA 任务")
        self.assertEqual(len(module.core.FIELDS), 12)
        self.assertIn("daily_release", module.core.DEFAULT_SETTINGS)

    def test_no_stray_files_from_source_tree(self):
        """安装目录不该混进 __pycache__ 之外的临时脚本或注册表。"""
        allowed = {
            "__init__.py",
            "core.py",
            "gui.py",
            "config.json",
            "meta.json",
            "registry.json",
            "__pycache__",
        }
        extra = set(os.listdir(self.target)) - allowed
        self.assertEqual(extra, set(), f"安装目录混入了多余文件：{extra}")


if __name__ == "__main__":
    unittest.main()
