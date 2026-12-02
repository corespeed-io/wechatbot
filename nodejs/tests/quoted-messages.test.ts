import { afterEach, describe, expect, it, vi } from 'vitest'
import { WeChatBot } from '../src/core/client.js'
import { createLogger } from '../src/logger/logger.js'
import { MessageCache } from '../src/message/cache.js'
import { MessageParser } from '../src/message/parser.js'
import { resolvePartialQuote } from '../src/message/partial-quote.js'
import type { IncomingMessage } from '../src/message/types.js'
import { parseWeixinApiJson } from '../src/protocol/json.js'
import type { WireMessage } from '../src/protocol/types.js'

afterEach(() => vi.unstubAllGlobals())

describe('parseWeixinApiJson', () => {
  it('keeps uint64 IDs exact as strings', () => {
    const parsed = parseWeixinApiJson<{ message_id: string; n: { msg_id: string; r: { svr_id: string } } }>(
      '{"message_id":18446744073709551615,"n":{"msg_id" : 9007199254740993,"r":{"svr_id": 123}}}',
    )
    expect(parsed).toEqual({
      message_id: '18446744073709551615',
      n: { msg_id: '9007199254740993', r: { svr_id: '123' } },
    })
  })

  it('does not touch matching text inside strings or other keys', () => {
    const raw = '{"text":"\\"message_id\\":18446744073709551615","other":9007199254740993,"msg_id":"v1:1"}'
    expect(parseWeixinApiJson<Record<string, unknown>>(raw)).toEqual({
      text: '"message_id":18446744073709551615',
      other: 9007199254740992,
      msg_id: 'v1:1',
    })
  })
})

// Shape from issue #112: the quote carries only msg_id in an empty type-0 item.
function idOnlyQuote(quotedId: string, text: string): WireMessage {
  return parseWeixinApiJson<WireMessage>(`{
    "message_id": 9000000000000000001,
    "from_user_id": "u@im.wechat", "to_user_id": "b@im.bot", "client_id": "c",
    "create_time_ms": 1700000100000, "message_type": 1, "message_state": 2,
    "context_token": "ctx",
    "item_list": [{
      "type": 1, "msg_id": "v1:1000000000000000001",
      "ref_msg": { "message_item": { "type": 0, "msg_id": "${quotedId}" } },
      "text_item": { "text": "${text}" }
    }]
  }`)
}

describe('quoted messages', () => {
  it('exposes the quoted message ID from msg_id or svr_id', () => {
    const msg = new MessageParser().parse(idOnlyQuote('9000000000000000000', 'quote'))!
    expect(msg.messageId).toBe('9000000000000000001')
    expect(msg.quotedMessage).toEqual({ messageId: '9000000000000000000', title: undefined })
  })

  it('fills the quoted text from the cache', () => {
    const cache = new MessageCache(10)
    cache.put('9000000000000000000', { text: 'original', type: 'text', fromBot: false })
    const msg = new MessageParser().parse(idOnlyQuote('9000000000000000000', 'quote'))!
    cache.resolve(msg.quotedMessage)
    expect(msg.quotedMessage).toMatchObject({ text: 'original', type: 'text', fromBot: false })
  })

  it('evicts the oldest entry', () => {
    const cache = new MessageCache(2)
    cache.put('1', { text: 'a', type: 'text', fromBot: false })
    cache.put('2', { text: 'b', type: 'text', fromBot: false })
    cache.put('3', { text: 'c', type: 'text', fromBot: false })
    expect(cache.get('1')).toBeUndefined()
    expect(cache.get('3')?.text).toBe('c')
  })

  it('resolves a partial quote', () => {
    expect(
      resolvePartialQuote('one two three two four', { start: 'two', end: 'four', startindex: 1, endindex: 0 }),
    ).toBe('two four')
  })

  it('resolves a quote of a message the bot sent', async () => {
    let sendCount = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.includes('sendmessage')) {
          sendCount++
          return new Response('{"ret":0,"message_id":18446744073709551615}')
        }
        if (url.includes('getupdates')) {
          return new Response(
            JSON.stringify({ ret: 0, get_updates_buf: 'c1', msgs: [] }).replace(
              '"msgs":[]',
              `"msgs":[${JSON.stringify(idOnlyQuote('X', 'what?')).replace('"X"', '18446744073709551615')}]`,
            ),
          )
        }
        return new Response('{"ret":0}')
      }),
    )
    const bot = new WeChatBot({ storage: 'memory', logger: createLogger({ level: 'error' }) })
    ;(bot as unknown as { setCredentials(c: unknown): void }).setCredentials({
      token: 't', baseUrl: 'https://api.example', accountId: 'b', userId: 'u', savedAt: '',
    })
    const sent = await bot.reply({ userId: 'u', _contextToken: 'ctx' } as IncomingMessage, 'bot answer')
    expect(sent.messageId).toBe('18446744073709551615')
    expect(sendCount).toBe(1)

    const received = new Promise<IncomingMessage>((resolve) => bot.onMessage(resolve))
    void bot.start()
    const msg = await received
    bot.stop()
    expect(msg.quotedMessage).toMatchObject({ messageId: '18446744073709551615', text: 'bot answer', fromBot: true })
  })
})
