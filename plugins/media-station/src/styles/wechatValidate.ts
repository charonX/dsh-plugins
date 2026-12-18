export interface WechatValidationFinding {
  readonly severity: 'error' | 'warning'
  readonly code: string
  readonly message: string
  readonly snippet?: string
}

export interface WechatValidationResult {
  readonly ok: boolean
  readonly errors: number
  readonly warnings: number
  readonly spanLeafCount: number
  readonly findings: readonly WechatValidationFinding[]
}

const FORBIDDEN_TAG_MESSAGES: Readonly<Record<string, { readonly code: string; readonly message: string }>> = {
  style: { code: 'FORBIDDEN_STYLE_TAG', message: '<style> 标签会被微信过滤，样式必须全部内联' },
  script: { code: 'FORBIDDEN_SCRIPT_TAG', message: '<script> 标签会被微信过滤' },
  div: { code: 'FORBIDDEN_DIV_TAG', message: '<div> 会被微信编辑器改写，请使用 <section>' },
  link: { code: 'FORBIDDEN_LINK_TAG', message: '外部 <link> 标签会被微信过滤' },
}

const FORBIDDEN_STYLE_RULES: readonly {
  readonly pattern: RegExp
  readonly code: string
  readonly message: string
}[] = [
  { pattern: /position\s*:\s*(fixed|absolute|sticky)/i, code: 'FORBIDDEN_POSITION', message: 'position fixed/absolute/sticky 不被公众号支持' },
  { pattern: /float\s*:/i, code: 'FORBIDDEN_FLOAT', message: 'float 属性不被公众号支持' },
  { pattern: /display\s*:\s*grid/i, code: 'FORBIDDEN_GRID', message: 'display:grid 不被公众号支持，请使用 flex' },
  { pattern: /var\s*\(\s*--/i, code: 'FORBIDDEN_CSS_VAR', message: 'CSS 变量 var(--x) 在公众号内联样式中不受支持，请写死具体色值' },
  { pattern: /@media/i, code: 'FORBIDDEN_AT_MEDIA', message: '@media 查询不被公众号支持' },
  { pattern: /@keyframes/i, code: 'FORBIDDEN_AT_KEYFRAMES', message: '@keyframes 动画不被公众号支持' },
  { pattern: /@import/i, code: 'FORBIDDEN_AT_IMPORT', message: '@import 不被公众号支持' },
]

const EXTERNAL_FONT_RE = /url\s*\(\s*['"]?https?:\/\/[^)]*\.(woff2?|ttf|otf|eot)/i

const SKIP_TAGS = new Set(['head', 'title', 'style', 'script'])
const VOID_TAGS = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'source', 'wbr', 'area', 'base', 'col', 'embed', 'param', 'track'])
const CODE_STYLE_RE = /monospace|white-space\s*:\s*pre|courier|consolas|sf mono/i
const GRADIENT_RE = /(?:^|;)\s*background(?:-image)?\s*:[^;]*\b(?:repeating-)?(?:linear|radial|conic)-gradient\s*\(/i
const CJK_RE = /[\u4e00-\u9fff\u3400-\u4dbf]/
const HALF_PUNCT_RE = /[\u4e00-\u9fff\u3400-\u4dbf][,;!?]|[,;!?][\u4e00-\u9fff\u3400-\u4dbf]/
const ASCII_QUOTE_RE = /["']/

function decodeBasicEntities(text: string): string {
  return text
    .replaceAll('&nbsp;', ' ')
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
}

function readAttr(attrsText: string, attrName: string): string | null {
  const re = new RegExp(`(?:^|\\s)${attrName}(?:\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+)))?(?=\\s|$)`, 'i')
  const match = re.exec(attrsText)
  if (!match) return null
  return match[1] ?? match[2] ?? match[3] ?? ''
}

function hasAttr(attrsText: string, attrName: string): boolean {
  const re = new RegExp(`(?:^|\\s)${attrName}(?:\\s*=|\\s|$)`, 'i')
  return re.test(attrsText)
}

function stripCssUrlsAndStrings(styleText: string): string {
  return styleText
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/url\(\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|(?:\\.|[^)])*)\s*\)/gi, 'url()')
    .replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""')
}

