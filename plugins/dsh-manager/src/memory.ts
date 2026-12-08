import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { ApprovalOutcome, ApprovalService } from '@deepseek-ai/dsh-user-approval'
import { getOptionalService } from './optional-service.ts'
import type { CoreMemoryView } from './wire-types.ts'

export const DEFAULT_MEMORY_BUDGET_BYTES = 12_288

interface SystemPromptServiceLike {
  section(section: {
    readonly name: string
    readonly order: number
    readonly text: string | ((context: { readonly agent?: Agent }) => string)
    readonly interpolate?: boolean
  }): () => void
  context(contextDef: {
    readonly name: string
    readonly order: number
    readonly text: string | ((context: { readonly agent?: Agent }) => string)
    readonly interpolate?: boolean
    readonly required?: boolean
  }): () => void
}

export function truncateUtf8WithMarker(text: string, maxBytes: number): { readonly content: string; readonly bytes: number; readonly truncated: boolean } {
  const safeMax = Math.max(0, maxBytes)
  const totalBytes = Buffer.byteLength(text, 'utf8')
  if (totalBytes <= safeMax) {
    return { content: text, bytes: totalBytes, truncated: false }
  }
  const marker = `\n[steward-memory: truncated at ${safeMax} bytes]`
  const markerBytes = Buffer.byteLength(marker, 'utf8')
  if (safeMax <= markerBytes) {
    const fallback = Buffer.from(marker, 'utf8').subarray(0, safeMax).toString('utf8').replace(/\uFFFD$/u, '')
    return { content: fallback, bytes: Buffer.byteLength(fallback, 'utf8'), truncated: true }
  }
  const sliceBytes = safeMax - markerBytes
  const clipped = Buffer.from(text, 'utf8').subarray(0, sliceBytes).toString('utf8').replace(/\uFFFD$/u, '')
  const content = `${clipped}${marker}`
  return { content, bytes: Buffer.byteLength(content, 'utf8'), truncated: true }
}

function safeSlug(raw: string, label: string): string {
  const cleaned = raw.trim().replace(/\.md$/i, '')
  if (cleaned === '' || cleaned.includes('/') || cleaned.includes('\\') || cleaned.includes('..') || cleaned.includes('\0')) {
    throw new Error(`Invalid ${label}: ${raw}`)
  }
  return cleaned
}

function safeMonth(raw?: string): string {
  if (raw === undefined || raw.trim() === '') {
    const now = new Date()
    const year = String(now.getFullYear())
    const month = String(now.getMonth() + 1).padStart(2, '0')
    return `${year}-${month}`
  }
  const trimmed = raw.trim()
  if (!/^\d{4}-\d{2}$/.test(trimmed)) {
    throw new Error(`Invalid log month (expected YYYY-MM): ${raw}`)
  }
  return trimmed
}

function atomicWriteUtf8(targetPath: string, content: string): void {
  mkdirSync(dirname(targetPath), { recursive: true })
  const tempPath = `${targetPath}.${process.pid}.${Date.now()}.${randomUUID()}.tmp`
  writeFileSync(tempPath, content, 'utf8')
  renameSync(tempPath, targetPath)
}

