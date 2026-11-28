/**
 * Thin delegation bridge from `dsh-manager` to `@charonx/dsh-external-agents`
 * via optional `ctx.get('externalAgents')` discovery.
 *
 * Keeps `dsh-manager` decoupled from third-party CLI spawning and stream parsing:
 * when `external-agents` is absent, `builtin` flows continue unaffected and
 * external kinds report unavailable cleanly without blocking startup or dispatch.
 */
import { AGENT_KINDS, type AgentKind, type AgentKindOption, type AgentSlashCommand } from '../flow/flow-ir.ts'
import type { ReportActivity, ReportActivityCategory } from './dispatch-core.ts'

/** External CLI backends (every `AgentKind` except the harness `builtin` session). */
export type ExternalAgentKind = Exclude<AgentKind, 'builtin'>

/** Normalized dispatch stream event consumed by `DshManagerExecutor`. */
export type CliStreamEvent =
  | { readonly type: 'init'; readonly externalSessionId: string }
  | { readonly type: 'progress'; readonly message: string; readonly activity?: ReportActivity }
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'text_delta'; readonly delta: string }
  | { readonly type: 'result'; readonly ok: boolean; readonly output: string; readonly externalSessionId?: string }

/** Minimal structural view of one catalog entry exposed by `external-agents`. */
export interface ExternalAgentCatalogEntry {
  readonly id: string
  readonly command?: string
  readonly available?: boolean
  readonly executablePath?: string
  readonly version?: string
  readonly reason?: string
  readonly commands?: readonly {
    readonly name?: unknown
    readonly description?: unknown
    readonly argumentHint?: unknown
  }[]
}

/** Minimal structural view of `ExternalTurnEvent` from `external-agents`. */
export type ExternalDelegatedEvent =
  | { readonly type: 'session'; readonly externalSessionId: string }
  | { readonly type: 'text_delta'; readonly delta: string }
  | { readonly type: 'text'; readonly text: string }
  | {
    readonly type: 'tool_start'
    readonly callId: string
    readonly name: string
    readonly arguments: string
    readonly toolName?: string
    readonly title?: string
    readonly kind?: string
  }
  | { readonly type: 'tool_progress'; readonly callId: string; readonly title?: string; readonly summary?: string }
  | { readonly type: 'tool_result'; readonly callId: string; readonly content: string; readonly isError: boolean }
  | { readonly type: string }

/** Request forwarded to `externalAgents.runHeadlessTurn`. */
export interface ExternalHeadlessTurnRequest {
  readonly agentId: ExternalAgentKind
  readonly prompt: string
  readonly cwd: string
  readonly model?: string
  readonly reasoningEffort?: string
  readonly resumeSessionId?: string
  readonly writable?: boolean
  readonly signal: AbortSignal
  readonly onEvent?: (event: ExternalDelegatedEvent) => void | Promise<void>
}

/** Result returned by `externalAgents.runHeadlessTurn`. */
export interface ExternalHeadlessTurnOutcome {
  readonly externalSessionId?: string
  readonly finalText: string
  readonly terminalConfirmed?: boolean
  readonly error?: string
  readonly resumeRejected?: boolean
}

/** Optional `ctx.get('externalAgents')` service surface (zero hard dependency). */
export interface ExternalAgentsPort {
  readonly listAgentCatalog?: (options?: {
    readonly refresh?: boolean
    readonly signal?: AbortSignal
  }) => Promise<readonly ExternalAgentCatalogEntry[]>
  readonly getCatalog?: () => Promise<{ readonly agents?: readonly ExternalAgentCatalogEntry[] }>
  readonly runHeadlessTurn?: (request: ExternalHeadlessTurnRequest) => Promise<ExternalHeadlessTurnOutcome>
}

