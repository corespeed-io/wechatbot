"""Tests for ID-only quotes, the message cache, and send results."""

import asyncio
import json
from types import SimpleNamespace

from wechatbot.client import WeChatBot
from wechatbot.message_cache import CachedMessage, MessageCache, resolve_partial_quote


def _id_only_quote(quoted_id: str) -> dict:
    # Shape from issue #112.
    return json.loads(
        '{"message_id": 9000000000000000001, "from_user_id": "u@im.wechat",'
        ' "to_user_id": "b@im.bot", "create_time_ms": 1700000100000,'
        ' "message_type": 1, "message_state": 2, "context_token": "ctx",'
        ' "item_list": [{"type": 1, "msg_id": "v1:1",'
        ' "ref_msg": {"message_item": {"type": 0, "msg_id": "%s"}},'
        ' "text_item": {"text": "quote"}}]}' % quoted_id
    )


def test_ids_are_exact_strings():
    msg = WeChatBot()._parse_message(_id_only_quote("9000000000000000000"))
    assert msg.message_id == "9000000000000000001"
    assert msg.quoted_message.message_id == "9000000000000000000"
    assert msg.quoted_message.text is None
    assert msg.quoted_message.type is None


def test_svr_id_wins():
    raw = _id_only_quote("1")
    raw["item_list"][0]["ref_msg"]["svr_id"] = 18446744073709551615
    msg = WeChatBot()._parse_message(raw)
    assert msg.quoted_message.message_id == "18446744073709551615"


def test_cache_fills_quote_and_evicts():
    cache = MessageCache(2)
    cache.put("9000000000000000000", CachedMessage("original", "text", True))
    msg = WeChatBot()._parse_message(_id_only_quote("9000000000000000000"))
    cache.resolve(msg.quoted_message)
    assert msg.quoted_message.text == "original"
    assert msg.quoted_message.from_bot is True
    cache.put("a", CachedMessage("a", "text", False))
    cache.put("b", CachedMessage("b", "text", False))
    assert cache.get("9000000000000000000") is None


def test_partial_quote():
    partial = {"start": "two", "end": "four", "startindex": 1, "endindex": 0}
    assert resolve_partial_quote("one two three two four", partial) == "two four"


def test_send_returns_message_id_and_caches_text():
    bot = WeChatBot()
    bot._credentials = SimpleNamespace(base_url="https://api.example", token="t")

    async def fake_send(base_url, token, msg):
        return {"ret": 0, "message_id": 18446744073709551615}

    bot._api.send_message = fake_send
    result = asyncio.run(bot._send_content("u", "ctx", "answer"))
    assert result.message_id == "18446744073709551615"
    assert bot._message_cache.get("18446744073709551615").text == "answer"
