# wechatbot-sdk — Python SDK

WeChat iLink Bot SDK for Python — async, typed, production-grade.

## Install

```bash
pip install wechatbot-sdk
```

Requires Python ≥ 3.9. Dependencies: `aiohttp`, `cryptography`.

### Codex text and image chat (Windows/Python)

The optional [Codex bridge example](CODEX-WECHAT.md) connects WeChat to a locally
authenticated Codex CLI. It supports single-image understanding, follow-up questions
about the most recent image, and `/reset` for text and image context. It only replies
to the QR-login account and is a chat-only example, not a remote code-execution agent.

From a source checkout's `python` directory, install `pip install -e ".[codex]"`
and run `python examples/codex_bot.py`. The guide includes Windows PowerShell setup,
the `start-codex.cmd` launcher, image limits, privacy notes and opt-in live self-tests.

## Quick Start

```python
from wechatbot import WeChatBot

bot = WeChatBot()

@bot.on_message
async def handle(msg):
    await bot.send_typing(msg.user_id)
    await bot.reply(msg, f"Echo: {msg.text}")

bot.run()  # login + start in one call
```

Or with async control:

```python
import asyncio
from wechatbot import WeChatBot

async def main():
    bot = WeChatBot()
    await bot.login()

    @bot.on_message
    async def handle(msg):
        await bot.reply(msg, f"Echo: {msg.text}")

    await bot.start()

asyncio.run(main())
```

## Configuration

```python
bot = WeChatBot(
    base_url="https://ilinkai.weixin.qq.com",   # default
    cred_path="~/.wechatbot/credentials.json",   # default
    on_qr_url=lambda url: print(f"Scan: {url}"),
    on_scanned=lambda: print("Scanned!"),
    on_expired=lambda: print("Expired..."),
    on_error=lambda err: print(f"Error: {err}"),
    on_verify_code=lambda is_retry: input("PIN: "),  # digits WeChat shows on the phone
    bot_agent="MyApp/1.0",          # sent as base_info.bot_agent
    message_cache_size=1000,        # recent messages kept to fill quoted text; 0 disables
    route_tag=None,                 # deployment route tag, only if WeChat gave you one
    verify_pin=False,               # ask WeChat to require the phone PIN when binding
)
```

Without `on_verify_code`, the SDK reads the PIN from stdin, and raises
`AuthError` when stdin is not a terminal.

## API Reference

| Method | Description |
|---|---|
| `await bot.login(force=False)` | QR login (auto-skips if creds exist) |
| `await bot.start()` | Start long-poll loop |
| `bot.run()` | Sync: login + start |
| `bot.stop()` | Stop gracefully |
| `bot.on_message(handler)` | Register handler (also works as decorator) |
| `await bot.reply(msg, text)` | Reply (auto context_token + stop typing) |
| `await bot.send(user_id, text)` | Send to user (needs prior context) |
| `await bot.send_typing(user_id)` | Show "typing..." indicator |
| `await bot.stop_typing(user_id)` | Cancel typing indicator |
| `await bot.reply_media(msg, content)` | Reply with media (image, file, video) |
| `await bot.send_media(user_id, content)` | Send media to user (needs prior context) |
| `await bot.download(msg)` | Download media from incoming message |
| `await bot.download_raw(media, aeskey, max_bytes=None)` | Download/decrypt CDN media, with an optional byte limit |
| `await bot.upload(data, user_id, media_type)` | Upload file to CDN (does not send) |

`reply`, `reply_media`, `send` and `send_media` return a `SendResult` with
`message_id` (the server ID as a string; a later quote of this message refers
to it) and `caption_message_id`. A caption goes out as its own text message
before the media, because WeChat rejects text and media in one message.

WeChat lets a bot message a user only within 24 hours of the user's last
message, and only a few times before the user writes again. A rejected send
raises `ApiError` with `is_send_rejected` true (`ret=-2`).

### Quoted messages

