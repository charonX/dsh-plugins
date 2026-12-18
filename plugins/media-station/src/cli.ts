#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import type { StylePack } from './shared/styles.js'
import { renderCards } from './styles/cardsRender.js'
import { validateCards } from './styles/cardsValidate.js'
import { lintStylesDir } from './styles/styleLint.js'
import { StyleStore } from './styles/styleStore.js'
import { validateWechatHtml } from './styles/wechatValidate.js'
import { renderDraftLintMarkdown, runDraftLint } from './vault/draftLint.js'
import {
  archiveInbox,
  listInbox,
  renderArchiveText,
  renderInboxListText,
} from './vault/inboxTriage.js'
import { renderRawLedgerMarkdown, runRawLedger } from './vault/rawLedger.js'
import {
  assembleTopic,
  renderAssembleMarkdown,
  resolveSafeAssembleOutPath,
} from './vault/wikiAssemble.js'
import { runLintAnalysis, writeHealthReport } from './vault/wikiLint.js'
import {
  VALID_SEARCH_SCOPES,
  searchVault,
  type SearchScope,
} from './vault/wikiSearch.js'

function printUsage(): void {
  process.stdout.write(
    [
      'dsh-media-station CLI',
      '',
      'Subcommands:',
      '  wiki-lint        [--root <dir>] [--wiki-dir <dir>] [--output <dir>] [--threshold <n>] [--sync-index] [--json] [--write-report] [--strict]',
      '  wiki-search      <query> [--root <dir>] [--scope all|wiki|me|raw|outputs|inbox|memory] [--limit <n>] [--json]',
      '  wiki-assemble    <topic> [--root <dir>] [--limit <n>] [--out <path>] [--json]',
      '  draft-lint       [--root <dir>] [--json] [--output <path>]',
      '  inbox-triage     [--root <dir>] [--list] [--archive <names...>] [--archive-before <YYYY-MM-DD>] [--exclude-channel <ch>] [--dest articles|clips] [--dry-run] [--json]',
      '  raw-ledger       [--root <dir>] [--json] [--output <path>]',
      '  style-lint       [--root <dir>] [--styles-dir <dir>] [--json]',
      '  wechat-validate  <file.html> [--no-leaf] [--json]',
      '  cards-render     <dir|index.html> [--out <dir>] [--theme <palette>] [--style <styleId>] [--root <vaultRoot>] [--only id,id] [--update-html] [--json]',
      '  cards-validate   <dir|index.html> [--style <styleId>] [--root <vaultRoot>] [--json]',
      '',
    ].join('\n'),
  )
}

function nextArg(args: string[], index: number, flag: string): string {
  const val = args[index + 1]
  if (val === undefined || val.startsWith('--')) {
    throw new Error(`Missing value for ${flag}`)
  }
  return val
}

function parseIntArg(raw: string, flag: string): number {
  const num = Number.parseInt(raw, 10)
  if (!Number.isFinite(num) || num < 0) {
    throw new Error(`Invalid integer for ${flag}: ${raw}`)
  }
  return num
}

function resolveOutputPath(rootDir: string, outArg: string): string {
  return isAbsolute(outArg) ? resolve(outArg) : resolve(join(rootDir, outArg))
}

