"""BetterLA 选择导入 — Anki 桌面插件入口。

安装：把整个 ``betterla_importer`` 目录放进 Anki 的 addons21 目录，
重启 Anki 后菜单 **工具 → BetterLA 选择导入…**。

边界（与网站/合同一致）：
- 只有「已选择 + 已审批」的任务会被创建；QA 文件必须显式允许并进入隔离牌组；
- 同一 TaskID 永远复用同一 note/card，导入不重置调度、不写 revlog；
- reserve 只是「暂停原因之一」，用户手动暂停/Mute 不会被自动恢复；
- 插件不联网，只读写本地集合、注册表与用户选择导入的文件。
"""

from . import core

try:  # 在无 aqt 的环境（单元测试）中保持 core 可用
    from aqt import mw
except Exception:  # pragma: no cover - 仅在没有 Anki 运行时触发
    mw = None

if mw is not None:  # pragma: no cover - GUI 需要真实 Anki 运行时
    from . import gui

    gui.setup()
