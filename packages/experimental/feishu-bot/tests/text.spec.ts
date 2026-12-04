import { describe, expect, it } from 'vitest'
import { chunkText, formatProgress, parseMessageText, THINKING_LABEL } from '../src/text.ts'

describe('parseMessageText', () => {
  it('reads a text message', () => {
    expect(parseMessageText(JSON.stringify({ text: '帮我看一下代码' }), 'text')).toBe('帮我看一下代码')
  })

  it('reads a post title and nested rich text', () => {
    const content = JSON.stringify({
      title: '标题',
      content: [
        [{ tag: 'text', text: '第一行' }, { tag: 'a', text: '链接' }],
        [{ tag: 'text', text: '第二行' }],
      ],
    })
    expect(parseMessageText(content, 'post')).toBe('标题\n第一行\n链接\n第二行')
  })

  it('collects plain strings and skips primitives in a post', () => {
    const content = JSON.stringify({
      content: ['直接文本', 42, null, { text: '嵌套文本', content: ['更深一层'] }],
    })
    expect(parseMessageText(content, 'post')).toBe('直接文本\n嵌套文本\n更深一层')
  })

  it('drops a post without any text', () => {
    expect(parseMessageText(JSON.stringify({ content: [[{ tag: 'hr' }]] }), 'post')).toBeUndefined()
  })

  it('returns undefined for malformed JSON', () => {
    expect(parseMessageText('{not json', 'text')).toBeUndefined()
  })

  it('returns undefined for non-object payloads', () => {
    expect(parseMessageText('42', 'text')).toBeUndefined()
    expect(parseMessageText('[]', 'text')).toBeUndefined()
  })

  it('returns undefined for blank or non-string text', () => {
    expect(parseMessageText(JSON.stringify({ text: '   ' }), 'text')).toBeUndefined()
    expect(parseMessageText(JSON.stringify({ text: 7 }), 'text')).toBeUndefined()
  })

  it('returns undefined for unsupported message types', () => {
    expect(parseMessageText(JSON.stringify({ text: 'hi' }), 'image')).toBeUndefined()
  })
})

describe('chunkText', () => {
  it('returns nothing for empty text', () => {
    expect(chunkText('', 5)).toEqual([])
  })

  it('keeps a short text intact', () => {
    expect(chunkText('abc', 5)).toEqual(['abc'])
  })

  it('joins lines that fit and splits when they do not', () => {
    expect(chunkText('ab\ncd\nef', 5)).toEqual(['ab\ncd', 'ef'])
  })

  it('hard-splits one line longer than the limit', () => {
    expect(chunkText('abcdefg', 3)).toEqual(['abc', 'def', 'g'])
  })

  it('rejects a non-positive limit', () => {
    expect(() => chunkText('abc', 0)).toThrow(RangeError)
    expect(() => chunkText('abc', 1.5)).toThrow(RangeError)
  })
})

describe('formatProgress', () => {
  it('prefixes and collapses detail', () => {
    expect(formatProgress(THINKING_LABEL, ' 先看 \n 这里 ')).toBe('思考中：先看 这里')
  })

  it('returns an empty string when detail is blank', () => {
    expect(formatProgress(THINKING_LABEL, ' \n ')).toBe('')
  })
})