Newer WeChat clients often send only the ID of a quoted message. The SDK keeps
the last `message_cache_size` received and sent messages in memory and fills
`msg.quoted_message.text` when it has seen the quoted message. The quote also
has `message_id`, `from_bot`, and `partial_text` (present when only part of the
message was quoted). A restart clears the cache.

### Underscores in text

WeChat renders bot text as Markdown, so `file_name.txt` can show as
`filename.txt`. `protect_underscores(text)` replaces `_` outside code spans
with the full-width `＿` (U+FF3F). Copied text then contains `＿`, so the SDK
does not apply it automatically.

```python
from wechatbot import protect_underscores
await bot.reply(msg, protect_underscores("Saved EPS_manuscript_CN.pdf"))
```

## Media Operations

### Sending Media

```python
# Reply with an image
await bot.reply_media(msg, {"image": png_bytes})

# Reply with a file
await bot.reply_media(msg, {"file": data, "file_name": "report.pdf"})

# Reply with a video
await bot.reply_media(msg, {"video": mp4_bytes, "caption": "Check this"})

# Send media proactively (needs prior context_token)
await bot.send_media(user_id, {"image": png_bytes})
```

### Downloading Media

```python
@bot.on_message
async def handle(msg):
    # Auto-detect and download (priority: image > file > video > voice)
    media = await bot.download(msg)
    if media:
        print(f"Type: {media.type}, Size: {len(media.data)} bytes")
        if media.file_name:
            print(f"Filename: {media.file_name}")

    # Or download a raw CDN reference directly
    if msg.images:
        raw = await bot.download_raw(msg.images[0].media, msg.images[0].aes_key)

        # Optional: bound both the encrypted stream (including padding) and plaintext.
        # Raises MediaError if the download exceeds the limit.
        raw = await bot.download_raw(
            msg.images[0].media, msg.images[0].aes_key, max_bytes=10 * 1024 * 1024
        )
```

### Uploading to CDN

```python
# Upload without sending — returns UploadResult with CDN metadata
result = await bot.upload(file_bytes, user_id, media_type=3)
```

## Message Types

```python
@dataclass
class IncomingMessage:
    user_id: str
    text: str
    type: Literal["text", "image", "voice", "file", "video"]
    timestamp: datetime
    images: list[ImageContent]
    voices: list[VoiceContent]
    files: list[FileContent]
    videos: list[VideoContent]
    quoted_message: QuotedMessage | None
    raw: dict
    message_id: str | None    # server ID (uint64 as a string)

@dataclass
class QuotedMessage:
    title: str | None
    text: str | None
    type: str | None
    message_id: str | None
    from_bot: bool | None
    partial_text: dict | None
```

## AES-128-ECB Crypto

```python
from wechatbot import (
    generate_aes_key, encrypt_aes_ecb, decrypt_aes_ecb, decode_aes_key
)

key = generate_aes_key()
ct = encrypt_aes_ecb(b"Hello", key)
pt = decrypt_aes_ecb(ct, key)

# Decode protocol key (all 3 formats)
k = decode_aes_key("ABEiM0RVZneImaq7zN3u/w==")       # base64(raw)
k = decode_aes_key("00112233445566778899aabbccddeeff") # hex
```

## Project Structure

```
python/
├── wechatbot/
│   ├── __init__.py      ← Public exports
│   ├── client.py        ← WeChatBot (login, start, reply, send)
│   ├── protocol.py      ← Raw iLink API calls
│   ├── auth.py          ← QR login + credential persistence
│   ├── types.py         ← All types (dataclasses)
│   ├── errors.py        ← Error hierarchy
│   └── crypto.py        ← AES-128-ECB encrypt/decrypt
├── examples/
│   └── echo_bot.py
├── tests/
│   ├── test_crypto.py   ← 10 tests
│   └── test_client.py   ← 8 tests
└── pyproject.toml
```

## Testing

```bash
pip install -e ".[dev,codex]"
pytest
```

## License

MIT
