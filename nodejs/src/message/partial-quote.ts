import { createHash } from 'node:crypto'

/** `ref_msg.partial_text`: the user quoted only part of a message. */
export interface PartialText {
  start: string
  end: string
  startindex: number
  endindex: number
  quotemd5?: string
}

function nthIndexOf(text: string, value: string, occurrence: number, fromIndex = 0): number {
  if (!value || !Number.isInteger(occurrence) || occurrence < 0) return -1
  let position = fromIndex
  for (let current = 0; current <= occurrence; current++) {
    position = text.indexOf(value, position)
    if (position < 0) return -1
    if (current < occurrence) position += value.length
  }
  return position
}

function candidate(fullText: string, partial: PartialText, mode: 'global' | 'relative'): string | null {
  const start = nthIndexOf(fullText, partial.start, partial.startindex)
  if (start < 0) return null
  const end =
    mode === 'global'
      ? nthIndexOf(fullText, partial.end, partial.endindex)
      : nthIndexOf(fullText, partial.end, partial.endindex, start + partial.start.length)
  if (end < start) return null
  return fullText.slice(start, end + partial.end.length)
}

/**
 * Cut the quoted part out of the full message text, or return null.
 * `endindex` is seen both as a global and as a relative occurrence count;
 * `quotemd5`, when present, picks the right one. Ported from openclaw-weixin.
 */
export function resolvePartialQuote(fullText: string, partial: PartialText): string | null {
  if (!fullText || !partial.start || !partial.end) return null
  const candidates = [candidate(fullText, partial, 'global'), candidate(fullText, partial, 'relative')]
    .filter((value, index, all): value is string => Boolean(value) && all.indexOf(value) === index)
  if (!partial.quotemd5) return candidates[0] ?? null
  const expected = partial.quotemd5.toLowerCase()
  return candidates.find((value) => createHash('md5').update(value, 'utf8').digest('hex') === expected) ?? null
}
