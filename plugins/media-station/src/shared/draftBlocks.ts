export type DraftBlockKind =
  | 'h1'
  | 'h2'
  | 'h3'
  | 'h4'
  | 'quote'
  | 'code'
  | 'list'
  | 'hr'
  | 'table'
  | 'image'
  | 'paragraph'

export interface DraftBlock {
  readonly id: string
  readonly index: number
  readonly paragraphIndex: number | null
  readonly kind: DraftBlockKind
  readonly raw: string
  readonly text: string
  readonly start: number
  readonly end: number
  readonly startLine: number
  readonly rows?: readonly (readonly string[])[]
  readonly imageAlt?: string
  readonly imageSrc?: string
}

export interface ParsedDraft {
  readonly normalized: string
  readonly frontmatterRaw: string | null
  readonly frontmatterBody: string | null
  readonly frontmatterEnd: number
  readonly blocks: readonly DraftBlock[]
}

export function normalizeLineEndings(content: string): string {
  return content.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
}

export function countDraftWords(content: string): number {
  const normalized = normalizeLineEndings(content)
  const parsed = parseDraftDocument(normalized)
  const stripped = normalized
    .slice(parsed.frontmatterEnd)
    .replace(/[#>*`[\]()\-_~]/g, ' ')
    .trim()
  if (!stripped) return 0
  const cjk = (stripped.match(/[\u4e00-\u9fff]/gu) ?? []).length
  const latin = (stripped.replace(/[\u4e00-\u9fff]/gu, ' ').match(/[A-Za-z0-9_]+/g) ?? []).length
  return cjk + latin
}

const STANDALONE_IMAGE_RE = /^!\[([^\]]*)\]\(([^)]+)\)$/

function parseImageTarget(rawTarget: string): string {
  const trimmed = rawTarget.trim()
  const withoutTitle = trimmed.replace(/\s+(?:"[^"]*"|'[^']*')\s*$/, '').trim()
  if (withoutTitle.startsWith('<') && withoutTitle.endsWith('>') && withoutTitle.length >= 2) {
    return withoutTitle.slice(1, -1).trim()
  }
  return withoutTitle
}

function splitTableRow(line: string): string[] {
  let trimmed = line.trim()
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1)
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1)
  const cells: string[] = []
  let current = ''
  for (let idx = 0; idx < trimmed.length; idx += 1) {
    const ch = trimmed[idx]!
    if (ch === '\\' && trimmed[idx + 1] === '|') {
      current += '|'
      idx += 1
    } else if (ch === '|') {
      cells.push(current.trim())
      current = ''
    } else {
      current += ch
    }
  }
  cells.push(current.trim())
  return cells
}

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed.includes('|')) return false
  const cells = splitTableRow(trimmed)
  return cells.length > 0 && cells.every((cell) => /^:?-{2,}:?$/.test(cell.trim()))
}

