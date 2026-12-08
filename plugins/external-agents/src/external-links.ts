const FILE_SCHEME_RE = /^file:\/\//i
const WINDOWS_DRIVE_RE = /^\/([a-zA-Z])(?::|%3A)(\/.*)$/u
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/u
const ASCII_PUNCTUATION_RE = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/u
const MAX_STREAM_HOLD_CHARS = 2048

interface CodeSpan {
  start: number
  end: number
}

interface InlineLinkMatch {
  kind: 'inline' | 'ref'
  open: number
  labelEnd: number
  closeEnd: number
  destStart?: number
  destEnd?: number
  isImage: boolean
}

interface InlineAnalysis {
  codeSpans: CodeSpan[]
  links: InlineLinkMatch[]
  openBrackets: number[]
  unclosedBacktickStart: number
  unclosedParenOpen: number
  trailingBracketOpen: number
}

/** Convert a local `file://` URL into a DSH-navigable filesystem path, preserving line suffixes and fragments. */
export function fileUrlToLocalPath(rawUrl: string): string | undefined {
  if (!FILE_SCHEME_RE.test(rawUrl) || CONTROL_CHAR_RE.test(rawUrl)) return undefined
  const hashIdx = rawUrl.indexOf('#')
  const base = hashIdx < 0 ? rawUrl : rawUrl.slice(0, hashIdx)
  const fragment = hashIdx < 0 ? '' : rawUrl.slice(hashIdx)
  if (base.includes('?')) return undefined

  const rest = base.slice('file://'.length)
  let pathPart: string
  if (rest.startsWith('/')) {
    pathPart = rest
  } else if (/^localhost\//i.test(rest)) {
    pathPart = rest.slice('localhost'.length)
  } else if (/^[a-zA-Z](?::|%3A)\//u.test(rest)) {
    pathPart = `/${rest}`
  } else {
    const slashIdx = rest.indexOf('/')
    if (slashIdx <= 0) return undefined
    pathPart = `//${rest}`
  }

  if (pathPart.startsWith('/') && !pathPart.startsWith('//')) {
    const winDrive = WINDOWS_DRIVE_RE.exec(pathPart)
    if (winDrive !== null) {
      pathPart = `${winDrive[1]}:${winDrive[2]}`
    }
  }

  if (pathPart === '' || pathPart === '/' || pathPart === '//') return undefined
  return `${pathPart}${fragment}`
}

function labelForAutolink(localPath: string): string {
  const withoutFragment = localPath.split('#', 1)[0] ?? localPath
  const withoutLine = withoutFragment.replace(/:(\d+)(?::\d+|-\d+)?$/u, '')
  const trimmed = withoutLine.replace(/\/+$/u, '')
  const base = trimmed.split('/').pop() ?? ''
  if (base !== '') {
    try {
      return decodeURIComponent(base)
    } catch {
      return base
    }
  }
  return localPath
}

function hasBalancedParens(value: string): boolean {
  let depth = 0
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]
    if (ch === '(') {
      depth++
    } else if (ch === ')') {
      depth--
      if (depth < 0) return false
    }
  }
  return depth === 0
}

function formatDestination(localPath: string, forceBracketed: boolean): string {
  if (forceBracketed || /[\s<>]/u.test(localPath) || !hasBalancedParens(localPath)) {
    return `<${localPath}>`
  }
  return localPath
}

function isEscaped(text: string, idx: number): boolean {
  let slashes = 0
  for (let i = idx - 1; i >= 0 && text[i] === '\\'; i--) {
    slashes++
  }
  return slashes % 2 === 1
}

function findClosingParen(text: string, openIdx: number): number {
  let i = openIdx + 1
  while (i < text.length && (text[i] === ' ' || text[i] === '\t')) {
    i++
  }
  if (i < text.length && text[i] === '<') {
    i++
    let closedAngle = false
    while (i < text.length) {
      const ch = text[i]
      if (ch === '\\' && i + 1 < text.length && ASCII_PUNCTUATION_RE.test(text[i + 1]!)) {
        i += 2
        continue
      }
      if (ch === '>') {
        i++
        closedAngle = true
        break
      }
      if (ch === '<' || ch === '\n' || ch === '\r') {
        return -1
      }
      i++
    }
    if (!closedAngle) return -1
  }

  let depth = 1
  while (i < text.length) {
    const ch = text[i]
    if (ch === '\\' && i + 1 < text.length && ASCII_PUNCTUATION_RE.test(text[i + 1]!)) {
      i += 2
      continue
    }
    if (ch === '(') {
      depth++
    } else if (ch === ')') {
      depth--
      if (depth === 0) return i
    } else if (ch === '\n' || ch === '\r') {
      return -1
    }
    i++
  }
  return -1
}