/** Inputs to {@link runDelegatedCliBackend}. */
export interface DelegatedCliOptions {
  readonly kind: ExternalAgentKind
  readonly cwd: string
  readonly prompt: string
  readonly writable: boolean
  readonly model?: string
  readonly reasoningEffort?: string
  readonly resumeSessionId?: string
  readonly signal: AbortSignal
  readonly onEvent?: (event: CliStreamEvent) => void | Promise<void>
  readonly onActivity?: () => void | Promise<void>
}

/** Settled outcome of one delegated external CLI run. */
export interface DelegatedCliOutcome {
  readonly ok: boolean
  readonly output: string
  readonly externalSessionId?: string
}

const EXTERNAL_KINDS: readonly ExternalAgentKind[] = AGENT_KINDS.filter(
  (kind): kind is ExternalAgentKind => kind !== 'builtin',
)

/** Safely resolve the optional `externalAgents` service from Cordis context. */
export function resolveExternalAgentsPort(ctx: unknown): ExternalAgentsPort | undefined {
  const getter = (ctx as { readonly get?: (key: string) => unknown } | undefined)?.get
  if (typeof getter !== 'function') return undefined
  return getter.call(ctx, 'externalAgents') as ExternalAgentsPort | undefined
}

function normalizeSlashCommands(
  raw: ExternalAgentCatalogEntry['commands'],
): readonly AgentSlashCommand[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((cmd): cmd is { name: string; description?: string; argumentHint?: string } =>
      typeof cmd.name === 'string' && cmd.name.trim() !== '')
    .map(cmd => ({
      name: cmd.name.trim(),
      ...(typeof cmd.description === 'string' && cmd.description.trim() !== '' ? { description: cmd.description.trim() } : {}),
      ...(typeof cmd.argumentHint === 'string' && cmd.argumentHint.trim() !== '' ? { argumentHint: cmd.argumentHint.trim() } : {}),
    }))
}

/**
 * Query available execution backends (`builtin` always available; external CLIs
 * populated from `external-agents` when installed, or marked unavailable).
 */
export async function queryAgentKindOptions(
  externalAgents: ExternalAgentsPort | undefined,
  options?: { readonly refresh?: boolean; readonly signal?: AbortSignal },
): Promise<readonly AgentKindOption[]> {
  const builtinOption: AgentKindOption = { kind: 'builtin', command: '', available: true }
  if (externalAgents === undefined) {
    return [
      builtinOption,
      ...EXTERNAL_KINDS.map((kind): AgentKindOption => ({
        kind,
        command: '',
        available: false,
        reason: 'external-agents plugin is not installed',
      })),
    ]
  }

  let entries: readonly ExternalAgentCatalogEntry[] = []
  let catalogError: string | undefined
  try {
    if (typeof externalAgents.listAgentCatalog === 'function') {
      entries = await externalAgents.listAgentCatalog(options)
    } else if (typeof externalAgents.getCatalog === 'function') {
      entries = (await externalAgents.getCatalog()).agents ?? []
    } else {
      catalogError = 'external-agents service does not expose agent catalog'
    }
  } catch (error) {
    catalogError = error instanceof Error ? error.message : String(error)
  }

  const byId = new Map<string, ExternalAgentCatalogEntry>()
  for (const entry of entries) {
    if (typeof entry.id === 'string') byId.set(entry.id, entry)
  }

  const externalOptions = EXTERNAL_KINDS.map((kind): AgentKindOption => {
    const entry = byId.get(kind)
    if (entry === undefined) {
      return {
        kind,
        command: '',
        available: false,
        reason: catalogError ?? 'adapter unavailable in external-agents catalog',
      }
    }
    const commands = normalizeSlashCommands(entry.commands)
    return {
      kind,
      command: typeof entry.command === 'string' ? entry.command : '',
      available: entry.available === true,
      ...(typeof entry.executablePath === 'string' && entry.executablePath !== '' ? { executablePath: entry.executablePath } : {}),
      ...(typeof entry.version === 'string' && entry.version !== '' ? { version: entry.version } : {}),
      ...(typeof entry.reason === 'string' && entry.reason !== '' ? { reason: entry.reason } : {}),
      ...(commands.length > 0 ? { slashCommands: commands } : {}),
    }
  })

  return [builtinOption, ...externalOptions]
}

