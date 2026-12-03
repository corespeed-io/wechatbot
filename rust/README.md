# wechatbot — Rust SDK

WeChat iLink Bot SDK for Rust — async, type-safe, zero-copy where possible.

## Install

```toml
[dependencies]
wechatbot = "0.5"
tokio = { version = "1", features = ["full"] }
```

Requires Rust 2021 edition. Built on `tokio` + `reqwest`.

### TLS backend

The default build uses `native-tls`, which needs OpenSSL on Linux. For a
pure-Rust build with rustls, turn off the default features:

```toml
[dependencies]
wechatbot = { version = "0.5", default-features = false, features = ["rustls-tls"] }
```

## Quick Start

```rust
use wechatbot::{WeChatBot, BotOptions};

#[tokio::main]
async fn main() {
    let bot = WeChatBot::new(BotOptions::default());
    let creds = bot.login(false).await.unwrap();
    println!("Logged in: {}", creds.account_id);

    bot.on_message(Box::new(|msg| {
        println!("{}: {}", msg.user_id, msg.text);
    })).await;

    bot.run().await.unwrap();
}
```

## Architecture

```
src/
├── lib.rs           ← Public re-exports
├── types.rs         ← All protocol & public types (serde)
├── error.rs         ← Error hierarchy (thiserror)
├── protocol.rs      ← Raw iLink API calls (reqwest)
├── crypto.rs        ← AES-128-ECB encrypt/decrypt + key encoding
└── bot.rs           ← WeChatBot client (login, run, reply, send)
```

## API Reference

### Creating a Bot

```rust
use wechatbot::{WeChatBot, BotOptions};

let bot = WeChatBot::new(BotOptions {
    base_url: None,     // default: ilinkai.weixin.qq.com
    cred_path: None,    // default: ~/.wechatbot/credentials.json
    on_qr_url: Some(Box::new(|url| {
        println!("Scan: {}", url);
    })),
    on_error: Some(Box::new(|err| {
        eprintln!("Error: {}", err);
    })),
    // Digits WeChat shows on the phone. Without it, the SDK reads stdin, and
    // fails when stdin is not a terminal.
    on_verify_code: Some(Box::new(|_is_retry| read_pin_somehow())),
    bot_agent: Some("MyApp/1.0".into()), // sent as base_info.bot_agent
    message_cache_size: 1000,            // recent messages kept to fill quoted text; 0 disables
    route_tag: None,                     // only if WeChat gave you one
    verify_pin: false,                   // ask WeChat to require the phone PIN
    ..Default::default()
});
```

### Authentication

```rust
// Login (skips QR if credentials exist)
let creds = bot.login(false).await?;

// Force re-login
let creds = bot.login(true).await?;

// Credentials struct
println!("Token: {}", creds.token);
println!("Base URL: {}", creds.base_url);
println!("Account: {}", creds.account_id);
println!("User: {}", creds.user_id);
```

### Message Handling

```rust
bot.on_message(Box::new(|msg| {
    match msg.content_type {
        ContentType::Text => println!("Text: {}", msg.text),
        ContentType::Image => {
            for img in &msg.images {
                println!("Image URL: {:?}", img.url);
            }
        }
        ContentType::Voice => {
            for voice in &msg.voices {
                println!("Voice: {:?} ({}ms)", voice.text, voice.duration_ms.unwrap_or(0));
            }
        }
        ContentType::File => {
            for file in &msg.files {
                println!("File: {:?}", file.file_name);
            }
        }
        ContentType::Video => println!("Video received"),
    }

    if let Some(ref quoted) = msg.quoted {
        // Newer WeChat clients often send only the quoted message's ID. The bot
        // fills `text` from its in-memory cache of recent messages when it can.
        println!("Quoted {:?}: {:?}", quoted.message_id, quoted.text);
        // quoted.from_bot, quoted.partial_text (part of the message was quoted)
    }
})).await;
```

### Sending Messages

