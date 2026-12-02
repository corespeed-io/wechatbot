import { describe, expect, it, vi } from 'vitest'
import { WeChatBot } from '../src/core/client.js'
import { createLogger } from '../src/logger/logger.js'

describe('fetch option', () => {
  it('sends API, URL download, CDN, and sendmessage requests through the custom fetch', async () => {
    const global = vi.spyOn(globalThis, 'fetch')
    const urls: string[] = []
    const custom = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      urls.push(url)
      if (url.startsWith('https://img.example/')) {
        return new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/png' } })
      }
      if (url.includes('getuploadurl')) return new Response('{"upload_full_url":"https://cdn.example/up"}')
      if (url.startsWith('https://cdn.example/up')) {
        return new Response('', { headers: { 'x-encrypted-param': 'p' } })
      }
      return new Response('{"ret":0}')
    })
    const bot = new WeChatBot({ storage: 'memory', logger: createLogger({ level: 'error' }), fetch: custom })
    ;(bot as unknown as { setCredentials(c: unknown): void }).setCredentials({
      token: 't', baseUrl: 'https://api.example', accountId: 'b', userId: 'u', savedAt: '',
    })
    await bot.reply({ userId: 'u', _contextToken: 'ctx' } as never, { url: 'https://img.example/a.png' })
    // reply() also stops typing at the end, which is one more API request.
    expect(urls.map((u) => new URL(u).host).slice(0, 4)).toEqual([
      'img.example',
      'api.example',
      'cdn.example',
      'api.example',
    ])
    expect(global).not.toHaveBeenCalled()
  })
})
