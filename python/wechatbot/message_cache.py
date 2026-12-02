"""In-memory cache of recent messages, used to fill ID-only quotes."""

from __future__ import annotations

import hashlib
from collections import OrderedDict
from dataclasses import dataclass
from typing import Any

from .types import ContentType, QuotedMessage


@dataclass
class CachedMessage:
    text: str
    type: ContentType
    from_bot: bool


class MessageCache:
    """Recent messages keyed by server message ID; oldest evicted first.

    Newer WeChat clients send only the ID of a quoted message
    (``ref_msg.svr_id`` or ``ref_msg.message_item.msg_id``). The SDK keeps the
    messages it receives and sends here so it can fill ``quoted_message.text``.
    It does not survive a restart.
    """

    def __init__(self, max_entries: int) -> None:
        self._max = max_entries
        self._entries: OrderedDict[str, CachedMessage] = OrderedDict()

    def get(self, message_id: str) -> CachedMessage | None:
        return self._entries.get(message_id)

    def put(self, message_id: str | None, message: CachedMessage) -> None:
        if not message_id or self._max <= 0:
            return
        self._entries.pop(message_id, None)
        self._entries[message_id] = message
        while len(self._entries) > self._max:
            self._entries.popitem(last=False)

    def resolve(self, quoted: QuotedMessage | None) -> QuotedMessage | None:
        """Fill a quoted message's text and type from the cache."""
        if quoted is None or not quoted.message_id:
            return quoted
        hit = self._entries.get(quoted.message_id)
        if hit is None:
            return quoted
        quoted.from_bot = hit.from_bot
        if quoted.type is None:
            quoted.type = hit.type
        if not quoted.text:
            part = (
                resolve_partial_quote(hit.text, quoted.partial_text)
                if quoted.partial_text
                else None
            )
            quoted.text = part if part is not None else hit.text
        return quoted


def _nth_index(text: str, value: str, occurrence: int, start: int = 0) -> int:
    if not value or not isinstance(occurrence, int) or occurrence < 0:
        return -1
    position = start
    for current in range(occurrence + 1):
        position = text.find(value, position)
        if position < 0:
            return -1
        if current < occurrence:
            position += len(value)
    return position


def _candidate(full: str, partial: dict[str, Any], relative: bool) -> str | None:
    start_s, end_s = partial.get("start", ""), partial.get("end", "")
    start = _nth_index(full, start_s, partial.get("startindex", 0))
    if start < 0:
        return None
    end = (
        _nth_index(full, end_s, partial.get("endindex", 0), start + len(start_s))
        if relative
        else _nth_index(full, end_s, partial.get("endindex", 0))
    )
    if end < start:
        return None
    return full[start : end + len(end_s)]


def resolve_partial_quote(full_text: str, partial: dict[str, Any]) -> str | None:
    """Cut the quoted part out of the full text (``ref_msg.partial_text``).

    ``endindex`` is seen both as a global and a relative occurrence count;
    ``quotemd5``, when present, picks the right one. Ported from openclaw-weixin.
    """
    if not full_text or not partial.get("start") or not partial.get("end"):
        return None
    candidates: list[str] = []
    for relative in (False, True):
        c = _candidate(full_text, partial, relative)
        if c and c not in candidates:
            candidates.append(c)
    md5 = (partial.get("quotemd5") or "").lower()
    if not md5:
        return candidates[0] if candidates else None
    for c in candidates:
        if hashlib.md5(c.encode("utf-8")).hexdigest() == md5:
            return c
    return None
