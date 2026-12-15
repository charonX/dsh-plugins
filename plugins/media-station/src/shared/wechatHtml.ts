import type { WechatStyleId, WechatStyleOption } from './api.js'

interface StyleTheme {
  readonly id: WechatStyleId
  readonly name: string
  readonly description: string
  readonly body: string
  readonly h1: string
  readonly h2: string
  readonly h3: string
  readonly p: string
  readonly blockquote: string
  readonly ul: string
  readonly ol: string
  readonly li: string
  readonly strong: string
  readonly em: string
  readonly code: string
  readonly pre: string
  readonly preCode: string
  readonly hr: string
  readonly a: string
  readonly img: string
}

const SANS = "-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Hiragino Sans GB','Microsoft YaHei',sans-serif"
const SERIF = "Georgia,'Times New Roman','Songti SC','Noto Serif CJK SC',SimSun,serif"
const MONO = "'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace"

const THEMES: Record<WechatStyleId, StyleTheme> = {
  warm: {
    id: 'warm',
    name: '暖调杂志',
    description: '温暖纸底、克制森林绿引文、长文舒适阅读',
    body: `max-width:700px;margin:0 auto;padding:28px 24px;background-color:#faf8f4;font-family:${SANS};font-size:16px;line-height:1.88;color:#2c2a26;`,
    h1: `margin:28px 0 22px;font-family:${SANS};font-size:24px;line-height:1.38;font-weight:800;color:#1c1b18;text-align:left;`,
    h2: `margin:36px 0 14px;padding-bottom:8px;border-bottom:1px solid #e4dfd5;font-family:${SANS};font-size:19px;line-height:1.45;font-weight:700;color:#1c1b18;`,
    h3: `margin:26px 0 10px;font-family:${SANS};font-size:17px;line-height:1.5;font-weight:700;color:#2c2a26;`,
    p: `margin:13px 0;font-family:${SANS};font-size:16px;line-height:1.88;color:#2c2a26;`,
    blockquote: `margin:20px 0;padding:12px 16px;border-left:3px solid #2d6a4f;background-color:#f2efe8;font-family:${SANS};font-size:15px;line-height:1.82;color:#3d3a34;`,
    ul: `margin:13px 0;padding-left:22px;font-family:${SANS};font-size:16px;line-height:1.86;color:#2c2a26;`,
    ol: `margin:13px 0;padding-left:22px;font-family:${SANS};font-size:16px;line-height:1.86;color:#2c2a26;`,
    li: `margin:7px 0;font-family:${SANS};font-size:16px;line-height:1.86;color:#2c2a26;`,
    strong: `font-weight:700;color:#1c1b18;`,
    em: `font-style:italic;color:#4a463f;`,
    code: `font-family:${MONO};background-color:#efeae0;color:#1f4e3d;padding:2px 6px;border-radius:3px;font-size:14px;`,
    pre: `margin:18px 0;padding:14px 16px;background-color:#f2efe8;color:#2c2a26;overflow-x:auto;font-family:${MONO};font-size:14px;line-height:1.6;`,
    preCode: `font-family:${MONO};background-color:transparent;color:#2c2a26;padding:0;font-size:14px;`,
    hr: `border:none;border-top:1px solid #e4dfd5;margin:30px 0;`,
    a: `color:#2d6a4f;text-decoration:underline;`,
    img: `display:block;max-width:100%;height:auto;margin:20px auto;border-radius:6px;`,
  },
  minimal: {
    id: 'minimal',
    name: '极简技术',
    description: '黑白克制、深度技术与方法论文章',
    body: `max-width:740px;margin:0 auto;padding:24px 22px;background-color:#ffffff;font-family:${SANS};font-size:16px;line-height:1.82;color:#2b2b2b;`,
    h1: `margin:34px 0 24px;padding-bottom:14px;border-bottom:1px solid #111111;font-family:${SANS};font-size:24px;line-height:1.35;font-weight:800;color:#111111;text-align:left;`,
    h2: `margin:38px 0 14px;padding-top:10px;border-top:2px solid #111111;font-family:${SANS};font-size:19px;line-height:1.45;font-weight:800;color:#111111;`,
    h3: `margin:28px 0 10px;font-family:${SANS};font-size:17px;line-height:1.5;font-weight:700;color:#222222;`,
    p: `margin:12px 0;font-family:${SANS};font-size:16px;line-height:1.82;color:#2b2b2b;`,
    blockquote: `margin:20px 0;padding:13px 16px;border-left:3px solid #111111;background-color:#f7f7f7;font-family:${SANS};font-size:15px;line-height:1.8;color:#555555;`,
    ul: `margin:12px 0;padding-left:22px;font-family:${SANS};font-size:16px;line-height:1.82;color:#2b2b2b;`,
    ol: `margin:12px 0;padding-left:22px;font-family:${SANS};font-size:16px;line-height:1.82;color:#2b2b2b;`,
    li: `margin:7px 0;font-family:${SANS};font-size:16px;line-height:1.82;color:#2b2b2b;`,
    strong: `font-weight:700;color:#111111;`,
    em: `font-style:italic;color:#333333;`,
    code: `font-family:${MONO};background-color:#f2f2f2;color:#111111;padding:2px 6px;border-radius:3px;font-size:14px;`,
    pre: `margin:18px 0;padding:14px 16px;background-color:#f2f2f2;color:#111111;overflow-x:auto;font-family:${MONO};font-size:14px;line-height:1.6;`,
    preCode: `font-family:${MONO};background-color:transparent;color:#111111;padding:0;font-size:14px;`,
    hr: `border:none;border-top:1px solid #e0e0e0;margin:32px 0;`,
    a: `color:#111111;text-decoration:underline;`,
    img: `display:block;max-width:100%;height:auto;margin:20px auto;`,
  },
  medium: {
    id: 'medium',
    name: 'Medium Essay',
    description: '个人观点、长文随笔',
    body: `max-width:680px;margin:0 auto;padding:34px 24px;background-color:#ffffff;font-family:${SERIF};font-size:16px;line-height:1.92;color:#242424;`,
    h1: `margin:40px 0 26px;font-family:${SERIF};font-size:27px;line-height:1.28;font-weight:700;color:#111111;text-align:left;`,
    h2: `margin:46px 0 16px;font-family:${SERIF};font-size:21px;line-height:1.35;font-weight:700;color:#111111;`,
    h3: `margin:32px 0 12px;font-family:${SERIF};font-size:18px;line-height:1.45;font-weight:700;color:#333333;`,
    p: `margin:15px 0;font-family:${SERIF};font-size:16px;line-height:1.92;color:#242424;`,
    blockquote: `margin:26px 0;padding:0 0 0 20px;border-left:3px solid #242424;font-family:${SERIF};font-size:16px;line-height:1.86;color:#444444;font-style:italic;`,
    ul: `margin:15px 0;padding-left:24px;font-family:${SERIF};font-size:16px;line-height:1.9;color:#242424;`,
    ol: `margin:15px 0;padding-left:24px;font-family:${SERIF};font-size:16px;line-height:1.9;color:#242424;`,
    li: `margin:8px 0;font-family:${SERIF};font-size:16px;line-height:1.9;color:#242424;`,
    strong: `font-weight:700;color:#111111;`,
    em: `font-style:italic;color:#333333;`,
    code: `font-family:${MONO};background-color:#f2f2f2;color:#222222;padding:2px 6px;border-radius:3px;font-size:14px;`,
    pre: `margin:18px 0;padding:14px 16px;background-color:#f2f2f2;color:#222222;overflow-x:auto;font-family:${MONO};font-size:14px;line-height:1.6;`,
    preCode: `font-family:${MONO};background-color:transparent;color:#222222;padding:0;font-size:14px;`,
    hr: `border:none;border-top:1px solid #d8d8d8;margin:38px auto;width:36%;`,
    a: `color:#242424;text-decoration:underline;`,
    img: `display:block;max-width:100%;height:auto;margin:22px auto;`,
  },
  wired: {
    id: 'wired',
    name: 'WIRED Feature',
    description: 'AI、科技观点、高反差视觉',
    body: `max-width:750px;margin:0 auto;padding:22px;background-color:#ffffff;font-family:${SANS};font-size:16px;line-height:1.74;color:#111111;`,
    h1: `margin:34px 0 24px;padding:16px 0;border-top:6px solid #111111;border-bottom:6px solid #111111;font-family:${SANS};font-size:27px;line-height:1.18;font-weight:900;color:#111111;`,
    h2: `margin:40px 0 14px;padding:10px 12px;background-color:#f5ff00;font-family:${SANS};font-size:20px;line-height:1.35;font-weight:900;color:#111111;`,
    h3: `margin:30px 0 10px;padding-bottom:4px;border-bottom:3px solid #00c4d6;font-family:${SANS};font-size:18px;line-height:1.4;font-weight:800;color:#111111;`,
    p: `margin:12px 0;font-family:${SANS};font-size:16px;line-height:1.74;color:#111111;`,
    blockquote: `margin:22px 0;padding:15px 16px;background-color:#111111;color:#ffffff;font-family:${SANS};font-size:15px;line-height:1.75;font-weight:700;`,
    ul: `margin:12px 0;padding-left:0;list-style:none;font-family:${SANS};font-size:16px;line-height:1.72;color:#111111;`,
    ol: `margin:12px 0;padding-left:22px;font-family:${SANS};font-size:16px;line-height:1.72;color:#111111;`,
    li: `margin:8px 0;padding:8px 10px;background-color:#f2f2f2;border-left:5px solid #111111;font-family:${SANS};font-size:16px;line-height:1.72;color:#111111;`,
    strong: `font-weight:900;color:#111111;background-color:#f5ff00;`,
    em: `font-style:italic;color:#111111;`,
    code: `font-family:${MONO};background-color:#111111;color:#00e5ff;padding:2px 6px;font-size:14px;`,
    pre: `margin:18px 0;padding:14px 16px;background-color:#111111;color:#00e5ff;overflow-x:auto;font-family:${MONO};font-size:14px;line-height:1.6;`,
    preCode: `font-family:${MONO};background-color:transparent;color:#00e5ff;padding:0;font-size:14px;`,
    hr: `border:none;border-top:4px solid #111111;margin:32px 0;`,
    a: `color:#111111;text-decoration:underline;`,
    img: `display:block;max-width:100%;height:auto;margin:20px auto;`,
  },
  stripe: {
    id: 'stripe',
    name: 'Stripe Docs',
    description: '工具说明、工作流与教程',
    body: `max-width:760px;margin:0 auto;padding:24px 22px;background-color:#fbfcff;font-family:${SANS};font-size:16px;line-height:1.78;color:#2a2f45;`,
    h1: `margin:34px 0 22px;font-family:${SANS};font-size:25px;line-height:1.32;font-weight:800;color:#0a2540;`,
    h2: `margin:40px 0 14px;padding:10px 12px;background-color:#f1f5ff;border-left:4px solid #635bff;font-family:${SANS};font-size:19px;line-height:1.45;font-weight:800;color:#0a2540;`,
    h3: `margin:28px 0 10px;font-family:${SANS};font-size:17px;line-height:1.5;font-weight:700;color:#425466;`,
    p: `margin:12px 0;font-family:${SANS};font-size:16px;line-height:1.78;color:#2a2f45;`,
    blockquote: `margin:20px 0;padding:14px 16px;background-color:#ffffff;border:1px solid #d9e2f3;border-left:4px solid #635bff;font-family:${SANS};font-size:15px;line-height:1.78;color:#3c4257;`,
    ul: `margin:12px 0;padding-left:22px;font-family:${SANS};font-size:16px;line-height:1.76;color:#2a2f45;`,
    ol: `margin:12px 0;padding-left:22px;font-family:${SANS};font-size:16px;line-height:1.76;color:#2a2f45;`,
    li: `margin:7px 0;font-family:${SANS};font-size:16px;line-height:1.76;color:#2a2f45;`,
    strong: `font-weight:800;color:#0a2540;`,
    em: `font-style:italic;color:#425466;`,
    code: `font-family:${MONO};background-color:#eef2ff;color:#3b35a8;padding:2px 6px;border-radius:4px;font-size:14px;`,
    pre: `margin:18px 0;padding:14px 16px;background-color:#eef2ff;color:#3b35a8;overflow-x:auto;font-family:${MONO};font-size:14px;line-height:1.6;`,
    preCode: `font-family:${MONO};background-color:transparent;color:#3b35a8;padding:0;font-size:14px;`,
    hr: `border:none;border-top:1px solid #d9e2f3;margin:32px 0;`,
    a: `color:#635bff;text-decoration:underline;`,
    img: `display:block;max-width:100%;height:auto;margin:20px auto;`,
  },
  ft: {
    id: 'ft',
    name: 'FT Analysis',
    description: '商业分析、市场判断',
    body: `max-width:740px;margin:0 auto;padding:24px 22px;background-color:#fff1df;font-family:${SERIF};font-size:16px;line-height:1.9;color:#262018;`,
    h1: `margin:36px 0 22px;padding-bottom:14px;border-bottom:3px double #5a4a36;font-family:${SERIF};font-size:26px;line-height:1.3;font-weight:800;color:#111111;`,
    h2: `margin:42px 0 14px;padding-top:10px;border-top:1px solid #8a7356;font-family:${SERIF};font-size:20px;line-height:1.42;font-weight:800;color:#3b2b1d;`,
    h3: `margin:30px 0 10px;font-family:${SERIF};font-size:18px;line-height:1.5;font-weight:700;color:#4c3a29;`,
    p: `margin:13px 0;font-family:${SERIF};font-size:16px;line-height:1.9;color:#262018;`,
    blockquote: `margin:22px 0;padding:12px 16px;border-left:4px solid #8a7356;background-color:#f9e6cf;font-family:${SERIF};font-size:15px;line-height:1.86;color:#4f4030;`,
    ul: `margin:13px 0;padding-left:22px;font-family:${SERIF};font-size:16px;line-height:1.9;color:#262018;`,
    ol: `margin:13px 0;padding-left:22px;font-family:${SERIF};font-size:16px;line-height:1.9;color:#262018;`,
    li: `margin:7px 0;font-family:${SERIF};font-size:16px;line-height:1.9;color:#262018;`,
    strong: `font-weight:800;color:#111111;`,
    em: `font-style:italic;color:#4f4030;`,
    code: `font-family:${MONO};background-color:#f5dec4;color:#3b2b1d;padding:2px 6px;border-radius:2px;font-size:14px;`,
    pre: `margin:18px 0;padding:14px 16px;background-color:#f5dec4;color:#3b2b1d;overflow-x:auto;font-family:${MONO};font-size:14px;line-height:1.6;`,
    preCode: `font-family:${MONO};background-color:transparent;color:#3b2b1d;padding:0;font-size:14px;`,
    hr: `border:none;border-top:1px solid #8a7356;margin:34px 0;width:58%;`,
    a: `color:#3b2b1d;text-decoration:underline;`,
    img: `display:block;max-width:100%;height:auto;margin:20px auto;`,
  },
  notion: {
    id: 'notion',
    name: 'Notion Memo',
    description: '复盘笔记、温和暖底',
    body: `max-width:720px;margin:0 auto;padding:28px 24px;background-color:#fffefc;font-family:${SANS};font-size:16px;line-height:1.82;color:#37352f;`,
    h1: `margin:36px 0 22px;font-family:${SANS};font-size:26px;line-height:1.28;font-weight:700;color:#37352f;`,
    h2: `margin:40px 0 14px;padding:10px 12px;background-color:#f7f6f3;font-family:${SANS};font-size:20px;line-height:1.45;font-weight:700;color:#37352f;`,
    h3: `margin:28px 0 10px;font-family:${SANS};font-size:17px;line-height:1.5;font-weight:700;color:#37352f;`,
    p: `margin:12px 0;font-family:${SANS};font-size:16px;line-height:1.82;color:#37352f;`,
    blockquote: `margin:20px 0;padding:12px 16px;border-left:3px solid #9b9a97;background-color:#f7f6f3;font-family:${SANS};font-size:15px;line-height:1.8;color:#4f4d48;`,
    ul: `margin:12px 0;padding-left:22px;font-family:${SANS};font-size:16px;line-height:1.82;color:#37352f;`,
    ol: `margin:12px 0;padding-left:22px;font-family:${SANS};font-size:16px;line-height:1.82;color:#37352f;`,
    li: `margin:7px 0;font-family:${SANS};font-size:16px;line-height:1.82;color:#37352f;`,
    strong: `font-weight:800;color:#37352f;background-color:#fff2cc;`,
    em: `font-style:italic;color:#4f4d48;`,
    code: `font-family:${MONO};background-color:#f1f1ef;color:#37352f;padding:2px 6px;border-radius:3px;font-size:14px;`,
    pre: `margin:18px 0;padding:14px 16px;background-color:#f1f1ef;color:#37352f;overflow-x:auto;font-family:${MONO};font-size:14px;line-height:1.6;`,
    preCode: `font-family:${MONO};background-color:transparent;color:#37352f;padding:0;font-size:14px;`,
    hr: `border:none;border-top:1px solid #e7e6e2;margin:32px 0;`,
    a: `color:#37352f;text-decoration:underline;`,
    img: `display:block;max-width:100%;height:auto;margin:20px auto;`,
  },
}

