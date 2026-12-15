import { existsSync, readFileSync } from 'node:fs'
import { basename, join, relative, resolve } from 'node:path'
import { collectMarkdownFiles, formatLocalDateTime } from './fsWalk.js'
import { EXCLUDED_WIKI_SYSTEM_FILES } from './wikiLint.js'

export interface RawLedgerRow {
  path: string
  referenced_by: string[]
  compiled: boolean
}

export interface RawLedgerResult {
  raw_total: number
  referenced: number
  unreferenced: number
  inbox_to_process: number
  rows: RawLedgerRow[]
}

interface WikiTextEntry {
  rel: string
  stem: string
  text: string
}

function collectWikiTexts(vaultRoot: string): WikiTextEntry[] {
  const wikiDir = join(vaultRoot, '20_Wiki')
  if (!existsSync(wikiDir)) return []
  return collectMarkdownFiles(wikiDir, { excludeFileNames: EXCLUDED_WIKI_SYSTEM_FILES }).map((fullPath) => ({
    rel: relative(wikiDir, fullPath).replace(/\\/g, '/'),
    stem: basename(fullPath, '.md'),
    text: readFileSync(fullPath, 'utf-8'),
  }))
}

export function runRawLedger(vaultRootInput: string): RawLedgerResult {
  const vaultRoot = resolve(vaultRootInput)
  const rawDir = join(vaultRoot, '10_Raw')
  const wikiPages = collectWikiTexts(vaultRoot)
  const rows: RawLedgerRow[] = []

  if (existsSync(rawDir)) {
    for (const fullPath of collectMarkdownFiles(rawDir)) {
      const textKey = basename(fullPath, '.md')
      const rel = relative(vaultRoot, fullPath).replace(/\\/g, '/')
      const refs = wikiPages
        .filter((page) => page.text.includes(textKey) || page.text.includes(rel))
        .map((page) => page.stem)
      rows.push({
        path: rel,
        referenced_by: refs,
        compiled: refs.length > 0,
      })
    }
  }

  const inboxDir = join(vaultRoot, '00_Inbox', 'To_Process')
  const inboxCount = existsSync(inboxDir)
    ? collectMarkdownFiles(inboxDir, { recursive: false }).length
    : 0

  const referenced = rows.filter((r) => r.compiled).length
  return {
    raw_total: rows.length,
    referenced,
    unreferenced: rows.length - referenced,
    inbox_to_process: inboxCount,
    rows,
  }
}

export function renderRawLedgerMarkdown(result: RawLedgerResult): string {
  const lines: string[] = [
    '# 原始资料台账',
    '',
    `生成时间: ${formatLocalDateTime()}`,
    `原始资料: ${result.raw_total} 篇 | 已被 Wiki 引用: ${result.referenced} 篇 | 尚未引用: ${result.unreferenced} 篇 | Inbox 待处理: ${result.inbox_to_process} 篇`,
    '',
    '> 未被引用属于正常状态：外部资料默认留在 `10_Raw/` 供检索，按需编译。',
    '',
  ]

  for (const row of result.rows) {
    if (row.compiled) {
      const refs = row.referenced_by.map((stem) => `[[${stem}]]`).join('、')
      lines.push(`- \`${row.path}\` → ${refs}`)
    } else {
      lines.push(`- \`${row.path}\` → 未编译（按需检索）`)
    }
  }
  lines.push('')
  return lines.join('\n')
}
