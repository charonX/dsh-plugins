import { describe, expect, it } from 'vitest'
import { locateQuoteRange } from '../src/host/llm.js'
import {
  countDraftWords,
  locateOffsetPosition,
  mapRenderedRangeToRaw,
  normalizeLineEndings,
  parseDraftDocument,
} from '../src/shared/draftBlocks.js'

describe('parseDraftDocument, locateOffsetPosition, and inline range mapping', () => {
  it('separates YAML frontmatter and computes exact block offsets and line numbers', () => {
    const doc = [
      '---',
      'title: "测试文章"',
      'status: polishing',
      '---',
      '',
      '# 主标题',
      '',
      '第一段正文内容。',
      '',
      '第二段包含目标句子的内容。',
      '',
      '> 一句引用',
    ].join('\n')

    const parsed = parseDraftDocument(doc)
    expect(parsed.frontmatterBody).toContain('title: "测试文章"')
    expect(parsed.blocks.map((b) => [b.kind, b.paragraphIndex, b.startLine])).toEqual([
      ['h1', null, 6],
      ['paragraph', 1, 8],
      ['paragraph', 2, 10],
      ['quote', 3, 12],
    ])

    const targetOffset = doc.indexOf('目标句子')
    const pos = locateOffsetPosition(doc, targetOffset)
    expect(pos).toEqual({ lineNumber: 10, paragraphIndex: 2 })
    expect(doc.slice(parsed.blocks[2]!.start, parsed.blocks[2]!.end)).toBe('第二段包含目标句子的内容。')
    expect(countDraftWords(doc)).toBeGreaterThan(15)
  })

  it('keeps CRLF quote offsets, line numbers, and splice ranges consistent', () => {
    const crlfDoc = [
      '---',
      'title: "CRLF 测试"',
      'status: draft',
      '---',
      '',
      '# 标题',
      '',
      '第一段。',
      '',
      '第二段包含目标句子的内容。',
      '',
      '第三段补充说明。',
    ].join('\r\n')

    const range = locateQuoteRange(crlfDoc, '目标句子')
    expect(range.start).not.toBeNull()
    expect(range.end).not.toBeNull()

    const normalized = normalizeLineEndings(crlfDoc)
    expect(normalized.slice(range.start!, range.end!)).toBe('目标句子')

    const pos = locateOffsetPosition(crlfDoc, range.start)
    expect(pos).toEqual({ lineNumber: 10, paragraphIndex: 2 })

    const parsed = parseDraftDocument(crlfDoc)
    const hitBlock = parsed.blocks.find((b) => range.start! >= b.start && range.start! <= b.end)
    expect(hitBlock?.paragraphIndex).toBe(2)

    const spliced = `${normalized.slice(0, range.start!)}改写后的句子${normalized.slice(range.end!)}`
    expect(spliced).toContain('第二段包含改写后的句子的内容。')
    expect(spliced).toContain('第三段补充说明。')
  })

  it('handles empty frontmatter before HR and EOF frontmatter without trailing newline', () => {
    const emptyFmDoc = '---\n---\n# 标题\n\n第一段正文\n\n---\n\n第二段正文'
    const parsedEmpty = parseDraftDocument(emptyFmDoc)
    expect(parsedEmpty.frontmatterBody).toBe('')
    expect(parsedEmpty.blocks.map((b) => b.kind)).toEqual(['h1', 'paragraph', 'hr', 'paragraph'])

    const eofFmDoc = '---\ntitle: "only frontmatter"\n---'
    const parsedEof = parseDraftDocument(eofFmDoc)
    expect(parsedEof.frontmatterBody).toBe('title: "only frontmatter"')
    expect(parsedEof.blocks).toEqual([])
  })

  it('maps rendered selection across inline markdown and repeated phrases accurately to raw offsets', () => {
    const raw = '这里有 **关键概念** 和 `draft.md` 两个词，还有重复的 关键概念 在后面。'
    const rendered = '这里有 关键概念 和 draft.md 两个词，还有重复的 关键概念 在后面。'

    const secondStart = rendered.lastIndexOf('关键概念')
    const secondMapped = mapRenderedRangeToRaw(raw, secondStart, secondStart + 4)
    expect(secondMapped).not.toBeNull()
    expect(raw.slice(secondMapped!.start, secondMapped!.end)).toBe('关键概念')
    expect(secondMapped!.start).toBe(raw.lastIndexOf('关键概念'))

    const crossStart = rendered.indexOf('关键概念 和 draft.md')
    const crossEnd = crossStart + '关键概念 和 draft.md'.length
    const crossMapped = mapRenderedRangeToRaw(raw, crossStart, crossEnd)
    expect(crossMapped).not.toBeNull()
    expect(raw.slice(crossMapped!.start, crossMapped!.end)).toBe('**关键概念** 和 `draft.md`')
  })
})