function runWikiLintCli(args: string[]): number {
  let rootDir: string | null = null
  let wikiDirArg: string | null = null
  let outputDirArg: string | null = null
  let threshold = 2
  let syncIndex = false
  let jsonFlag = false
  let writeReport = false
  let strict = false

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!
    if (arg === '--root') {
      rootDir = nextArg(args, i, arg)
      i += 1
    } else if (arg === '--wiki-dir') {
      wikiDirArg = nextArg(args, i, arg)
      i += 1
    } else if (arg === '--output') {
      outputDirArg = nextArg(args, i, arg)
      i += 1
    } else if (arg === '--threshold') {
      threshold = parseIntArg(nextArg(args, i, arg), arg)
      i += 1
    } else if (arg === '--sync-index') {
      syncIndex = true
    } else if (arg === '--json') {
      jsonFlag = true
    } else if (arg === '--write-report') {
      writeReport = true
    } else if (arg === '--strict') {
      strict = true
    } else if (arg === '--help' || arg === '-h') {
      printUsage()
      return 0
    } else {
      throw new Error(`Unknown option for wiki-lint: ${arg}`)
    }
  }

  const wikiDir = wikiDirArg
    ? resolve(wikiDirArg)
    : resolve(join(rootDir ?? '.', '20_Wiki'))
  const outputDir = outputDirArg
    ? resolve(outputDirArg)
    : resolve(join(rootDir ?? dirname(wikiDir), '30_Outputs', 'health'))

  if (!existsSync(wikiDir)) {
    process.stderr.write(`错误: Wiki 目录不存在: ${wikiDir}\n`)
    return 1
  }

  const result = runLintAnalysis(wikiDir, {
    isolatedThreshold: threshold,
    syncIndex,
  })

  if (jsonFlag) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    if (!writeReport) return 0
  }

  const reportFile = writeHealthReport(result, outputDir)
  const sc = result.severityCounts
  process.stdout.write(`扫描 ${result.totalPages} 个页面，报告已保存: ${reportFile}\n`)
  if (result.syncedFiles.length > 0) {
    process.stdout.write(`已同步索引: ${result.syncedFiles.join(', ')}\n`)
  }
  process.stdout.write(
    `检查结果: ${sc.error ?? 0} 个错误, ${sc.warning ?? 0} 个警告, ${sc.info ?? 0} 个提示\n`,
  )

  if ((sc.error ?? 0) > 0 || (strict && (sc.warning ?? 0) > 0)) {
    return 1
  }
  return 0
}

function runWikiSearchCli(args: string[]): number {
  let root = '.'
  let scope: SearchScope = 'all'
  let limit = 20
  let jsonFlag = false
  const positional: string[] = []

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!
    if (arg === '--root') {
      root = nextArg(args, i, arg)
      i += 1
    } else if (arg === '--scope') {
      const val = nextArg(args, i, arg) as SearchScope
      if (!VALID_SEARCH_SCOPES.has(val)) {
        throw new Error(`Invalid scope: ${val}`)
      }
      scope = val
      i += 1
    } else if (arg === '--limit') {
      limit = parseIntArg(nextArg(args, i, arg), arg)
      i += 1
    } else if (arg === '--json') {
      jsonFlag = true
    } else if (arg === '--help' || arg === '-h') {
      printUsage()
      return 0
    } else if (arg.startsWith('--')) {
      throw new Error(`Unknown option for wiki-search: ${arg}`)
    } else {
      positional.push(arg)
    }
  }

  const query = positional.join(' ').trim()
  if (!query) {
    throw new Error('wiki-search requires a <query> argument')
  }

  const res = searchVault(root, query, scope, limit)
  if (jsonFlag) {
    process.stdout.write(`${JSON.stringify(res, null, 2)}\n`)
    return 0
  }

  const modeLabels: Record<'both' | 'keyword' | 'graph', string> = {
    both: '关键词+图谱',
    keyword: '关键词',
    graph: '图谱扩展',
  }
  process.stdout.write(`检索 "${res.query}" (scope=${res.scope}) — 命中 ${res.totalHits} 条：\n\n`)
  res.results.forEach((item, index) => {
    const num = String(index + 1).padStart(2, ' ')
    process.stdout.write(
      `${num}. [${item.layer}] ${item.title}  (${item.path})  score=${item.score} [${modeLabels[item.matchMode]}]\n`,
    )
    if (item.snippet) {
      process.stdout.write(`    ${item.snippet}\n`)
    }
  })
  return 0
}

function runWikiAssembleCli(args: string[]): number {
  let root = '.'
  let limit = 24
  let outArg: string | null = null
  let jsonFlag = false
  const positional: string[] = []

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!
    if (arg === '--root') {
      root = nextArg(args, i, arg)
      i += 1
    } else if (arg === '--limit') {
      limit = parseIntArg(nextArg(args, i, arg), arg)
      i += 1
    } else if (arg === '--out') {
      outArg = nextArg(args, i, arg)
      i += 1
    } else if (arg === '--json') {
      jsonFlag = true
    } else if (arg === '--help' || arg === '-h') {
      printUsage()
      return 0
    } else if (arg.startsWith('--')) {
      throw new Error(`Unknown option for wiki-assemble: ${arg}`)
    } else {
      positional.push(arg)
    }
  }

  const topic = positional.join(' ').trim()
  if (!topic) {
    throw new Error('wiki-assemble requires a <topic> argument')
  }

  const res = assembleTopic(root, topic, limit)
  if (jsonFlag) {
    process.stdout.write(`${JSON.stringify(res, null, 2)}\n`)
    return 0
  }

  const md = renderAssembleMarkdown(res.topic, res.buckets, res.assessment)
  if (outArg) {
    const outPath = resolveSafeAssembleOutPath(root, outArg)
    mkdirSync(dirname(outPath), { recursive: true })
    writeFileSync(outPath, md, 'utf-8')
    process.stdout.write(`装配单已写入: ${outPath}\n`)
  } else {
    process.stdout.write(md)
  }
  return 0
}