function isBlockStarterLine(lines: readonly string[], index: number): boolean {
  const trimmed = (lines[index] ?? '').trim()
  if (trimmed === '') return true
  if (trimmed.startsWith('```')) return true
  if (trimmed.startsWith('>')) return true
  if (/^(#{1,4})\s+/.test(trimmed)) return true
  if (/^([-*+]|\d+\.)\s+/.test(trimmed)) return true
  if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) return true
  if (STANDALONE_IMAGE_RE.test(trimmed)) return true
  if (trimmed.includes('|') && index + 1 < lines.length && isTableSeparatorLine(lines[index + 1]!)) {
    return true
  }
  return false
}

export function parseDraftDocument(content: string): ParsedDraft {
  const normalized = normalizeLineEndings(content)
  const allLines = normalized.split('\n')
  const allLineStarts: number[] = []
  let posCursor = 0
  for (let idx = 0; idx < allLines.length; idx += 1) {
    allLineStarts.push(posCursor)
    posCursor += allLines[idx]!.length + 1
  }

  let frontmatterRaw: string | null = null
  let frontmatterBody: string | null = null
  let frontmatterEnd = 0
  let bodyStartLineIdx = 0

  if (allLines[0] === '---') {
    let closeLineIdx = -1
    for (let idx = 1; idx < allLines.length; idx += 1) {
      if (allLines[idx] === '---') {
        closeLineIdx = idx
        break
      }
    }
    if (closeLineIdx !== -1) {
      const hasTrailingNewline = closeLineIdx + 1 < allLines.length
      frontmatterEnd = allLineStarts[closeLineIdx]! + allLines[closeLineIdx]!.length + (hasTrailingNewline ? 1 : 0)
      frontmatterRaw = normalized.slice(0, frontmatterEnd)
      frontmatterBody = allLines.slice(1, closeLineIdx).join('\n')
      bodyStartLineIdx = closeLineIdx + 1
    }
  }

  const blocks: DraftBlock[] = []
  let i = bodyStartLineIdx
  let paragraphCount = 0

  while (i < allLines.length) {
    const line = allLines[i]!
    const trimmed = line.trim()
    if (trimmed === '') {
      i += 1
      continue
    }

    const blockStartLineIdx = i
    const startOffset = allLineStarts[blockStartLineIdx]!
    const startLine = blockStartLineIdx + 1

    if (trimmed.startsWith('```')) {
      i += 1
      while (i < allLines.length && !allLines[i]!.trim().startsWith('```')) {
        i += 1
      }
      if (i < allLines.length) i += 1
      const endLineIdx = i - 1
      const endOffset = allLineStarts[endLineIdx]! + allLines[endLineIdx]!.length
      const raw = normalized.slice(startOffset, endOffset)
      blocks.push({
        id: `b-${blocks.length}-${startOffset}`,
        index: blocks.length,
        paragraphIndex: null,
        kind: 'code',
        raw,
        text: raw.replace(/^```[^\n]*\n?/, '').replace(/\n?```$/, ''),
        start: startOffset,
        end: endOffset,
        startLine,
      })
      continue
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      const endOffset = startOffset + line.length
      blocks.push({
        id: `b-${blocks.length}-${startOffset}`,
        index: blocks.length,
        paragraphIndex: null,
        kind: 'hr',
        raw: line,
        text: '',
        start: startOffset,
        end: endOffset,
        startLine,
      })
      i += 1
      continue
    }

    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed)
    if (headingMatch !== null) {
      const level = headingMatch[1]!.length
      const kind: DraftBlockKind = level === 1 ? 'h1' : level === 2 ? 'h2' : level === 3 ? 'h3' : 'h4'
      const endOffset = startOffset + line.length
      blocks.push({
        id: `b-${blocks.length}-${startOffset}`,
        index: blocks.length,
        paragraphIndex: null,
        kind,
        raw: line,
        text: headingMatch[2]!.trim(),
        start: startOffset,
        end: endOffset,
        startLine,
      })
      i += 1
      continue
    }

    const imageMatch = STANDALONE_IMAGE_RE.exec(trimmed)
    if (imageMatch !== null) {
      const imageAlt = (imageMatch[1] ?? '').trim()
      const imageSrc = parseImageTarget(imageMatch[2] ?? '')
      const endOffset = startOffset + line.length
      blocks.push({
        id: `b-${blocks.length}-${startOffset}`,
        index: blocks.length,
        paragraphIndex: null,
        kind: 'image',
        raw: line,
        text: imageAlt,
        start: startOffset,
        end: endOffset,
        startLine,
        imageAlt,
        imageSrc,
      })
      i += 1
      continue
    }

    if (trimmed.includes('|') && i + 1 < allLines.length && isTableSeparatorLine(allLines[i + 1]!)) {
      const rows: string[][] = [splitTableRow(line)]
      i += 2
      while (
        i < allLines.length
        && allLines[i]!.trim() !== ''
        && allLines[i]!.includes('|')
        && !allLines[i]!.trim().startsWith('```')
        && !allLines[i]!.trim().startsWith('>')
        && !/^(#{1,4})\s+/.test(allLines[i]!.trim())
      ) {
        rows.push(splitTableRow(allLines[i]!))
        i += 1
      }
      const endLineIdx = i - 1
      const endOffset = allLineStarts[endLineIdx]! + allLines[endLineIdx]!.length
      const raw = normalized.slice(startOffset, endOffset)
      blocks.push({
        id: `b-${blocks.length}-${startOffset}`,
        index: blocks.length,
        paragraphIndex: null,
        kind: 'table',
        raw,
        text: raw,
        start: startOffset,
        end: endOffset,
        startLine,
        rows,
      })
      continue
    }

    if (trimmed.startsWith('>')) {
      while (i < allLines.length && allLines[i]!.trim().startsWith('>')) {
        i += 1
      }
      const endLineIdx = i - 1
      const endOffset = allLineStarts[endLineIdx]! + allLines[endLineIdx]!.length
      const raw = normalized.slice(startOffset, endOffset)
      paragraphCount += 1
      blocks.push({
        id: `b-${blocks.length}-${startOffset}`,
        index: blocks.length,
        paragraphIndex: paragraphCount,
        kind: 'quote',
        raw,
        text: raw.split('\n').map((l) => l.trim().replace(/^>\s?/, '')).join('\n'),
        start: startOffset,
        end: endOffset,
        startLine,
      })
      continue
    }

    if (/^([-*+]|\d+\.)\s+/.test(trimmed)) {
      while (i < allLines.length && /^([-*+]|\d+\.)\s+/.test(allLines[i]!.trim())) {
        i += 1
      }
      const endLineIdx = i - 1
      const endOffset = allLineStarts[endLineIdx]! + allLines[endLineIdx]!.length
      const raw = normalized.slice(startOffset, endOffset)
      paragraphCount += 1
      blocks.push({
        id: `b-${blocks.length}-${startOffset}`,
        index: blocks.length,
        paragraphIndex: paragraphCount,
        kind: 'list',
        raw,
        text: raw,
        start: startOffset,
        end: endOffset,
        startLine,
      })
      continue
    }

    while (
      i < allLines.length
      && !isBlockStarterLine(allLines, i)
    ) {
      i += 1
    }
    const endLineIdx = i - 1
    const endOffset = allLineStarts[endLineIdx]! + allLines[endLineIdx]!.length
    const raw = normalized.slice(startOffset, endOffset)
    paragraphCount += 1
    blocks.push({
      id: `b-${blocks.length}-${startOffset}`,
      index: blocks.length,
      paragraphIndex: paragraphCount,
      kind: 'paragraph',
      raw,
      text: raw,
      start: startOffset,
      end: endOffset,
      startLine,
    })
  }

  return {
    normalized,
    frontmatterRaw,
    frontmatterBody,
    frontmatterEnd,
    blocks,
  }
}

export function locateOffsetPosition(
  content: string,
  offset: number | null,
): { lineNumber: number | null; paragraphIndex: number | null } {
  const normalized = normalizeLineEndings(content)
  if (offset === null || offset < 0 || offset > normalized.length) {
    return { lineNumber: null, paragraphIndex: null }
  }
  const lineNumber = normalized.slice(0, offset).split('\n').length
  const parsed = parseDraftDocument(normalized)
  const hit = parsed.blocks.find((b) => offset >= b.start && offset <= b.end)
  return {
    lineNumber,
    paragraphIndex: hit?.paragraphIndex ?? null,
  }
}

export interface InlineToken {
  readonly kind: 'text' | 'code' | 'bold'
  readonly content: string
  readonly rawStart: number
  readonly rawEnd: number
  readonly innerRawStart: number
  readonly innerRawEnd: number
}

export function tokenizeInlineMarkdown(text: string): InlineToken[] {
  const tokens: InlineToken[] = []
  const regex = /(`[^`]+`|\*\*[^*]+\*\*)/g
  let lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({
        kind: 'text',
        content: text.slice(lastIndex, match.index),
        rawStart: lastIndex,
        rawEnd: match.index,
        innerRawStart: lastIndex,
        innerRawEnd: match.index,
      })
    }
    const raw = match[0]!
    if (raw.startsWith('`')) {
      tokens.push({
        kind: 'code',
        content: raw.slice(1, -1),
        rawStart: match.index,
        rawEnd: match.index + raw.length,
        innerRawStart: match.index + 1,
        innerRawEnd: match.index + raw.length - 1,
      })
    } else {
      tokens.push({
        kind: 'bold',
        content: raw.slice(2, -2),
        rawStart: match.index,
        rawEnd: match.index + raw.length,
        innerRawStart: match.index + 2,
        innerRawEnd: match.index + raw.length - 2,
      })
    }
    lastIndex = match.index + raw.length
  }
  if (lastIndex < text.length) {
    tokens.push({
      kind: 'text',
      content: text.slice(lastIndex),
      rawStart: lastIndex,
      rawEnd: text.length,
      innerRawStart: lastIndex,
      innerRawEnd: text.length,
    })
  }
  return tokens
}

