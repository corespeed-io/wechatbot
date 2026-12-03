/**
 * Pi Extension: WeChat Bridge
 *
 * Type /wechat or /weixin in pi → QR code appears → scan with WeChat →
 * WeChat messages become pi prompts → pi responses sent back to WeChat.
 *
 * Supports:
 *   - Text messages (bidirectional)
 *   - Image messages (receive → send to pi as vision, reply back)
 *   - File messages (text files → include content, others → describe)
 *   - Video messages (download → save to temp → tell pi the path)
 *   - Voice messages (transcribed text or SILK→WAV download)
 *   - Markdown stripping (pi responses → plain text for WeChat)
 *   - Media auto-routing (image/video/file by MIME type)
 *
 * Uses @wechatbot/wechatbot SDK for iLink protocol.
 * Uses qrcode-terminal for QR display.
 */

import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import {
  WeChatBot,
  stripMarkdown,
  type IncomingMessage,
} from '@wechatbot/wechatbot'
import qrTerminal from 'qrcode-terminal'
import { readFile, writeFile, mkdtemp } from 'node:fs/promises'
import { basename, join, extname } from 'node:path'
import { tmpdir } from 'node:os'

// ── Module-level state ──────────────────────────────────────────────
// Declared at module scope (outside the extension factory) so it survives a
// session replacement. Pi caches the extension factory for the same cwd, so
// when "/new" triggers ctx.newSession() and the extension is torn down and
// re-instantiated, the new instance can still read this flag and auto-reconnect.
let pendingReconnect = false

