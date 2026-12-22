from pathlib import Path

import pytest

from nonebot_plugin_qqmusic import updater


def test_release_sections_parse_and_skip_unversioned(tmp_path):
    (tmp_path / "CHANGELOG.md").write_text(
        "# 更新日志\n\n## v1.2.3\n\n- 第一条\n- 第二条\n\n## 未发布\n\n- 忽略\n\n## v1.2.2\n\n- 旧版本\n",
        encoding="utf8",
    )
    sections = updater.read_release_sections(tmp_path)
    assert list(sections) == ["1.2.3", "1.2.2"]
    assert sections["1.2.3"] == "- 第一条\n- 第二条"


def test_current_repository_changelog_matches_version():
    root = Path(__file__).resolve().parents[1]
    sections = updater.read_release_sections(root)
    assert "2.2.4" in sections
    assert "NoneBot 分支" in sections["2.2.4"]


@pytest.mark.asyncio
async def test_update_log_trims_long_notes(tmp_path, monkeypatch):
    notes = "\n".join(f"- 第{i}行" for i in range(400))
    (tmp_path / "CHANGELOG.md").write_text(
        f"# 更新日志\n\n## v9.8.7\n\n{notes}\n", encoding="utf8"
    )
    monkeypatch.setattr(updater, "get_local_version", lambda _=None: "9.8.7")
    result = await updater.get_update_log(tmp_path)
    message = result["message"]
    assert "v9.8.7 更新日志" in message
    assert "完整记录见仓库 CHANGELOG.md" in message
    assert "不会在聊天内自动覆盖文件" in message
    assert len(message) < 1900
