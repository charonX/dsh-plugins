import { describe, expect, it } from 'vitest'
import { renderWechatHtml, WECHAT_STYLE_OPTIONS } from '../src/shared/wechatHtml.js'

describe('renderWechatHtml', () => {
  it('omits first H1 from body by default and uses inline styles without style tags', () => {
    const md = [
      '---',
      'title: "测试文章"',
      '---',
      '# 重复标题',
      '',
      '## 第一节',
      '',
      '这是一段**加粗**正文，带有 `code` 片段。',
      '',
      '> 一句引用',
      '',
      '- 条目一',
      '- 条目二',
    ].join('\n')

    const html = renderWechatHtml(md, { styleId: 'minimal' })
    expect(html).not.toContain('<style')
    expect(html).not.toContain('class=')
    expect(html).toContain('<title>测试文章</title>')
    expect(html).not.toContain('<h1')
    expect(html).toContain('<h2 style="')
    expect(html).toContain('<strong style="')
    expect(html).toContain('<code style="')
    expect(html).toContain('<blockquote style="')
    expect(html).toContain('<li style="')
  })

  it('supports all built-in style presets', () => {
    expect(WECHAT_STYLE_OPTIONS.length).toBe(7)
    expect(WECHAT_STYLE_OPTIONS[0]!.id).toBe('warm')
    for (const style of WECHAT_STYLE_OPTIONS) {
      const html = renderWechatHtml('# 标题\n\n正文内容', { styleId: style.id })
      expect(html).toContain('<p style="')
    }
  })
})
