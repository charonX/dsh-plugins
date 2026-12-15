const WIKILINK_RE = /\[\[([^\]|]+?)(?:\|[^\]]*?)?\]\]/g
const CJK_RE = /[\u4e00-\u9fff\u3400-\u4dbf]/
const WORD_RE = /[a-z0-9_+-]{2,}|[\u4e00-\u9fff\u3400-\u4dbf]+/g
const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/
const INT_RE = /^-?\d+$/
const FLOAT_RE = /^-?\d+\.\d+$/
const KEY_LINE_RE = /^(\s*)([A-Za-z0-9_.-]+|"[^"]+"|'[^']+')\s*:(.*)$/

export interface FrontmatterResult {
  frontmatter: Record<string, unknown>
  body: string
}

function stripInlineComment(raw: string): string {
  let quote: '"' | "'" | null = null
  let bracketDepth = 0
  let escaped = false
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!
    if (quote === '"') {
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === '"') {
        quote = null
      }
      continue
    }
    if (quote === "'") {
      if (ch === "'") {
        if (raw[i + 1] === "'") {
          i += 1
        } else {
          quote = null
        }
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === '[' || ch === '{') {
      bracketDepth += 1
      continue
    }
    if ((ch === ']' || ch === '}') && bracketDepth > 0) {
      bracketDepth -= 1
      continue
    }
    if (ch === '#' && bracketDepth === 0 && (i === 0 || /\s/.test(raw[i - 1]!))) {
      return raw.slice(0, i).trim()
    }
  }
  return raw.trim()
}

function unquoteString(raw: string): string {
  if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) {
    const inner = raw.slice(1, -1)
    let out = ''
    for (let i = 0; i < inner.length; i += 1) {
      const ch = inner[i]!
      if (ch === '\\' && i + 1 < inner.length) {
        const next = inner[i + 1]!
        i += 1
        if (next === 'n') out += '\n'
        else if (next === 'r') out += '\r'
        else if (next === 't') out += '\t'
        else if (next === '\\') out += '\\'
        else if (next === '"') out += '"'
        else if (next === '/') out += '/'
        else if (next === 'u' && i + 4 < inner.length) {
          const hex = inner.slice(i + 1, i + 5)
          if (/^[0-9a-fA-F]{4}$/.test(hex)) {
            out += String.fromCharCode(Number.parseInt(hex, 16))
            i += 4
          } else {
            out += '\\u'
          }
        } else {
          out += next
        }
      } else {
        out += ch
      }
    }
    return out
  }
  if (raw.length >= 2 && raw.startsWith("'") && raw.endsWith("'")) {
    return raw.slice(1, -1).replace(/''/g, "'")
  }
  return raw
}

function splitFlowItems(inner: string): string[] {
  const items: string[] = []
  let quote: '"' | "'" | null = null
  let depth = 0
  let escaped = false
  let start = 0
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i]!
    if (quote === '"') {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') quote = null
      continue
    }
    if (quote === "'") {
      if (ch === "'") {
        if (inner[i + 1] === "'") i += 1
        else quote = null
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === '[' || ch === '{') {
      depth += 1
      continue
    }
    if ((ch === ']' || ch === '}') && depth > 0) {
      depth -= 1
      continue
    }
    if (ch === ',' && depth === 0) {
      const part = inner.slice(start, i).trim()
      if (part !== '') items.push(part)
      start = i + 1
    }
  }
  const tail = inner.slice(start).trim()
  if (tail !== '') items.push(tail)
  return items
}

function parseScalar(rawInput: string): unknown {
  const trimmed = stripInlineComment(rawInput)
  if (trimmed === '' || trimmed === 'null' || trimmed === 'Null' || trimmed === 'NULL' || trimmed === '~') {
    return null
  }
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2)
    || (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return unquoteString(trimmed)
  }
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    const inner = trimmed.slice(1, -1).trim()
    if (inner === '') return []
    return splitFlowItems(inner).map((item) => parseScalar(item))
  }
  if (trimmed === 'true' || trimmed === 'True' || trimmed === 'TRUE') return true
  if (trimmed === 'false' || trimmed === 'False' || trimmed === 'FALSE') return false
  if (DATE_ONLY_RE.test(trimmed)) return trimmed
  if (INT_RE.test(trimmed)) {
    const num = Number.parseInt(trimmed, 10)
    if (Number.isSafeInteger(num)) return num
  }
  if (FLOAT_RE.test(trimmed)) {
    const num = Number.parseFloat(trimmed)
    if (Number.isFinite(num)) return num
  }
  return trimmed
}

function findNextSignificantLine(lines: string[], startIndex: number): number {
  for (let i = startIndex; i < lines.length; i += 1) {
    const line = lines[i]!
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#')) continue
    return i
  }
  return -1
}

