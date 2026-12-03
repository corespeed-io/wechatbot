# wechatbot-go — Go SDK

WeChat iLink Bot SDK for Go — simple, concurrent, production-ready.

## Install

```bash
go get github.com/corespeed-io/wechatbot/golang
```

Requires Go 1.22+. Zero CGO dependencies.

## Quick Start

```go
package main

import (
    "context"
    "fmt"
    wechatbot "github.com/corespeed-io/wechatbot/golang"
)

func main() {
    ctx := context.Background()
    bot := wechatbot.New()

    creds, _ := bot.Login(ctx, false)
    fmt.Printf("Logged in: %s\n", creds.AccountID)

    bot.OnMessage(func(msg *wechatbot.IncomingMessage) {
        bot.SendTyping(ctx, msg.UserID)
        bot.Reply(ctx, msg, fmt.Sprintf("Echo: %s", msg.Text))
    })

    bot.Run(ctx)
}
```

## Architecture

```
wechatbot-go/
├── types.go                 ← All public types
├── bot.go                   ← Bot client (login, run, reply, send)
├── internal/
│   ├── protocol/
│   │   └── api.go           ← Raw iLink HTTP calls
│   ├── auth/
│   │   └── login.go         ← QR login + credential persistence
│   └── crypto/
│       ├── aes.go           ← AES-128-ECB encrypt/decrypt
│       └── aes_test.go      ← Crypto tests
└── examples/
    └── echo-bot/main.go     ← Echo bot example
```

## API Reference

### Creating a Bot

```go
bot := wechatbot.New(wechatbot.Options{
    BaseURL:   "",                          // default: ilinkai.weixin.qq.com
    CredPath:  "",                          // default: ~/.wechatbot/credentials.json
    LogLevel:  "info",                      // debug, info, warn, error, silent
    OnQRURL:   func(url string) { ... },    // custom QR rendering
    OnScanned: func() { ... },              // scan detected
    OnExpired: func() { ... },              // QR expired
    OnError:   func(err error) { ... },     // error callback
    OnVerifyCode: func(isRetry bool) (string, error) { ... }, // phone PIN
    BotAgent:         "MyApp/1.0",          // sent as base_info.bot_agent
    MessageCacheSize: 0,                    // 0 = 1000 messages; negative disables
    RouteTag:         "",                   // only if WeChat gave you one
    VerifyPin:        false,                // ask WeChat to require the phone PIN
})
```

Without `OnVerifyCode`, the SDK reads the PIN from stdin, and returns an error
when stdin is not a terminal.

### Authentication

```go
// Login (skips QR if credentials exist)
creds, err := bot.Login(ctx, false)

// Force re-login
creds, err := bot.Login(ctx, true)
```

### Message Handling

```go
bot.OnMessage(func(msg *wechatbot.IncomingMessage) {
    fmt.Printf("User: %s\n", msg.UserID)
    fmt.Printf("Text: %s\n", msg.Text)
    fmt.Printf("Type: %s\n", msg.Type)  // text, image, voice, file, video

    // Rich content
    for _, img := range msg.Images {
        fmt.Printf("Image: %v\n", img.URL)
    }
    for _, voice := range msg.Voices {
        fmt.Printf("Voice text: %s (%dms)\n", voice.Text, voice.DurationMs)
    }
    for _, file := range msg.Files {
        fmt.Printf("File: %s (%d bytes)\n", file.FileName, file.Size)
    }
    if q := msg.QuotedMessage; q != nil {
        // Newer WeChat clients often send only the quoted message's ID. The bot
        // fills q.Text from its in-memory cache of recent messages when it can.
        fmt.Printf("Quoted %s: %s\n", q.MessageID, q.Text)
        // q.FromBot (*bool), q.PartialText (part of the message was quoted)
    }
})
```

### Sending Messages

```go
// Reply to incoming message (auto context_token)
err := bot.Reply(ctx, msg, "Hello back!")

// Send to user (needs prior context)
err := bot.Send(ctx, userID, "Proactive message")

// Typing indicator
err := bot.SendTyping(ctx, userID)
err := bot.StopTyping(ctx, userID)

// Get the server message ID back (a later quote of this message refers to it)
res, err := bot.ReplyWithResult(ctx, msg, wechatbot.SendContent{Text: "Hi"})
res, err = bot.SendWithResult(ctx, userID, wechatbot.SendImage(pngBytes))
fmt.Println(res.MessageID, res.CaptionMessageID)
```

A caption is sent as its own text message before the media, because WeChat
rejects text and media in one message.

WeChat lets a bot message a user only within 24 hours of the user's last
message, and only a few times before the user writes again. A rejected send
returns a `*protocol.APIError` whose `IsSendRejected()` is true (`ret=-2`).

WeChat renders bot text as Markdown, so `file_name.txt` can show as
`filename.txt`. `wechatbot.ProtectUnderscores(text)` replaces `_` outside code
spans with the full-width `＿` (U+FF3F). Copied text then contains `＿`, so the
SDK does not apply it automatically.

### Media Operations

```go
// Reply with media content
bot.ReplyContent(ctx, msg, wechatbot.SendImage(pngBytes))
bot.ReplyContent(ctx, msg, wechatbot.SendFile(data, "report.pdf"))
bot.ReplyContent(ctx, msg, wechatbot.SendVideo(mp4Bytes))

// Send media proactively (needs prior context_token)
bot.SendMedia(ctx, userID, wechatbot.SendImage(pngBytes))
```

```go
// Download media from incoming message (priority: image > file > video > voice)
media, err := bot.Download(ctx, msg)
if err == nil && media != nil {
    fmt.Printf("Type: %s, Size: %d bytes\n", media.Type, len(media.Data))
    if media.FileName != "" {
        fmt.Printf("Filename: %s\n", media.FileName)
    }
}

// Download a raw CDN reference directly
raw, err := bot.DownloadRaw(ctx, msg.Images[0].Media, msg.Images[0].AESKey)
```

```go
// Upload to CDN without sending a message
result, err := bot.Upload(ctx, fileBytes, userID, 3)
```

### Lifecycle

```go
// Start polling (blocks)
err := bot.Run(ctx)

// Stop gracefully
bot.Stop()
```

### IncomingMessage

```go
type IncomingMessage struct {
    MessageID     string          // server ID (uint64 as a string)
    UserID        string
    Text          string
    Type          ContentType     // "text", "image", "voice", "file", "video"
    Timestamp     time.Time
    Images        []ImageContent
    Voices        []VoiceContent
    Files         []FileContent
    Videos        []VideoContent
    QuotedMessage *QuotedMessage
    Raw           *WireMessage
    ContextToken  string          // internal
}
```

## Concurrency

The bot is safe for concurrent use:
- `contextTokens` uses `sync.Map`
- Credentials are protected by `sync.Mutex`
- Multiple handlers run sequentially per message

## Session Recovery

When a `-14` (session expired) error is received, the bot automatically:
1. Clears all cached state
2. Deletes stored credentials
3. Initiates a new QR login
4. Resumes polling

## Testing

```bash
cd golang
go test ./...
```

## License

MIT
