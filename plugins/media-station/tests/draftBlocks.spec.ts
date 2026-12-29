import { describe, expect, it } from 'vitest'
import {
  countDraftWords,
  extractFrontmatterDisplayPills,
  locateOffsetPosition,
  mapDisplayRangeToRaw,
  mapRenderedRangeToRaw,
  normalizeLineEndings,
  parseDraftDocument,
  resolveBlockPrefixLength,
  resolveImageBlockSource,
  resolveWikilinkDisplay,
  sanitizeExternalUrl,
  tokenizeDisplayInline,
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

    const normalizedRangeSource = normalizeLineEndings(crlfDoc)
    const rangeStart = normalizedRangeSource.indexOf('目标句子')
    const range = { start: rangeStart, end: rangeStart + '目标句子'.length }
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

  it('parses h4 headings, markdown tables, and standalone image lines', () => {
    const doc = [
      '#### 四级小节',
      '',
      '| 维度 | 说明 |',
      '| --- | --- |',
      '| 延迟 | 低于 50ms |',
      '| 成本 | 可控 |',
      '',
      '![架构图](../assets/arch.png "system architecture")',
      '',
      '普通段落结尾。',
    ].join('\n')

    const parsed = parseDraftDocument(doc)
    expect(parsed.blocks.map((b) => b.kind)).toEqual(['h4', 'table', 'image', 'paragraph'])

    const h4 = parsed.blocks[0]!
    expect(h4.text).toBe('四级小节')

    const table = parsed.blocks[1]!
    expect(table.rows).toEqual([
      ['维度', '说明'],
      ['延迟', '低于 50ms'],
      ['成本', '可控'],
    ])

    const img = parsed.blocks[2]!
    expect(img.imageAlt).toBe('架构图')
    expect(img.imageSrc).toBe('../assets/arch.png')
  })

  it('tokenizes display inline markdown with wikilinks, aliases, code, bold, and links', () => {
    const text = '参考 [[agent-harness|智能体套壳]] 与 [[memory-loop]]，以及 `cli.js`、**核心原则** 和 [官方文档](https://example.com/docs)。'
    const tokens = tokenizeDisplayInline(text)

    expect(tokens.filter((t) => t.kind !== 'text').map((t) => ({
      kind: t.kind,
      content: t.content,
      target: t.kind === 'wikilink' ? t.target : undefined,
      url: t.kind === 'link' ? t.url : undefined,
    }))).toEqual([
      { kind: 'wikilink', content: '智能体套壳', target: 'agent-harness', url: undefined },
      { kind: 'wikilink', content: 'memory-loop', target: 'memory-loop', url: undefined },
      { kind: 'code', content: 'cli.js', target: undefined, url: undefined },
      { kind: 'bold', content: '核心原则', target: undefined, url: undefined },
      { kind: 'link', content: '官方文档', target: undefined, url: 'https://example.com/docs' },
    ])
  })

  it('maps display selection accurately across wikilinks, external links, bold, and inline code', () => {
    const raw = '参考 [[agent-harness|智能体套壳]] 与 [[memory-loop]]，加上 `cli.js` 和 [官方文档](https://example.com/docs) 末尾。'
    const rendered = '参考 智能体套壳 与 memory-loop，加上 cli.js 和 官方文档 末尾。'

    const wikiAliasStart = rendered.indexOf('智能体套壳')
    const wikiAliasMapped = mapDisplayRangeToRaw(raw, wikiAliasStart, wikiAliasStart + '智能体套壳'.length)
    expect(wikiAliasMapped).not.toBeNull()
    expect(raw.slice(wikiAliasMapped!.start, wikiAliasMapped!.end)).toBe('[[agent-harness|智能体套壳]]')

    const crossStart = rendered.indexOf('智能体套壳 与 memory-loop')
    const crossEnd = crossStart + '智能体套壳 与 memory-loop'.length
    const crossMapped = mapDisplayRangeToRaw(raw, crossStart, crossEnd)
    expect(crossMapped).not.toBeNull()
    expect(raw.slice(crossMapped!.start, crossMapped!.end)).toBe('[[agent-harness|智能体套壳]] 与 [[memory-loop]]')

    const linkStart = rendered.indexOf('官方文档')
    const linkMapped = mapDisplayRangeToRaw(raw, linkStart, linkStart + '官方文档'.length)
    expect(linkMapped).not.toBeNull()
    expect(raw.slice(linkMapped!.start, linkMapped!.end)).toBe('[官方文档](https://example.com/docs)')

    const spacedRaw = '前置 [[ agent-harness | 空格别名 ]] 后置'
    const spacedRendered = '前置 空格别名 后置'
    const spacedStart = spacedRendered.indexOf('空格别名')
    const spacedMapped = mapDisplayRangeToRaw(spacedRaw, spacedStart, spacedStart + '空格别名'.length)
    expect(spacedMapped).not.toBeNull()
    expect(spacedRaw.slice(spacedMapped!.start, spacedMapped!.end)).toBe('[[ agent-harness | 空格别名 ]]')

    const partialStart = spacedRendered.indexOf('别名')
    const partialMapped = mapDisplayRangeToRaw(spacedRaw, partialStart, partialStart + '别名'.length)
    expect(partialMapped).not.toBeNull()
    expect(spacedRaw.slice(partialMapped!.start, partialMapped!.end)).toBe('别名')
  })

  it('sanitizes external urls and blocks dangerous schemes', () => {
    expect(sanitizeExternalUrl('https://example.com/a?b=1#c')).toBe('https://example.com/a?b=1#c')
    expect(sanitizeExternalUrl('  http://localhost:3000/docs  ')).toBe('http://localhost:3000/docs')
    expect(sanitizeExternalUrl('mailto:team@example.com')).toBe('mailto:team@example.com')
    expect(sanitizeExternalUrl('javascript:alert(1)')).toBeNull()
    expect(sanitizeExternalUrl('JAVASCRIPT:alert(1)')).toBeNull()
    expect(sanitizeExternalUrl('java\nscript:alert(1)')).toBeNull()
    expect(sanitizeExternalUrl('data:text/html,<script>alert(1)</script>')).toBeNull()
    expect(sanitizeExternalUrl('/relative/path.md')).toBeNull()
    expect(sanitizeExternalUrl('')).toBeNull()
  })

  it('resolves wikilink states, block prefixes (h1-h4), frontmatter pills, and image sources', () => {
    const linkMap = {
      'agent-harness': '20_Wiki/concepts/agent-harness.md',
      'missing-note': null,
    }
    expect(resolveWikilinkDisplay('agent-harness', linkMap, true)).toEqual({
      status: 'resolved',
      targetPath: '20_Wiki/concepts/agent-harness.md',
    })
    expect(resolveWikilinkDisplay('missing-note', linkMap, true)).toEqual({
      status: 'missing',
      targetPath: null,
    })
    expect(resolveWikilinkDisplay('unindexed-note', linkMap, true)).toEqual({
      status: 'plain',
      targetPath: null,
    })
    expect(resolveWikilinkDisplay('free-link', undefined, true)).toEqual({
      status: 'resolved',
      targetPath: 'free-link',
    })
    expect(resolveWikilinkDisplay('free-link', undefined, false)).toEqual({
      status: 'plain',
      targetPath: null,
    })

    expect(resolveBlockPrefixLength({ kind: 'h1', raw: '# 标题' })).toBe(2)
    expect(resolveBlockPrefixLength({ kind: 'h4', raw: '#### 四级标题' })).toBe(5)
    expect(resolveBlockPrefixLength({ kind: 'quote', raw: '> 引用' })).toBe(2)
    expect(resolveBlockPrefixLength({ kind: 'paragraph', raw: '普通段落' })).toBe(0)

    expect(
      extractFrontmatterDisplayPills({
        type: 'concept',
        status: 'seed',
        date: '2026-12-15',
        tags: ['harness', 'agent', ''],
      }),
    ).toEqual({
      type: 'concept',
      status: 'seed',
      date: '2026-12-15',
      tags: ['harness', 'agent'],
    })

    const builder = (dir: string, src: string): string => `/api/vault/asset?dir=${encodeURIComponent(dir)}&src=${encodeURIComponent(src)}`
    expect(resolveImageBlockSource('https://cdn.example.com/a.png', undefined, builder)).toEqual({
      kind: 'image',
      src: 'https://cdn.example.com/a.png',
    })
    expect(resolveImageBlockSource('data:image/png;base64,AAAA', undefined, builder)).toEqual({
      kind: 'image',
      src: 'data:image/png;base64,AAAA',
    })
    expect(resolveImageBlockSource('blob:https://example.com/123', undefined, builder)).toEqual({
      kind: 'image',
      src: 'blob:https://example.com/123',
    })
    expect(resolveImageBlockSource('../assets/arch.png', '20_Wiki/concepts', builder)).toEqual({
      kind: 'image',
      src: '/api/vault/asset?dir=20_Wiki%2Fconcepts&src=..%2Fassets%2Farch.png',
    })
    expect(resolveImageBlockSource('assets/root.png', '', builder)).toEqual({
      kind: 'image',
      src: '/api/vault/asset?dir=&src=assets%2Froot.png',
    })
    expect(resolveImageBlockSource('../assets/arch.png', undefined, builder).kind).toBe('placeholder')
    expect(resolveImageBlockSource('javascript:alert(1)', '20_Wiki/concepts', builder).kind).toBe('placeholder')
  })
})