function findMatchingBackticks(text: string, start: number, tickLen: number): number {
  let idx = start + tickLen
  while (idx < text.length) {
    if (text[idx] === '`') {
      let closeLen = 1
      while (idx + closeLen < text.length && text[idx + closeLen] === '`') closeLen++
      if (closeLen === tickLen) {
        return idx + closeLen
      }
      idx += closeLen
    } else {
      idx++
    }
  }
  return -1
}

function findReferenceSuffixEnd(text: string, openSecondBracket: number): number {
  let i = openSecondBracket + 1
  while (i < text.length) {
    const ch = text[i]
    if (ch === '\\' && i + 1 < text.length && ASCII_PUNCTUATION_RE.test(text[i + 1]!)) {
      i += 2
      continue
    }
    if (ch === ']') return i
    if (ch === '[' || ch === '\n' || ch === '\r') return -1
    i++
  }
  return -1
}

function analyzeInline(text: string): InlineAnalysis {
  const codeSpans: CodeSpan[] = []
  const links: InlineLinkMatch[] = []
  const openBrackets: number[] = []
  let unclosedBacktickStart = -1
  let unclosedParenOpen = -1
  let trailingBracketOpen = -1

  let i = 0
  while (i < text.length) {
    const ch = text[i]
    if (ch === '\\' && i + 1 < text.length && ASCII_PUNCTUATION_RE.test(text[i + 1]!)) {
      i += 2
      continue
    }
    if (ch === '`') {
      let tickLen = 1
      while (i + tickLen < text.length && text[i + tickLen] === '`') tickLen++
      const closeEnd = findMatchingBackticks(text, i, tickLen)
      if (closeEnd !== -1) {
        codeSpans.push({ start: i, end: closeEnd })
        i = closeEnd
        continue
      }
      if (unclosedBacktickStart === -1) {
        unclosedBacktickStart = i
      }
      i += tickLen
      continue
    }
    if (ch === '[') {
      openBrackets.push(i)
      i++
      continue
    }
    if (ch === ']') {
      if (openBrackets.length > 0) {
        const open = openBrackets.pop()!
        const isImage = open > 0 && text[open - 1] === '!' && !isEscaped(text, open - 1)
        if (text[i + 1] === '(') {
          const closeParen = findClosingParen(text, i + 1)
          if (closeParen !== -1) {
            links.push({
              kind: 'inline',
              open,
              labelEnd: i,
              closeEnd: closeParen + 1,
              destStart: i + 2,
              destEnd: closeParen,
              isImage,
            })
            if (!isImage) {
              openBrackets.length = 0
            }
            i = closeParen + 1
            continue
          }
          if (unclosedParenOpen === -1) {
            unclosedParenOpen = open
          }
        } else if (text[i + 1] === '[') {
          const refClose = findReferenceSuffixEnd(text, i + 1)
          if (refClose !== -1) {
            links.push({
              kind: 'ref',
              open,
              labelEnd: i,
              closeEnd: refClose + 1,
              isImage,
            })
            if (!isImage) {
              openBrackets.length = 0
            }
            i = refClose + 1
            continue
          }
        } else if (i + 1 === text.length && trailingBracketOpen === -1) {
          trailingBracketOpen = open
        }
      }
    }
    i++
  }

  const outermostLinks: InlineLinkMatch[] = []
  for (const link of links) {
    while (outermostLinks.length > 0 && outermostLinks[outermostLinks.length - 1]!.open >= link.open) {
      outermostLinks.pop()
    }
    outermostLinks.push(link)
  }

  return {
    codeSpans,
    links: outermostLinks,
    openBrackets,
    unclosedBacktickStart,
    unclosedParenOpen,
    trailingBracketOpen,
  }
}