export default function wechatBridge(pi: ExtensionAPI) {
  let bot: WeChatBot | null = null
  let connected = false
  let activeUserId: string | null = null
  // WeChat messages sent to pi that still wait for an answer, oldest first.
  // While pi is busy, new messages queue as follow-ups (issue #81), and one
  // agent run then answers several of them.
  let pendingReplies: IncomingMessage[] = []
  let agentBusy = false
  let assistantText = ''
  let isStreaming = false

  // ── Inject system prompt so agent knows about WeChat bridge ────────

  pi.on('before_agent_start', async (event) => {
    if (!connected || !bot || pendingReplies.length === 0) return

    return {
      systemPrompt: event.systemPrompt + `\n
## WeChat Bridge (Active)

You are currently bridged to WeChat via the wechatbot extension.
A real WeChat user is chatting with you — your response will be sent back to them.

Key behaviors:
- **No markdown**: WeChat doesn't render markdown. Write plain text. Use line breaks for structure.
- **Send files**: To send a file (image, video, document) back to WeChat, mention its absolute path in your response (e.g. /tmp/photo.png). The bridge auto-detects paths ending in media extensions and sends them as attachments.
- **Concise replies**: WeChat is a mobile chat app. Keep responses short and conversational.
- **Media received**: Images arrive as vision input. Videos/voice/files are described with metadata.
`,
    }
  })

  // ── Capture pi response → send back to WeChat ────────────────────

  pi.on('agent_start', async () => {
    agentBusy = true
  })

  pi.on('agent_end', async (event, ctx) => {
    agentBusy = false
    if (!bot || !connected || pendingReplies.length === 0) return

    const replies = pendingReplies
    pendingReplies = []
    isStreaming = false

    // One answer per user message in this run. Follow-ups queued while pi
    // was busy are answered in the same run, after the first message.
    const answers = splitAnswers(event.messages ?? [])
    if (answers.length === 0) answers.push(assistantText)
    const pairs = pairAnswers(replies, answers)

    try {
      for (const [reply, text] of pairs) {
        await sendAnswer(bot, reply, text)
      }
      ctx.ui.setStatus('wechat', `✓ Replied to WeChat`)
    } catch (e) {
      ctx.ui.setStatus('wechat', `✗ Reply failed: ${e instanceof Error ? e.message : e}`)
    }
    assistantText = ''
  })

  pi.on('message_update', async (event) => {
    if (!isStreaming) return
    if (event.message.role === 'assistant') {
      let text = ''
      for (const block of event.message.content) {
        if (block.type === 'text') text += block.text
      }
      assistantText = text
    }
  })

  // ── WeChat slash commands ──────────────────────────────────────────
  // These are intercepted in onMessage and handled BEFORE forwarding the text
  // to the LLM. Otherwise "/new" would just be sent to the agent as a prompt.

  const WECHAT_HELP = [
    '可用命令：',
    '/new  开启新对话（清空上下文）',
    '/help  显示本帮助',
    '/status  查看连接状态',
  ].join('\n')

  const handleWechatCommand = async (msg: IncomingMessage, bot: WeChatBot): Promise<boolean> => {
    if (msg.type !== 'text') return false
    const text = (msg.text ?? '').trim()
    if (!text.startsWith('/')) return false

    const cmd = text.split(/\s+/)[0].slice(1).toLowerCase()

    switch (cmd) {
      case 'new':
      case 'clear':
      case 'reset': {
        try { await bot.stopTyping(msg.userId) } catch {}
        // Drop queued replies so the old conversation is not sent back to WeChat.
        pendingReplies = []
        isStreaming = false
        assistantText = ''
        await bot.reply(msg, '✓ 已开启新对话')
        // Dispatch an internal extension command that has access to ctx.newSession().
        // Pi runs extension commands at once, even while the agent is busy.
        // The bridge auto-reconnects once the new session starts.
        pendingReconnect = true
        pi.sendUserMessage('/wechat-new', { expandPromptTemplates: true })
        return true
      }
      case 'help': {
        await bot.reply(msg, WECHAT_HELP)
        return true
      }
      case 'status': {
        const creds = bot.getCredentials()
        await bot.reply(msg, creds
          ? `账号: ${creds.accountId}\n用户: ${creds.userId}`
          : '未连接')
        return true
      }
      default:
        return false
    }
  }

  // ── /wechat and /weixin commands ──────────────────────────────────

  const startWechat = async (args: string | undefined, ctx: any) => {
    if (connected && bot) {
      const action = await ctx.ui.select('WeChat is connected', [
        'Reconnect', 'Disconnect', 'Status', 'Cancel',
      ])
      if (action === 'Reconnect') {
        ctx.ui.setStatus('wechat', '🔄 Reconnecting…')
        bot.stop()
        connected = false
        activeUserId = null
        pendingReplies = []
        bot = null
        // Fall through to login flow below
      } else if (action === 'Disconnect') {
        bot.stop(); connected = false
        activeUserId = null
        pendingReplies = []
        ctx.ui.setStatus('wechat', undefined)
        ctx.ui.notify('WeChat disconnected', 'info')
        bot = null
        return
      } else if (action === 'Status') {
        const creds = bot.getCredentials()
        ctx.ui.notify(`Account: ${creds?.accountId}\nUser: ${creds?.userId}`, 'info')
        return
      } else {
        return
      }
    }

    await connectWechat(ctx)
  }

  // ── Connect logic (shared by /wechat and the auto-reconnect after "/new") ──

  const connectWechat = async (ctx: any) => {
    pendingReconnect = false

    // Try stored credentials first; only force QR scan if none exist.
    // This avoids requiring a new QR scan on every service restart (issue #40).
    bot = new WeChatBot({ storage: 'file', logLevel: 'warn' })

    ctx.ui.setStatus('wechat', '⏳ Connecting…')

    try {
      const creds = await bot.login({
        force: false,
        callbacks: {
          onQrUrl: (url) => {
            qrTerminal.generate(url, { small: true }, (qr: string) => {
              process.stderr.write('\n')
              process.stderr.write('  📱 Scan this QR code in WeChat:\n\n')
              for (const line of qr.split('\n')) {
                process.stderr.write(`  ${line}\n`)
              }
              process.stderr.write('\n')
            })
            ctx.ui.setStatus('wechat', `⏳ Scan QR in WeChat… (${url})`)
          },
          onScanned: () => {
            ctx.ui.setStatus('wechat', '📱 Scanned — confirm in WeChat…')
          },
          onExpired: () => {
            ctx.ui.setStatus('wechat', '⏳ QR expired — new one coming…')
          },
        },
      })

      ctx.ui.setStatus('wechat', `✓ WeChat: ${creds.accountId}`)
      ctx.ui.notify(`WeChat connected!\nAccount: ${creds.accountId}`, 'info')
      connected = true

      bot.onMessage(async (msg: IncomingMessage) => {
        // Handle slash commands first — never forward them to the LLM.
        if (await handleWechatCommand(msg, bot!)) return

        activeUserId = msg.userId
        isStreaming = true

        try { await bot!.sendTyping(msg.userId) } catch {}

        // Build pi message content based on message type
        const piContent = await buildPiContent(msg, bot!)

        const preview =
          typeof piContent === 'string'
            ? piContent
            : ((piContent.find((b) => b.type === 'text') as { text?: string } | undefined)?.text ?? '[media]')
        ctx.ui.setStatus('wechat', `📱 ${preview.slice(0, 60)}`)

        // pi rejects a second message while it is busy unless it says how to
        // queue it ("Agent is already processing", issue #81). Queue it as a
        // follow-up: pi answers it after the current one.
        const busy = agentBusy || pendingReplies.length > 0 || ctx.isIdle?.() === false
        pendingReplies.push(msg)
        if (busy) {
          pi.sendUserMessage(piContent, { deliverAs: 'followUp' })
        } else {
          assistantText = ''
          pi.sendUserMessage(piContent)
        }
      })

      bot.on('error', (err) => {
        ctx.ui.setStatus('wechat', `⚠ ${err instanceof Error ? err.message : String(err)}`)
      })
      bot.on('session:expired', () => {
        ctx.ui.setStatus('wechat', '⚠ Session expired — re-login…')
      })
      bot.on('session:restored', (c) => {
        ctx.ui.setStatus('wechat', `✓ Reconnected: ${c.accountId}`)
      })

      bot.start().catch((e) => {
        ctx.ui.setStatus('wechat', `✗ Poll error: ${e instanceof Error ? e.message : e}`)
        connected = false
      })

    } catch (e) {
      ctx.ui.setStatus('wechat', undefined)
      ctx.ui.notify(`Login failed: ${e instanceof Error ? e.message : e}`, 'error')
      bot = null
      connected = false
    }
  }

  pi.registerCommand('wechat', {
    description: 'Connect WeChat — scan QR to chat with Pi from your phone',
    handler: startWechat,
  })

  // Internal command dispatched by the WeChat bridge when the user sends "/new".
  // Registered as an extension command so its handler receives a fresh command
  // context with ctx.newSession().
  pi.registerCommand('wechat-new', {
    description: 'Start a new conversation from WeChat',
    handler: async (_args, ctx) => {
      const result = await ctx.newSession()
      if (result.cancelled) pendingReconnect = false
    },
  })

  pi.on('session_shutdown', async () => {
    if (bot) { bot.stop(); bot = null }
    connected = false
  })

  pi.on('session_start', async (_event, ctx) => {
    if (pendingReconnect) {
      pendingReconnect = false
      await connectWechat(ctx)
      return
    }
    if (connected && bot) {
      ctx.ui.setStatus('wechat', `✓ WeChat: ${bot.getCredentials()?.accountId ?? 'connected'}`)
    }
  })
}

