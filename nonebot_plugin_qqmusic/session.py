"""Message intents and the OneBot V11 delivery boundary."""

import asyncio
import re
from dataclasses import dataclass
from pathlib import Path

from nonebot import get_bot
from nonebot.adapters.onebot.v11 import Bot, Message, MessageEvent, MessageSegment


@dataclass
class Plain:
    text: str


@dataclass
class Media:
    ref: str

    @classmethod
    def fromFileSystem(cls, path):
        return cls(Path(path).resolve().as_uri())

    @classmethod
    def fromURL(cls, url):
        return cls(url)

    @classmethod
    def fromBase64(cls, payload):
        return cls("base64://" + payload.removeprefix("base64://"))


class Record(Media):
    pass


class Image(Media):
    pass


class Video(Media):
    pass


@dataclass
class File:
    name: str
    file: str


@dataclass
class MessageChain:
    chain: list


class Peer:
    def get_group_id(self):
        return self.group

    def get_sender_id(self):
        return self.user

    def get_self_id(self):
        return self.bot.self_id

    def get_platform_name(self):
        return "onebot.v11"

    get_platform_id = get_platform_name

    def is_private_chat(self):
        return not self.group

    async def send(self, chain):
        from .transport import onebot, _local

        msg = Message()

        async def flush():
            if msg:
                if self.group:
                    await self.bot.send_group_msg(
                        group_id=int(self.group), message=Message(msg)
                    )
                else:
                    await self.bot.send_private_msg(
                        user_id=int(self.user), message=Message(msg)
                    )
                msg.clear()

        for part in chain.chain:
            if isinstance(part, Plain):
                msg.append(MessageSegment.text(str(part.text)))
            elif isinstance(part, File):
                await flush()
                action = "upload_group_file" if self.group else "upload_private_file"
                await onebot(self, action, {"file": part.file, "name": part.name})
            elif isinstance(part, Media):
                ref = part.ref
                if ref.startswith("file://"):
                    path = Path(_local(ref))
                    # Remote OneBot instances cannot read the bot host's filesystem.
                    if (
                        isinstance(part, Image)
                        or path.stat().st_size <= 12 * 1024 * 1024
                    ):
                        ref = await asyncio.to_thread(path.read_bytes)
                factory = {
                    Image: MessageSegment.image,
                    Record: MessageSegment.record,
                    Video: MessageSegment.video,
                }
                msg.append(factory[type(part)](ref))
            else:
                raise TypeError("unsupported media")
        await flush()
        self.sent = True
        return True


class Session(Peer):
    def __init__(self, bot: Bot, event: MessageEvent, admin: bool):
        self.bot = bot
        self.message_obj = event
        self.message_str = event.get_plaintext().strip()
        self.user = event.get_user_id()
        self.group = str(getattr(event, "group_id", "") or "")
        self.admin = admin
        self.sent = self.stopped = False
        target = "group:" + self.group if self.group else "private:" + self.user
        self.unified_msg_origin = f"ob11:{bot.self_id}:{target}"

    def get_messages(self):
        return self.message_obj.get_message()

    def get_sender_name(self):
        return (
            self.message_obj.sender.card
            or self.message_obj.sender.nickname
            or self.user
        )

    def is_admin(self):
        return self.admin

    def stop_event(self):
        self.stopped = True


class ProactiveEvent(Peer):
    def __init__(self, scope, uid):
        match = re.fullmatch(r"ob11:(\d+):(group|private):(\d+)", scope)
        if not match:
            raise ValueError("invalid subscription scope")
        account, kind, peer = match.groups()
        self.bot = get_bot(account)
        if not isinstance(self.bot, Bot):
            raise TypeError("expected OneBot V11")
        self.group = peer if kind == "group" else ""
        self.user = peer if kind == "private" else ""
        self.unified_msg_origin = scope
        self.qqmusic_user_key = uid

    def get_sender_name(self):
        return "定时推送"