export function mapRenderedRangeToRaw(
  rawText: string,
  renderedStart: number,
  renderedEnd: number,
): { start: number; end: number } | null {
  if (renderedEnd <= renderedStart || renderedStart < 0) return null
  const tokens = tokenizeInlineMarkdown(rawText)
  const charToRaw: Array<{ rawStart: number; rawEnd: number; token: InlineToken }> = []
  for (const token of tokens) {
    for (let i = 0; i < token.content.length; i += 1) {
      charToRaw.push({
        rawStart: token.innerRawStart + i,
        rawEnd: token.innerRawStart + i + 1,
        token,
      })
    }
  }
  if (renderedStart >= charToRaw.length) return null
  const clampedEnd = Math.min(renderedEnd, charToRaw.length)
  if (clampedEnd <= renderedStart) return null

  const first = charToRaw[renderedStart]!
  const last = charToRaw[clampedEnd - 1]!

  let rawStart = first.rawStart
  let rawEnd = last.rawEnd

  if (first.token.kind !== 'text' && first.rawStart === first.token.innerRawStart && rawEnd >= first.token.innerRawEnd) {
    rawStart = first.token.rawStart
  }
  if (last.token.kind !== 'text' && last.rawEnd === last.token.innerRawEnd && rawStart <= last.token.innerRawStart) {
    rawEnd = last.token.rawEnd
  }

  return { start: rawStart, end: rawEnd }
}