```rust
// Reply to incoming message
bot.reply(&msg, "Echo: hello").await?;

// Send to user (needs prior context_token)
bot.send(user_id, "Hello").await?;

// Typing indicator
bot.send_typing(user_id).await?;

// Get the server message ID back (a later quote of this message refers to it)
let res = bot.reply_with_result(&msg, SendContent::Text("Hi".into())).await?;
println!("{:?} {:?}", res.message_id, res.caption_message_id);
let res = bot.send_with_result(user_id, SendContent::Text("Hi".into())).await?;
```

A caption is sent as its own text message before the media, because WeChat
rejects text and media in one message.

WeChat renders bot text as Markdown, so `file_name.txt` can show as
`filename.txt`. `wechatbot::protect_underscores(text)` replaces `_` outside
code spans with the full-width `＿` (U+FF3F). Copied text then contains `＿`,
so the SDK does not apply it automatically.

### Media Operations

```rust
// Reply with media content
bot.reply_media(&msg, SendContent::Image { data: png_bytes, caption: None }).await?;
bot.reply_media(&msg, SendContent::File { data, file_name: "report.pdf".into(), caption: None }).await?;
bot.reply_media(&msg, SendContent::Video { data: mp4_bytes, caption: Some("Look".into()) }).await?;
```

```rust
// Download media from incoming message (priority: image > file > video > voice)
if let Some(media) = bot.download(&msg).await? {
    println!("Type: {}, Size: {} bytes", media.media_type, media.data.len());
    if let Some(name) = &media.file_name {
        println!("Filename: {}", name);
    }
}

// Download a raw CDN reference directly
let raw = bot.download_raw(&msg.images[0].media.as_ref().unwrap(), None).await?;
```

```rust
// Upload to CDN without sending a message
let result = bot.upload(&file_bytes, user_id, 3).await?;
```

### Lifecycle

```rust
// Start polling (blocks)
bot.run().await?;

// Stop
bot.stop().await;
```

## Error Handling

```rust
use wechatbot::WeChatBotError;

match result {
    Err(WeChatBotError::Api { message, errcode, .. }) => {
        if errcode == -14 {
            // session expired — handled automatically
        }
        if errcode == -2 {
            // send rejected (e.is_send_rejected()): no user message in the last
            // 24 hours, or too many bot messages since the user last wrote
        }
    }
    Err(WeChatBotError::NoContext(user_id)) => {
        // no context_token for this user yet
    }
    Err(WeChatBotError::Transport(e)) => {
        // network error
    }
    _ => {}
}
```

## AES-128-ECB Crypto

```rust
use wechatbot::{generate_aes_key, encrypt_aes_ecb, decrypt_aes_ecb, decode_aes_key};

// Generate key
let key = generate_aes_key();

// Encrypt/decrypt
let ciphertext = encrypt_aes_ecb(b"Hello", &key);
let plaintext = decrypt_aes_ecb(&ciphertext, &key)?;

// Decode protocol key (handles all 3 formats)
let key = decode_aes_key("ABEiM0RVZneImaq7zN3u/w==")?;
let key = decode_aes_key("00112233445566778899aabbccddeeff")?;
```

## Types

All protocol types derive `Serialize` + `Deserialize` + `Clone` + `Debug`:

```rust
// Wire-level (protocol)
WireMessage, WireMessageItem, CDNMedia, TextItem, ImageItem, ...

// Parsed (user-friendly)
IncomingMessage, ImageContent, VoiceContent, FileContent, VideoContent,
QuotedMessage, PartialText, SendResult

// Auth
Credentials

// Enums
MessageType, MessageState, MessageItemType, ContentType, MediaType
```

`MessageItemType` is `#[non_exhaustive]` and decodes unknown values as
`Unknown`, so a new item type cannot break a `getupdates` batch. IDs
(`message_id`, `msg_id`, `svr_id`) are `Option<String>` and keep uint64 values
exact.

## Testing

```bash
cd rust
cargo test
```

## License

MIT
