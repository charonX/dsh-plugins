import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  statSync,
  unlinkSync,
} from 'node:fs'
import { basename, join, relative, resolve } from 'node:path'
import { compareCodepoint, extractFrontmatter } from './frontmatter.js'
import { runLintAnalysis } from './wikiLint.js'

const ASSET_DIR_RE = /\.\.\/assets\/([^/)\s"']+)\//g
const DATE_PREFIX_RE = /^(\d{4}-\d{2}-\d{2})-/
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

export interface InboxItem {
  name: string
  date: string
  channel: string
  sizeBytes: number
  sizeKb: number
  assets: string[]
}

export interface InboxListResult {
  inboxDir: string
  total: number
  items: InboxItem[]
}

export interface InboxArchiveAction {
  name: string
  status: 'archived' | 'dry-run' | 'skipped'
  destRel: string
  assets: string[]
}

export interface InboxTriageResult {
  dryRun: boolean
  destSubdir: 'articles' | 'clips'
  moved: number
  synced: boolean
  actions: InboxArchiveAction[]
}

export interface ArchiveInboxOptions {
  names?: string[]
  archiveBefore?: string
  excludeChannels?: string[]
  channels?: string[]
  destSubdir?: 'articles' | 'clips'
  dryRun?: boolean
}

function fileDate(fileName: string, fm: Record<string, unknown>): string {
  const m = DATE_PREFIX_RE.exec(fileName)
  if (m && m[1]) return m[1]
  for (const key of ['created', 'date', 'published'] as const) {
    const raw = fm[key]
    const val = raw !== null && raw !== undefined ? String(raw).trim() : ''
    if (DATE_RE.test(val)) return val
  }
  return ''
}

function findAssetDirs(mdPath: string): string[] {
  const text = readFileSync(mdPath, 'utf-8')
  const found = new Set<string>()
  for (const match of text.matchAll(ASSET_DIR_RE)) {
    if (match[1]) found.add(match[1])
  }
  return Array.from(found).sort(compareCodepoint)
}

function moveFileSafe(src: string, dst: string): void {
  try {
    renameSync(src, dst)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EXDEV') {
      copyFileSync(src, dst)
      unlinkSync(src)
    } else {
      throw err
    }
  }
}

function moveDirSafe(srcDir: string, dstDir: string): void {
  try {
    renameSync(srcDir, dstDir)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EXDEV') {
      mkdirSync(dstDir, { recursive: true })
      for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
        const s = join(srcDir, entry.name)
        const d = join(dstDir, entry.name)
        if (entry.isDirectory()) {
          moveDirSafe(s, d)
        } else {
          moveFileSafe(s, d)
        }
      }
      rmdirSync(srcDir)
    } else {
      throw err
    }
  }
}

export function listInbox(vaultRootInput: string): InboxListResult {
  const vaultRoot = resolve(vaultRootInput)
  const inboxDir = join(vaultRoot, '00_Inbox', 'To_Process')
  if (!existsSync(inboxDir) || !statSync(inboxDir).isDirectory()) {
    throw new Error('Inbox 目录不存在')
  }

  const files = readdirSync(inboxDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry) => entry.name)
    .sort(compareCodepoint)

  const items: InboxItem[] = files.map((name) => {
    const fullPath = join(inboxDir, name)
    const { frontmatter: fm } = extractFrontmatter(readFileSync(fullPath, 'utf-8'))
    const dt = fileDate(name, fm)
    const ch = fm.channel !== null && fm.channel !== undefined ? String(fm.channel).trim() : ''
    const sizeBytes = statSync(fullPath).size
    const sizeKb = Math.round((sizeBytes / 1024) * 10) / 10
    const assets = findAssetDirs(fullPath)
    return {
      name,
      date: dt || '未知日期',
      channel: ch || '-',
      sizeBytes,
      sizeKb,
      assets,
    }
  })

  return {
    inboxDir,
    total: items.length,
    items,
  }
}

export function renderInboxListText(result: InboxListResult): string {
  const lines = [`00_Inbox/To_Process 共 ${result.total} 篇：`]
  for (const item of result.items) {
    lines.push(
      `- ${item.name} | date=${item.date} | channel=${item.channel} | ${item.sizeKb.toFixed(1)}KB | assets=${item.assets.length}`,
    )
  }
  return `${lines.join('\n')}\n`
}