const SLASH_COMMAND_LINE_RE = /^\s*(\/[A-Za-z0-9][A-Za-z0-9:_-]*(?=\s|$)[^\r\n]*)(?:\r?\n([\s\S]*))?$/

/**
 * Extract a leading CLI `/command ...` line if `text` starts with one. Paths such
 * as `/Users/foo` contain `/` inside the first token and do not match.
 */
export function extractLeadingSlashCommand(text: string | undefined): {
  readonly commandLine: string
  readonly remainder?: string
} | undefined {
  if (text === undefined) return undefined
  const match = SLASH_COMMAND_LINE_RE.exec(text)
  if (match === null || match[1] === undefined) return undefined
  const commandLine = match[1].trim()
  const remainder = match[2]?.trim()
  return remainder === undefined || remainder === ''
    ? { commandLine }
    : { commandLine, remainder }
}

/**
 * Format a headless external CLI prompt so any leading `/command ...` in a stage
 * instruction, mandate scope, or ticket title appears at line 1 / byte 0 for
 * native CLI parsing while preserving ticket context below.
 */
export function buildExternalCliPrompt(input: {
  readonly candidates: readonly (string | undefined)[]
  readonly bodyLines: readonly (string | undefined)[]
}): string {
  const cleanBody = input.bodyLines.filter((line): line is string => line !== undefined)
  for (const candidate of input.candidates) {
    const extracted = extractLeadingSlashCommand(candidate)
    if (extracted === undefined) continue
    return [
      extracted.commandLine,
      '',
      'Context:',
      ...(extracted.remainder === undefined ? [] : [extracted.remainder]),
      ...cleanBody,
    ].join('\n')
  }
  return cleanBody.join('\n')
}

/** Categorize a tool name into a coarse activity bucket for UI rendering. */
function toolActivityCategory(name: string): ReportActivityCategory {
  const lower = name.toLowerCase()
  if (lower.includes('bash') || lower.includes('exec') || lower.includes('command') || lower.includes('shell')) return 'command'
  if (lower.includes('edit') || lower.includes('write') || lower.includes('read') || lower.includes('file')) return 'file'
  return 'tool'
}

function parseJsonArgs(rawArgs: string): unknown {
  const trimmed = rawArgs.trim()
  if (trimmed === '' || (!trimmed.startsWith('{') && !trimmed.startsWith('['))) return undefined
  try {
    return JSON.parse(trimmed)
  } catch {
    return undefined
  }
}

/** Summarize one tool_start event into a compact line + structured activity. */
function summarizeToolStart(
  name: string,
  rawArgs: string,
  title?: string,
): { readonly summary: string; readonly activity: ReportActivity } {
  const category = toolActivityCategory(name)
  const parsed = parseJsonArgs(rawArgs)
  if (typeof parsed === 'object' && parsed !== null) {
    const record = parsed as Record<string, unknown>
    const rawTarget = typeof record.file_path === 'string' ? record.file_path
      : typeof record.path === 'string' ? record.path
        : typeof record.command === 'string' ? record.command.slice(0, 80)
          : typeof record.pattern === 'string' ? record.pattern
            : undefined
    const target = rawTarget?.trim()
    if (target !== undefined && target !== '') {
      return {
        summary: `${name}: ${target}`,
        activity: { category, toolName: name, target },
      }
    }
  }
  const cleanTitle = title?.trim()
  if (cleanTitle !== undefined && cleanTitle !== '' && cleanTitle !== name) {
    return {
      summary: `${name}: ${cleanTitle}`,
      activity: { category, toolName: name, target: cleanTitle },
    }
  }
  return { summary: name, activity: { category, toolName: name } }
}

