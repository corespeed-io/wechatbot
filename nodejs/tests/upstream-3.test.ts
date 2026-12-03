import { afterEach, describe, expect, it, vi } from 'vitest'
import { createLogger } from '../src/logger/logger.js'
import { ILinkApi } from '../src/protocol/api.js'
import { VERIFY_PIN_BUSINESS_DATA, cradleHostname } from '../src/protocol/headers.js'
import { HttpClient } from '../src/transport/http.js'

afterEach(() => vi.unstubAllGlobals())

function capture() {
  const calls: Array<{ url: string; headers: Record<string, string>; body?: unknown }> = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({
        url,
        headers: init.headers as Record<string, string>,
        body: init.body ? JSON.parse(String(init.body)) : undefined,
      })
      return new Response('{"ret":0,"status":"wait","qrcode":"q","qrcode_img_content":"u"}')
    }),
  )
  return calls
}

const http = () => new HttpClient({ logger: createLogger({ level: 'error' }) })

describe('route tag', () => {
  it('maps the tag to _cradle_hostname', () => {
    expect(cradleHostname('10086')).toBe('g10086')
    expect(cradleHostname('g10086')).toBe('g10086')
    expect(cradleHostname(' ')).toBeUndefined()
  })

  it('adds SKRouteTag and _cradle_hostname to every API request', async () => {
    const calls = capture()
    const api = new ILinkApi(http(), undefined, { routeTag: '10086' })
    await api.getQrCode('https://api.example')
    await api.pollQrStatus('https://api.example', 'q')
    await api.getUpdates('https://api.example', 't', '')
    for (const call of calls) {
      expect(new URL(call.url).searchParams.get('_cradle_hostname')).toBe('g10086')
      expect(call.headers.SKRouteTag).toBe('10086')
    }
    expect(new URL(calls[0].url).searchParams.get('bot_type')).toBe('3')
  })

  it('sends neither without a tag', async () => {
    const calls = capture()
    await new ILinkApi(http()).getUpdates('https://api.example', 't', '')
    expect(calls[0].url).not.toContain('_cradle_hostname')
    expect(calls[0].headers.SKRouteTag).toBeUndefined()
  })
})

describe('get_bot_qrcode body', () => {
  it('omits bot_spam_business_data by default and sends POST headers without Authorization', async () => {
    const calls = capture()
    await new ILinkApi(http()).getQrCode('https://api.example', ['tok'])
    expect(calls[0].body).toEqual({ local_token_list: ['tok'] })
    expect(calls[0].headers.AuthorizationType).toBe('ilink_bot_token')
    expect(calls[0].headers['X-WECHAT-UIN']).toBeTruthy()
    expect(calls[0].headers.Authorization).toBeUndefined()
  })

  it('adds the verify_pin business data when verifyPin is on', async () => {
    const calls = capture()
    await new ILinkApi(http(), undefined, { verifyPin: true }).getQrCode('https://api.example')
    expect(VERIFY_PIN_BUSINESS_DATA).toBe('eyJ2ZXJpZnlfcGluIjoxfQ==')
    expect(calls[0].body).toEqual({ local_token_list: [], bot_spam_business_data: VERIFY_PIN_BUSINESS_DATA })
  })
})