function listMarkdownSlugs(dirPath: string): string[] {
  if (!existsSync(dirPath)) return []
  return readdirSync(dirPath, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.md'))
    .map(entry => entry.name.slice(0, -3))
    .sort()
}

export class StewardMemoryStore {
  readonly memoryDir: string
  readonly corePath: string
  readonly topicsDir: string
  readonly logDir: string

  constructor(
    private readonly homeRepoRoot: string,
    private readonly budgetBytes = DEFAULT_MEMORY_BUDGET_BYTES,
    private readonly requireCoreApproval = true,
  ) {
    this.memoryDir = resolve(homeRepoRoot, 'memory')
    this.corePath = join(this.memoryDir, 'MEMORY.md')
    this.topicsDir = join(this.memoryDir, 'topics')
    this.logDir = join(this.memoryDir, 'log')
  }

  readCoreView(): CoreMemoryView {
    const raw = existsSync(this.corePath) ? readFileSync(this.corePath, 'utf8') : ''
    const { content, bytes, truncated } = truncateUtf8WithMarker(raw, this.budgetBytes)
    return {
      path: this.corePath,
      content,
      bytes,
      truncated,
      topics: listMarkdownSlugs(this.topicsDir),
      logs: listMarkdownSlugs(this.logDir),
    }
  }

  readFile(input: { readonly target: 'core' | 'topic' | 'log'; readonly topic?: string; readonly month?: string }): { readonly file: string; readonly exists: boolean; readonly content: string } {
    const targetPath = this.resolveTargetPath(input)
    const rel = targetPath.slice(this.memoryDir.length + 1)
    if (!existsSync(targetPath)) {
      return { file: rel, exists: false, content: '' }
    }
    return { file: rel, exists: true, content: readFileSync(targetPath, 'utf8') }
  }

  search(query: string, limit = 20): Array<{ readonly file: string; readonly line: number; readonly text: string }> {
    const needle = query.trim().toLowerCase()
    if (needle === '') return []
    const files: Array<{ readonly rel: string; readonly abs: string }> = []
    if (existsSync(this.corePath)) files.push({ rel: 'MEMORY.md', abs: this.corePath })
    for (const slug of listMarkdownSlugs(this.topicsDir)) {
      files.push({ rel: `topics/${slug}.md`, abs: join(this.topicsDir, `${slug}.md`) })
    }
    for (const month of listMarkdownSlugs(this.logDir).reverse()) {
      files.push({ rel: `log/${month}.md`, abs: join(this.logDir, `${month}.md`) })
    }
    const matches: Array<{ readonly file: string; readonly line: number; readonly text: string }> = []
    for (const entry of files) {
      const lines = readFileSync(entry.abs, 'utf8').split(/\r?\n/)
      for (let idx = 0; idx < lines.length; idx += 1) {
        const lineText = lines[idx] ?? ''
        if (!lineText.toLowerCase().includes(needle)) continue
        matches.push({ file: entry.rel, line: idx + 1, text: lineText })
        if (matches.length >= limit) return matches
      }
    }
    return matches
  }

  async write(
    ctx: Context,
    input: {
      readonly target: 'core' | 'topic' | 'log'
      readonly content: string
      readonly mode?: 'replace' | 'append'
      readonly topic?: string
      readonly month?: string
      readonly reason?: string
    },
    exec: { readonly agent?: Agent; readonly callId?: unknown; readonly signal?: AbortSignal },
  ): Promise<{ readonly written: boolean; readonly file: string; readonly outcome?: ApprovalOutcome }> {
    const targetPath = this.resolveTargetPath(input)
    const rel = targetPath.slice(this.memoryDir.length + 1)
    const writeMode = input.target === 'log' ? 'append' : (input.mode ?? 'replace')

    if (input.target === 'core' && this.requireCoreApproval) {
      const approval = getOptionalService<ApprovalService>(ctx, 'approval')
      if (approval === undefined || exec.agent === undefined) {
        return { written: false, file: rel, outcome: 'unavailable' }
      }
      const prev = existsSync(targetPath) ? readFileSync(targetPath, 'utf8') : ''
      const preview = writeMode === 'append' ? input.content : `${input.content.slice(0, 300)}`
      const summary = input.reason?.trim()
        ? `${input.reason.trim()} (${prev.length} -> ${preview.length} chars preview: ${preview})`
        : `Update home-repos/memory/MEMORY.md: ${preview}`
      const outcome = await approval.request({
        agent: exec.agent,
        toolName: 'steward_memory_write',
        ...(exec.callId === undefined ? {} : { callId: exec.callId as never }),
        reason: summary,
        ...(exec.signal === undefined ? {} : { signal: exec.signal }),
      })
      if (outcome !== 'allowed-once') {
        return { written: false, file: rel, outcome }
      }
    }

    if (writeMode === 'append') {
      const existing = existsSync(targetPath) ? readFileSync(targetPath, 'utf8') : ''
      const sep = existing === '' || existing.endsWith('\n') ? '' : '\n'
      const body = input.target === 'log'
        ? `${existing}${sep}- [${new Date().toISOString()}] ${input.content.trim()}\n`
        : `${existing}${sep}${input.content.trimEnd()}\n`
      atomicWriteUtf8(targetPath, body)
    } else {
      const body = input.content.endsWith('\n') ? input.content : `${input.content}\n`
      atomicWriteUtf8(targetPath, body)
    }

    return { written: true, file: rel, ...(input.target === 'core' ? { outcome: 'allowed-once' as const } : {}) }
  }

  private resolveTargetPath(input: { readonly target: 'core' | 'topic' | 'log'; readonly topic?: string | undefined; readonly month?: string | undefined }): string {
    if (input.target === 'core') return this.corePath
    if (input.target === 'topic') {
      if (input.topic === undefined) throw new Error('topic name is required for target="topic"')
      const slug = safeSlug(input.topic, 'topic')
      return join(this.topicsDir, `${slug}.md`)
    }
    const month = safeMonth(input.month)
    return join(this.logDir, `${month}.md`)
  }
}

export function registerStewardMemoryPrompts(
  ctx: Context,
  store: StewardMemoryStore,
  getMainSessionId: () => string | undefined,
): void {
  ctx.inject(['systemPrompt'], (promptCtx) => {
    const systemPrompt = promptCtx.get('systemPrompt') as SystemPromptServiceLike | undefined
    if (systemPrompt === undefined) return
    const disposeSection = systemPrompt.section({
      name: 'steward:role',
      order: 650,
      interpolate: false,
      text: (assembleCtx) => {
        const mainId = getMainSessionId()
        if (mainId === undefined || assembleCtx.agent?.id !== mainId) return ''
        return [
          'You are the persistent Steward Main Session bound to the home-repos workspace.',
          '- Use `subagent` for lightweight research, read-only audits, and small fixes.',
          '- Use `steward_spawn_session` to dispatch heavy coding or worktree-isolated tasks as independent Workspace Root Sessions (passing playbook paths and constraints in the prompt). Keep this main session clean of heavy code-edit churn.',
          '- Persist durable cross-session facts in `home-repos/memory/` via `steward_memory_write` (topics/log write directly; core MEMORY.md updates require user approval).',
        ].join('\n')
      },
    })
    const disposeContext = systemPrompt.context({
      name: 'steward:core-memory',
      order: 150,
      required: true,
      interpolate: false,
      text: (assembleCtx) => {
        const mainId = getMainSessionId()
        if (mainId === undefined || assembleCtx.agent?.id !== mainId) return ''
        const view = store.readCoreView()
        const topicIndex = view.topics.length > 0 ? `Topics: ${view.topics.join(', ')}` : 'Topics: (none)'
        const logIndex = view.logs.length > 0 ? `Logs: ${view.logs.join(', ')}` : 'Logs: (none)'
        return [
          '## Steward Long-Term Memory (home-repos/memory/MEMORY.md)',
          view.content.trim() === '' ? '(empty)' : view.content.trimEnd(),
          `${topicIndex} | ${logIndex}`,
        ].join('\n\n')
      },
    })
    promptCtx.effect(() => () => {
      disposeSection()
      disposeContext()
    }, 'dsh-manager: unregister steward memory prompts')
  })
}

export function createMemoryTools(
  ctx: Context,
  store: StewardMemoryStore,
  isMainSession: (agent: Agent | undefined) => boolean,
): readonly ToolDefinition[] {
  return [
    defineTool({
      name: 'steward_memory_read',
      description: 'Read Steward long-term memory from home-repos/memory/ (core MEMORY.md, a topic file, or a YYYY-MM log).',
      parameters: {
        target: { type: 'string', required: true, enum: ['core', 'topic', 'log'], description: 'Memory bucket to read.' },
        topic: { type: 'string', description: 'Topic slug when target="topic".' },
        month: { type: 'string', description: 'Month in YYYY-MM format when target="log" (defaults to current month).' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            file: { type: 'string', required: true },
            exists: { type: 'boolean', required: true },
            content: { type: 'string', required: true },
            topics: { type: 'array', items: { type: 'string' }, required: true },
            logs: { type: 'array', items: { type: 'string' }, required: true },
          },
        },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      isConcurrencySafe: () => true,
      async execute(args, exec) {
        if (!isMainSession(exec.agent)) {
          throw new Error('steward_memory_read is restricted to the Steward Main session')
        }
        const fileRes = store.readFile({
          target: args.target as 'core' | 'topic' | 'log',
          ...(args.topic === undefined ? {} : { topic: String(args.topic) }),
          ...(args.month === undefined ? {} : { month: String(args.month) }),
        })
        const view = store.readCoreView()
        return {
          ...fileRes,
          topics: view.topics,
          logs: view.logs,
        }
      },
      presentCall: args => ({ card: 'generic', title: 'steward_memory_read', rawInput: args }),
    }),
    defineTool({
      name: 'steward_memory_search',
      description: 'Search across home-repos/memory/ (MEMORY.md, topics/*.md, log/*.md) by keyword.',
      parameters: {
        query: { type: 'string', required: true, description: 'Case-insensitive keyword to search.' },
        limit: { type: 'integer', description: 'Max matching lines to return (default 20).' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            matches: {
              type: 'array',
              required: true,
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  file: { type: 'string', required: true },
                  line: { type: 'integer', required: true },
                  text: { type: 'string', required: true },
                },
              },
            },
          },
        },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      isConcurrencySafe: () => true,
      async execute(args, exec) {
        if (!isMainSession(exec.agent)) {
          throw new Error('steward_memory_search is restricted to the Steward Main session')
        }
        return {
          matches: store.search(String(args.query), typeof args.limit === 'number' ? args.limit : 20),
        }
      },
      presentCall: args => ({ card: 'generic', title: 'steward_memory_search', rawInput: args }),
    }),
    defineTool({
      name: 'steward_memory_write',
      description: 'Write or append to home-repos/memory/. Writing target="core" (MEMORY.md) triggers native userApproval unless disabled.',
      parameters: {
        target: { type: 'string', required: true, enum: ['core', 'topic', 'log'], description: 'Memory bucket to update.' },
        content: { type: 'string', required: true, description: 'Markdown content or log entry text.' },
        mode: { type: 'string', enum: ['replace', 'append'], description: 'Write mode for core/topic (defaults to replace; log always appends).' },
        topic: { type: 'string', description: 'Topic slug when target="topic".' },
        month: { type: 'string', description: 'Month YYYY-MM when target="log".' },
        reason: { type: 'string', description: 'Short explanation shown in approval prompt when updating core MEMORY.md.' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            written: { type: 'boolean', required: true },
            file: { type: 'string', required: true },
            outcome: { type: 'string' },
          },
        },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      async execute(args, exec) {
        if (!isMainSession(exec.agent)) {
          throw new Error('steward_memory_write is restricted to the Steward Main session')
        }
        return await store.write(ctx, {
          target: args.target as 'core' | 'topic' | 'log',
          content: String(args.content),
          ...(args.mode === undefined ? {} : { mode: args.mode as 'replace' | 'append' }),
          ...(args.topic === undefined ? {} : { topic: String(args.topic) }),
          ...(args.month === undefined ? {} : { month: String(args.month) }),
          ...(args.reason === undefined ? {} : { reason: String(args.reason) }),
        }, {
          ...(exec.agent === undefined ? {} : { agent: exec.agent }),
          ...(exec.callId === undefined ? {} : { callId: exec.callId }),
          signal: exec.signal,
        })
      },
      presentCall: args => ({ card: 'generic', title: 'steward_memory_write', rawInput: args }),
    }),
  ]
}
