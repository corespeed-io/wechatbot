/**
 * JSON parsing that keeps uint64 message IDs exact.
 *
 * iLink sends `message_id`, `msg_id` and `svr_id` as JSON numbers up to
 * 2^64-1. `JSON.parse` rounds anything above 2^53, so a quoted message's ID
 * would no longer match the original message (issue #104). This scanner
 * quotes those numbers before `JSON.parse` sees them. It only rewrites real
 * object properties, never matching text inside JSON strings. Ported from
 * openclaw-weixin `parseWeixinApiJson`.
 */

const LOSSLESS_ID_FIELDS = new Set(['message_id', 'msg_id', 'svr_id'])

export function parseWeixinApiJson<T>(rawText: string): T {
  let output = ''
  let index = 0
  while (index < rawText.length) {
    if (rawText[index] !== '"') {
      output += rawText[index++]
      continue
    }

    // Copy one JSON string token.
    const stringStart = index
    index++
    let escaped = false
    while (index < rawText.length) {
      const char = rawText[index++]
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') break
    }
    const stringToken = rawText.slice(stringStart, index)
    output += stringToken

    // Is it an object key followed by a number?
    let cursor = index
    while (/\s/.test(rawText[cursor] ?? '')) cursor++
    if (rawText[cursor] !== ':') continue

    let key: unknown
    try {
      key = JSON.parse(stringToken)
    } catch {
      continue
    }
    if (typeof key !== 'string' || !LOSSLESS_ID_FIELDS.has(key)) continue

    output += rawText.slice(index, cursor + 1)
    cursor++
    while (/\s/.test(rawText[cursor] ?? '')) output += rawText[cursor++]
    const numberStart = cursor
    if (rawText[cursor] === '-') cursor++
    while (/\d/.test(rawText[cursor] ?? '')) cursor++
    if (cursor > numberStart && !(cursor === numberStart + 1 && rawText[numberStart] === '-')) {
      output += `"${rawText.slice(numberStart, cursor)}"`
      index = cursor
    } else {
      index = numberStart
    }
  }
  return JSON.parse(output) as T
}
