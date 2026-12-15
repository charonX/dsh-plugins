export type DraftBlockKind = 'h1' | 'h2' | 'h3' | 'quote' | 'code' | 'list' | 'hr' | 'paragraph'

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

    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed)
    if (headingMatch !== null) {
      const level = headingMatch[1]!.length
      const kind: DraftBlockKind = level === 1 ? 'h1' : level === 2 ? 'h2' : 'h3'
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
      && allLines[i]!.trim() !== ''
      && !allLines[i]!.trim().startsWith('```')
      && !allLines[i]!.trim().startsWith('>')
      && !/^(#{1,3})\s+/.test(allLines[i]!.trim())
      && !/^([-*+]|\d+\.)\s+/.test(allLines[i]!.trim())
      && !/^(-{3,}|\*{3,}|_{3,})$/.test(allLines[i]!.trim())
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
