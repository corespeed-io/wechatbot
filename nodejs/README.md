# @wechatbot/wechatbot — Node.js SDK

WeChat iLink Bot SDK for Node.js — modular, extensible, production-grade.

## Install

```bash
npm install @wechatbot/wechatbot
```

Requires Node.js >= 22 (for native fetch). Zero runtime dependencies.

## Quick Start

```typescript
import { WeChatBot } from '@wechatbot/wechatbot'

const bot = new WeChatBot()
await bot.login()

bot.onMessage(async (msg) => {
  await bot.sendTyping(msg.userId)
  await bot.reply(msg, `Echo: ${msg.text}`)
})

await bot.start()
```

## Architecture

```
src/
├── core/           ← WeChatBot client, typed events, error hierarchy
├── transport/      ← HTTP client with retry & timeout
├── protocol/       ← Raw iLink API calls + wire types
├── auth/           ← QR login + credential persistence
├── messaging/      ← Poller, Sender, Typing, ContextStore
├── media/          ← AES-128-ECB crypto, CDN upload/download
├── middleware/      ← Express-style middleware engine + builtins
├── message/        ← Parser, Builder, friendly types
├── storage/        ← Pluggable storage (file, memory, custom)
├── logger/         ← Structured leveled logging
└── index.ts        ← Public exports
```

## Configuration

```typescript
const controller = new AbortController()
const bot = new WeChatBot({
  storage: 'file',            // 'file' | 'memory' | custom Storage
  storageDir: '~/.wechatbot',
  logLevel: 'info',           // 'debug' | 'info' | 'warn' | 'error' | 'silent'
  autoRelogin: true,          // default: true; set false to handle session expiry in your app
  signal: controller.signal,  // optional instance-wide cancellation
  loginCallbacks: {
    onQrUrl: (url) => renderQrCode(url),   // without it, the QR URL is logged at warn level
    onScanned: () => console.log('Scanned!'),
    onVerifyCode: (isRetry) => askUser(), // digits WeChat shows on the phone
  },
  botAgent: 'MyApp/1.0',      // sent as base_info.bot_agent
  messageCacheSize: 1000,     // recent messages kept to fill quoted text; 0 disables
  routeTag: undefined,        // deployment route tag, only if WeChat gave you one
  verifyPin: false,           // ask WeChat to require the phone PIN when binding
})
```

`loginCallbacks` set here apply to every login, including the automatic
re-login after a session expires. `bot.login({ callbacks })` overrides them
field by field. Without `onVerifyCode`, the SDK reads the PIN from stdin, and
fails with an `AuthError` when stdin is not a terminal.

### Proxy

Node's built-in `fetch` ignores `HTTPS_PROXY`. To send requests through a proxy:

```ts
// Node 22.21+ / 24.5+: built-in proxy support (process-wide)
new WeChatBot({ proxy: 'http://127.0.0.1:7890' })
new WeChatBot({ proxy: true }) // read HTTPS_PROXY / HTTP_PROXY / NO_PROXY

// Any Node version: pass your own fetch, e.g. undici with a ProxyAgent
import { fetch as undiciFetch, ProxyAgent } from 'undici'
const dispatcher = new ProxyAgent('http://127.0.0.1:7890')
new WeChatBot({ fetch: (url, init) => undiciFetch(url, { ...init, dispatcher }) })
```

You can also start Node with `NODE_USE_ENV_PROXY=1` and `HTTPS_PROXY` set. The
custom `fetch` covers the iLink API, the CDN, and `{ url }` downloads.

## API Reference

### Lifecycle

| Method | Description |
|---|---|
| `new WeChatBot(options?)` | Create a bot instance |
| `bot.login(options?)` | QR login (auto-skips if credentials exist) |
| `bot.start()` | Start long-poll loop |
| `bot.run(options?)` | login() + start() in one call |
| `bot.stop()` | Stop gracefully |
| `bot.isRunning` | Whether the poll loop is active |

### Receiving

| Method | Description |
|---|---|
| `bot.onMessage(handler)` | Register message handler |
| `bot.download(msg)` | Download any media from a message (image/file/video/voice) |

### Sending — `reply(msg, content)` / `send(userId, content)`

Both methods accept the same content types:

```typescript
// Text (string shorthand)
await bot.reply(msg, 'Hello!')

// Text (object)
await bot.reply(msg, { text: 'Hello!' })

// Image with optional caption
await bot.reply(msg, { image: pngBuffer, caption: 'Screenshot' })

// Video with optional caption
await bot.reply(msg, { video: mp4Buffer, caption: 'Check this out' })

// File — auto-routes by extension (.png → image, .mp4 → video, else → file)
await bot.reply(msg, { file: data, fileName: 'report.pdf' })
await bot.reply(msg, { file: data, fileName: 'photo.png' })   // → sent as image

// From URL — auto-download + auto-detect type
await bot.reply(msg, { url: 'https://example.com/photo.jpg' })

// Send to a user by ID (same content options)
await bot.send(userId, { image: buffer, caption: 'Hi!' })
```

