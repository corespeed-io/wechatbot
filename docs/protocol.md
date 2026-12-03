# WeChat iLink Bot API Protocol Reference

The four SDKs in this repository implement the HTTP JSON protocol of the
iLink bot backend. The reference implementation is Tencent's
[openclaw-weixin](https://github.com/Tencent/openclaw-weixin) plugin
(npm `@tencent-weixin/openclaw-weixin`). Its own reference is
[`docs/protocol.md`](https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol.md).

## Sync state

| | |
|---|---|
| Upstream protocol version | **3.0.0** (`UPSTREAM_PROTOCOL_VERSION` in each SDK) |
| Upstream commit read | `ffc7ae1` on `main`, 2026-11-20 (release `v3.0.0-beta-1` plus one fix) |
| Last stable upstream release | `v2.4.10` |

To sync again, run `scripts/upstream-diff.sh` and port wire changes to all
four SDKs and this file. The weekly `upstream-check` workflow opens an issue
when upstream publishes a new npm version.

What this file does not cover: upstream features that live in the OpenClaw
plugin, not on the wire. See [Not ported](#not-ported).

## Transport

- JSON over HTTPS. Normal API methods use `POST`; QR status polling uses `GET`.
- API base URL: `https://ilinkai.weixin.qq.com`. After login, use the
  `baseurl` the server returned.
- CDN base URL: `https://novac2c.cdn.weixin.qq.com/c2c`.
- Byte fields in JSON are base64 strings.

## Common metadata

### Headers

| Header | Value | Sent on |
|---|---|---|
| `Content-Type` | `application/json` | JSON POST |
| `AuthorizationType` | `ilink_bot_token` | JSON POST, including `get_bot_qrcode` |
| `Authorization` | `Bearer <bot_token>` | Authenticated bot API POST. Not on `get_bot_qrcode` |
| `X-WECHAT-UIN` | base64 of the decimal string of a random uint32 | JSON POST |
| `iLink-App-Id` | `bot` | every request |
| `iLink-App-ClientVersion` | upstream version as `0x00MMNNPP`, sent as a decimal string. `3.0.0` → `196608` | every request |
| `SKRouteTag` | the route tag, when configured | every request |

### Route tag

A deployment may be given a route tag, for example `10086`. When it is set,
every API URL also carries `_cradle_hostname=g<routeTag>`. A tag that already
starts with `g` is sent as is. SDK option: `routeTag` (Node), `route_tag`
(Python, Rust), `RouteTag` (Go). Leave it unset unless WeChat gave you one.

### `base_info`

Every authenticated POST body carries:

```json
{ "base_info": { "channel_version": "3.0.0/wechatbot-node-2.3.0", "bot_agent": "WeChatBot/2.3.0" } }
```

**`channel_version`.** The server identifies the client from it. It reads the
first three decimal numbers as the **openclaw-weixin** version and ignores the
rest. A value it cannot read, or one below its minimum, is treated as
unsupported. A host with its own version must therefore send the upstream
version first and its own version as a suffix. The SDKs send
`<UPSTREAM_PROTOCOL_VERSION>/wechatbot-<lang>-<sdk version>`.

| String | Server reads |
|---|---|
| `3.0.0/wechatbot-go-0.3.0` | `3.0.0` |
| `v3.0.1-rc.1` | `3.0.1` |
| `0.1.0` (what the Go SDK sent before) | `0.1.0`, an old openclaw-weixin |
| `hermes-1.2.0`, `3.0` | not recognized |

**`bot_agent`.** An optional observability identifier, not used for routing.
Grammar: `product *( SP product )`, `product = name "/" version [ SP "(" comment ")" ]`,
at most 256 bytes. The SDKs default to `WeChatBot/<sdk version>`. Divergence:
upstream keeps the valid tokens of a partly invalid value; the SDKs fall back
to the default for the whole value.

### Return codes

| Code | Meaning | SDK behavior |
|---|---|---|
| `ret: 0` | Success | — |
| `ret` or `errcode` `-14` | Bot token is stale | Pause, clear state, log in again |
| `ret: -2` from `sendmessage` | Send rejected | Error explains the usual causes (below) |

`ret: -2` from `sendmessage` most often means the bot may not message this
user now: the user has not written to the bot in the last 24 hours, or the bot
already sent many messages since the user's last message. A malformed
`item_list`, such as text and media in one message, also returns `-2`. The
user must message the bot again. No client can lift this limit.

## QR-code login

### 1. Get the bind QR code

```http
POST /ilink/bot/get_bot_qrcode?bot_type=3
```

Always sent to `https://ilinkai.weixin.qq.com`. Uses the JSON POST headers
without `Authorization`, and no `base_info`.

```json
{ "local_token_list": ["<bot_token>"] }
```

- `local_token_list`: up to ten known local bot tokens, newest first. It lets
  the server answer `binded_redirect` for a bot that is already bound here.
- `bot_spam_business_data`: only when the PIN is forced (`verifyPin` /
  `verify_pin` / `VerifyPin`). It is the standard base64 of the UTF-8 JSON
  `{"verify_pin":1}`, that is `eyJ2ZXJpZnlfcGluIjoxfQ==`.
- `bot_spam_ticket`: only for upstream's "bind another owner's bot" flow.
  The SDKs do not implement that flow (see [Not ported](#not-ported)).

Response: `{ "qrcode": "<value>", "qrcode_img_content": "<url to show as a QR code>" }`.
Show `qrcode_img_content`; poll with `qrcode`.

### 2. Poll the status

```http
GET /ilink/bot/get_qrcode_status?qrcode=<qrcode>[&verify_code=<digits>]
```

A long poll: the server holds it about 30–35 s. The SDKs wait 40 s and treat
a timeout or network error as `wait`.

| `status` | Meaning | Client action |
|---|---|---|
| `wait` | No change | Poll again |
| `scaned` | Scanned. If `verify_code` was sent, the digits were accepted | Drop the stored digits |
| `confirmed` | Logged in | Save `bot_token`, `ilink_bot_id`, `baseurl`, `ilink_user_id` |
| `expired` | QR expired | Get a new QR code |
| any status that **contains** `need_verifycode` | WeChat shows digits on the phone | Ask for them; send `verify_code` on the next poll. The same status again means wrong digits |
| `verify_code_blocked` | Too many wrong digits | Get a new QR code |
| `scaned_but_redirect` | Another data center | Poll `https://<redirect_host>` from now on |
| `binded_redirect` | Already bound to this client | Reuse the stored credentials |

`need_verifycode` and `confirmed_but_need_verifycode` both ask for the PIN.
Match on "contains", not on equality.

After 3 refreshes (expired or blocked), stop and ask the user to start over.

## Bot API

All requests in this section carry the common headers, `Authorization`, and
`base_info`.

| Operation | Path |
|---|---|
| Long-poll for messages | `POST /ilink/bot/getupdates` |
| Send a message | `POST /ilink/bot/sendmessage` |
| Get upload parameters | `POST /ilink/bot/getuploadurl` |
| Get config and typing ticket | `POST /ilink/bot/getconfig` |
| Set or cancel typing | `POST /ilink/bot/sendtyping` |
| Client started | `POST /ilink/bot/msg/notifystart` |
| Client stopped | `POST /ilink/bot/msg/notifystop` |

### `getupdates`

```json
{ "get_updates_buf": "<cursor from the last response, or empty>" }
```

Response: `{ "ret": 0, "msgs": [WeixinMessage], "get_updates_buf": "<next cursor>", "longpolling_timeout_ms": 35000 }`.
Save the cursor only when it is non-empty. A client timeout is an empty
result, not an error.

### `sendmessage`

```json
{
  "msg": {
    "from_user_id": "",
    "to_user_id": "<user id>",
    "client_id": "<uuid>",
    "message_type": 2,
    "message_state": 2,
    "context_token": "<from the user's last message>",
    "item_list": [{ "type": 1, "text_item": { "text": "Hello" } }]
  }
}
```

Response: `{ "ret": 0, "message_id": 18446744073709551615 }`. `message_id` is the
server ID of the sent message. The SDKs return it from every send. Keep it if
you want to match a later quote of this message.

- **One item per message.** Send a caption as its own text message before the
  media message. `[text_item, image_item]` in one `item_list` returns
  `ret: -2 invalid arguments`.
- **`context_token`.** Pass back the token of the user's latest inbound
  message. Cache it per user, persist it across restarts, and clear it on
  re-login.
- An HTTP 200 with an empty body happens for item types the server does not
  support, for example tool-call items.

### `getuploadurl` and the CDN

```json
{
  "filekey": "<random hex>",
  "media_type": 1,
  "to_user_id": "<user id>",
  "rawsize": 12345,
  "rawfilemd5": "<md5 of plaintext>",
  "filesize": 12352,
  "no_need_thumb": true,
  "aeskey": "<16-byte key as hex>"
}
```

`media_type`: `1` image, `2` video, `3` file, `4` voice. `filesize` is the
ciphertext size after AES-128-ECB with PKCS#7 padding.

Response: `{ "upload_param": "...", "upload_full_url": "<optional>" }`. Prefer
`upload_full_url`; otherwise POST to
`<cdn>/upload?encrypted_query_param=<upload_param>&filekey=<filekey>`.

Upload: POST the ciphertext with `Content-Type: application/octet-stream`.
Success is HTTP 200 with a non-empty `x-encrypted-param` response header,
which is the download parameter. Abort on 4xx; retry other failures, three
attempts in total.

Download: prefer `media.full_url`; otherwise GET
`<cdn>/download?encrypted_query_param=<url-encoded encrypt_query_param>`,
then decrypt with AES-128-ECB.

AES key formats accepted on download:

| Format | Where |
|---|---|
| base64 of 16 raw bytes | `media.aes_key` |
| base64 of a 32-character hex string | `media.aes_key` (what senders produce) |
| 32-character hex string | `image_item.aeskey`, which wins over `media.aes_key` |

### `getconfig` and `sendtyping`

`getconfig` takes `{ "ilink_user_id", "context_token" }` and returns
`{ "ret": 0, "typing_ticket": "<base64>" }`. `sendtyping` takes
`{ "ilink_user_id", "typing_ticket", "status" }`, where `status` is `1`
typing and `2` cancel.

### `notifystart` and `notifystop`

Body: only `base_info`. Send `notifystart` when polling starts and
`notifystop` when it stops. Failures are not fatal.

## Message model

### `WeixinMessage`

| Field | Type | Notes |
|---|---|---|
| `seq` | number | |
| `message_id` | **uint64** | Up to 2^64−1. Parse exactly; see below |
| `from_user_id` / `to_user_id` | string | `…@im.wechat` users, `…@im.bot` bots |
| `client_id` | string | |
| `create_time_ms` | number | |
| `message_type` | number | `1` user, `2` bot |
| `message_state` | number | `0` new, `1` generating, `2` finished |
| `context_token` | string | Pass back when replying |
| `item_list` | `MessageItem[]` | |

### `MessageItem`

| `type` | Payload |
|---:|---|
| `0` | none; an empty placeholder, seen in ID-only quotes |
| `1` | `text_item` |
| `2` | `image_item` |
| `3` | `voice_item` (`text` holds a transcript when present) |
| `4` | `file_item` (`len` is the plaintext size as a decimal string) |
| `5` | `video_item` |
| `11` / `12` | `tool_call_start_item` / `tool_call_result_item` |

Common item fields: `msg_id` (uint64 or a string such as `v1:…`) and an
optional `ref_msg`. Decoders must accept unknown `type` values. One unknown
item must not fail the whole `getupdates` batch.

### Exact uint64 IDs

`message_id`, `msg_id` and `svr_id` are uint64 values sent as JSON numbers.
A float64 parser (JavaScript `JSON.parse`) rounds them above 2^53, and an
int64 field overflows above 2^63. The SDKs keep them as decimal strings:
Node quotes these three keys before `JSON.parse`, Go and Rust decode them
into string types, and Python's `int` is already exact.

### Quoted messages (`ref_msg`)

```json
{
  "ref_msg": {
    "title": "<optional summary>",
    "message_item": { "type": 1, "text_item": { "text": "<quoted text>" } },
    "svr_id": 9000000000000000000,
    "partial_text": { "start": "…", "end": "…", "startindex": 0, "endindex": 0, "quotemd5": "<md5>" }
  }
}
```

Newer WeChat clients often send **only the ID** of the quoted message, with no
text: either `svr_id`, or `message_item.msg_id` inside an empty type-0 item.
The ID equals the `message_id` of the quoted message, received or sent.
`svr_id` wins when both are present.

To show the quoted text, a client must keep recent messages by ID. The SDKs
keep the last 1000 received and sent messages in memory (`messageCacheSize`
/ `message_cache_size` / `MessageCacheSize`) and fill
`quotedMessage.text` from it. Upstream keeps a SQLite store instead.

`partial_text` means the user quoted part of the message. Find the
`startindex`-th occurrence of `start`; then the `endindex`-th occurrence of
`end`, counted either from the start of the text or from just after `start`.
When `quotemd5` is present, it picks the candidate whose MD5 matches.

## Not ported

These upstream features are not part of the wire protocol, or are opt-in
flows the SDKs leave out:

- **Real-name bind for another owner's bot** (`bot_spam_ticket`, the
  `weixin110.qq.com/security/acct/botrealnameverifycgi` CGI with
  `get_auth_url` / `query_auth_result`). Off by default upstream
  (`promptBindOwner: false`). Self-bind, the default, does not use it.
- Plugin runtime features: inbound batching, the inbound journal, error
  notices, tool-progress messages and their circuit breaker, the streaming
  Markdown filter, and the SQLite quote store.
- `openclaw.plugin.json` packaging and OpenClaw host compatibility fixes.

## Known limits

- **24-hour window.** The bot can message a user only within 24 hours of the
  user's last message, and only a limited number of times before the user
  writes again. See `ret: -2` above.
- **Groups.** The bot API has no group chat support.
- **Outbound voice.** `media_type: 4` exists, but neither upstream nor the
  SDKs send voice messages. A voice file arrives as a file attachment.
- **Markdown.** WeChat renders bot text as Markdown, so `_` can disappear as
  an italic marker. The SDKs offer an opt-in helper that replaces `_` outside
  code with the full-width `＿`.
