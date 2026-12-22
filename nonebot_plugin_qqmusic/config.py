"""NoneBot settings + separate storage for changes made by superusers."""

import json
import os
import tempfile
from hashlib import sha256
from pathlib import Path
from typing import Any

from pydantic import BaseModel, Field, SecretStr


class Config(BaseModel):
    qqmusic_ai_endpoint: str = ""
    qqmusic_ai_model: str = ""
    qqmusic_ai_key: SecretStr = SecretStr("")
    qqmusic_web_enabled: bool = False
    qqmusic_web_port: int = Field(default=37892, ge=0, le=65535)
    qqmusic_web_password: SecretStr = SecretStr("")
    qqmusic_api_base: str | None = None
    qqmusic_api_token: SecretStr | None = None
    qqmusic_data_dir: Path | None = None
    qqmusic: dict[str, Any] = Field(default_factory=dict, repr=False)


def write_json(path, value):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(
        dir=path.parent, delete=False, mode="w", encoding="utf8"
    ) as stream:
        try:
            json.dump(value, stream, ensure_ascii=False)
            stream.close()
            os.replace(stream.name, path)
        finally:
            stream.close()
            Path(stream.name).unlink(missing_ok=True)


class Settings(dict):
    def __init__(self, cfg: Config):
        from .planner import ChatPlanner

        self.planner = (
            ChatPlanner(cfg)
            if cfg.qqmusic_ai_endpoint and cfg.qqmusic_ai_model
            else None
        )
        self.web_enabled = cfg.qqmusic_web_enabled
        self.web_port = cfg.qqmusic_web_port
        self.web_password = cfg.qqmusic_web_password.get_secret_value()
        self.token_managed = bool(
            cfg.qqmusic_api_token
            and cfg.qqmusic_api_token.get_secret_value()
            or cfg.qqmusic.get("apiToken")
            or os.getenv("QQMUSIC_API_TOKEN")
        )
        if cfg.qqmusic_data_dir is not None:
            self.directory = cfg.qqmusic_data_dir.resolve()
        else:
            import nonebot_plugin_localstore as localstore

            self.directory = Path(localstore.get_plugin_data_dir()).resolve()
        self.path = self.directory / "settings.json"
        defaults = json.loads(
            Path(__file__).with_name("defaults.json").read_text("utf8")
        )
        self.base = {**defaults, **cfg.qqmusic}
        if cfg.qqmusic_api_base:
            self.base["apiBase"] = cfg.qqmusic_api_base
        overrides = (
            json.loads(self.path.read_text("utf8")) if self.path.exists() else {}
        )
        super().__init__({**self.base, **overrides})
        if self.token_managed:
            self["apiBase"] = self.base["apiBase"]
            self["apiToken"] = self.base.get("apiToken", "")
        if cfg.qqmusic_api_token and cfg.qqmusic_api_token.get_secret_value():
            self["apiToken"] = cfg.qqmusic_api_token.get_secret_value()

    def save_config(self):
        write_json(
            self.path,
            {
                k: v
                for k, v in self.items()
                if not (self.token_managed and k == "apiToken")
                and v != self.base.get(k)
            },
        )


class Storage:
    def _path(self, key):
        return self._data_dir / "store" / (sha256(key.encode()).hexdigest() + ".json")

    async def get_kv_data(self, key, default=None):
        path = self._path(key)
        return json.loads(path.read_text("utf8")) if path.exists() else default

    async def put_kv_data(self, key, value):
        write_json(self._path(key), value)
