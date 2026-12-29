import type { DiffLine, DiffSegment } from './api.js'

const MAX_LCS_CELLS = 400_000

export function computeLineDiff(oldText: string, newText: string): DiffLine[] {
  if (oldText === newText) {
    if (oldText === '') return []
    return oldText.split('\n').map((text, idx) => ({
      type: 'equal' as const,
      text,
      oldLine: idx + 1,
      newLine: idx + 1,
    }))
  }

  const a = oldText === '' ? [] : oldText.split('\n')
  const b = newText === '' ? [] : newText.split('\n')
  const n = a.length
  const m = b.length

  if (n * m > MAX_LCS_CELLS) {
    return fallbackLineDiff(a, b)
  }

  const dp = new Int32Array((n + 1) * (m + 1))
  const stride = m + 1
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      if (a[i] === b[j]) {
        dp[i * stride + j] = dp[(i + 1) * stride + (j + 1)]! + 1
      } else {
        const down = dp[(i + 1) * stride + j]!
        const right = dp[i * stride + (j + 1)]!
        dp[i * stride + j] = down >= right ? down : right
      }
    }
  }

  const result: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      result.push({ type: 'equal', text: a[i]!, oldLine: i + 1, newLine: j + 1 })
      i += 1
      j += 1
    } else if (dp[(i + 1) * stride + j]! >= dp[i * stride + (j + 1)]!) {
      result.push({ type: 'remove', text: a[i]!, oldLine: i + 1 })
      i += 1
    } else {
      result.push({ type: 'add', text: b[j]!, newLine: j + 1 })
      j += 1
    }
  }
  while (i < n) {
    result.push({ type: 'remove', text: a[i]!, oldLine: i + 1 })
    i += 1
  }
  while (j < m) {
    result.push({ type: 'add', text: b[j]!, newLine: j + 1 })
    j += 1
  }
  return result
}

function fallbackLineDiff(a: readonly string[], b: readonly string[]): DiffLine[] {
  const result: DiffLine[] = []
  let prefix = 0
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    result.push({ type: 'equal', text: a[prefix]!, oldLine: prefix + 1, newLine: prefix + 1 })
    prefix += 1
  }
  let suffix = 0
  while (
    a.length - 1 - suffix >= prefix
    && b.length - 1 - suffix >= prefix
    && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1
  }
  for (let i = prefix; i < a.length - suffix; i += 1) {
    result.push({ type: 'remove', text: a[i]!, oldLine: i + 1 })
  }
  for (let j = prefix; j < b.length - suffix; j += 1) {
    result.push({ type: 'add', text: b[j]!, newLine: j + 1 })
  }
  for (let s = suffix; s > 0; s -= 1) {
    const oldIdx = a.length - s
    const newIdx = b.length - s
    result.push({ type: 'equal', text: a[oldIdx]!, oldLine: oldIdx + 1, newLine: newIdx + 1 })
  }
  return result
}

function tokenizeInline(text: string): string[] {
  const tokens: string[] = []
  const pattern = /([A-Za-z0-9_]+|\s+|[^\sA-Za-z0-9_])/gu
  let match: RegExpExecArray | null
  while ((match = pattern.exec(text)) !== null) {
    tokens.push(match[0]!)
  }
  return tokens
}

export function computeInlineDiff(oldText: string, newText: string): DiffSegment[] {
  if (oldText === newText) {
    return oldText === '' ? [] : [{ type: 'equal', text: oldText }]
  }
  const a = tokenizeInline(oldText)
  const b = tokenizeInline(newText)
  const n = a.length
  const m = b.length

  if (n * m > MAX_LCS_CELLS) {
    return mergeSegments([
      ...(oldText === '' ? [] : [{ type: 'remove' as const, text: oldText }]),
      ...(newText === '' ? [] : [{ type: 'add' as const, text: newText }]),
    ])
  }

  const dp = new Int32Array((n + 1) * (m + 1))
  const stride = m + 1
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      if (a[i] === b[j]) {
        dp[i * stride + j] = dp[(i + 1) * stride + (j + 1)]! + 1
      } else {
        const down = dp[(i + 1) * stride + j]!
        const right = dp[i * stride + (j + 1)]!
        dp[i * stride + j] = down >= right ? down : right
      }
    }
  }

  const raw: DiffSegment[] = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      raw.push({ type: 'equal', text: a[i]! })
      i += 1
      j += 1
    } else if (dp[(i + 1) * stride + j]! >= dp[i * stride + (j + 1)]!) {
      raw.push({ type: 'remove', text: a[i]! })
      i += 1
    } else {
      raw.push({ type: 'add', text: b[j]! })
      j += 1
    }
  }
  while (i < n) {
    raw.push({ type: 'remove', text: a[i]! })
    i += 1
  }
  while (j < m) {
    raw.push({ type: 'add', text: b[j]! })
    j += 1
  }
  return mergeSegments(raw)
}

function mergeSegments(raw: readonly DiffSegment[]): DiffSegment[] {
  const merged: DiffSegment[] = []
  for (const item of raw) {
    if (item.text === '') continue
    const last = merged[merged.length - 1]
    if (last !== undefined && last.type === item.type) {
      last.text += item.text
    } else {
      merged.push({ type: item.type, text: item.text })
    }
  }
  return merged
}

export function diffStats(lines: readonly DiffLine[]): { added: number; removed: number } {
  let added = 0
  let removed = 0
  for (const line of lines) {
    if (line.type === 'add') added += 1
    else if (line.type === 'remove') removed += 1
  }
  return { added, removed }
}