export function archiveInbox(vaultRootInput: string, options: ArchiveInboxOptions): InboxTriageResult {
  const vaultRoot = resolve(vaultRootInput)
  const inboxDir = join(vaultRoot, '00_Inbox', 'To_Process')
  const destSubdir = options.destSubdir ?? 'articles'
  const dryRun = options.dryRun ?? false

  const targets: string[] = []
  if (options.names && options.names.length > 0) {
    for (const name of options.names) {
      const cand = join(inboxDir, name)
      if (!existsSync(cand) || !statSync(cand).isFile()) {
        throw new Error(`错误: 文件不存在 ${cand}`)
      }
      targets.push(cand)
    }
  } else if (options.archiveBefore || (options.channels && options.channels.length > 0)) {
    if (options.archiveBefore && !DATE_RE.test(options.archiveBefore)) {
      throw new Error('错误: --archive-before 必须为 YYYY-MM-DD')
    }
    if (existsSync(inboxDir)) {
      const excluded = new Set((options.excludeChannels ?? []).map((c) => c.trim().toLowerCase()).filter(Boolean))
      const included = new Set((options.channels ?? []).map((c) => c.trim().toLowerCase()).filter(Boolean))
      const files = readdirSync(inboxDir, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
        .map((entry) => entry.name)
        .sort(compareCodepoint)

      for (const name of files) {
        const mdPath = join(inboxDir, name)
        const { frontmatter: fm } = extractFrontmatter(readFileSync(mdPath, 'utf-8'))
        const ch = fm.channel !== null && fm.channel !== undefined ? String(fm.channel).trim().toLowerCase() : ''
        if (excluded.has(ch)) continue
        if (included.size > 0 && !included.has(ch)) continue
        if (options.archiveBefore) {
          const dt = fileDate(name, fm)
          if (!dt || dt >= options.archiveBefore) continue
        }
        targets.push(mdPath)
      }
    }
  }

  const inboxAssets = join(vaultRoot, '00_Inbox', 'assets')
  const rawDir = join(vaultRoot, '10_Raw', destSubdir)
  const rawAssets = join(vaultRoot, '10_Raw', 'assets')
  if (!dryRun) {
    mkdirSync(rawDir, { recursive: true })
    mkdirSync(rawAssets, { recursive: true })
  }

  let moved = 0
  const actions: InboxArchiveAction[] = []

  for (const md of targets) {
    const mdName = basename(md)
    const destMd = join(rawDir, mdName)
    const destRel = relative(vaultRoot, destMd).replace(/\\/g, '/')
    const assetDirs = findAssetDirs(md)

    if (existsSync(destMd)) {
      actions.push({ name: mdName, status: 'skipped', destRel, assets: assetDirs })
      continue
    }

    if (dryRun) {
      actions.push({ name: mdName, status: 'dry-run', destRel, assets: assetDirs })
      moved += 1
      continue
    }

    for (const adirName of assetDirs) {
      const srcAdir = join(inboxAssets, adirName)
      const dstAdir = join(rawAssets, adirName)
      if (!existsSync(srcAdir) || !statSync(srcAdir).isDirectory()) continue
      if (existsSync(dstAdir)) {
        for (const item of readdirSync(srcAdir)) {
          const targetItem = join(dstAdir, item)
          if (!existsSync(targetItem)) {
            moveFileSafe(join(srcAdir, item), targetItem)
          }
        }
        if (readdirSync(srcAdir).length === 0) {
          rmdirSync(srcAdir)
        }
      } else {
        moveDirSafe(srcAdir, dstAdir)
      }
    }

    moveFileSafe(md, destMd)
    actions.push({ name: mdName, status: 'archived', destRel, assets: assetDirs })
    moved += 1
  }

  let synced = false
  if (!dryRun && moved > 0) {
    const wikiDir = join(vaultRoot, '20_Wiki')
    if (existsSync(wikiDir) && statSync(wikiDir).isDirectory()) {
      runLintAnalysis(wikiDir, { syncIndex: true })
      synced = true
    }
  }

  return {
    dryRun,
    destSubdir,
    moved,
    synced,
    actions,
  }
}

export function renderArchiveText(result: InboxTriageResult): string {
  const lines: string[] = []
  for (const act of result.actions) {
    if (act.status === 'skipped') {
      lines.push(`[SKIP] 目标已存在，避免覆盖: ${act.destRel}`)
    } else if (act.status === 'dry-run') {
      lines.push(`[DRY-RUN] ${act.name} -> ${act.destRel} (assets: ${JSON.stringify(act.assets)})`)
    } else {
      lines.push(`[ARCHIVED] ${act.name} -> 10_Raw/${result.destSubdir}/ (assets: ${act.assets.length})`)
    }
  }
  if (result.synced) {
    lines.push('[SYNC] 已刷新 20_Wiki/index.md 与 00_Home.md 统计')
  }
  lines.push(`完成：${result.dryRun ? '预计归档' : '已归档'} ${result.moved} 篇`)
  return `${lines.join('\n')}\n`
}
