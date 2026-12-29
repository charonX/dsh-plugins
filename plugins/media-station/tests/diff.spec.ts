import { describe, expect, it } from 'vitest'
import { computeInlineDiff, computeLineDiff, diffStats } from '../src/shared/diff.js'

describe('diff utilities', () => {
  it('computes line-level additions and removals', () => {
    const lines = computeLineDiff('第一段\n旧句子\n结尾', '第一段\n新句子\n补充一句\n结尾')
    expect(lines.map((l) => [l.type, l.text])).toEqual([
      ['equal', '第一段'],
      ['remove', '旧句子'],
      ['add', '新句子'],
      ['add', '补充一句'],
      ['equal', '结尾'],
    ])
    expect(diffStats(lines)).toEqual({ added: 2, removed: 1 })
  })

  it('computes character-aware inline diff for Chinese text', () => {
    const segments = computeInlineDiff('我认为这个系统太复杂了', '我觉得这个工具很轻巧')
    const removed = segments.filter((s) => s.type === 'remove').map((s) => s.text).join('')
    const added = segments.filter((s) => s.type === 'add').map((s) => s.text).join('')
    const equal = segments.filter((s) => s.type === 'equal').map((s) => s.text).join('')
    expect(equal).toContain('我')
    expect(equal).toContain('这个')
    expect(removed).toContain('系统')
    expect(added).toContain('工具')
  })

  it('returns empty diff for empty equal inputs', () => {
    expect(computeLineDiff('', '')).toEqual([])
    expect(computeInlineDiff('', '')).toEqual([])
  })
})