/**
 * Execute one external CLI turn through `external-agents`'s unified headless
 * interface, translating adapter events to `CliStreamEvent` and automatically
 * recovering once on `resumeRejected` before any output has been emitted.
 */
export async function runDelegatedCliBackend(
  externalAgents: ExternalAgentsPort | undefined,
  options: DelegatedCliOptions,
): Promise<DelegatedCliOutcome> {
  if (externalAgents?.runHeadlessTurn === undefined) {
    return {
      ok: false,
      output: `[${options.kind}] external-agents service is unavailable; install or enable @charonx/dsh-external-agents or switch the flow step to builtin.`,
    }
  }

  let externalSessionId: string | undefined
  let attemptResumeId = options.resumeSessionId
  let retriedFresh = false

  while (true) {
    let sawOutputOrTool = false
    let lastText = ''

    const handleEvent = async (event: ExternalDelegatedEvent): Promise<void> => {
      await options.onActivity?.()
      if (event.type === 'session') {
        const sid = (event as Extract<ExternalDelegatedEvent, { type: 'session' }>).externalSessionId
        if (typeof sid === 'string' && sid !== '') {
          externalSessionId = sid
          await options.onEvent?.({ type: 'init', externalSessionId: sid })
        }
        return
      }
      if (event.type === 'tool_start') {
        sawOutputOrTool = true
        const toolEvent = event as Extract<ExternalDelegatedEvent, { type: 'tool_start' }>
        const detail = summarizeToolStart(toolEvent.toolName ?? toolEvent.name, toolEvent.arguments, toolEvent.title)
        await options.onEvent?.({ type: 'progress', message: `tool: ${detail.summary}`, activity: detail.activity })
        return
      }
      if (event.type === 'text_delta') {
        sawOutputOrTool = true
        const delta = (event as Extract<ExternalDelegatedEvent, { type: 'text_delta' }>).delta
        lastText += delta
        await options.onEvent?.({ type: 'text_delta', delta })
        return
      }
      if (event.type === 'text') {
        sawOutputOrTool = true
        const text = (event as Extract<ExternalDelegatedEvent, { type: 'text' }>).text
        lastText = text
        await options.onEvent?.({ type: 'text', text })
      }
    }

    const outcome = await externalAgents.runHeadlessTurn({
      agentId: options.kind,
      prompt: options.prompt,
      cwd: options.cwd,
      ...(options.model === undefined ? {} : { model: options.model }),
      ...(options.reasoningEffort === undefined ? {} : { reasoningEffort: options.reasoningEffort }),
      ...(attemptResumeId === undefined ? {} : { resumeSessionId: attemptResumeId }),
      writable: options.writable,
      signal: options.signal,
      onEvent: handleEvent,
    })

    if (
      outcome.resumeRejected === true
      && attemptResumeId !== undefined
      && !retriedFresh
      && !sawOutputOrTool
      && !options.signal.aborted
    ) {
      retriedFresh = true
      attemptResumeId = undefined
      externalSessionId = undefined
      continue
    }

    if (outcome.externalSessionId !== undefined && outcome.externalSessionId !== '') {
      externalSessionId = outcome.externalSessionId
    }

    const ok = outcome.resumeRejected !== true && outcome.terminalConfirmed !== false
    const output = !ok
      ? (outcome.error && outcome.error !== '' ? outcome.error : (outcome.finalText || `${options.kind} external turn failed`))
      : (outcome.finalText !== '' ? outcome.finalText : (lastText !== '' ? lastText : 'completed'))

    await options.onEvent?.({
      type: 'result',
      ok,
      output,
      ...(externalSessionId === undefined ? {} : { externalSessionId }),
    })

    return {
      ok,
      output,
      ...(externalSessionId === undefined ? {} : { externalSessionId }),
    }
  }
}