export const WECHAT_STYLE_OPTIONS: WechatStyleOption[] = (Object.values(THEMES) as StyleTheme[]).map(
  (theme) => ({
    id: theme.id,
    name: theme.name,
    description: theme.description,
  }),
)

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function stripFrontmatter(markdown: string): { title: string | null; body: string } {
  const normalized = markdown.replace(/\r\n/g, '\n')
  if (!normalized.startsWith('---\n')) {
    return { title: null, body: normalized }
  }
  const endIndex = normalized.indexOf('\n---\n', 4)
  if (endIndex === -1) {
    return { title: null, body: normalized }
  }
  const header = normalized.slice(4, endIndex)
  const titleMatch = /^title:\s*(.+)$/m.exec(header)
  const title = titleMatch?.[1]?.trim().replace(/^["']|["']$/g, '') ?? null
  return { title, body: normalized.slice(endIndex + 5) }
}

function renderInline(text: string, theme: StyleTheme): string {
  const placeholders: string[] = []
  const stash = (html: string): string => {
    const token = `\u0000${placeholders.length}\u0000`
    placeholders.push(html)
    return token
  }

  let working = text.replace(/`([^`]+)`/g, (_match, code: string) => {
    return stash(`<code style="${theme.code}">${escapeHtml(code)}</code>`)
  })

  working = working.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_match, alt: string, src: string) => {
    return stash(`<img src="${escapeHtml(src.trim())}" alt="${escapeHtml(alt)}" style="${theme.img}">`)
  })

  working = working.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_match, label: string, href: string) => {
    const safeHref = /^(https?:\/\/|mailto:|#)/i.test(href.trim()) ? href.trim() : '#'
    return stash(`<a href="${escapeHtml(safeHref)}" style="${theme.a}">${escapeHtml(label)}</a>`)
  })

  working = escapeHtml(working)
  working = working.replace(/\*\*([^*]+)\*\*/g, `<strong style="${theme.strong}">$1</strong>`)
  working = working.replace(/\*([^*]+)\*/g, `<em style="${theme.em}">$1</em>`)

  return working.replace(/\u0000(\d+)\u0000/g, (_match, idx: string) => placeholders[Number(idx)] ?? '')
}

export interface RenderWechatOptions {
  readonly styleId?: WechatStyleId
  readonly keepFirstH1?: boolean
}

export function renderWechatHtml(markdown: string, options: RenderWechatOptions = {}): string {
  const styleId: WechatStyleId = options.styleId && options.styleId in THEMES ? options.styleId : 'warm'
  const theme = THEMES[styleId]
  const keepFirstH1 = options.keepFirstH1 ?? false
  const { title: frontmatterTitle, body } = stripFrontmatter(markdown)
  const lines = body.split('\n')

  let docTitle = frontmatterTitle ?? '公众号文章'
  let consumedFirstH1 = false
  const htmlParts: string[] = []

  let i = 0
  while (i < lines.length) {
    const line = lines[i]!
    const trimmed = line.trim()

    if (trimmed === '') {
      i += 1
      continue
    }

    if (trimmed.startsWith('```')) {
      const codeLines: string[] = []
      i += 1
      while (i < lines.length && !lines[i]!.trim().startsWith('```')) {
        codeLines.push(lines[i]!)
        i += 1
      }
      if (i < lines.length) i += 1
      htmlParts.push(
        `<pre style="${theme.pre}"><code style="${theme.preCode}">${escapeHtml(codeLines.join('\n'))}</code></pre>`,
      )
      continue
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      htmlParts.push(`<hr style="${theme.hr}">`)
      i += 1
      continue
    }

    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed)
    if (headingMatch !== null) {
      const level = headingMatch[1]!.length
      const content = headingMatch[2]!.trim()
      if (level === 1 && !consumedFirstH1) {
        consumedFirstH1 = true
        if (!frontmatterTitle) docTitle = content
        if (keepFirstH1) {
          htmlParts.push(`<h1 style="${theme.h1}">${renderInline(content, theme)}</h1>`)
        }
      } else if (level === 1 || level === 2) {
        htmlParts.push(`<h2 style="${theme.h2}">${renderInline(content, theme)}</h2>`)
      } else {
        htmlParts.push(`<h3 style="${theme.h3}">${renderInline(content, theme)}</h3>`)
      }
      i += 1
      continue
    }

    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = []
      while (i < lines.length && lines[i]!.trim().startsWith('>')) {
        quoteLines.push(lines[i]!.trim().replace(/^>\s?/, ''))
        i += 1
      }
      htmlParts.push(
        `<blockquote style="${theme.blockquote}">${quoteLines.map((q) => renderInline(q, theme)).join('<br>')}</blockquote>`,
      )
      continue
    }

    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = []
      while (i < lines.length && /^[-*+]\s+/.test(lines[i]!.trim())) {
        items.push(lines[i]!.trim().replace(/^[-*+]\s+/, ''))
        i += 1
      }
      const liHtml = items.map((item) => `<li style="${theme.li}">${renderInline(item, theme)}</li>`).join('')
      htmlParts.push(`<ul style="${theme.ul}">${liHtml}</ul>`)
      continue
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = []
      while (i < lines.length && /^\d+\.\s+/.test(lines[i]!.trim())) {
        items.push(lines[i]!.trim().replace(/^\d+\.\s+/, ''))
        i += 1
      }
      const liHtml = items.map((item) => `<li style="${theme.li}">${renderInline(item, theme)}</li>`).join('')
      htmlParts.push(`<ol style="${theme.ol}">${liHtml}</ol>`)
      continue
    }

    const paraLines: string[] = []
    while (
      i < lines.length
      && lines[i]!.trim() !== ''
      && !lines[i]!.trim().startsWith('```')
      && !lines[i]!.trim().startsWith('>')
      && !/^(#{1,3})\s+/.test(lines[i]!.trim())
      && !/^[-*+]\s+/.test(lines[i]!.trim())
      && !/^\d+\.\s+/.test(lines[i]!.trim())
      && !/^(-{3,}|\*{3,}|_{3,})$/.test(lines[i]!.trim())
    ) {
      paraLines.push(lines[i]!.trim())
      i += 1
    }
    htmlParts.push(`<p style="${theme.p}">${renderInline(paraLines.join(' '), theme)}</p>`)
  }

  return [
    '<!doctype html>',
    '<html lang="zh-CN">',
    '<head>',
    '  <meta charset="utf-8">',
    '  <meta name="viewport" content="width=device-width, initial-scale=1">',
    `  <title>${escapeHtml(docTitle)}</title>`,
    '</head>',
    `<body style="${theme.body}">`,
    ...htmlParts.map((part) => `  ${part}`),
    '</body>',
    '</html>',
  ].join('\n')
}