export function validateWechatHtml(html: string, options?: { requireSpanLeaf?: boolean }): WechatValidationResult {
  const requireSpanLeaf = options?.requireSpanLeaf ?? true
  const findings: WechatValidationFinding[] = []
  const trimmed = html.trim()
  if (trimmed === '') {
    return {
      ok: false,
      errors: 1,
      warnings: 0,
      spanLeafCount: 0,
      findings: [{ severity: 'error', code: 'EMPTY_HTML', message: '公众号 HTML 为空' }],
    }
  }

  const reportedCodes = new Set<string>()
  const pushUniqueFinding = (finding: WechatValidationFinding) => {
    const key = `${finding.code}:${finding.snippet ?? ''}`
    if (reportedCodes.has(key)) return
    reportedCodes.add(key)
    findings.push(finding)
  }

  const stack: Array<{ tag: string; isLeaf: boolean; isCode: boolean }> = []
  let leafDepth = 0
  let codeDepth = 0
  let skipDepth = 0
  let inStyleBody = false
  let spanLeafCount = 0
  let hasVisibleCjk = false
  let unwrappedReported = 0
  let halfPunctReported = 0
  let gradientReported = 0

  const tokenRe = /<!--[\s\S]*?-->|<\/?[a-zA-Z][a-zA-Z0-9:-]*(?:\s+(?:"[^"]*"|'[^']*'|[^>"'])*)?\s*\/?>|[^<]+/g
  let tokenMatch: RegExpExecArray | null
  while ((tokenMatch = tokenRe.exec(html)) !== null) {
    const token = tokenMatch[0]
    if (token.startsWith('<!--')) continue

    if (token.startsWith('</')) {
      const tagName = token.slice(2, -1).trim().toLowerCase()
      if (tagName === 'style') inStyleBody = false
      for (let i = stack.length - 1; i >= 0; i -= 1) {
        const entry = stack[i]!
        if (entry.tag === tagName) {
          const popped = stack.splice(i)
          for (const item of popped) {
            if (item.isLeaf) leafDepth -= 1
            if (item.isCode) codeDepth -= 1
            if (SKIP_TAGS.has(item.tag)) skipDepth -= 1
          }
          break
        }
      }
      continue
    }

    if (token.startsWith('<')) {
      const selfClosing = token.endsWith('/>')
      const inner = token.slice(1, selfClosing ? -2 : -1).trim()
      const spaceIdx = inner.search(/\s/)
      const tagName = (spaceIdx === -1 ? inner : inner.slice(0, spaceIdx)).toLowerCase()
      const attrsText = spaceIdx === -1 ? '' : inner.slice(spaceIdx)
      const styleAttr = readAttr(attrsText, 'style') ?? ''

      const forbiddenTag = FORBIDDEN_TAG_MESSAGES[tagName]
      if (forbiddenTag) {
        pushUniqueFinding({
          severity: 'error',
          code: forbiddenTag.code,
          message: forbiddenTag.message,
          snippet: `<${tagName}>`,
        })
      }
      if (tagName === 'style' && !selfClosing) {
        inStyleBody = true
      }

      if (codeDepth === 0 && skipDepth === 0 && !SKIP_TAGS.has(tagName)) {
        if (hasAttr(attrsText, 'class')) {
          pushUniqueFinding({
            severity: 'error',
            code: 'FORBIDDEN_CLASS_ATTR',
            message: 'class 属性会被剥离，请改用内联 style',
            snippet: `<${tagName} class=...>`,
          })
        }
        if (hasAttr(attrsText, 'id')) {
          pushUniqueFinding({
            severity: 'error',
            code: 'FORBIDDEN_ID_ATTR',
            message: 'id 属性会被剥离',
            snippet: `<${tagName} id=...>`,
          })
        }
        if (styleAttr !== '') {
          const cleanCss = stripCssUrlsAndStrings(styleAttr)
          for (const rule of FORBIDDEN_STYLE_RULES) {
            const match = rule.pattern.exec(cleanCss)
            if (match) {
              pushUniqueFinding({
                severity: 'error',
                code: rule.code,
                message: rule.message,
                snippet: match[0],
              })
            }
          }
          const fontMatch = EXTERNAL_FONT_RE.exec(styleAttr)
          if (fontMatch) {
            pushUniqueFinding({
              severity: 'error',
              code: 'FORBIDDEN_EXTERNAL_FONT',
              message: '外部字体 URL 不被公众号支持',
              snippet: fontMatch[0],
            })
          }
          if (GRADIENT_RE.test(cleanCss) && gradientReported < 5) {
            gradientReported += 1
            findings.push({
              severity: 'warning',
              code: 'GRADIENT_BACKGROUND_RISK',
              message: '检测到渐变背景，可能触发公众号暗色模式兼容检测，文字与卡片背景建议用纯色',
              snippet: `<${tagName}>`,
            })
          }
        }
      }

      const isVoid = selfClosing || VOID_TAGS.has(tagName)
      if (!isVoid) {
        const isLeaf = tagName === 'span' && hasAttr(attrsText, 'leaf')
        const isCode = tagName === 'code' || tagName === 'pre' || CODE_STYLE_RE.test(styleAttr)
        if (isLeaf) {
          spanLeafCount += 1
          leafDepth += 1
        }
        if (isCode) codeDepth += 1
        if (SKIP_TAGS.has(tagName)) skipDepth += 1
        stack.push({ tag: tagName, isLeaf, isCode })
      }
      continue
    }

    if (inStyleBody) {
      for (const rule of FORBIDDEN_STYLE_RULES) {
        if (rule.code.startsWith('FORBIDDEN_AT_') || rule.code === 'FORBIDDEN_CSS_VAR') {
          const match = rule.pattern.exec(token)
          if (match) {
            pushUniqueFinding({
              severity: 'error',
              code: rule.code,
              message: rule.message,
              snippet: match[0],
            })
          }
        }
      }
      const fontMatch = EXTERNAL_FONT_RE.exec(token)
      if (fontMatch) {
        pushUniqueFinding({
          severity: 'error',
          code: 'FORBIDDEN_EXTERNAL_FONT',
          message: '外部字体 URL 不被公众号支持',
          snippet: fontMatch[0],
        })
      }
      continue
    }

    if (skipDepth > 0 || codeDepth > 0) continue
    const text = decodeBasicEntities(token).trim()
    if (text === '') continue
    if (CJK_RE.test(text)) hasVisibleCjk = true

    if (requireSpanLeaf && leafDepth === 0 && CJK_RE.test(text) && unwrappedReported < 8) {
      unwrappedReported += 1
      const parentTag = stack[stack.length - 1]?.tag ?? 'root'
      findings.push({
        severity: 'error',
        code: 'MISSING_SPAN_LEAF',
        message: `中文文本节点未被 <span leaf=""> 包裹（父标签 <${parentTag}>），粘贴进公众号后样式会丢失`,
        snippet: text.slice(0, 40),
      })
    }

    if ((HALF_PUNCT_RE.test(text) || (CJK_RE.test(text) && ASCII_QUOTE_RE.test(text))) && halfPunctReported < 8) {
      halfPunctReported += 1
      findings.push({
        severity: 'warning',
        code: 'HALF_WIDTH_PUNCTUATION',
        message: '正文中文区包含半角标点或英文直引号，建议改为全角标点与弯引号',
        snippet: text.slice(0, 40),
      })
    }
  }

  if (requireSpanLeaf && spanLeafCount === 0 && hasVisibleCjk) {
    findings.push({
      severity: 'error',
      code: 'NO_SPAN_LEAF_IN_DOCUMENT',
      message: '全文未检测到任何 <span leaf=""> 包裹',
    })
  }

  const errors = findings.filter((f) => f.severity === 'error').length
  const warnings = findings.filter((f) => f.severity === 'warning').length
  return {
    ok: errors === 0,
    errors,
    warnings,
    spanLeafCount,
    findings,
  }
}