function parseYamlMapping(lines: string[], startIndex: number, minIndent: number): { value: Record<string, unknown>; nextIndex: number } {
  const result: Record<string, unknown> = {}
  let i = startIndex

  while (i < lines.length) {
    const rawLine = lines[i]!
    const trimmed = rawLine.trim()
    if (trimmed === '' || trimmed.startsWith('#')) {
      i += 1
      continue
    }
    const indent = rawLine.length - rawLine.trimStart().length
    if (indent < minIndent) {
      break
    }
    const match = KEY_LINE_RE.exec(rawLine)
    if (!match) {
      throw new Error(`Invalid YAML mapping line: ${rawLine}`)
    }
    const rawKey = match[2]!
    const key = (rawKey.startsWith('"') || rawKey.startsWith("'")) ? unquoteString(rawKey) : rawKey
    let rest = match[3]!.trim()

    if (rest.startsWith('[') && !rest.endsWith(']')) {
      let combined = rest
      let j = i + 1
      while (j < lines.length) {
        const nextLine = stripInlineComment(lines[j]!)
        combined += ` ${nextLine}`
        j += 1
        if (combined.trim().endsWith(']')) {
          break
        }
      }
      result[key] = parseScalar(combined.trim())
      i = j
      continue
    }

    const strippedRest = stripInlineComment(rest)
    if (strippedRest === '|' || strippedRest === '|-' || strippedRest === '>' || strippedRest === '>-') {
      const folded = strippedRest.startsWith('>')
      const chompStrip = strippedRest.endsWith('-')
      const blockLines: string[] = []
      let blockIndent = -1
      let j = i + 1
      while (j < lines.length) {
        const bLine = lines[j]!
        if (bLine.trim() === '') {
          blockLines.push('')
          j += 1
          continue
        }
        const bIndent = bLine.length - bLine.trimStart().length
        if (blockIndent === -1) {
          if (bIndent <= indent) break
          blockIndent = bIndent
        }
        if (bIndent < blockIndent) break
        blockLines.push(bLine.slice(blockIndent))
        j += 1
      }
      while (blockLines.length > 0 && blockLines[blockLines.length - 1] === '') {
        blockLines.pop()
      }
      const joined = folded ? blockLines.join(' ').trim() : blockLines.join('\n')
      result[key] = chompStrip || blockLines.length === 0 ? joined : `${joined}\n`
      i = j
      continue
    }

    if (strippedRest !== '') {
      result[key] = parseScalar(rest)
      i += 1
      continue
    }

    const nextSig = findNextSignificantLine(lines, i + 1)
    if (nextSig === -1) {
      result[key] = null
      break
    }
    const nextLine = lines[nextSig]!
    const nextIndent = nextLine.length - nextLine.trimStart().length
    const nextTrimmed = nextLine.trimStart()

    if (nextIndent >= indent && (nextTrimmed.startsWith('- ') || nextTrimmed === '-')) {
      const listItems: unknown[] = []
      let j = nextSig
      while (j < lines.length) {
        const itemLine = lines[j]!
        const itemTrimmed = itemLine.trim()
        if (itemTrimmed === '' || itemTrimmed.startsWith('#')) {
          j += 1
          continue
        }
        const itemIndent = itemLine.length - itemLine.trimStart().length
        if (itemIndent < nextIndent) break
        const itemRest = itemLine.trimStart()
        if (!itemRest.startsWith('-')) break
        if (itemIndent > nextIndent) break
        const afterDash = itemRest.slice(1).trim()
        listItems.push(afterDash === '' ? null : parseScalar(afterDash))
        j += 1
      }
      result[key] = listItems
      i = j
      continue
    }

    if (nextIndent > indent && KEY_LINE_RE.test(nextLine)) {
      const nested = parseYamlMapping(lines, nextSig, nextIndent)
      result[key] = nested.value
      i = nested.nextIndex
      continue
    }

    result[key] = null
    i = nextSig
  }

  return { value: result, nextIndex: i }
}

export function extractFrontmatter(content: string): FrontmatterResult {
  const normalized = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const allLines = normalized.split('\n')
  if (allLines[0] !== '---') {
    return { frontmatter: {}, body: content }
  }
  let closeLineIdx = -1
  for (let idx = 1; idx < allLines.length; idx += 1) {
    if (allLines[idx] === '---') {
      closeLineIdx = idx
      break
    }
  }
  if (closeLineIdx === -1) {
    return { frontmatter: {}, body: content }
  }
  const yamlLines = allLines.slice(1, closeLineIdx)
  const body = allLines.slice(closeLineIdx + 1).join('\n')

  try {
    const firstSig = findNextSignificantLine(yamlLines, 0)
    if (firstSig === -1) {
      return { frontmatter: {}, body }
    }
    const firstLine = yamlLines[firstSig]!
    if (!KEY_LINE_RE.test(firstLine)) {
      return { frontmatter: {}, body: content }
    }
    const firstIndent = firstLine.length - firstLine.trimStart().length
    const parsed = parseYamlMapping(yamlLines, firstSig, firstIndent)
    return { frontmatter: parsed.value, body }
  } catch {
    return { frontmatter: {}, body: content }
  }
}

export function extractWikilinks(content: string): string[] {
  const cleaned = content.replace(/```[\s\S]*?```/g, '')
  const links: string[] = []
  for (const match of cleaned.matchAll(WIKILINK_RE)) {
    const raw = match[1] ?? ''
    const target = (raw.split('#')[0] ?? '').trim()
    if (target) {
      links.push(target)
    }
  }
  return links
}