function scanBareFileUrl(text: string, start: number): { raw: string; clean: string; trailing: string } | null {
  if (!/^file:\/\//iu.test(text.slice(start))) return null
  let i = start + 'file://'.length
  let parenDepth = 0
  let bracketDepth = 0
  while (i < text.length) {
    const ch = text[i]!
    if (/[\s<>"'`\\]/u.test(ch) || CONTROL_CHAR_RE.test(ch)) {
      break
    }
    if (ch === '(') {
      parenDepth++
    } else if (ch === ')') {
      if (parenDepth === 0) break
      parenDepth--
    } else if (ch === '[') {
      bracketDepth++
    } else if (ch === ']') {
      if (bracketDepth === 0) break
      bracketDepth--
    }
    i++
  }
  if (i === start + 'file://'.length) return null
  const raw = text.slice(start, i)
  const clean = raw.replace(/[.,;!?]+$/u, '').replace(/:$/u, '')
  if (clean === '') return null
  return { raw, clean, trailing: raw.slice(clean.length) }
}

function rewriteLinkDestination(inner: string): string {
  const leadingWs = /^\s*/u.exec(inner)?.[0] ?? ''
  const afterWs = inner.slice(leadingWs.length)

  if (afterWs.startsWith('<')) {
    const endAngle = afterWs.indexOf('>')
    if (endAngle > 1) {
      const candidate = afterWs.slice(1, endAngle)
      const localPath = fileUrlToLocalPath(candidate)
      if (localPath !== undefined) {
        return `${leadingWs}${formatDestination(localPath, true)}${afterWs.slice(endAngle + 1)}`
      }
    }
    return inner
  }

  const destMatch = /^(file:\/\/[^\s]+)/iu.exec(afterWs)
  if (destMatch !== null) {
    const localPath = fileUrlToLocalPath(destMatch[1]!)
    if (localPath !== undefined) {
      return `${leadingWs}${formatDestination(localPath, false)}${afterWs.slice(destMatch[1]!.length)}`
    }
  }
  return inner
}

function rewritePlainSpan(text: string, insideLinkLabel: boolean): string {
  let out = ''
  let i = 0
  while (i < text.length) {
    const ch = text[i]!
    if (ch === '\\' && i + 1 < text.length && ASCII_PUNCTUATION_RE.test(text[i + 1]!)) {
      out += text.slice(i, i + 2)
      i += 2
      continue
    }

    if (ch === '<' && /^file:\/\//iu.test(text.slice(i + 1))) {
      const endAngle = text.indexOf('>', i + 1)
      if (endAngle !== -1) {
        const candidate = text.slice(i + 1, endAngle)
        if (!/\s/u.test(candidate)) {
          const localPath = fileUrlToLocalPath(candidate)
          if (localPath !== undefined) {
            if (insideLinkLabel) {
              out += candidate
            } else {
              out += `[${labelForAutolink(localPath)}](${formatDestination(localPath, false)})`
            }
            i = endAngle + 1
            continue
          }
        }
      }
    }

    if (!insideLinkLabel && /^file:\/\//iu.test(text.slice(i))) {
      const prev = i > 0 ? text[i - 1]! : ''
      if (prev === '' || !/[A-Za-z0-9_]/u.test(prev)) {
        const bare = scanBareFileUrl(text, i)
        if (bare !== null) {
          const localPath = fileUrlToLocalPath(bare.clean)
          if (localPath !== undefined) {
            out += `[${localPath}](${formatDestination(localPath, false)})${bare.trailing}`
            i += bare.raw.length
            continue
          }
        }
      }
    }

    out += ch
    i++
  }
  return out
}

function rewriteInlineLine(line: string, insideLinkLabel = false): string {
  const analysis = analyzeInline(line)
  let out = ''
  let pos = 0
  let spanIdx = 0

  const emitNonLinkSlice = (from: number, to: number): void => {
    let cursor = from
    while (spanIdx < analysis.codeSpans.length && analysis.codeSpans[spanIdx]!.end <= from) {
      spanIdx++
    }
    while (spanIdx < analysis.codeSpans.length && analysis.codeSpans[spanIdx]!.start < to) {
      const span = analysis.codeSpans[spanIdx]!
      if (span.start > cursor) {
        out += rewritePlainSpan(line.slice(cursor, span.start), insideLinkLabel)
      }
      const spanEnd = Math.min(span.end, to)
      out += line.slice(span.start, spanEnd)
      cursor = spanEnd
      spanIdx++
    }
    if (cursor < to) {
      out += rewritePlainSpan(line.slice(cursor, to), insideLinkLabel)
    }
  }

  for (const link of analysis.links) {
    if (link.open > pos) {
      emitNonLinkSlice(pos, link.open)
    }
    const labelText = rewriteInlineLine(line.slice(link.open + 1, link.labelEnd), true)
    if (link.kind === 'inline') {
      const inner = line.slice(link.destStart!, link.destEnd!)
      out += `[${labelText}](${rewriteLinkDestination(inner)})`
    } else {
      const refSuffix = line.slice(link.labelEnd + 1, link.closeEnd)
      out += `[${labelText}]${refSuffix}`
    }
    pos = link.closeEnd
  }

  if (pos < line.length) {
    emitNonLinkSlice(pos, line.length)
  }

  return out
}

function rewriteNonFencedLine(line: string, atLineStart: boolean): string {
  if (atLineStart) {
    const refMatch = /^([ ]{0,3}\[[^\]]+\]:[ \t]*)(<file:\/\/[^>\r\n]+>|file:\/\/[^\s\r\n]+)(.*)$/iu.exec(line)
    if (refMatch !== null) {
      const [, prefix, rawDest, suffix] = refMatch
      const isBracketed = rawDest!.startsWith('<') && rawDest!.endsWith('>')
      const candidate = isBracketed ? rawDest!.slice(1, -1) : rawDest!
      const localPath = fileUrlToLocalPath(candidate)
      if (localPath !== undefined) {
        return `${prefix}${formatDestination(localPath, isBracketed)}${suffix}`
      }
    }
  }
  return rewriteInlineLine(line)
}

function isFileSchemeOrPrefix(value: string): boolean {
  const lower = value.toLowerCase()
  return lower.startsWith('file://') || (lower.length > 0 && 'file://'.startsWith(lower))
}

function findPartialHoldIndex(line: string, atLineStart: boolean): number {
  if (line.length === 0) return 0

  if (atLineStart) {
    const refPrefix = /^[ ]{0,3}\[[^\]]+\]:[ \t]*(.*)$/u.exec(line)
    if (refPrefix !== null) {
      const afterColon = refPrefix[1]!
      const trimmed = afterColon.startsWith('<') ? afterColon.slice(1) : afterColon
      if (afterColon === '' || afterColon === '<' || isFileSchemeOrPrefix(trimmed)) {
        return 0
      }
    }
  }

  const analysis = analyzeInline(line)
  let holdAt = analysis.unclosedBacktickStart >= 0 ? analysis.unclosedBacktickStart : line.length

  if (analysis.openBrackets.length > 0) {
    holdAt = Math.min(holdAt, analysis.openBrackets[0]!)
  }
  if (analysis.unclosedParenOpen >= 0) {
    holdAt = Math.min(holdAt, analysis.unclosedParenOpen)
  }
  if (analysis.trailingBracketOpen >= 0) {
    holdAt = Math.min(holdAt, analysis.trailingBracketOpen)
  }

  let scanStart = 0
  for (const span of analysis.codeSpans) {
    if (span.start >= holdAt) break
    scanStart = span.end
  }
  const activeLimit = analysis.unclosedBacktickStart >= 0 ? analysis.unclosedBacktickStart : line.length
  const searchStart = Math.max(0, scanStart)

  for (let i = searchStart; i < activeLimit; i++) {
    const ch = line[i]!
    if (ch === '\\' && i + 1 < activeLimit && ASCII_PUNCTUATION_RE.test(line[i + 1]!)) {
      i++
      continue
    }
    if (ch === '<') {
      const endAngle = line.indexOf('>', i + 1)
      if (endAngle === -1) {
        const afterAngle = line.slice(i + 1)
        if (afterAngle === '' || isFileSchemeOrPrefix(afterAngle)) {
          holdAt = Math.min(holdAt, i)
          break
        }
      }
    }
    if (/^file:\/\//iu.test(line.slice(i))) {
      const prev = i > 0 ? line[i - 1]! : ''
      if (prev === '' || !/[A-Za-z0-9_]/u.test(prev)) {
        const bare = scanBareFileUrl(line, i)
        if (bare === null || i + bare.raw.length === line.length) {
          holdAt = Math.min(holdAt, i)
          break
        }
        i += bare.raw.length - 1
      }
    }
  }

  const tailSlice = line.slice(searchStart, activeLimit)
  const tailPrefix = /(?:^|[^A-Za-z0-9_])(f|fi|fil|file|file:|file:\/)$/iu.exec(tailSlice)
  if (tailPrefix !== null) {
    const tokenStart = searchStart + tailPrefix.index + tailPrefix[0].length - tailPrefix[1]!.length
    holdAt = Math.min(holdAt, tokenStart)
  }

  if (line.length - holdAt > MAX_STREAM_HOLD_CHARS) {
    return line.length
  }
  return holdAt
}