export type DisplayInlineToken =
  | {
      readonly kind: 'text' | 'code' | 'bold'
      readonly content: string
      readonly rawStart: number
      readonly rawEnd: number
      readonly innerRawStart: number
      readonly innerRawEnd: number
    }
  | {
      readonly kind: 'wikilink'
      readonly content: string
      readonly target: string
      readonly alias: string | null
      readonly rawStart: number
      readonly rawEnd: number
      readonly innerRawStart: number
      readonly innerRawEnd: number
    }
  | {
      readonly kind: 'link'
      readonly content: string
      readonly label: string
      readonly url: string
      readonly rawStart: number
      readonly rawEnd: number
      readonly innerRawStart: number
      readonly innerRawEnd: number
    }

export function tokenizeDisplayInline(text: string): DisplayInlineToken[] {
  const tokens: DisplayInlineToken[] = []
  const regex = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\[\[[^\]\n]+\]\]|(?<!!)\[[^\]\n]+\]\([^)\n]+\))/g
  let lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({
        kind: 'text',
        content: text.slice(lastIndex, match.index),
        rawStart: lastIndex,
        rawEnd: match.index,
        innerRawStart: lastIndex,
        innerRawEnd: match.index,
      })
    }
    const raw = match[0]!
    const rawStart = match.index
    const rawEnd = rawStart + raw.length

    if (raw.startsWith('`')) {
      tokens.push({
        kind: 'code',
        content: raw.slice(1, -1),
        rawStart,
        rawEnd,
        innerRawStart: rawStart + 1,
        innerRawEnd: rawEnd - 1,
      })
    } else if (raw.startsWith('**')) {
      tokens.push({
        kind: 'bold',
        content: raw.slice(2, -2),
        rawStart,
        rawEnd,
        innerRawStart: rawStart + 2,
        innerRawEnd: rawEnd - 2,
      })
    } else if (raw.startsWith('[[')) {
      const inner = raw.slice(2, -2)
      const pipeIdx = inner.indexOf('|')
      const beforePipe = pipeIdx === -1 ? inner : inner.slice(0, pipeIdx)
      const afterPipe = pipeIdx === -1 ? '' : inner.slice(pipeIdx + 1)
      const rawTarget = beforePipe.trim()
      const aliasTrimmed = afterPipe.trim()
      const alias = pipeIdx === -1 ? null : aliasTrimmed
      const target = (rawTarget.split('#')[0] ?? rawTarget).trim()
      const content = alias || rawTarget
      const targetLeadingWs = beforePipe.length - beforePipe.trimStart().length
      const aliasLeadingWs = afterPipe.length - afterPipe.trimStart().length
      const innerStartOffset = alias
        ? rawStart + 2 + pipeIdx + 1 + aliasLeadingWs
        : rawStart + 2 + targetLeadingWs
      tokens.push({
        kind: 'wikilink',
        content,
        target,
        alias: alias && alias.length > 0 ? alias : null,
        rawStart,
        rawEnd,
        innerRawStart: innerStartOffset,
        innerRawEnd: innerStartOffset + content.length,
      })
    } else {
      const closeBracket = raw.indexOf('](')
      const label = raw.slice(1, closeBracket)
      const rawUrl = raw.slice(closeBracket + 2, -1).trim()
      const url = rawUrl.replace(/\s+(?:"[^"]*"|'[^']*')\s*$/, '').trim()
      tokens.push({
        kind: 'link',
        content: label,
        label,
        url,
        rawStart,
        rawEnd,
        innerRawStart: rawStart + 1,
        innerRawEnd: rawStart + 1 + label.length,
      })
    }
    lastIndex = rawEnd
  }
  if (lastIndex < text.length) {
    tokens.push({
      kind: 'text',
      content: text.slice(lastIndex),
      rawStart: lastIndex,
      rawEnd: text.length,
      innerRawStart: lastIndex,
      innerRawEnd: text.length,
    })
  }
  return tokens
}

