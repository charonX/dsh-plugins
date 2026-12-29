import { existsSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { comparePathParts } from './frontmatter.js'

export interface WalkOptions {
  excludeFileNames?: Set<string>
  excludeDirNames?: Set<string>
  excludePathParts?: Set<string>
  recursive?: boolean
}

function toPosixRelative(rootDir: string, fullPath: string): string {
  return relative(rootDir, fullPath).replace(/\\/g, '/')
}

export function collectMarkdownFiles(rootDir: string, options: WalkOptions = {}): string[] {
  if (!existsSync(rootDir)) {
    return []
  }
  const recursive = options.recursive ?? true
  const excludeFileNames = options.excludeFileNames
  const excludeDirNames = options.excludeDirNames
  const excludePathParts = options.excludePathParts
  const results: string[] = []

  function walk(currentDir: string): void {
    const entries = readdirSync(currentDir, { withFileTypes: true })
    for (const entry of entries) {
      const fullPath = join(currentDir, entry.name)
      if (entry.isDirectory()) {
        if (!recursive) continue
        if (excludeDirNames?.has(entry.name)) continue
        if (excludePathParts?.has(entry.name)) continue
        walk(fullPath)
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        if (excludeFileNames?.has(entry.name)) continue
        const rel = toPosixRelative(rootDir, fullPath)
        if (excludePathParts) {
          const parts = rel.split('/')
          if (parts.some((p) => excludePathParts.has(p))) continue
        }
        results.push(fullPath)
      }
    }
  }

  walk(rootDir)
  results.sort((a, b) => comparePathParts(toPosixRelative(rootDir, a), toPosixRelative(rootDir, b)))
  return results
}

export function formatLocalDate(date: Date = new Date()): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export function formatLocalDateTime(date: Date = new Date()): string {
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  const ss = String(date.getSeconds()).padStart(2, '0')
  return `${formatLocalDate(date)} ${hh}:${mm}:${ss}`
}

export function formatCompactTimestamp(date: Date = new Date()): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  const ss = String(date.getSeconds()).padStart(2, '0')
  return `${y}${m}${d}_${hh}${mm}${ss}`
}

export function roundDigits(value: number, digits: number): number {
  const rounded = Number(value.toFixed(digits))
  return Object.is(rounded, -0) ? 0 : rounded
}