function measureIndent(line: string): { indent: number; firstNonWs: number } {
  let indent = 0
  let i = 0
  while (i < line.length) {
    const ch = line[i]
    if (ch === ' ') {
      indent++
      i++
    } else if (ch === '\t') {
      indent += 4 - (indent % 4)
      i++
    } else {
      break
    }
  }
  return { indent, firstNonWs: i }
}

function parseListMarker(trimmed: string, indent: number): { contentIndent: number; isEmpty: boolean } | null {
  const match = /^(?:[-+*]|\d{1,9}[.)])(?:([ \t]+)(.*)|$)$/u.exec(trimmed)
  if (match === null) return null
  const markerLen = trimmed.search(/[ \t]|$/u)
  const ws = match[1] ?? ''
  let wsWidth = 0
  let col = indent + markerLen
  for (let i = 0; i < ws.length; i++) {
    if (ws[i] === '\t') {
      const adv = 4 - (col % 4)
      wsWidth += adv
      col += adv
    } else {
      wsWidth++
      col++
    }
  }
  const rest = match[2] ?? ''
  const isEmpty = rest.trim() === ''
  const effectiveWs = isEmpty ? 1 : wsWidth >= 5 ? 1 : Math.max(1, wsWidth)
  return { contentIndent: indent + markerLen + effectiveWs, isEmpty }
}

