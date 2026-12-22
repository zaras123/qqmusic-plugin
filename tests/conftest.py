import nonebot
from nonebot.adapters.onebot.v11 import Adapter

nonebot.init(superusers={"10001"}, qqmusic_api_token="test-only", localstore_use_cwd=True)
nonebot.get_driver().register_adapter(Adapter)
assert nonebot.load_plugin("nonebot_plugin_qqmusic")
