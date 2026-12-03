"""Tests for the upstream protocol fixes (channel_version, PIN status, captions)."""

import asyncio
from types import SimpleNamespace

from wechatbot.auth import status_needs_verify_code
from wechatbot.client import WeChatBot
from wechatbot.errors import ApiError
from wechatbot.protocol import (
    CHANNEL_VERSION,
    DEFAULT_BOT_AGENT,
    ILINK_APP_CLIENT_VERSION,
    SDK_VERSION,
    UPSTREAM_PROTOCOL_VERSION,
)


def test_channel_version_starts_with_upstream_version():
    assert CHANNEL_VERSION == f"{UPSTREAM_PROTOCOL_VERSION}/wechatbot-python-{SDK_VERSION}"


def test_client_version_header_uses_upstream_version():
    major, minor, patch = (int(p) for p in UPSTREAM_PROTOCOL_VERSION.split("."))
    assert ILINK_APP_CLIENT_VERSION == str((major << 16) | (minor << 8) | patch)


def test_default_bot_agent_uses_sdk_version():
    assert DEFAULT_BOT_AGENT == f"WeChatBot/{SDK_VERSION}"


def test_status_needs_verify_code():
    assert status_needs_verify_code("need_verifycode")
    assert status_needs_verify_code("confirmed_but_need_verifycode")
    assert not status_needs_verify_code("confirmed")
    assert not status_needs_verify_code("verify_code_blocked")


def test_send_rejected():
    assert ApiError("x", errcode=-2).is_send_rejected
    assert not ApiError("x", errcode=-14).is_send_rejected


def test_caption_is_sent_as_its_own_message():
    bot = WeChatBot()
    bot._credentials = SimpleNamespace(base_url="https://api.example", token="t")
    sent: list[list[int]] = []

    async def fake_upload(creds, data, user_id, media_type):
        return SimpleNamespace()

    async def fake_send(base_url, token, msg):
        sent.append([item["type"] for item in msg["item_list"]])
        return {"ret": 0}

    bot._cdn_upload = fake_upload
    bot._api.send_message = fake_send
    asyncio.run(
        bot._send_media_buffer("u", "ctx", b"png", 1, lambda r: {"type": 2}, caption="look")
    )
    assert sent == [[1], [2]]
