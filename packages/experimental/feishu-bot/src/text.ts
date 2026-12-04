/**
 * Pure wire-text parsing and message splitting for the Feishu bridge.
 *
 * @module @deepseek-ai/dsh-feishu-bot/text
 */

/** Collect every `text` string nested under a Feishu rich-text value. */
function collectText(value: unknown, out: string[]): void {
  if (typeof value === 'string') {
    out.push(value)
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) collectText(item, out)
    return
  }
  if (value === null || typeof value !== 'object') return
  const record = value as Record<string, unknown>
  const text = record['text']
  if (typeof text === 'string' && text !== '') out.push(text)
  const children = record['content']
  if (Array.isArray(children)) collectText(children, out)
}

/**
 * Extract displayable text from one Feishu message content JSON string.
 * @param content - raw `content` field carried by the message event.
 * @param messageType - Feishu message type; only `text` and `post` carry text here.
 * @returns the trimmed text, or `undefined` when the type or payload is unsupported.
 */
export function parseMessageText(content: string, messageType: string): string | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    return undefined
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
  const record = parsed as Record<string, unknown>
  if (messageType === 'text') {
    const text = record['text']
    return typeof text === 'string' && text.trim() !== '' ? text : undefined
  }
  if (messageType === 'post') {
    const parts: string[] = []
    const title = record['title']
    if (typeof title === 'string' && title !== '') parts.push(title)
    collectText(record['content'], parts)
    const joined = parts.join('\n').trim()
    return joined === '' ? undefined : joined
  }
  return undefined
}

/**
 * Split text into Feishu-sized messages, preferring line boundaries.
 * @param text - complete text to deliver.
 * @param limit - positive maximum character count per chunk.
 * @returns non-empty ordered chunks; empty text yields no chunks.
 * @throws {RangeError} when `limit` is not a positive safe integer.
 */
export function chunkText(text: string, limit: number): readonly string[] {
  if (!Number.isSafeInteger(limit) || limit <= 0) {
    throw new RangeError('feishu-bot chunk limit must be a positive safe integer')
  }
  if (text === '') return []
  const chunks: string[] = []
  let current = ''
  const flush = (): void => {
    if (current === '') return
    chunks.push(current)
    current = ''
  }
  for (const line of text.split('\n')) {
    if (line.length > limit) {
      flush()
      for (let index = 0; index < line.length; index += limit) {
        chunks.push(line.slice(index, index + limit))
      }
      continue
    }
    if (current === '') {
      current = line
    } else if (current.length + 1 + line.length <= limit) {
      current += `\n${line}`
    } else {
      flush()
      current = line
    }
  }
  flush()
  return chunks
}

/** Prefix applied to streamed reasoning progress. */
export const THINKING_LABEL = '思考中：'
/** Prefix applied to streamed tool-call progress. */
export const TOOL_LABEL = '调用工具：'
/** Reply sent when an inbound message carries no supported text. */
export const UNSUPPORTED_MESSAGE = '目前只支持文本和帖子消息，请重新发送。'
/** Reply sent when a turn fails before producing an answer. */
export const FAILURE_MESSAGE = '处理失败，请稍后重试或换一种说法。'

/**
 * Format one progress fragment for Feishu delivery.
 * @param label - prefix naming the kind of progress.
 * @param detail - raw reasoning or tool name.
 * @returns a single-line progress string, empty when no detail remains.
 */
export function formatProgress(label: string, detail: string): string {
  const clean = detail.replace(/\s+/g, ' ').trim()
  return clean === '' ? '' : `${label}${clean}`
}
