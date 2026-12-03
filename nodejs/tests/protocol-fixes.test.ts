import { afterEach, describe, expect, it, vi } from 'vitest'
import { statusNeedsVerifyCode } from '../src/auth/authenticator.js'
import { ApiError } from '../src/core/errors.js'
import { WeChatBot } from '../src/core/client.js'
import { createLogger } from '../src/logger/logger.js'
import { ILinkApi } from '../src/protocol/api.js'
import { DEFAULT_BOT_AGENT } from '../src/protocol/bot-agent.js'
import { buildCommonHeaders } from '../src/protocol/headers.js'
import {
  CHANNEL_VERSION,
  SDK_VERSION,
  UPSTREAM_PROTOCOL_VERSION,
} from '../src/protocol/types.js'
import { HttpClient } from '../src/transport/http.js'

const silent = createLogger({ level: 'error' })

function json(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
    ...init,
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('channel_version', () => {
  it('puts the upstream protocol version first and the SDK version in the suffix', () => {
    expect(CHANNEL_VERSION).toBe(`${UPSTREAM_PROTOCOL_VERSION}/wechatbot-node-${SDK_VERSION}`)
    expect(CHANNEL_VERSION).toMatch(/^\d+\.\d+\.\d+\//)
  })

  it('encodes iLink-App-ClientVersion from the upstream version', () => {
    const [major, minor, patch] = UPSTREAM_PROTOCOL_VERSION.split('.').map(Number)
    expect(buildCommonHeaders()['iLink-App-ClientVersion']).toBe(
      String((major << 16) | (minor << 8) | patch),
    )
  })

  it('keeps bot_agent a valid Name/Version token', () => {
    expect(DEFAULT_BOT_AGENT).toBe(`WeChatBot/${SDK_VERSION}`)
  })
})

describe('statusNeedsVerifyCode', () => {
  it('matches every status that contains need_verifycode', () => {
    expect(statusNeedsVerifyCode('need_verifycode')).toBe(true)
    expect(statusNeedsVerifyCode('confirmed_but_need_verifycode')).toBe(true)
    expect(statusNeedsVerifyCode('confirmed')).toBe(false)
    expect(statusNeedsVerifyCode('verify_code_blocked')).toBe(false)
  })
})

describe('pollQrStatus', () => {
  it('treats a timeout as wait and does not retry', async () => {
    const fetchMock = vi.fn(async () => {
      throw Object.assign(new Error('timed out'), { name: 'TimeoutError' })
    })
    vi.stubGlobal('fetch', fetchMock)
    const api = new ILinkApi(new HttpClient({ logger: silent }))
    await expect(api.pollQrStatus('https://example.test', 'qr')).resolves.toEqual({ status: 'wait' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('waits 40 s for the long poll', async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout')
    vi.stubGlobal('fetch', vi.fn(async () => json({ ret: 0, status: 'wait' })))
    const api = new ILinkApi(new HttpClient({ logger: silent }))
    await api.pollQrStatus('https://example.test', 'qr')
    expect(timeoutSpy).toHaveBeenCalledWith(40_000)
  })
})

describe('sendMessage ret=-2', () => {
  it('explains the 24-hour rule in the error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ ret: -2, errmsg: 'invalid arguments' })))
    const api = new ILinkApi(new HttpClient({ logger: silent }))
    const err = await api
      .sendMessage('https://example.test', 'tok', api.buildTextMessagePayload('u', 'ctx', 'hi'))
      .catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect((err as ApiError).isSendRejected).toBe(true)
    expect((err as ApiError).message).toMatch(/24 hours/)
  })
})

describe('WeChatBot', () => {
  it('uses loginCallbacks from the constructor', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.includes('get_bot_qrcode')) {
          return json({ qrcode: 'qr', qrcode_img_content: 'https://qr.example/1' })
        }
        return json({
          status: 'confirmed',
          bot_token: 't',
          ilink_bot_id: 'b@im.bot',
          ilink_user_id: 'u@im.wechat',
        })
      }),
    )
    const onQrUrl = vi.fn()
    const bot = new WeChatBot({ storage: 'memory', logger: silent, loginCallbacks: { onQrUrl } })
    await bot.login()
    expect(onQrUrl).toHaveBeenCalledWith('https://qr.example/1')
  })

  it('sends an image caption as a separate text message', async () => {
    const sent: Array<{ item_list: Array<{ type: number }> }> = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        if (url.includes('getuploadurl')) return json({ upload_full_url: 'https://cdn.example/up' })
        if (url.startsWith('https://cdn.example/up')) {
          return new Response('', { status: 200, headers: { 'x-encrypted-param': 'p' } })
        }
        if (url.includes('sendmessage')) {
          sent.push(JSON.parse(String(init.body)).msg)
          return json({ ret: 0 })
        }
        throw new Error(`unexpected ${url}`)
      }),
    )
    const bot = new WeChatBot({ storage: 'memory', logger: silent })
    ;(bot as unknown as { setCredentials(c: unknown): void }).setCredentials({
      token: 't',
      baseUrl: 'https://api.example',
      accountId: 'b',
      userId: 'u',
      savedAt: '',
    })
    await bot.reply(
      { userId: 'u', _contextToken: 'ctx' } as never,
      { image: Buffer.from('png'), caption: 'look' },
    )
    expect(sent.map((m) => m.item_list.map((i) => i.type))).toEqual([[1], [2]])
  })
})
