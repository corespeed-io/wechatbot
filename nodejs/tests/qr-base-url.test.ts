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

function stubLogin(urls: string[]): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      urls.push(url)
      if (url.includes('get_bot_qrcode')) {
        return json({ qrcode: 'qr', qrcode_img_content: 'https://qr.example/1' })
      }
      return json({
        status: 'confirmed',
        bot_token: 't',
        ilink_bot_id: 'b@im.bot',
        ilink_user_id: 'u@im.wechat',
        baseurl: 'https://idc.example',
      })
    }),
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('QR login host', () => {
  it('uses the fixed iLink host when baseUrl is not set', async () => {
    const urls: string[] = []
    stubLogin(urls)
    const bot = new WeChatBot({ storage: 'memory', logger: silent, loginCallbacks: { onQrUrl: () => {} } })
    await bot.login()
    expect(urls.every((u) => u.startsWith('https://ilinkai.weixin.qq.com/'))).toBe(true)
  })

  it('uses the configured baseUrl, also on a later re-login', async () => {
    const urls: string[] = []
    stubLogin(urls)
    const bot = new WeChatBot({
      storage: 'memory',
      logger: silent,
      baseUrl: 'https://hub.example',
      loginCallbacks: { onQrUrl: () => {} },
    })
    await bot.login()
    // The server returned another host. A forced re-login must still use the hub.
    await bot.login({ force: true })
    expect(urls.length).toBeGreaterThan(0)
    expect(urls.every((u) => u.startsWith('https://hub.example/'))).toBe(true)
  })
})