/** Stateful streaming normalizer that rewrites external CLI `file://` links without breaking split chunks or code blocks. */
export class StreamingExternalLinkNormalizer {
  private buffer = ''
  private fenceChar: '`' | '~' | null = null
  private fenceLen = 0
  private atLineStart = true
  private partialSkipLine = false
  private partialBlockBreak = false
  private inIndentedCode = false
  private inParagraph = false
  private listContentIndent = 0

  private applyBlockEndOnPartial(lineFinished: string): void {
    this.atLineStart = true
    this.partialSkipLine = false
    if (this.partialBlockBreak) {
      this.inParagraph = false
      this.partialBlockBreak = false
    } else if (lineFinished !== '' && !this.inIndentedCode && this.fenceChar === null) {
      this.inParagraph = true
    }
  }

  private processCompleteLine(lineWithEnding: string): string {
    const match = /^([^\r\n]*)(\r?\n)$/u.exec(lineWithEnding)
    const body = match !== null ? match[1]! : lineWithEnding
    const ending = match !== null ? match[2]! : ''
    const hasLineEnd = ending !== ''

    if (!this.atLineStart) {
      if (this.fenceChar !== null || this.partialSkipLine) {
        if (hasLineEnd) this.applyBlockEndOnPartial(body)
        return lineWithEnding
      }
      const rewritten = rewriteNonFencedLine(body, false) + ending
      if (hasLineEnd) this.applyBlockEndOnPartial(body)
      return rewritten
    }

    if (this.fenceChar !== null) {
      const closeRe = new RegExp(`^[ ]{0,3}${this.fenceChar}{${this.fenceLen},}[ \\t]*$`)
      if (closeRe.test(body)) {
        this.fenceChar = null
        this.fenceLen = 0
        this.inParagraph = false
        this.inIndentedCode = false
      }
      return lineWithEnding
    }

    const { indent, firstNonWs } = measureIndent(body)
    if (firstNonWs === body.length) {
      this.inParagraph = false
      return lineWithEnding
    }

    if (this.inIndentedCode) {
      if (indent >= this.listContentIndent + 4) {
        return lineWithEnding
      }
      this.inIndentedCode = false
    } else if (!this.inParagraph && indent >= this.listContentIndent + 4) {
      this.inIndentedCode = true
      return lineWithEnding
    }

    if (indent < this.listContentIndent && !this.inParagraph) {
      this.listContentIndent = 0
    }

    const trimmed = body.slice(firstNonWs)
    if (indent <= this.listContentIndent + 3) {
      const openFence = /^(`{3,}|~{3,})(.*)$/u.exec(trimmed)
      if (openFence !== null) {
        const marker = openFence[1]!
        if (marker[0] !== '`' || !openFence[2]!.includes('`')) {
          if (indent < this.listContentIndent) {
            this.listContentIndent = 0
          }
          this.fenceChar = marker[0] as '`' | '~'
          this.fenceLen = marker.length
          this.inParagraph = false
          return lineWithEnding
        }
      }
    }