A caption is sent as its own text message before the media. WeChat rejects
text and media in one message.

`reply`, `send` and `sendRaw` return a `SendResult`:

```typescript
const { messageId, captionMessageId } = await bot.reply(msg, 'Hello!')
// messageId: server ID (uint64 as a string). A later quote of this reply refers to it.
```

WeChat lets a bot message a user only within 24 hours of the user's last
message, and only a few times before the user writes again. A rejected send
throws an `ApiError` with `isSendRejected === true` (`ret=-2`):

```typescript
try {
  await bot.send(userId, 'Reminder')
} catch (err) {
  if (err instanceof ApiError && err.isSendRejected) {
    // wait until the user messages the bot again
  }
}
```

### Quoted messages

Newer WeChat clients often send only the **ID** of a quoted message, not its
text. The SDK keeps the last `messageCacheSize` received and sent messages in
memory and fills `quotedMessage.text` when it has seen the quoted message.

```typescript
bot.onMessage((msg) => {
  const q = msg.quotedMessage
  if (q) {
    q.messageId    // server ID of the quoted message
    q.text         // filled from the cache when known; for a partial quote, the quoted part
    q.fromBot      // true when the user quoted one of the bot's messages
    q.partialText  // present when only part of the message was quoted
  }
})
```

The cache is in memory only; a restart clears it.

### Underscores in text

WeChat renders bot text as Markdown, so `file_name.txt` can show as
`filename.txt`. `protectUnderscores(text)` replaces `_` outside code spans with
the full-width `＿` (U+FF3F), which WeChat displays as is. Text a user copies
then contains `＿`, so the SDK does not do this automatically.

```typescript
import { protectUnderscores } from '@wechatbot/wechatbot'
await bot.reply(msg, protectUnderscores('Saved EPS_manuscript_CN.pdf'))
```

### Typing

| Method | Description |
|---|---|
| `bot.sendTyping(userId)` | Show "typing..." indicator |
| `bot.stopTyping(userId)` | Cancel typing indicator |

### Advanced

| Method | Description |
|---|---|
| `bot.sendRaw(payload)` | Send pre-built MessageBuilder payload |
| `bot.upload(options)` | Upload to CDN without sending |
| `bot.downloadRaw(media, aeskey?)` | Download from raw CDN reference |
| `bot.createMessage(userId)` | Fluent MessageBuilder |

### Middleware

```typescript
bot.use(loggingMiddleware(bot.logger))
bot.use(rateLimitMiddleware({ maxMessages: 10, windowMs: 60_000 }))
bot.use(typeFilterMiddleware('text', 'image'))
bot.use(filterMiddleware(/^\/\w+/))

// Custom middleware
bot.use(async (ctx, next) => {
  console.log(`From: ${ctx.message.userId}`)
  await next()
})
```

### Events

```typescript
bot.on('login', (creds) => { })
bot.on('message', (msg) => { })
bot.on('session:expired', () => { })
bot.on('session:restored', (creds) => { })
bot.on('error', (err) => { })
bot.on('poll:start', () => { })
bot.on('poll:success', () => { })
bot.on('poll:stop', () => { })
bot.on('close', () => { })
```

`poll:success` fires after the update batch has been processed and its cursor has been persisted. If a message handler or storage write fails, the cursor is not committed and the batch may be delivered again. Make handlers safe to retry when they perform external side effects.

When `autoRelogin` is `false`, an expired session stops polling and emits `session:expired` without starting another QR login. The default remains `true` for unattended bots. Aborting the optional instance `signal` cancels the bot's API requests and polling lifecycle.

QR login callbacks may return promises. The login flow waits for `onQrUrl`, `onScanned`, and `onExpired` to finish before continuing, so applications can persist login state before the next QR status request.

### Message Types

```typescript
interface IncomingMessage {
  messageId?: string        // server ID (uint64 as a string)
  userId: string
  text: string
  type: 'text' | 'image' | 'voice' | 'file' | 'video'
  timestamp: Date
  images: ImageContent[]
  voices: VoiceContent[]
  files: FileContent[]
  videos: VideoContent[]
  quotedMessage?: QuotedMessage
  raw: WireMessage
}

interface QuotedMessage {
  messageId?: string
  title?: string
  text?: string
  type?: 'text' | 'image' | 'voice' | 'file' | 'video'
  fromBot?: boolean
  partialText?: PartialText
}
```

### Storage Interface

```typescript
interface Storage {
  get<T>(key: string): Promise<T | undefined>
  set<T>(key: string, value: T): Promise<void>
  delete(key: string): Promise<void>
  has(key: string): Promise<boolean>
  clear(): Promise<void>
}
```

## Development

```bash
npm install
npm run build    # TypeScript → dist/
npm test         # 69 unit tests
npm run lint     # Type check
```

## License

MIT
