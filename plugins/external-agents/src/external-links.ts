const FILE_SCHEME_RE = /^file:\/\//i
const WINDOWS_DRIVE_RE = /^\/([a-zA-Z])(?::|%3A)(\/.*)$/u
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/u
const MAX_STREAM_HOLD_CHARS = 2048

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

function findClosingParen(text: string, openIdx: number): number {
  let depth = 1
  for (let i = openIdx + 1; i < text.length; i++) {
    const ch = text[i]
    if (ch === '\\' && i + 1 < text.length) {
      i++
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
  }
  return -1
}

function rewriteInlineSegment(segment: string): string {
  let out = ''
  let i = 0
  while (i < segment.length) {
    if (segment[i] === ']' && segment[i + 1] === '(') {
      const closeIdx = findClosingParen(segment, i + 1)
      if (closeIdx !== -1) {
        const inner = segment.slice(i + 2, closeIdx)
        const leadingWs = /^\s*/u.exec(inner)?.[0] ?? ''
        const afterWs = inner.slice(leadingWs.length)
        let rewrittenInner: string | undefined

        if (afterWs.startsWith('<')) {
          const endAngle = afterWs.indexOf('>')
          if (endAngle > 1) {
            const candidate = afterWs.slice(1, endAngle)
            const localPath = fileUrlToLocalPath(candidate)
            if (localPath !== undefined) {
              rewrittenInner = `${leadingWs}<${localPath}>${afterWs.slice(endAngle + 1)}`
            }
          }
        } else {
          const destMatch = /^(file:\/\/[^\s]+)/iu.exec(afterWs)
          if (destMatch !== null) {
            const localPath = fileUrlToLocalPath(destMatch[1]!)
            if (localPath !== undefined) {
              rewrittenInner = `${leadingWs}${localPath}${afterWs.slice(destMatch[1]!.length)}`
            }
          }
        }

        if (rewrittenInner !== undefined) {
          out += `](${rewrittenInner})`
          i = closeIdx + 1
          continue
        }
      }
    }

    if (segment[i] === '<' && /^file:\/\//iu.test(segment.slice(i + 1))) {
      const endAngle = segment.indexOf('>', i + 1)
      if (endAngle !== -1) {
        const candidate = segment.slice(i + 1, endAngle)
        if (!/\s/u.test(candidate)) {
          const localPath = fileUrlToLocalPath(candidate)
          if (localPath !== undefined) {
            out += `[${labelForAutolink(localPath)}](${localPath})`
            i = endAngle + 1
            continue
          }
        }
      }
    }

    if (/^file:\/\//iu.test(segment.slice(i))) {
      const prev = i > 0 ? segment[i - 1]! : ''
      if (prev === '' || !/[A-Za-z0-9_]/u.test(prev)) {
        const match = /^file:\/\/[^\s<>()"'\]]+/iu.exec(segment.slice(i))
        if (match !== null) {
          const rawToken = match[0]
          const cleanToken = rawToken.replace(/[.,;!?]+$/u, '').replace(/:$/u, '')
          const trailing = rawToken.slice(cleanToken.length)
          const localPath = fileUrlToLocalPath(cleanToken)
          if (localPath !== undefined) {
            out += `[${localPath}](${localPath})${trailing}`
            i += rawToken.length
            continue
          }
        }
      }
    }

    out += segment[i]
    i++
  }
  return out
}

function rewriteNonFencedLine(line: string): string {
  const refMatch = /^([ ]{0,3}\[[^\]]+\]:[ \t]*)(<file:\/\/[^>\r\n]+>|file:\/\/[^\s\r\n]+)(.*)$/iu.exec(line)
  if (refMatch !== null) {
    const [, prefix, rawDest, suffix] = refMatch
    const isBracketed = rawDest!.startsWith('<') && rawDest!.endsWith('>')
    const candidate = isBracketed ? rawDest!.slice(1, -1) : rawDest!
    const localPath = fileUrlToLocalPath(candidate)
    if (localPath !== undefined) {
      return `${prefix}${isBracketed ? `<${localPath}>` : localPath}${suffix}`
    }
  }

  let out = ''
  let i = 0
  let plainStart = 0
  while (i < line.length) {
    if (line[i] === '`') {
      let tickLen = 1
      while (i + tickLen < line.length && line[i + tickLen] === '`') tickLen++
      let closeIdx = i + tickLen
      let foundClose = false
      while (closeIdx < line.length) {
        if (line[closeIdx] === '`') {
          let closeLen = 1
          while (closeIdx + closeLen < line.length && line[closeIdx + closeLen] === '`') closeLen++
          if (closeLen === tickLen) {
            foundClose = true
            closeIdx += closeLen
            break
          }
          closeIdx += closeLen
        } else {
          closeIdx++
        }
      }
      if (foundClose) {
        out += rewriteInlineSegment(line.slice(plainStart, i))
        out += line.slice(i, closeIdx)
        i = closeIdx
        plainStart = closeIdx
        continue
      }
      i += tickLen
      continue
    }
    i++
  }
  if (plainStart < line.length) {
    out += rewriteInlineSegment(line.slice(plainStart))
  }
  return out
}

function findUnclosedBacktickStart(line: string): number {
  let i = 0
  while (i < line.length) {
    if (line[i] === '`') {
      const start = i
      let tickLen = 1
      while (i + tickLen < line.length && line[i + tickLen] === '`') tickLen++
      let closeIdx = i + tickLen
      let foundClose = false
      while (closeIdx < line.length) {
        if (line[closeIdx] === '`') {
          let closeLen = 1
          while (closeIdx + closeLen < line.length && line[closeIdx + closeLen] === '`') closeLen++
          if (closeLen === tickLen) {
            foundClose = true
            closeIdx += closeLen
            break
          }
          closeIdx += closeLen
        } else {
          closeIdx++
        }
      }
      if (!foundClose) return start
      i = closeIdx
      continue
    }
    i++
  }
  return -1
}

function isFileSchemeOrPrefix(value: string): boolean {
  const lower = value.toLowerCase()
  return lower.startsWith('file://') || (lower.length > 0 && 'file://'.startsWith(lower))
}

function findPartialHoldIndex(line: string): number {
  if (line.length === 0) return 0
  const unclosedTick = findUnclosedBacktickStart(line)
  let holdAt = unclosedTick >= 0 ? unclosedTick : line.length

  const refPrefix = /^[ ]{0,3}\[[^\]]+\]:[ \t]*(.*)$/u.exec(line)
  if (refPrefix !== null) {
    const afterColon = refPrefix[1]!
    const trimmed = afterColon.startsWith('<') ? afterColon.slice(1) : afterColon
    if (afterColon === '' || afterColon === '<' || isFileSchemeOrPrefix(trimmed)) {
      return 0
    }
  }

  for (let i = 0; i < line.length; i++) {
    if (line[i] === ']' && line[i + 1] === '(') {
      const closeIdx = findClosingParen(line, i + 1)
      if (closeIdx === -1) {
        const afterParen = line.slice(i + 2).trimStart()
        const candidate = afterParen.startsWith('<') ? afterParen.slice(1) : afterParen
        if (afterParen === '' || afterParen === '<' || isFileSchemeOrPrefix(candidate)) {
          holdAt = Math.min(holdAt, i)
          break
        }
      }
    } else if (line[i] === ']' && i + 1 === line.length) {
      holdAt = Math.min(holdAt, i)
      break
    } else if (line[i] === '<') {
      const endAngle = line.indexOf('>', i + 1)
      if (endAngle === -1) {
        const afterAngle = line.slice(i + 1)
        if (afterAngle === '' || isFileSchemeOrPrefix(afterAngle)) {
          holdAt = Math.min(holdAt, i)
          break
        }
      }
    }
  }

  const bareMatch = /(?:^|[\s(])(file:\/\/[^\s<>()"'\]]*)$/iu.exec(line)
  if (bareMatch !== null) {
    const tokenStart = bareMatch.index + bareMatch[0].length - bareMatch[1]!.length
    holdAt = Math.min(holdAt, tokenStart)
  }

  const tailPrefix = /(?:^|[\s(])(f|fi|fil|file|file:|file:\/)$/iu.exec(line)
  if (tailPrefix !== null) {
    const tokenStart = tailPrefix.index + tailPrefix[0].length - tailPrefix[1]!.length
    holdAt = Math.min(holdAt, tokenStart)
  }

  if (line.length - holdAt > MAX_STREAM_HOLD_CHARS) {
    return line.length
  }
  return holdAt
}

/** Stateful streaming normalizer that rewrites external CLI `file://` links without breaking split chunks or code blocks. */
export class StreamingExternalLinkNormalizer {
  private buffer = ''
  private fenceChar: '`' | '~' | null = null
  private fenceLen = 0

  private processCompleteLine(lineWithEnding: string): string {
    const match = /^([^\r\n]*)(\r?\n)$/u.exec(lineWithEnding)
    const body = match !== null ? match[1]! : lineWithEnding
    const ending = match !== null ? match[2]! : ''

    if (this.fenceChar === null) {
      const openFence = /^[ ]{0,3}(`{3,}|~{3,})(.*)$/u.exec(body)
      if (openFence !== null) {
        const marker = openFence[1]!
        if (marker[0] !== '`' || !openFence[2]!.includes('`')) {
          this.fenceChar = marker[0] as '`' | '~'
          this.fenceLen = marker.length
          return lineWithEnding
        }
      }
      return rewriteNonFencedLine(body) + ending
    }

    const closeRe = new RegExp(`^[ ]{0,3}${this.fenceChar}{${this.fenceLen},}[ \\t]*$`)
    if (closeRe.test(body)) {
      this.fenceChar = null
      this.fenceLen = 0
    }
    return lineWithEnding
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
      if (this.fenceChar !== null) {
        const couldBeCloseFence = /^[ ]{0,3}[`~]*[ \t]*$/u.test(this.buffer)
        if (!couldBeCloseFence) {
          emitted += this.buffer
          this.buffer = ''
        }
      } else {
        const couldBeOpenFence = /^[ ]{0,3}(?:`+.*|~+.*)$/u.test(this.buffer)
        if (!couldBeOpenFence || this.buffer.length > MAX_STREAM_HOLD_CHARS) {
          const holdIdx = findPartialHoldIndex(this.buffer)
          if (holdIdx > 0) {
            const safePrefix = this.buffer.slice(0, holdIdx)
            this.buffer = this.buffer.slice(holdIdx)
            emitted += rewriteNonFencedLine(safePrefix)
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