export function mapDisplayRangeToRaw(
  rawText: string,
  renderedStart: number,
  renderedEnd: number,
): { start: number; end: number } | null {
  if (renderedEnd <= renderedStart || renderedStart < 0) return null
  const tokens = tokenizeDisplayInline(rawText)
  const charToRaw: Array<{ rawStart: number; rawEnd: number; token: DisplayInlineToken }> = []
  for (const token of tokens) {
    for (let i = 0; i < token.content.length; i += 1) {
      charToRaw.push({
        rawStart: token.innerRawStart + i,
        rawEnd: token.innerRawStart + i + 1,
        token,
      })
    }
  }
  if (renderedStart >= charToRaw.length) return null
  const clampedEnd = Math.min(renderedEnd, charToRaw.length)
  if (clampedEnd <= renderedStart) return null

  const first = charToRaw[renderedStart]!
  const last = charToRaw[clampedEnd - 1]!

  let rawStart = first.rawStart
  let rawEnd = last.rawEnd

  if (first.token.kind !== 'text' && first.rawStart === first.token.innerRawStart && rawEnd >= first.token.innerRawEnd) {
    rawStart = first.token.rawStart
  }
  if (last.token.kind !== 'text' && last.rawEnd === last.token.innerRawEnd && rawStart <= last.token.innerRawStart) {
    rawEnd = last.token.rawEnd
  }

  return { start: rawStart, end: rawEnd }
}

export interface FrontmatterSummaryMeta {
  readonly status: string
  readonly type: string
  readonly date: string
  readonly tags: string[]
  readonly sources: string[]
}

function stripQuotes(s: string): string {
  const t = s.trim()
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1)
  }
  return t
}

function parseInlineYamlList(raw: string): string[] {
  const trimmed = raw.trim()
  if (!trimmed) return []
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    return trimmed
      .slice(1, -1)
      .split(',')
      .map((item) => stripQuotes(item))
      .filter(Boolean)
  }
  const single = stripQuotes(trimmed)
  return single ? [single] : []
}

export function extractFrontmatterSummary(frontmatterBody: string | null): FrontmatterSummaryMeta {
  if (!frontmatterBody) {
    return { status: '', type: '', date: '', tags: [], sources: [] }
  }
  const lines = normalizeLineEndings(frontmatterBody).split('\n')
  let status = ''
  let type = ''
  let date = ''
  const tags: string[] = []
  const sources: string[] = []
  let activeList: 'tags' | 'sources' | null = null

  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    if (activeList && trimmed.startsWith('- ')) {
      const val = stripQuotes(trimmed.slice(2))
      if (val) {
        if (activeList === 'tags') tags.push(val)
        else sources.push(val)
      }
      continue
    }
    const kv = /^([A-Za-z0-9_-]+)\s*:(.*)$/.exec(trimmed)
    if (!kv) {
      activeList = null
      continue
    }
    const key = kv[1]!
    const rest = kv[2]!.trim()
    activeList = null
    if (key === 'status') status = stripQuotes(rest)
    else if (key === 'type') type = stripQuotes(rest)
    else if (key === 'date' || key === 'updated') {
      if (!date) date = stripQuotes(rest)
    } else if (key === 'tags') {
      if (rest) tags.push(...parseInlineYamlList(rest))
      else activeList = 'tags'
    } else if (key === 'sources' || key === 'source' || key === 'personal_cards') {
      if (rest) sources.push(...parseInlineYamlList(rest))
      else activeList = 'sources'
    }
  }

  return { status, type, date, tags, sources }
}