function runDraftLintCli(args: string[]): number {
  let root = '.'
  let jsonFlag = false
  let outputArg: string | null = null

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!
    if (arg === '--root') {
      root = nextArg(args, i, arg)
      i += 1
    } else if (arg === '--json') {
      jsonFlag = true
    } else if (arg === '--output') {
      outputArg = nextArg(args, i, arg)
      i += 1
    } else if (arg === '--help' || arg === '-h') {
      printUsage()
      return 0
    } else {
      throw new Error(`Unknown option for draft-lint: ${arg}`)
    }
  }

  const vaultRoot = resolve(root)
  const result = runDraftLint(vaultRoot)

  if (jsonFlag) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    return 0
  }

  const md = renderDraftLintMarkdown(result)
  if (outputArg) {
    const outPath = resolveOutputPath(vaultRoot, outputArg)
    mkdirSync(dirname(outPath), { recursive: true })
    writeFileSync(outPath, md, 'utf-8')
    process.stdout.write(`草稿契约检查报告已写入: ${outPath}\n`)
  } else {
    process.stdout.write(md)
  }

  const errors = result.issues.filter((i) => i.severity === 'error')
  return errors.length > 0 ? 1 : 0
}

function runInboxTriageCli(args: string[]): number {
  let root = '.'
  let listFlag = false
  const archiveNames: string[] = []
  let archiveBefore: string | undefined
  const excludeChannels: string[] = []
  let dest: 'articles' | 'clips' = 'articles'
  let dryRun = false
  let jsonFlag = false

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!
    if (arg === '--root') {
      root = nextArg(args, i, arg)
      i += 1
    } else if (arg === '--list') {
      listFlag = true
    } else if (arg === '--archive') {
      let j = i + 1
      while (j < args.length && !args[j]!.startsWith('--')) {
        archiveNames.push(args[j]!)
        j += 1
      }
      if (archiveNames.length === 0) {
        throw new Error('Missing file names for --archive')
      }
      i = j - 1
    } else if (arg === '--archive-before') {
      archiveBefore = nextArg(args, i, arg)
      i += 1
    } else if (arg === '--exclude-channel') {
      excludeChannels.push(nextArg(args, i, arg))
      i += 1
    } else if (arg === '--dest') {
      const val = nextArg(args, i, arg)
      if (val !== 'articles' && val !== 'clips') {
        throw new Error(`Invalid --dest value: ${val}`)
      }
      dest = val
      i += 1
    } else if (arg === '--dry-run') {
      dryRun = true
    } else if (arg === '--json') {
      jsonFlag = true
    } else if (arg === '--help' || arg === '-h') {
      printUsage()
      return 0
    } else {
      throw new Error(`Unknown option for inbox-triage: ${arg}`)
    }
  }

  if (listFlag || (archiveNames.length === 0 && !archiveBefore)) {
    const listed = listInbox(root)
    if (jsonFlag) {
      process.stdout.write(`${JSON.stringify(listed, null, 2)}\n`)
    } else {
      process.stdout.write(renderInboxListText(listed))
    }
    return 0
  }

  const res = archiveInbox(root, {
    names: archiveNames.length > 0 ? archiveNames : undefined,
    archiveBefore,
    excludeChannels,
    destSubdir: dest,
    dryRun,
  })
  if (jsonFlag) {
    process.stdout.write(`${JSON.stringify(res, null, 2)}\n`)
  } else {
    process.stdout.write(renderArchiveText(res))
  }
  return 0
}

