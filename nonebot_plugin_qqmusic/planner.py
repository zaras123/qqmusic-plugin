"""Optional chat-completions planner. Only explicit requests are forwarded."""

from urllib.parse import urlsplit

import httpx


class ChatPlanner:
    def __init__(self, cfg):
        self.url = cfg.qqmusic_ai_endpoint
        self.model = cfg.qqmusic_ai_model
        self.key = cfg.qqmusic_ai_key

    async def __call__(self, prompt, text):
        parsed = urlsplit(self.url)
        if (
            not parsed.hostname
            or parsed.username
            or parsed.password
            or parsed.query
            or parsed.fragment
        ):
            raise ValueError("Invalid planner endpoint")
        if parsed.scheme != "https" and not (
            parsed.scheme == "http"
            and parsed.hostname in ("127.0.0.1", "::1", "localhost")
        ):
            raise ValueError("Remote planner requires HTTPS")
        key = self.key.get_secret_value()
        headers = {"Authorization": "Bearer " + key} if key else {}
        async with httpx.AsyncClient(
            timeout=25, follow_redirects=False, trust_env=False
        ) as client:
            reply = await client.post(
                self.url,
                headers=headers,
                json={
                    "model": self.model,
                    "messages": [
                        {"role": "system", "content": prompt},
                        {"role": "user", "content": text},
                    ],
                    "stream": False,
                },
            )
            reply.raise_for_status()
            return reply.json()["choices"][0]["message"]["content"]
