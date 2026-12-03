"""Text helpers for WeChat delivery."""

from __future__ import annotations

import re

#: Full-width low line (U+FF3F). WeChat shows it as a character, not markup.
FULLWIDTH_UNDERSCORE = "＿"

_CODE = re.compile(r"(```[\s\S]*?```|`[^`\n]*`)")


def protect_underscores(text: str) -> str:
    """Keep underscores visible in WeChat.

    WeChat renders bot text as Markdown, so ``EPS_manuscript_CN.pdf`` shows as
    ``EPSmanuscriptCN.pdf`` and ``\\_`` does not help (issue #79). This replaces
    every ``_`` outside code spans and fences with the full-width ``＿``
    (U+FF3F). Text the user copies then contains ``＿``, not ``_``.
    """
    parts = _CODE.split(text)
    return "".join(
        part if i % 2 else part.replace("_", FULLWIDTH_UNDERSCORE)
        for i, part in enumerate(parts)
    )