export interface FrontmatterDisplayPills {
  readonly type: string
  readonly status: string
  readonly date: string
  readonly tags: string[]
}

export function extractFrontmatterDisplayPills(
  frontmatter?: Record<string, unknown>,
): FrontmatterDisplayPills {
  if (!frontmatter) {
    return { type: '', status: '', date: '', tags: [] }
  }
  const asScalar = (val: unknown): string => {
    if (typeof val === 'string') return val.trim()
    if (typeof val === 'number' || typeof val === 'boolean') return String(val)
    return ''
  }
  const rawTags = frontmatter.tags
  const tags: string[] = Array.isArray(rawTags)
    ? rawTags.map((t) => asScalar(t)).filter(Boolean)
    : typeof rawTags === 'string'
      ? parseInlineYamlList(rawTags)
      : []

  return {
    type: asScalar(frontmatter.type),
    status: asScalar(frontmatter.status),
    date: asScalar(frontmatter.date) || asScalar(frontmatter.updated),
    tags,
  }
}

export function resolveBlockPrefixLength(block: Pick<DraftBlock, 'kind' | 'raw'>): number {
  if (block.kind === 'h1' || block.kind === 'h2' || block.kind === 'h3' || block.kind === 'h4') {
    const m = /^\s*#{1,4}\s+/.exec(block.raw)
    return m ? m[0].length : 0
  }
  if (block.kind === 'quote') {
    const m = /^>\s?/.exec(block.raw)
    return m ? m[0].length : 0
  }
  return 0
}

export function sanitizeExternalUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim()
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'mailto:') {
      return trimmed
    }
    return null
  } catch {
    return null
  }
}

export interface WikilinkDisplayState {
  readonly status: 'resolved' | 'missing' | 'plain'
  readonly targetPath: string | null
}

export function resolveWikilinkDisplay(
  target: string,
  linkResolution?: Record<string, string | null>,
  hasOpener = false,
): WikilinkDisplayState {
  if (linkResolution !== undefined) {
    if (Object.hasOwn(linkResolution, target)) {
      const resolved = linkResolution[target]
      if (typeof resolved === 'string' && resolved.length > 0) {
        return { status: 'resolved', targetPath: resolved }
      }
      return { status: 'missing', targetPath: null }
    }
    return { status: 'plain', targetPath: null }
  }
  if (hasOpener) {
    return { status: 'resolved', targetPath: target }
  }
  return { status: 'plain', targetPath: null }
}

export type ImageBlockSource =
  | { readonly kind: 'image'; readonly src: string }
  | { readonly kind: 'placeholder'; readonly label: string }

export function resolveImageBlockSource(
  imageSrc: string | undefined,
  assetBaseDir: string | undefined,
  buildVaultAssetUrl: (dirRel: string, src: string) => string,
): ImageBlockSource {
  const trimmed = (imageSrc ?? '').trim()
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    return { kind: 'placeholder', label: '图片路径无效或为空' }
  }
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed)
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return { kind: 'image', src: trimmed }
      }
    } catch {
      return { kind: 'placeholder', label: `无效图片地址：${trimmed}` }
    }
  }
  if (/^(data:|blob:)/i.test(trimmed)) {
    return { kind: 'image', src: trimmed }
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    return { kind: 'placeholder', label: `不支持的图片协议：${trimmed}` }
  }
  if (assetBaseDir === undefined) {
    return { kind: 'placeholder', label: `相对路径图片（未指定资源目录）：${trimmed}` }
  }
  return { kind: 'image', src: buildVaultAssetUrl(assetBaseDir, trimmed) }
}