    const isAtxHeading = indent <= this.listContentIndent + 3 && /^#{1,6}(?:[ \t]|$)/u.test(trimmed)
    const isBlockquote = indent <= this.listContentIndent + 3 && trimmed.startsWith('>')
    const isThematicBreak =
      indent <= this.listContentIndent + 3 &&
      /^(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/u.test(trimmed)
    const listMarker = indent <= this.listContentIndent + 3 ? parseListMarker(trimmed, indent) : null

    if (isAtxHeading || isBlockquote || isThematicBreak) {
      if (indent < this.listContentIndent) {
        this.listContentIndent = 0
      }
      this.inParagraph = false
    } else if (listMarker !== null && !isThematicBreak) {
      this.listContentIndent = listMarker.contentIndent
      this.inParagraph = !listMarker.isEmpty
    } else {
      const isRefDef =
        indent <= 3 &&
        /^[ ]{0,3}\[[^\]]+\]:[ \t]*(?:<file:\/\/[^>\r\n]+>|file:\/\/[^\s\r\n]+)/iu.test(body)
      this.inParagraph = !isRefDef
    }

    return rewriteNonFencedLine(body, true) + ending
  }

  push(delta: string): string {
    if (delta === '') return ''
    this.buffer += delta
    let emitted = ''

    while (true) {
      const nl = this.buffer.indexOf('\n')
      if (nl === -1) break
      const line = this.buffer.slice(0, nl + 1)
      this.buffer = this.buffer.slice(nl + 1)
      emitted += this.processCompleteLine(line)
    }

    if (this.buffer.length > 0) {
      if (!this.atLineStart) {
        if (this.fenceChar !== null || this.partialSkipLine) {
          emitted += this.buffer
          this.buffer = ''
        } else {
          const holdIdx = findPartialHoldIndex(this.buffer, false)
          if (holdIdx > 0) {
            const safePrefix = this.buffer.slice(0, holdIdx)
            this.buffer = this.buffer.slice(holdIdx)
            emitted += rewriteNonFencedLine(safePrefix, false)
          }
        }
      } else if (this.fenceChar !== null) {
        const couldBeCloseFence = /^[ ]{0,3}[`~]*[ \t]*$/u.test(this.buffer)
        if (!couldBeCloseFence) {
          emitted += this.buffer
          this.buffer = ''
          this.atLineStart = false
        }
      } else {
        const onlyIndent = /^[ \t]+$/u.test(this.buffer)
        if (!onlyIndent || this.buffer.length > MAX_STREAM_HOLD_CHARS) {
          const { indent, firstNonWs } = measureIndent(this.buffer)
          const trimmed = this.buffer.slice(firstNonWs)
          const couldBeOpenFence =
            indent <= this.listContentIndent + 3 && /^(?:`+.*|~+.*)$/u.test(trimmed)

          if (!this.inIndentedCode && !this.inParagraph && indent >= this.listContentIndent + 4 && !onlyIndent) {
            this.inIndentedCode = true
            this.partialSkipLine = true
            this.atLineStart = false
            emitted += this.buffer
            this.buffer = ''
          } else if (this.inIndentedCode && indent >= this.listContentIndent + 4 && !onlyIndent) {
            this.partialSkipLine = true
            this.atLineStart = false
            emitted += this.buffer
            this.buffer = ''
          } else if (!couldBeOpenFence || this.buffer.length > MAX_STREAM_HOLD_CHARS) {
            const holdIdx = findPartialHoldIndex(this.buffer, true)
            if (holdIdx > 0) {
              const safePrefix = this.buffer.slice(0, holdIdx)
              this.buffer = this.buffer.slice(holdIdx)
              const listMarker = indent <= this.listContentIndent + 3 ? parseListMarker(trimmed, indent) : null
              if (indent < this.listContentIndent && !this.inParagraph) {
                this.listContentIndent = 0
              }
              if (indent <= this.listContentIndent + 3 && /^#{1,6}(?:[ \t]|$)/u.test(trimmed)) {
                this.partialBlockBreak = true
              } else if (listMarker !== null) {
                this.listContentIndent = listMarker.contentIndent
              }
              this.inIndentedCode = false
              this.atLineStart = false
              emitted += rewriteNonFencedLine(safePrefix, true)
            }
          }
        }
      }
    }

    return emitted
  }

  flush(): string {
    if (this.buffer === '') return ''
    const remaining = this.buffer
    this.buffer = ''
    return this.processCompleteLine(remaining)
  }
}

/** Rewrite external CLI `file://` links into DSH local file links outside code spans and fenced code blocks. */
export function normalizeExternalFileLinks(markdown: string): string {
  if (!markdown.toLowerCase().includes('file://')) return markdown
  const normalizer = new StreamingExternalLinkNormalizer()
  return normalizer.push(markdown) + normalizer.flush()
}
