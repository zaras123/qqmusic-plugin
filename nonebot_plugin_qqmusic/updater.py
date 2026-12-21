from importlib.metadata import PackageNotFoundError, version


def get_local_version(_=None):
    try:
        return version("nonebot-plugin-qqmusic")
    except PackageNotFoundError:
        return "2.2.4"


async def get_update_log(_):
    return {"message": f"QQ 音乐 v{get_local_version()} · NoneBot 2.5 / OneBot V11\n多音源点歌、主源切换、歌词双三列自适应。"}
