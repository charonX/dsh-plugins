/**
 * One-shot Playbook -> Flow manifest compiler with SHA-256 caching.
 *
 * A manifest is only the routing identity of a playbook (id/name/when/body).
 * Step order, failure handling and skill loading are the owner session's job:
 * the compiler never parses them, so the playbook prose cannot drift away from
 * what actually executes.
 */
import { createHash } from 'node:crypto'
import { parse as parseYaml } from 'yaml'
import {
  flowDefSchema,
  validateFlows,
  type FlowDef,
} from './flow-ir.ts'

export interface CompilePlaybookInput {
  readonly kind: 'skill' | 'file'
  readonly ref: string
  readonly content: string
  readonly flowId?: string
  readonly existingFlow?: FlowDef
  readonly now?: number
}

export type PlaybookCompileMethod = 'cache' | 'frontmatter' | 'markdown'

export interface CompilePlaybookResult {
  readonly flow: FlowDef
  readonly cacheHit: boolean
  readonly method: PlaybookCompileMethod
}

export function hashPlaybookContent(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex')
}

interface ParsedFrontmatter {
  readonly meta: Record<string, unknown>
  readonly body: string
}

function splitFrontmatter(markdown: string): ParsedFrontmatter {
  const trimmed = markdown.trimStart()
  if (!trimmed.startsWith('---')) {
    return { meta: {}, body: markdown }
  }
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(trimmed)
  if (match === null) {
    return { meta: {}, body: markdown }
  }
  try {
    const parsed = parseYaml(match[1] ?? '')
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { meta: parsed as Record<string, unknown>, body: match[2] ?? '' }
    }
  } catch {
    // Malformed frontmatter falls back to the plain Markdown body.
  }
  return { meta: {}, body: match[2] ?? '' }
}

function slugifyId(raw: string, fallback: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return cleaned === '' ? fallback : cleaned
}

function extractTitleFromMarkdown(body: string, fallback: string): string {
  for (const line of body.split(/\r?\n/)) {
    const heading = /^#{1,3}\s+(.+)$/.exec(line.trim())
    if (heading?.[1] !== undefined) {
      return heading[1].replace(/[`*_#]/g, '').trim().slice(0, 60) || fallback
    }
  }
  return fallback
}

function metaString(meta: Record<string, unknown>, key: string): string | undefined {
  const value = meta[key]
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

/**
 * Compile a Playbook Markdown or Skill file into a cached Flow manifest.
 * Returns immediately on `source.hash` match.
 */
export async function compilePlaybookToFlow(input: CompilePlaybookInput): Promise<CompilePlaybookResult> {
  const now = input.now ?? Date.now()
  const hash = hashPlaybookContent(input.content)
  if (input.existingFlow?.source?.hash === hash) {
    return { flow: input.existingFlow, cacheHit: true, method: 'cache' }
  }

  const { meta, body } = splitFrontmatter(input.content)
  const refBase = input.ref.split('/').pop()?.replace(/\.md$/i, '') || 'playbook'
  const name = metaString(meta, 'name')?.slice(0, 60)
    ?? extractTitleFromMarkdown(body, refBase)
  const when = metaString(meta, 'when')
    ?? metaString(meta, 'description')
    ?? `${name} 相关任务`
  const id = metaString(meta, 'id') !== undefined
    ? slugifyId(metaString(meta, 'id')!, input.flowId ?? refBase)
    : input.flowId ?? slugifyId(refBase, 'playbook')

  const flow = flowDefSchema.parse({
    id,
    name,
    enabled: input.existingFlow?.enabled ?? true,
    when,
    body: body.trim(),
    source: { kind: input.kind, ref: input.ref, hash, compiledAt: now },
    createdAt: input.existingFlow?.createdAt ?? now,
    updatedAt: now,
  })
  validateFlows([flow])
  return { flow, cacheHit: false, method: metaString(meta, 'id') !== undefined ? 'frontmatter' : 'markdown' }
}