// ── Helper: Build pi message content from WeChat message ──────────────

type PiContent = string | Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }>

async function buildPiContent(msg: IncomingMessage, bot: WeChatBot): Promise<PiContent> {
  switch (msg.type) {
    case 'text':
      return msg.text || '[empty message]'

    case 'image': {
      const media = await bot.download(msg)
      if (!media) return '[Image received but could not be downloaded]'

      const content: PiContent = []
      content.push({ type: 'text', text: msg.text !== '[image]' ? msg.text : 'User sent an image from WeChat:' })
      content.push({ type: 'image', data: media.data.toString('base64'), mimeType: 'image/jpeg' })
      return content
    }

    case 'voice': {
      const voice = msg.voices[0]
      if (voice?.text) return `[Voice message, transcribed]: ${voice.text}`

      const media = await bot.download(msg)
      if (media) {
        return `[Voice message received (${media.format}, ${media.data.length} bytes). No transcription available — please ask the user to type their message.]`
      }
      return '[Voice message received but could not be downloaded]'
    }

    case 'file': {
      const file = msg.files[0]
      const fileName = file?.fileName ?? 'unknown file'
      const fileSize = file?.size ? ` (${formatFileSize(file.size)})` : ''

      const textExts = new Set(['.txt', '.md', '.csv', '.json', '.xml', '.html', '.yaml', '.yml', '.toml', '.log', '.py', '.js', '.ts', '.go', '.rs', '.java', '.c', '.cpp', '.h'])
      if (textExts.has(extname(fileName).toLowerCase())) {
        try {
          const media = await bot.download(msg)
          if (media) {
            const text = media.data.toString('utf-8')
            const truncated = text.length > 10000 ? text.slice(0, 10000) + '\n... [truncated]' : text
            return `[File: ${fileName}${fileSize}]\n\n\`\`\`\n${truncated}\n\`\`\``
          }
        } catch { /* fall through */ }
      }
      return `[File received: ${fileName}${fileSize}. To process this file, ask the user to share its content as text.]`
    }

    case 'video': {
      const video = msg.videos[0]
      const duration = video?.durationMs ? ` (${Math.round(video.durationMs / 1000)}s)` : ''
      try {
        const media = await bot.download(msg)
        if (media) {
          const tmpDir = await mkdtemp(join(tmpdir(), 'wechat-video-'))
          const videoPath = join(tmpDir, 'video.mp4')
          await writeFile(videoPath, media.data)
          return `[Video received${duration}, saved to: ${videoPath}. You can access this file for processing.]`
        }
      } catch { /* fall through */ }
      return `[Video received${duration} but could not be downloaded.]`
    }

    default:
      return `[${msg.type} message received — not supported yet]`
  }
}