function runRawLedgerCli(args: string[]): number {
  let root = '.'
  let jsonFlag = false
  let outputArg: string | null = null

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!
    if (arg === '--root') {
      root = nextArg(args, i, arg)
      i += 1
    } else if (arg === '--json') {
      jsonFlag = true
    } else if (arg === '--output') {
      outputArg = nextArg(args, i, arg)
      i += 1
    } else if (arg === '--help' || arg === '-h') {
      printUsage()
      return 0
    } else {
      throw new Error(`Unknown option for raw-ledger: ${arg}`)
    }
  }

  const vaultRoot = resolve(root)
  const result = runRawLedger(vaultRoot)

  if (jsonFlag) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    return 0
  }

  const md = renderRawLedgerMarkdown(result)
  if (outputArg) {
    const outPath = resolveOutputPath(vaultRoot, outputArg)
    mkdirSync(dirname(outPath), { recursive: true })
    writeFileSync(outPath, md, 'utf-8')
    process.stdout.write(`原始资料台账已写入: ${outPath}\n`)
  } else {
    process.stdout.write(md)
  }
  return 0
}

function runStyleLintCli(args: string[]): number {
  let root = '.'
  let stylesDir: string | undefined
  let jsonFlag = false

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!
    if (arg === '--root') {
      root = nextArg(args, i, arg)
      i += 1
    } else if (arg === '--styles-dir') {
      stylesDir = nextArg(args, i, arg)
      i += 1
    } else if (arg === '--json') {
      jsonFlag = true
    } else if (arg === '--help' || arg === '-h') {
      printUsage()
      return 0
    } else {
      throw new Error(`Unknown option for style-lint: ${arg}`)
    }
  }

  const res = lintStylesDir(root, stylesDir)
  if (jsonFlag) {
    process.stdout.write(`${JSON.stringify(res, null, 2)}\n`)
    return res.ok ? 0 : 1
  }
  for (const item of res.styles) {
    process.stdout.write(`${item.ok ? 'PASS' : 'FAIL'} ${item.id} (${item.dir})\n`)
    for (const err of item.errors) process.stdout.write(`  ERROR: ${err}\n`)
    for (const warn of item.warnings) process.stdout.write(`  WARN: ${warn}\n`)
  }
  process.stdout.write(`style-lint: ${res.passed}/${res.total} passed\n`)
  return res.ok ? 0 : 1
}

function runWechatValidateCli(args: string[]): number {
  let target: string | null = null
  let requireSpanLeaf = true
  let jsonFlag = false

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!
    if (arg === '--no-leaf') {
      requireSpanLeaf = false
    } else if (arg === '--json') {
      jsonFlag = true
    } else if (arg === '--help' || arg === '-h') {
      printUsage()
      return 0
    } else if (arg.startsWith('--')) {
      throw new Error(`Unknown option for wechat-validate: ${arg}`)
    } else {
      target = arg
    }
  }

  if (!target) {
    throw new Error('wechat-validate requires <file.html>')
  }
  const abs = resolve(target)
  const html = readFileSync(abs, 'utf8')
  const res = validateWechatHtml(html, { requireSpanLeaf })
  if (jsonFlag) {
    process.stdout.write(`${JSON.stringify(res, null, 2)}\n`)
    return res.ok ? 0 : 1
  }
  for (const f of res.findings) {
    process.stdout.write(`[${f.severity.toUpperCase()}] ${f.code}: ${f.message}${f.snippet ? ` (${f.snippet})` : ''}\n`)
  }
  process.stdout.write(`${res.ok ? 'PASS' : 'FAIL'} wechat-validate (errors=${res.errors}, warnings=${res.warnings}, spanLeaf=${res.spanLeafCount})\n`)
  return res.ok ? 0 : 1
}

function resolveOptionalStylePack(rootDir: string, styleId?: string): StylePack | undefined {
  if (!styleId) return undefined
  const store = new StyleStore(() => resolve(rootDir), '/dsh-media-station')
  return store.getStylePack(styleId)
}

