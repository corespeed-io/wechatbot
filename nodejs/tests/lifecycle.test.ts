import { afterEach, describe, expect, it, vi } from 'vitest'
import { WeChatBot } from '../src/core/client.js'
import { createLogger } from '../src/logger/logger.js'

const silent = createLogger({ level: 'silent' })

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

function withCredentials(bot: WeChatBot): WeChatBot {
  ;(bot as unknown as { setCredentials(c: unknown): void }).setCredentials({
    token: 't',
    baseUrl: 'https://api.example',
    accountId: 'b',
    userId: 'u',
    savedAt: '',
  })
  return bot
}

function inbound(id: number) {
  return {
    message_id: id,
    from_user_id: 'u@im.wechat',
    to_user_id: 'b@im.bot',
    message_type: 1,
    context_token: 'ctx',
    create_time_ms: Date.now(),
    item_list: [{ type: 1, text_item: { text: `m${id}` } }],
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('WeChatBot lifecycle', () => {
  it('stops and emits session:expired without a QR login when autoRelogin is false', async () => {
    const urls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        urls.push(url)
        if (url.includes('getupdates')) return json({ ret: -14, errcode: -14, errmsg: 'expired' })
        return json({ ret: 0 })
      }),
    )
    const bot = withCredentials(new WeChatBot({ storage: 'memory', logger: silent, autoRelogin: false }))
    const expired = vi.fn()
    bot.on('session:expired', expired)

    await bot.start()

    expect(expired).toHaveBeenCalledTimes(1)
    expect(urls.some((u) => u.includes('get_bot_qrcode'))).toBe(false)
  })

  it('ends start() when the instance signal is aborted', async () => {
    const controller = new AbortController()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        if (!url.includes('getupdates')) return json({ ret: 0 })
        // Hold the long poll open until the request is aborted.
        return new Promise<Response>((_, reject) => {
          init.signal?.addEventListener('abort', () => reject(init.signal?.reason))
        })
      }),
    )
    const bot = withCredentials(
      new WeChatBot({ storage: 'memory', logger: silent, signal: controller.signal }),
    )
    const running = bot.start()
    setTimeout(() => controller.abort(), 20)

    await expect(running).resolves.toBeUndefined()
  })

  it('replays a batch when a handler fails, because the cursor is not committed', async () => {
    const cursors: string[] = []
    let bot: WeChatBot
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        if (!url.includes('getupdates')) return json({ ret: 0 })
        const body = JSON.parse(String(init.body)) as { get_updates_buf: string }
        cursors.push(body.get_updates_buf)
        if (cursors.length === 3) bot.stop()
        return json({ ret: 0, msgs: [inbound(1)], get_updates_buf: `c${cursors.length}` })
      }),
    )
    bot = withCredentials(new WeChatBot({ storage: 'memory', logger: silent }))
    bot.on('error', () => {})
    let calls = 0
    bot.onMessage(() => {
      calls++
      if (calls === 1) throw new Error('handler failed')
    })

    await bot.start()

    // Poll 1 fails in the handler, so poll 2 reuses the old cursor.
    // Poll 2 succeeds, so poll 3 sends the cursor from poll 2.
    expect(cursors).toEqual(['', '', 'c2'])
  })
})
