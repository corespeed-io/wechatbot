import { resolvePartialQuote } from './partial-quote.js'
import type { MessageContentType, QuotedMessage } from './types.js'

/** What the cache keeps for one message. */
export interface CachedMessage {
  text: string
  type: MessageContentType
  /** True for a message the bot sent. */
  fromBot: boolean
}

/**
 * In-memory store of recent messages, keyed by server message ID.
 *
 * Newer WeChat clients send only the ID of a quoted message (`ref_msg.svr_id`
 * or `ref_msg.message_item.msg_id`), not its text. The SDK keeps the messages
 * it has received and sent here so it can fill in `quotedMessage.text`.
 * Oldest entries are evicted first. It does not survive a restart.
 */
export class MessageCache {
  private readonly entries = new Map<string, CachedMessage>()

  constructor(private readonly maxEntries: number) {}

  get enabled(): boolean {
    return this.maxEntries > 0
  }

  get(messageId: string): CachedMessage | undefined {
    return this.entries.get(messageId)
  }

  put(messageId: string | undefined, message: CachedMessage): void {
    if (!messageId || !this.enabled) return
    this.entries.delete(messageId)
    this.entries.set(messageId, message)
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value
      if (oldest === undefined) break
      this.entries.delete(oldest)
    }
  }

  /**
   * Fill in a quoted message's text and type from the cache when the wire
   * message carried only its ID. Returns the same object.
   */
  resolve(quoted: QuotedMessage | undefined): QuotedMessage | undefined {
    if (!quoted?.messageId) return quoted
    const hit = this.entries.get(quoted.messageId)
    if (!hit) return quoted
    quoted.fromBot = hit.fromBot
    quoted.type ??= hit.type
    if (!quoted.text) {
      const part = quoted.partialText ? resolvePartialQuote(hit.text, quoted.partialText) : null
      quoted.text = part ?? hit.text
    }
    return quoted
  }
}