export function normalizeKey(text: string): string {
  let norm = (text || '').normalize('NFKC').replace(/\\/g, '/').trim()
  norm = norm.replace(/^\[\[|\]\]$/g, '')
  norm = ((norm.split('|')[0] ?? '').split('#')[0] ?? '').trim()
  if (norm.toLowerCase().startsWith('20_wiki/')) {
    norm = norm.slice(8)
  }
  if (norm.toLowerCase().startsWith('wiki/')) {
    norm = norm.slice(5)
  }
  if (norm.toLowerCase().endsWith('.md')) {
    norm = norm.slice(0, -3)
  }
  return norm.trim().toLowerCase()
}

export function tokenizeText(text: string): Set<string> {
  const tokens = new Set<string>()
  const norm = (text || '').normalize('NFKC').toLowerCase()
  for (const match of norm.matchAll(WORD_RE)) {
    const seg = match[0]
    if (CJK_RE.test(seg)) {
      const chars = Array.from(seg)
      if (chars.length === 1) {
        tokens.add(chars[0]!)
      } else {
        for (let i = 0; i < chars.length - 1; i += 1) {
          tokens.add(`${chars[i]!}${chars[i + 1]!}`)
        }
      }
    } else {
      tokens.add(seg)
    }
  }
  return tokens
}

export function charBigrams(text: string): Set<string> {
  const norm = normalizeKey(text).split('/').pop() ?? ''
  const chars = Array.from(norm)
  if (chars.length < 2) {
    return norm ? new Set([norm]) : new Set()
  }
  const bigrams = new Set<string>()
  for (let i = 0; i < chars.length - 1; i += 1) {
    bigrams.add(`${chars[i]!}${chars[i + 1]!}`)
  }
  return bigrams
}

function findLongestCommonBlock(
  a: string[],
  alo: number,
  ahi: number,
  b: string[],
  blo: number,
  bhi: number,
): [number, number, number] {
  let bestI = alo
  let bestJ = blo
  let bestSize = 0
  let j2len = new Map<number, number>()

  for (let i = alo; i < ahi; i += 1) {
    const newJ2len = new Map<number, number>()
    const aChar = a[i]!
    for (let j = blo; j < bhi; j += 1) {
      if (b[j] !== aChar) continue
      const k = (j2len.get(j - 1) ?? 0) + 1
      newJ2len.set(j, k)
      if (k > bestSize) {
        bestI = i - k + 1
        bestJ = j - k + 1
        bestSize = k
      }
    }
    j2len = newJ2len
  }

  return [bestI, bestJ, bestSize]
}

function countMatchingChars(
  a: string[],
  alo: number,
  ahi: number,
  b: string[],
  blo: number,
  bhi: number,
): number {
  const [i, j, size] = findLongestCommonBlock(a, alo, ahi, b, blo, bhi)
  if (size === 0) return 0
  let total = size
  if (alo < i && blo < j) {
    total += countMatchingChars(a, alo, i, b, blo, j)
  }
  if (i + size < ahi && j + size < bhi) {
    total += countMatchingChars(a, i + size, ahi, b, j + size, bhi)
  }
  return total
}

export function sequenceMatcherRatio(a: string, b: string): number {
  const aChars = Array.from(a)
  const bChars = Array.from(b)
  const totalLen = aChars.length + bChars.length
  if (totalLen === 0) return 1.0
  const matches = countMatchingChars(aChars, 0, aChars.length, bChars, 0, bChars.length)
  return (2.0 * matches) / totalLen
}

export function titleSimilarity(a: string, b: string): number {
  const na = normalizeKey(a).split('/').pop() ?? ''
  const nb = normalizeKey(b).split('/').pop() ?? ''
  if (!na || !nb) return 0.0
  if (na === nb) return 1.0
  if ((na.length >= 3 && nb.includes(na)) || (nb.length >= 3 && na.includes(nb))) {
    const ratio = Math.min(na.length, nb.length) / Math.max(na.length, nb.length)
    return Math.max(0.78, 0.75 + 0.2 * ratio)
  }
  const ba = charBigrams(na)
  const bb = charBigrams(nb)
  let jaccard = 0.0
  if (ba.size > 0 && bb.size > 0) {
    let inter = 0
    for (const item of ba) {
      if (bb.has(item)) inter += 1
    }
    const union = ba.size + bb.size - inter
    jaccard = union > 0 ? inter / union : 0.0
  }
  const seq = sequenceMatcherRatio(na, nb)
  return Math.max(jaccard, seq)
}

export function compareCodepoint(a: string, b: string): number {
  if (a < b) return -1
  if (a > b) return 1
  return 0
}

export function comparePathParts(a: string, b: string): number {
  const aParts = a.split('/')
  const bParts = b.split('/')
  const len = Math.min(aParts.length, bParts.length)
  for (let i = 0; i < len; i += 1) {
    const cmp = compareCodepoint(aParts[i]!, bParts[i]!)
    if (cmp !== 0) return cmp
  }
  return aParts.length - bParts.length
}