async function runCardsRenderCli(args: string[]): Promise<number> {
  let target: string | null = null
  let outDir: string | undefined
  let theme: string | undefined
  let styleId: string | undefined
  let root = '.'
  let only: string[] | undefined
  let updateHtml = false
  let jsonFlag = false

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!
    if (arg === '--out') {
      outDir = nextArg(args, i, arg)
      i += 1
    } else if (arg === '--theme') {
      theme = nextArg(args, i, arg)
      i += 1
    } else if (arg === '--style') {
      styleId = nextArg(args, i, arg)
      i += 1
    } else if (arg === '--root') {
      root = nextArg(args, i, arg)
      i += 1
    } else if (arg === '--only') {
      only = nextArg(args, i, arg).split(',').map((s) => s.trim()).filter(Boolean)
      i += 1
    } else if (arg === '--update-html') {
      updateHtml = true
    } else if (arg === '--json') {
      jsonFlag = true
    } else if (arg === '--help' || arg === '-h') {
      printUsage()
      return 0
    } else if (arg.startsWith('--')) {
      throw new Error(`Unknown option for cards-render: ${arg}`)
    } else {
      target = arg
    }
  }

  if (!target) {
    throw new Error('cards-render requires <dir|index.html>')
  }

  const stylePack = resolveOptionalStylePack(root, styleId)
  const res = await renderCards({
    targetPath: target,
    outDir,
    theme,
    stylePack,
    only,
    updateHtml,
  })
  if (jsonFlag) {
    process.stdout.write(`${JSON.stringify(res, null, 2)}\n`)
    return res.ok ? 0 : 1
  }
  for (const img of res.images) {
    process.stdout.write(`${img.fileName}  ${img.width}x${img.height}\n`)
  }
  if (res.pairPreviewPath) {
    process.stdout.write(`wechat-cover-pair-preview.png\n`)
  }
  for (const p of res.problems) {
    process.stderr.write(`ERROR: ${p}\n`)
  }
  process.stdout.write(`${res.ok ? 'PASS' : 'FAIL'} cards-render -> ${res.outDir}\n`)
  return res.ok ? 0 : 1
}

async function runCardsValidateCli(args: string[]): Promise<number> {
  let target: string | null = null
  let styleId: string | undefined
  let root = '.'
  let jsonFlag = false

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!
    if (arg === '--style') {
      styleId = nextArg(args, i, arg)
      i += 1
    } else if (arg === '--root') {
      root = nextArg(args, i, arg)
      i += 1
    } else if (arg === '--json') {
      jsonFlag = true
    } else if (arg === '--help' || arg === '-h') {
      printUsage()
      return 0
    } else if (arg.startsWith('--')) {
      throw new Error(`Unknown option for cards-validate: ${arg}`)
    } else {
      target = arg
    }
  }

  if (!target) {
    throw new Error('cards-validate requires <dir|index.html>')
  }
  const stylePack = resolveOptionalStylePack(root, styleId)
  const res = await validateCards({ targetPath: target, stylePack })
  if (jsonFlag) {
    process.stdout.write(`${JSON.stringify(res, null, 2)}\n`)
    return res.ok ? 0 : 1
  }
  for (const f of res.findings) {
    process.stdout.write(`[${f.severity}] ${f.posterId} ${f.rule}: ${f.message}\n`)
  }
  process.stdout.write(`${res.ok ? 'PASS' : 'FAIL'} cards-validate (checked=${res.checkedCount}, fail=${res.failCount}, warn=${res.warnCount})\n`)
  return res.ok ? 0 : 1
}

export function runCli(argv: string[]): number {
  const [subcommand, ...rest] = argv
  if (!subcommand || subcommand === '--help' || subcommand === '-h') {
    printUsage()
    return 0
  }

  try {
    if (subcommand === 'wiki-lint') return runWikiLintCli(rest)
    if (subcommand === 'wiki-search') return runWikiSearchCli(rest)
    if (subcommand === 'wiki-assemble') return runWikiAssembleCli(rest)
    if (subcommand === 'draft-lint') return runDraftLintCli(rest)
    if (subcommand === 'inbox-triage') return runInboxTriageCli(rest)
    if (subcommand === 'raw-ledger') return runRawLedgerCli(rest)
    if (subcommand === 'style-lint') return runStyleLintCli(rest)
    if (subcommand === 'wechat-validate') return runWechatValidateCli(rest)
    process.stderr.write(`Unknown subcommand: ${subcommand}\n`)
    printUsage()
    return 1
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    process.stderr.write(`${message}\n`)
    return 1
  }
}

export async function runCliAsync(argv: string[]): Promise<number> {
  const [subcommand, ...rest] = argv
  if (subcommand === 'cards-render') {
    try {
      return await runCardsRenderCli(rest)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      process.stderr.write(`${message}\n`)
      return 1
    }
  }
  if (subcommand === 'cards-validate') {
    try {
      return await runCardsValidateCli(rest)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      process.stderr.write(`${message}\n`)
      return 1
    }
  }
  return runCli(argv)
}

const isEntrypoint = process.argv[1] !== undefined
  && (process.argv[1].endsWith('/cli.js') || process.argv[1].endsWith('/cli.ts'))

if (isEntrypoint) {
  void runCliAsync(process.argv.slice(2)).then((code) => {
    process.exitCode = code
  })
}