// ── Helpers ─────────────────────────────────────────────────────────────

type RunMessage = { role?: string; content?: unknown }

/** Text of each assistant answer in a run, one entry per user message. */
function splitAnswers(messages: readonly RunMessage[]): string[] {
  const answers: string[] = []
  let current: string | null = null
  for (const msg of messages) {
    if (msg.role === 'user') {
      if (current !== null) answers.push(current)
      current = ''
    } else if (msg.role === 'assistant' && Array.isArray(msg.content)) {
      for (const block of msg.content as Array<{ type?: string; text?: string }>) {
        if (block.type === 'text' && block.text) current = (current ?? '') + block.text
      }
    }
  }
  if (current !== null) answers.push(current)
  return answers
}

/**
 * Match answers to WeChat messages in order. Extra answers at the start (for
 * example from a message typed in the terminal) join the first WeChat
 * message's answer. When there are fewer answers than messages, the oldest
 * messages share the first answer's slot and get no separate reply.
 */
function pairAnswers(
  replies: IncomingMessage[],
  answers: string[],
): Array<[IncomingMessage, string]> {
  const extra = answers.length - replies.length
  if (extra >= 0) {
    return replies.map((reply, i) => [
      reply,
      i === 0 ? answers.slice(0, extra + 1).join('\n\n') : answers[extra + i],
    ])
  }
  // Fewer answers: reply to the newest messages only.
  const answered = replies.slice(-answers.length)
  return answered.map((reply, i) => [reply, answers[i]])
}

/** Send one answer to WeChat: text without markdown, then any media paths it names. */
async function sendAnswer(bot: WeChatBot, reply: IncomingMessage, answer: string): Promise<void> {
  await bot.stopTyping(reply.userId)
  const finalText = answer.trim() ? answer : '[No response]'
  const cleanText = stripMarkdown(finalText)
  const mediaFiles = extractMediaPaths(finalText)
  if (mediaFiles.length === 0) {
    await bot.reply(reply, cleanText)
    return
  }
  const textWithoutPaths = removeMediaPaths(cleanText, mediaFiles)
  if (textWithoutPaths.trim()) await bot.reply(reply, textWithoutPaths)
  for (const filePath of mediaFiles) {
    try {
      const data = await readFile(filePath)
      await bot.reply(reply, { file: data, fileName: basename(filePath) })
    } catch {
      await bot.reply(reply, `[Failed to send file: ${basename(filePath)}]`)
    }
  }
}

function extractMediaPaths(text: string): string[] {
  const paths: string[] = []
  const mediaExts = /\.(png|jpg|jpeg|gif|webp|bmp|svg|mp4|mov|webm|avi|pdf|doc|docx|xls|xlsx|ppt|pptx|zip|tar|gz)$/i
  const pathRegex = /(?:^|\s)((?:\/[\w./-]+|\.\/[\w./-]+))/gm
  let match
  while ((match = pathRegex.exec(text)) !== null) {
    const p = match[1].trim()
    if (mediaExts.test(p)) paths.push(p)
  }
  return [...new Set(paths)]
}

function removeMediaPaths(text: string, paths: string[]): string {
  let result = text
  for (const p of paths) {
    result = result.replace(new RegExp(p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), '')
  }
  return result.replace(/\n{3,}/g, '\n\n').trim()
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`
}
