import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { compareCodepoint, extractFrontmatter } from './frontmatter.js'
import { formatLocalDateTime } from './fsWalk.js'

const ALLOWED_STATUS = new Set(['draft', 'review', 'published', 'archived'])
const DATE_SLUG_RE = /^\d{4}-\d{2}-\d{2}-.+/
const LEGACY_VERSION_RE = /-\d+\.md$|-\d{4}-\d{2}-\d{2}.*\.md$/
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

export interface DraftLintIssue {
  severity: 'error' | 'warning'
  code: string
  slug: string
  message: string
}

export interface DraftLintArticle {
  slug: string
  kind: 'bundle' | 'legacy-file'
}

export interface DraftLintResult {
  drafts_dir: string
  articles: DraftLintArticle[]
  issues: DraftLintIssue[]
}

function asList(value: unknown): unknown[] {
  if (value === null || value === undefined) return []
  if (Array.isArray(value)) return value
  return [value]
}

function asTrimmed(value: unknown): string {
  if (value === null || value === undefined) return ''
  return String(value).trim()
}

function checkArticle(
  vaultRoot: string,
  slug: string,
  draftPath: string,
  isBundle: boolean,
): DraftLintIssue[] {
  const issues: DraftLintIssue[] = []
  const content = readFileSync(draftPath, 'utf-8')
  const { frontmatter: fm } = extractFrontmatter(content)

  const add = (severity: 'error' | 'warning', code: string, message: string): void => {
    issues.push({ severity, code, slug, message })
  }

  if (!isBundle) {
    add('warning', 'legacy-file', '旧式单文件草稿，请在 media-station 中转成文章目录')
  }

  if (Object.keys(fm).length === 0) {
    add('error', 'missing-frontmatter', '缺少 YAML frontmatter')
    return issues
  }

  if (!asTrimmed(fm.title)) {
    add('error', 'missing-title', '缺少 title')
  }

  const status = asTrimmed(fm.status)
  if (!status) {
    add('error', 'missing-status', '缺少 status')
  } else if (!ALLOWED_STATUS.has(status)) {
    const allowedSorted = Array.from(ALLOWED_STATUS).sort(compareCodepoint)
    const renderedList = `[${allowedSorted.map((s) => `'${s}'`).join(', ')}]`
    add('error', 'invalid-status', `status=${status} 不在 ${renderedList} 中`)
  }

  if (isBundle && !DATE_SLUG_RE.test(slug)) {
    add('warning', 'slug-format', '文章目录名建议使用 YYYY-MM-DD-<slug>')
  }

  const date = asTrimmed(fm.date ?? fm.created)
  if (date && !DATE_RE.test(date)) {
    add('warning', 'date-format', `date=${date} 应为 YYYY-MM-DD`)
  }

  if (Object.hasOwn(fm, 'tags') && !Array.isArray(fm.tags)) {
    add('warning', 'tags-type', 'tags 应为列表')
  }

  if (status === 'published') {
    if (!asTrimmed(fm.published)) {
      add('warning', 'missing-published', 'status=published 时应记录 published 日期')
    }
    if (!asTrimmed(fm.url)) {
      add('warning', 'missing-url', 'status=published 时应记录 url')
    }
  }

  for (const field of ['sources', 'personal_cards'] as const) {
    if (!Object.hasOwn(fm, field)) continue
    for (const raw of asList(fm[field])) {
      const rel = asTrimmed(raw)
      if (!rel) {
        add('warning', `empty-${field}`, `${field} 中有空值`)
        continue
      }
      if (rel.includes('[[') || rel.includes(']]')) {
        add('error', `wikilink-${field}`, `${field} 请写相对仓库根的路径，不要写 wikilink：${rel}`)
        continue
      }
      const target = resolve(vaultRoot, rel)
      if (!existsSync(target)) {
        add('error', `broken-${field}`, `${field} 指向不存在的文件：${rel}`)
      }
    }
  }

  return issues
}

export function runDraftLint(vaultRootInput: string): DraftLintResult {
  const vaultRoot = resolve(vaultRootInput)
  const draftsDir = join(vaultRoot, '30_Outputs', 'drafts')
  const issues: DraftLintIssue[] = []
  const articles: DraftLintArticle[] = []

  if (!existsSync(draftsDir)) {
    return {
      drafts_dir: draftsDir,
      articles: [],
      issues: [
        {
          severity: 'error',
          code: 'missing-drafts-dir',
          slug: '',
          message: '找不到 30_Outputs/drafts 目录',
        },
      ],
    }
  }

  const entries = readdirSync(draftsDir, { withFileTypes: true }).sort((a, b) =>
    compareCodepoint(a.name, b.name),
  )

  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === '.DS_Store') {
      continue
    }
    const entryPath = join(draftsDir, entry.name)
    if (entry.isDirectory()) {
      const draftPath = join(entryPath, 'draft.md')
      if (!existsSync(draftPath)) {
        issues.push({
          severity: 'error',
          code: 'missing-draft',
          slug: entry.name,
          message: '文章目录缺少 draft.md',
        })
        continue
      }
      issues.push(...checkArticle(vaultRoot, entry.name, draftPath, true))
      articles.push({ slug: entry.name, kind: 'bundle' })
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      issues.push(...checkArticle(vaultRoot, entry.name, entryPath, false))
      articles.push({ slug: entry.name, kind: 'legacy-file' })
      if (LEGACY_VERSION_RE.test(entry.name)) {
        issues.push({
          severity: 'warning',
          code: 'version-suffix',
          slug: entry.name,
          message: '检测到并列版本文件，历史版本应放进文章目录的 .history/',
        })
      }
    }
  }

  return {
    drafts_dir: draftsDir,
    articles,
    issues,
  }
}

export function renderDraftLintMarkdown(result: DraftLintResult): string {
  const errors = result.issues.filter((i) => i.severity === 'error')
  const warnings = result.issues.filter((i) => i.severity === 'warning')
  const lines: string[] = [
    '# 草稿契约检查',
    '',
    `检查时间: ${formatLocalDateTime()}`,
    `草稿目录: ${result.drafts_dir}`,
    `文章数: ${result.articles.length}`,
    `错误: ${errors.length} | 警告: ${warnings.length}`,
    '',
  ]

  if (result.issues.length === 0) {
    lines.push('全部通过。')
  } else {
    lines.push('## 问题', '')
    for (const issue of result.issues) {
      const slug = issue.slug || '(全局)'
      lines.push(`- [${issue.severity}] \`${slug}\` ${issue.code}: ${issue.message}`)
    }
  }
  lines.push('')
  return lines.join('\n')
}
