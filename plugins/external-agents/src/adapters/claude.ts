import { randomUUID } from 'node:crypto'
import { closeSync, existsSync, mkdtempSync, openSync, readdirSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import type { SubprocessHandle, SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import type { AgentAuthStatus, AgentCommandOption, AgentModelOption, AgentReasoning } from '../types.ts'
import { parseClaudeAuthStatus, parseClaudeRateLimitInfo } from '../quota-store.ts'
import {
  ResumeRejectedError,
  buildSanitizedChildEnv,
  diagnoseSpawnError,
  nonNegativeInt,
  normalizeCommandList,
  normalizeModelList,
  positiveInt,
  probeAgentVersion,
  readNdjsonLines,
  resolveAgentExecutable,
  stringifyToolPayload,
  type ExternalAgentAdapter,
  type ExternalImageInput,
  type ExternalProbeResult,
  type ExternalTurnEvent,
  type ExternalTurnOutcome,
  type ExternalTurnRequest,
} from './base.ts'

const DEFAULT_CLAUDE_MODELS: readonly AgentModelOption[] = [
  { id: 'default', name: 'Default (Claude Code default)' },
  { id: 'sonnet', name: 'Claude Sonnet' },
  { id: 'opus', name: 'Claude Opus' },
  { id: 'haiku', name: 'Claude Haiku' },
]

/** Levels accepted by Claude Code's `--effort` flag. */
export const CLAUDE_REASONING: AgentReasoning = {
  efforts: [
    { id: 'low', name: 'Low' },
    { id: 'medium', name: 'Medium' },
    { id: 'high', name: 'High' },
    { id: 'xhigh', name: 'Extra High' },
    { id: 'max', name: 'Max' },
  ],
}

export const CLAUDE_PERMISSION_MODES = [
  { id: 'acceptEdits', name: 'Accept Edits', description: 'Automatically approve workspace file edits' },
  { id: 'auto', name: 'Auto', description: 'Use Claude Code automated permission classifier' },
  { id: 'dontAsk', name: "Don't Ask", description: 'Deny actions that require interactive confirmation' },
  { id: 'plan', name: 'Plan', description: 'Plan changes without applying edits or commands' },
  { id: 'bypassPermissions', name: 'Bypass Permissions', description: 'Skip all Claude Code permission checks' },
] as const

const DEFAULT_ERROR_RESULT_GRACE_MS = 10_000
const DEFAULT_CLAUDE_STEER_SETTLE_MS = 8_000
const RESUME_REJECTED_PHRASES = [
  'no conversation found',
  'no saved session found',
  '已绑定另外',
  'bound to another account',
  'bound to a different account',
] as const

export interface ClaudeModelUsageEntry {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
}

export interface ClaudeCodeAdapterOptions {
  readonly errorResultGraceMs?: number
  readonly steerSettleMs?: number
}

export interface ClaudeParseState {
  externalSessionId?: string
  sawStreamDeltas: boolean
  lastText: string
  lastTextBoundary?: number
  resultText?: string
  errorText?: string
  sawResult?: boolean
  sawRefusalNoFallback?: boolean
  resumeRejected?: boolean
  isResume?: boolean
  usageBaseline?: Readonly<Record<string, ClaudeModelUsageEntry>>
  streamUsage?: {
    inputTokens: number
    outputTokens: number
    cacheReadTokens: number
    cacheWriteTokens: number
  }
  seenUsageMessageIds?: Set<string>
}

export function deliverableText(state: ClaudeParseState): string {
  return state.lastText.slice(state.lastTextBoundary ?? 0)
}

function parseAnthropicUsage(
  raw: unknown,
  contextWindow?: number,
  isTurnTotal?: boolean,
): Extract<ExternalTurnEvent, { readonly type: 'usage' }> | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const rec = raw as Record<string, unknown>
  const inputTokens = nonNegativeInt(rec.input_tokens ?? rec.inputTokens)
  const outputTokens = nonNegativeInt(rec.output_tokens ?? rec.outputTokens)
  const cacheReadTokens = nonNegativeInt(rec.cache_read_input_tokens ?? rec.cacheReadInputTokens)
  const cacheWriteTokens = nonNegativeInt(rec.cache_creation_input_tokens ?? rec.cacheCreationInputTokens)
  if (inputTokens === undefined && outputTokens === undefined && cacheReadTokens === undefined && cacheWriteTokens === undefined) {
    return undefined
  }
  return {
    type: 'usage',
    inputTokens: inputTokens ?? 0,
    outputTokens: outputTokens ?? 0,
    ...(cacheReadTokens === undefined ? {} : { cacheReadTokens }),
    ...(cacheWriteTokens === undefined ? {} : { cacheWriteTokens }),
    ...(contextWindow === undefined ? {} : { contextWindow }),
    ...(isTurnTotal ? { isTurnTotal: true } : {}),
  }
}

function extractClaudeResultContextWindow(record: Record<string, unknown>): number | undefined {
  if (typeof record.modelUsage !== 'object' || record.modelUsage === null) return undefined
  for (const entry of Object.values(record.modelUsage as Record<string, unknown>)) {
    if (typeof entry !== 'object' || entry === null) continue
    const cw = positiveInt((entry as Record<string, unknown>).contextWindow)
    if (cw !== undefined) return cw
  }
  return undefined
}

function extractClaudeModelUsageMap(rawModelUsage: unknown): Record<string, ClaudeModelUsageEntry> | undefined {
  if (typeof rawModelUsage !== 'object' || rawModelUsage === null) return undefined
  const map: Record<string, ClaudeModelUsageEntry> = {}
  let hasAny = false
  for (const [model, entry] of Object.entries(rawModelUsage as Record<string, unknown>)) {
    if (model === '' || typeof entry !== 'object' || entry === null) continue
    const rec = entry as Record<string, unknown>
    const inputTokens = nonNegativeInt(rec.inputTokens) ?? 0
    const outputTokens = nonNegativeInt(rec.outputTokens) ?? 0
    const cacheReadTokens = nonNegativeInt(rec.cacheReadInputTokens) ?? 0
    const cacheWriteTokens = nonNegativeInt(rec.cacheCreationInputTokens) ?? 0
    if (inputTokens > 0 || outputTokens > 0 || cacheReadTokens > 0 || cacheWriteTokens > 0) {
      hasAny = true
      map[model] = { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens }
    }
  }
  return hasAny ? map : undefined
}

function subtractClaudeModelUsageBaseline(
  current: Readonly<Record<string, ClaudeModelUsageEntry>>,
  baseline?: Readonly<Record<string, ClaudeModelUsageEntry>>,
): Record<string, ClaudeModelUsageEntry> {
  if (baseline === undefined) return { ...current }
  for (const [model, base] of Object.entries(baseline)) {
    const cur = current[model]
    if (
      cur === undefined
      || cur.inputTokens < base.inputTokens
      || cur.outputTokens < base.outputTokens
      || cur.cacheReadTokens < base.cacheReadTokens
      || cur.cacheWriteTokens < base.cacheWriteTokens
    ) {
      return { ...current }
    }
  }
  const out: Record<string, ClaudeModelUsageEntry> = {}
  for (const [model, cur] of Object.entries(current)) {
    const base = baseline[model]
    const delta: ClaudeModelUsageEntry = base === undefined
      ? cur
      : {
          inputTokens: cur.inputTokens - base.inputTokens,
          outputTokens: cur.outputTokens - base.outputTokens,
          cacheReadTokens: cur.cacheReadTokens - base.cacheReadTokens,
          cacheWriteTokens: cur.cacheWriteTokens - base.cacheWriteTokens,
        }
    if (delta.inputTokens > 0 || delta.outputTokens > 0 || delta.cacheReadTokens > 0 || delta.cacheWriteTokens > 0) {
      out[model] = delta
    }
  }
  return out
}

function parseClaudeResultModelUsage(
  record: Record<string, unknown>,
  baseline?: Readonly<Record<string, ClaudeModelUsageEntry>>,
): Extract<ExternalTurnEvent, { readonly type: 'usage' }> | undefined {
  const rawMap = extractClaudeModelUsageMap(record.modelUsage)
  if (rawMap === undefined) return undefined
  const adjusted = subtractClaudeModelUsageBaseline(rawMap, baseline)
  let inputTokens = 0
  let outputTokens = 0
  let cacheReadTokens = 0
  let cacheWriteTokens = 0
  let sawAny = false
  for (const entry of Object.values(adjusted)) {
    sawAny = true
    inputTokens += entry.inputTokens
    outputTokens += entry.outputTokens
    cacheReadTokens += entry.cacheReadTokens
    cacheWriteTokens += entry.cacheWriteTokens
  }
  if (!sawAny) return undefined
  const contextWindow = extractClaudeResultContextWindow(record)
  return {
    type: 'usage',
    inputTokens,
    outputTokens,
    ...(cacheReadTokens > 0 ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens > 0 ? { cacheWriteTokens } : {}),
    ...(contextWindow === undefined ? {} : { contextWindow }),
    isTurnTotal: true,
  }
}

export function isClaudeResumeRejectedText(...texts: Array<string | undefined>): boolean {
  for (const text of texts) {
    if (text === undefined || text === '') continue
    const lower = text.toLowerCase()
    for (const phrase of RESUME_REJECTED_PHRASES) {
      if (lower.includes(phrase)) return true
    }
  }
  return false
}

/**
 * Capture the latest `cost-state` baseline from Claude's session JSONL before
 * `--resume` so cumulative `modelUsage` totals can be subtracted per turn.
 */
export function captureClaudeUsageBaseline(
  cwd: string,
  sessionId: string,
  env: NodeJS.ProcessEnv = process.env,
): Readonly<Record<string, ClaudeModelUsageEntry>> | undefined {
  if (sessionId === '' || sessionId === '.' || sessionId === '..' || /[/\\:\0]/.test(sessionId)) {
    return undefined
  }
  const rawConfigDir = env.CLAUDE_CONFIG_DIR?.trim()
  const configDir = rawConfigDir !== undefined && rawConfigDir !== ''
    ? (isAbsolute(rawConfigDir) ? rawConfigDir : resolve(cwd || process.cwd(), rawConfigDir))
    : join(env.HOME?.trim() || homedir(), '.claude')
  const projectsDir = join(configDir, 'projects')
  if (!existsSync(projectsDir)) return undefined

  let bestPath: string | undefined
  let bestMtime = -1
  try {
    for (const dirEntry of readdirSync(projectsDir, { withFileTypes: true })) {
      if (!dirEntry.isDirectory()) continue
      const candidate = join(projectsDir, dirEntry.name, `${sessionId}.jsonl`)
      if (!existsSync(candidate)) continue
      const st = statSync(candidate)
      if (st.isFile() && st.mtimeMs > bestMtime) {
        bestMtime = st.mtimeMs
        bestPath = candidate
      }
    }
  } catch {
    return undefined
  }
  if (bestPath === undefined) return undefined

  try {
    const st = statSync(bestPath)
    const readSize = Math.min(st.size, 64 * 1024)
    const buf = Buffer.alloc(readSize)
    const fd = openSync(bestPath, 'r')
    try {
      readSync(fd, buf, 0, readSize, Math.max(0, st.size - readSize))
    } finally {
      closeSync(fd)
    }
    const lines = buf.toString('utf8').split(/\r?\n/)
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i]?.trim()
      if (line === undefined || line === '' || !line.includes('"cost-state"')) continue
      try {
        const parsed = JSON.parse(line) as Record<string, unknown>
        if (parsed.type === 'cost-state') {
          const map = extractClaudeModelUsageMap(parsed.modelUsage)
          if (map !== undefined) return map
        }
      } catch {
      }
    }
  } catch {
    return undefined
  }
  return undefined
}

/** Preflight check: Claude Code rejects `bypassPermissions` as root/sudo unless `IS_SANDBOX` is truthy. */
export function checkClaudeRootSudoPreflight(
  permissionMode: string,
  env: NodeJS.ProcessEnv = process.env,
  geteuid: (() => number) | undefined = process.geteuid,
): void {
  if (permissionMode !== 'bypassPermissions') return
  if (typeof geteuid !== 'function' || geteuid() !== 0) return
  const sandbox = (env.IS_SANDBOX ?? '').trim().toLowerCase()
  if (sandbox === '1' || sandbox === 'true' || sandbox === 'yes' || sandbox === 'on') return
  throw new Error(
    'Claude Code refuses bypassPermissions under root/sudo privileges. Use a non-root user or set IS_SANDBOX=1.',
  )
}

/** Build a `control_response` payload replying to a Claude `control_request`, forcing `run_in_background: false`. */
export function buildClaudeControlResponse(
  record: Record<string, unknown>,
  permissionPolicy: ExternalTurnRequest['permissionPolicy'],
): string | undefined {
  if (record.type !== 'control_request' || typeof record.request_id !== 'string' || record.request_id === '') {
    return undefined
  }
  const req = typeof record.request === 'object' && record.request !== null
    ? record.request as Record<string, unknown>
    : {}
  const rawInput = typeof req.input === 'object' && req.input !== null && !Array.isArray(req.input)
    ? req.input as Record<string, unknown>
    : {}
  const updatedInput: Record<string, unknown> = { ...rawInput }
  if (updatedInput.run_in_background === true) {
    updatedInput.run_in_background = false
  }

  const responseBody = permissionPolicy === 'reject'
    ? { behavior: 'deny', message: 'Tool execution rejected by DSH permission policy' }
    : { behavior: 'allow', updatedInput }

  return JSON.stringify({
    type: 'control_response',
    response: {
      subtype: 'success',
      request_id: record.request_id,
      response: responseBody,
    },
  })
}

export function parseClaudeLine(rawLine: string, state: ClaudeParseState): readonly ExternalTurnEvent[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawLine)
  } catch {
    return []
  }
  if (typeof parsed !== 'object' || parsed === null) return []
  const record = parsed as Record<string, unknown>
  const events: ExternalTurnEvent[] = []
  const parentToolUseId = typeof record.parent_tool_use_id === 'string' && record.parent_tool_use_id !== ''
    ? record.parent_tool_use_id
    : undefined

  if (record.type === 'system') {
    if (typeof record.session_id === 'string' && record.session_id !== '') {
      state.externalSessionId = record.session_id
      events.push({ type: 'session', externalSessionId: record.session_id })
    }
    const subtype = record.subtype
    if (subtype === 'model_refusal_no_fallback' && parentToolUseId === undefined) {
      state.sawRefusalNoFallback = true
      return events
    }
    if (subtype === 'task_started' && typeof record.task_id === 'string' && record.task_id !== '') {
      if (record.ambient !== true) {
        const toolUseId = typeof record.tool_use_id === 'string' && record.tool_use_id !== '' ? record.tool_use_id : undefined
        const subagentType = typeof record.subagent_type === 'string' && record.subagent_type !== '' ? record.subagent_type : undefined
        events.push({
          type: 'task_started',
          taskId: record.task_id,
          ...(toolUseId === undefined ? {} : { toolUseId }),
          description: typeof record.description === 'string' && record.description !== '' ? record.description : 'Background task',
          ...(subagentType === undefined ? {} : { subagentType }),
          ...(typeof record.is_backgrounded === 'boolean' ? { isBackgrounded: record.is_backgrounded } : {}),
        })
      }
      return events
    }
    if (subtype === 'task_progress' && typeof record.task_id === 'string' && record.task_id !== '') {
      const toolUseId = typeof record.tool_use_id === 'string' && record.tool_use_id !== '' ? record.tool_use_id : undefined
      const subagentType = typeof record.subagent_type === 'string' && record.subagent_type !== '' ? record.subagent_type : undefined
      const lastToolName = typeof record.last_tool_name === 'string' && record.last_tool_name !== '' ? record.last_tool_name : undefined
      const summary = typeof record.summary === 'string' && record.summary !== '' ? record.summary : undefined
      const description = typeof record.description === 'string' && record.description !== '' ? record.description : undefined
      const usage = typeof record.usage === 'object' && record.usage !== null ? record.usage as Record<string, unknown> : undefined
      const totalTokens = nonNegativeInt(usage?.total_tokens)
      const toolUses = nonNegativeInt(usage?.tool_uses)
      const durationMs = nonNegativeInt(usage?.duration_ms)
      events.push({
        type: 'task_progress',
        taskId: record.task_id,
        ...(toolUseId === undefined ? {} : { toolUseId }),
        ...(description === undefined ? {} : { description }),
        ...(subagentType === undefined ? {} : { subagentType }),
        ...(lastToolName === undefined ? {} : { lastToolName }),
        ...(summary === undefined ? {} : { summary }),
        ...(totalTokens === undefined ? {} : { totalTokens }),
        ...(toolUses === undefined ? {} : { toolUses }),
        ...(durationMs === undefined ? {} : { durationMs }),
      })
      return events
    }
    if (subtype === 'task_notification' && typeof record.task_id === 'string' && record.task_id !== '') {
      const toolUseId = typeof record.tool_use_id === 'string' && record.tool_use_id !== '' ? record.tool_use_id : undefined
      const rawStatus = record.status
      const status = rawStatus === 'failed' || rawStatus === 'stopped' ? rawStatus : 'completed'
      const summary = typeof record.summary === 'string' && record.summary !== '' ? record.summary : undefined
      const usage = typeof record.usage === 'object' && record.usage !== null ? record.usage as Record<string, unknown> : undefined
      const totalTokens = nonNegativeInt(usage?.total_tokens)
      const toolUses = nonNegativeInt(usage?.tool_uses)
      const durationMs = nonNegativeInt(usage?.duration_ms)
      events.push({
        type: 'task_completed',
        taskId: record.task_id,
        ...(toolUseId === undefined ? {} : { toolUseId }),
        status,
        ...(summary === undefined ? {} : { summary }),
        ...(totalTokens === undefined ? {} : { totalTokens }),
        ...(toolUses === undefined ? {} : { toolUses }),
        ...(durationMs === undefined ? {} : { durationMs }),
      })
      return events
    }
    return events
  }

  if (record.type === 'stream_event' && typeof record.event === 'object' && record.event !== null) {
    if (parentToolUseId !== undefined) {
      return events
    }
    const inner = record.event as Record<string, unknown>
    if (inner.type === 'content_block_delta' && typeof inner.delta === 'object' && inner.delta !== null) {
      const delta = inner.delta as Record<string, unknown>
      if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string' && delta.thinking !== '') {
        state.sawStreamDeltas = true
        events.push({ type: 'thinking_delta', delta: delta.thinking })
      } else if (delta.type === 'text_delta' && typeof delta.text === 'string' && delta.text !== '') {
        state.sawStreamDeltas = true
        state.lastText += delta.text
        events.push({ type: 'text_delta', delta: delta.text })
      }
    } else if (inner.type === 'message_start') {
      state.sawStreamDeltas = false
      const msg = typeof inner.message === 'object' && inner.message !== null
        ? inner.message as Record<string, unknown>
        : undefined
      const usageEvt = parseAnthropicUsage(msg?.usage)
      if (usageEvt !== undefined) events.push(usageEvt)
    } else if (inner.type === 'message_delta') {
      const usageEvt = parseAnthropicUsage(inner.usage)
      if (usageEvt !== undefined) events.push(usageEvt)
    }
    return events
  }

  if (record.type === 'assistant' && typeof record.message === 'object' && record.message !== null) {
    const msg = record.message as Record<string, unknown>
    const content = msg.content
    if (parentToolUseId !== undefined) {
      if (Array.isArray(content)) {
        for (const item of content) {
          if (typeof item !== 'object' || item === null) continue
          const block = item as Record<string, unknown>
          if (block.type === 'tool_use' && typeof block.name === 'string') {
            events.push({
              type: 'task_progress',
              taskId: parentToolUseId,
              toolUseId: parentToolUseId,
              lastToolName: block.name,
            })
          }
        }
      }
      return events
    }
    if (Array.isArray(content)) {
      let sawToolUse = false
      let sawUnknownBlock = false
      for (const item of content) {
        if (typeof item !== 'object' || item === null) continue
        const block = item as Record<string, unknown>
        if (block.type === 'tool_use' && typeof block.name === 'string') {
          sawToolUse = true
          const callId = typeof block.id === 'string' && block.id !== '' ? block.id : `claude-tool-${Date.now()}`
          events.push({
            type: 'tool_start',
            callId,
            name: block.name,
            arguments: JSON.stringify(block.input ?? {}),
          })
        } else if (block.type === 'thinking' && !state.sawStreamDeltas && typeof block.thinking === 'string' && block.thinking !== '') {
          events.push({ type: 'thinking_delta', delta: block.thinking })
        } else if (block.type === 'text' && !state.sawStreamDeltas && typeof block.text === 'string' && block.text !== '') {
          state.lastText += block.text
          events.push({ type: 'text', text: block.text })
        } else if (block.type !== 'text' && block.type !== 'thinking') {
          sawUnknownBlock = true
        }
      }
      if (sawToolUse || sawUnknownBlock) {
        state.lastTextBoundary = state.lastText.length
      }
    }
    const usageEvt = parseAnthropicUsage(msg.usage)
    if (usageEvt !== undefined) {
      const msgId = typeof msg.id === 'string' ? msg.id : ''
      const seenIds = state.seenUsageMessageIds
      if (msgId === '' || seenIds === undefined || !seenIds.has(msgId)) {
        if (msgId !== '' && seenIds !== undefined) seenIds.add(msgId)
        if (state.streamUsage !== undefined) {
          state.streamUsage.inputTokens += usageEvt.inputTokens
          state.streamUsage.outputTokens += usageEvt.outputTokens
          state.streamUsage.cacheReadTokens += usageEvt.cacheReadTokens ?? 0
          state.streamUsage.cacheWriteTokens += usageEvt.cacheWriteTokens ?? 0
        }
      }
      events.push(usageEvt)
    }
    return events
  }

  if (record.type === 'user' && typeof record.message === 'object' && record.message !== null) {
    if (parentToolUseId !== undefined) return events
    const content = (record.message as Record<string, unknown>).content
    if (Array.isArray(content)) {
      for (const item of content) {
        if (typeof item !== 'object' || item === null) continue
        const block = item as Record<string, unknown>
        if (block.type === 'tool_result' && typeof block.tool_use_id === 'string') {
          events.push({
            type: 'tool_result',
            callId: block.tool_use_id,
            content: stringifyToolPayload(block.content),
            isError: block.is_error === true,
          })
        }
      }
    }
    return events
  }

  if (record.type === 'rate_limit_event') {
    const snapshot = parseClaudeRateLimitInfo(record.rate_limit_info)
    if (snapshot !== undefined) {
      events.push({ type: 'rate_limit', snapshot })
    }
    return events
  }

  if (record.type === 'result') {
    state.sawResult = true
    if (typeof record.session_id === 'string' && record.session_id !== '') {
      state.externalSessionId = record.session_id
      events.push({ type: 'session', externalSessionId: record.session_id })
    }

    const terminalReason = typeof record.terminal_reason === 'string' ? record.terminal_reason.trim() : ''
    const stopReason = typeof record.stop_reason === 'string' ? record.stop_reason.trim() : ''
    const isErrorFlag = record.is_error === true || (typeof record.subtype === 'string' && record.subtype !== 'success')
    const rawResult = typeof record.result === 'string' ? record.result : ''

    let terminalFailure: string | undefined
    if (terminalReason === 'prompt_too_long') {
      state.resumeRejected = true
      terminalFailure = 'claude ended the turn with terminal_reason=prompt_too_long: context window exhausted'
        + (rawResult.trim() !== '' ? ` (${rawResult.trim()})` : '')
    } else if (stopReason === 'refusal' || (state.sawRefusalNoFallback === true && isErrorFlag)) {
      state.resumeRejected = true
      terminalFailure = 'claude ended the turn with stop_reason=refusal: the model declined this conversation'
        + (rawResult.trim() !== '' ? ` (${rawResult.trim()})` : '')
    }

    const isError = isErrorFlag || terminalFailure !== undefined
    if (isError) {
      const errs = Array.isArray(record.errors)
        ? record.errors.filter((e): e is string => typeof e === 'string').join('; ')
        : ''
      const errMsg = terminalFailure ?? (rawResult !== '' ? rawResult : (errs || 'Claude Code failed'))
      state.errorText = errMsg
      if (isClaudeResumeRejectedText(errMsg)) {
        state.resumeRejected = true
      }
    } else {
      delete state.errorText
      if (typeof record.result === 'string') state.resultText = record.result
    }

    const contextWindow = extractClaudeResultContextWindow(record)
    const directUsage = parseAnthropicUsage(record.usage, contextWindow, true)
    const canTrustModelUsage = state.isResume !== true || state.resumeRejected === true || state.usageBaseline !== undefined
    const modelUsage = canTrustModelUsage
      ? parseClaudeResultModelUsage(record, state.isResume === true && state.resumeRejected !== true ? state.usageBaseline : undefined)
      : undefined
    const usageEvt = directUsage ?? modelUsage
    if (usageEvt !== undefined) {
      events.push(usageEvt)
    }
  }

  return events
}

export function parseClaudeInitResponse(payload: unknown): {
  readonly commands: readonly AgentCommandOption[]
  readonly models: readonly AgentModelOption[]
} {
  if (typeof payload !== 'object' || payload === null) return { commands: [], models: [] }
  const rec = payload as Record<string, unknown>
  if (rec.type !== 'control_response' || typeof rec.response !== 'object' || rec.response === null) {
    return { commands: [], models: [] }
  }
  const outer = rec.response as Record<string, unknown>
  if (outer.subtype !== 'success' || typeof outer.response !== 'object' || outer.response === null) {
    return { commands: [], models: [] }
  }
  const body = outer.response as Record<string, unknown>

  const commands: AgentCommandOption[] = []
  if (Array.isArray(body.commands)) {
    for (const item of body.commands) {
      if (typeof item !== 'object' || item === null) continue
      const entry = item as Record<string, unknown>
      if (typeof entry.name !== 'string' || entry.name.trim() === '') continue
      const description = typeof entry.description === 'string' ? entry.description : undefined
      const argumentHint = typeof entry.argumentHint === 'string' ? entry.argumentHint : undefined
      commands.push({
        name: entry.name,
        ...(description === undefined ? {} : { description }),
        ...(argumentHint === undefined ? {} : { argumentHint }),
        source: entry.builtin === true ? 'builtin' : 'custom',
      })
    }
  }

  const models: AgentModelOption[] = []
  if (Array.isArray(body.models)) {
    for (const item of body.models) {
      if (typeof item !== 'object' || item === null) continue
      const entry = item as Record<string, unknown>
      if (typeof entry.value !== 'string' || entry.value.trim() === '') continue
      const displayName = typeof entry.displayName === 'string' && entry.displayName.trim() !== ''
        ? entry.displayName.trim()
        : entry.value
      models.push({ id: entry.value, name: displayName })
    }
  }

  return {
    commands: normalizeCommandList(commands),
    models,
  }
}

export function buildClaudeStreamUserMessage(
  prompt: string,
  images: readonly ExternalImageInput[],
  uuid?: string,
): string {
  const content: Array<Record<string, unknown>> = []
  if (prompt.trim() !== '') {
    content.push({ type: 'text', text: prompt })
  }
  for (const img of images) {
    content.push({
      type: 'image',
      source: {
        type: 'base64',
        media_type: img.mediaType,
        data: img.base64,
      },
    })
  }
  return JSON.stringify({
    type: 'user',
    ...(uuid === undefined ? {} : { uuid }),
    message: {
      role: 'user',
      content,
    },
  })
}

/** Read-only bridged host tools allowed in Claude `--permission-mode plan`. */
const CLAUDE_READONLY_BRIDGED_TOOLS = [
  'steward_main_status',
  'steward_session_list',
  'steward_memory_read',
  'steward_memory_search',
  'schedule_list',
  'schedule_view',
] as const

export function resolveClaudeAllowedMcpTools(
  permissionMode: string,
  permissionPolicy: ExternalTurnRequest['permissionPolicy'],
  mcpServers: NonNullable<ExternalTurnRequest['mcpServers']>,
): string[] | undefined {
  if (mcpServers.length === 0 || permissionPolicy === 'reject') return undefined
  if (permissionMode !== 'plan') {
    return mcpServers.map(srv => `mcp__${srv.name}__*`)
  }
  return mcpServers.flatMap(srv =>
    CLAUDE_READONLY_BRIDGED_TOOLS.map(tool => `mcp__${srv.name}__${tool}`),
  )
}

export function buildClaudeRunArgs(
  request: Pick<ExternalTurnRequest, 'model' | 'reasoningEffort' | 'externalSessionId'>,
  permissionMode: string,
  _hasImages = false,
  mcpConfigPath?: string,
  allowedMcpTools?: readonly string[],
): string[] {
  const args: string[] = [
    '-p',
    '--output-format', 'stream-json',
    '--input-format', 'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--replay-user-messages',
    '--permission-mode', permissionMode,
    '--permission-prompt-tool', 'stdio',
    '--disallowedTools', 'AskUserQuestion',
  ]
  if (mcpConfigPath !== undefined && mcpConfigPath !== '') {
    args.push('--strict-mcp-config', '--mcp-config', mcpConfigPath)
    if (allowedMcpTools !== undefined && allowedMcpTools.length > 0) {
      args.push('--allowedTools', ...allowedMcpTools)
    }
  }
  if (request.model !== undefined && request.model !== '' && request.model !== 'default') {
    args.push('--model', request.model)
  }
  if (request.reasoningEffort !== undefined && request.reasoningEffort !== '') {
    args.push('--effort', request.reasoningEffort)
  }
  if (request.externalSessionId !== undefined && request.externalSessionId !== '') {
    args.push('--resume', request.externalSessionId)
  }
  return args
}

export class ClaudeCodeAdapter implements ExternalAgentAdapter {
  readonly id = 'claude-code' as const
  readonly label = 'Claude Code'
  readonly command = 'claude'
  readonly supportsLiveSteer = true
  readonly permissionModes = CLAUDE_PERMISSION_MODES
  readonly reasoning = CLAUDE_REASONING
  readonly defaultPermissionMode = 'acceptEdits'

  private readonly readConfiguredModels: () => readonly AgentModelOption[]
  private readonly options: ClaudeCodeAdapterOptions

  constructor(
    configuredModels: readonly AgentModelOption[] | (() => readonly AgentModelOption[]) = [],
    options: ClaudeCodeAdapterOptions = {},
  ) {
    this.readConfiguredModels = typeof configuredModels === 'function' ? configuredModels : () => configuredModels
    this.options = options
  }

  async probe(subprocess: SubprocessRuntime, signal?: AbortSignal): Promise<ExternalProbeResult> {
    const configured = this.readConfiguredModels()
    let executablePath: string
    try {
      executablePath = await resolveAgentExecutable(subprocess, this.command, signal)
    } catch (error) {
      return {
        available: false,
        command: this.command,
        reason: error instanceof Error ? error.message : String(error),
        models: normalizeModelList(configured.length > 0 ? configured : DEFAULT_CLAUDE_MODELS),
        defaultModel: 'default',
        reasoning: CLAUDE_REASONING,
        defaultPermissionMode: this.defaultPermissionMode,
        permissionModes: this.permissionModes,
        commands: [],
      }
    }
    const [version, initCatalog, authStatus] = await Promise.all([
      probeAgentVersion(subprocess, executablePath),
      this.probeClaudeCatalog(subprocess, executablePath, homedir(), signal),
      this.probeClaudeAuth(subprocess, executablePath, signal),
    ])
    const models = normalizeModelList([
      ...configured,
      ...(initCatalog.models.length > 0 ? initCatalog.models : DEFAULT_CLAUDE_MODELS),
    ])
    return {
      available: true,
      command: this.command,
      executablePath,
      ...(version === undefined ? {} : { version }),
      models,
      defaultModel: 'default',
      reasoning: CLAUDE_REASONING,
      defaultPermissionMode: this.defaultPermissionMode,
      permissionModes: this.permissionModes,
      commands: initCatalog.commands,
      ...(initCatalog.error === undefined ? {} : { probeError: initCatalog.error }),
      ...(authStatus === undefined ? {} : { authStatus }),
    }
  }

  private async probeClaudeAuth(
    subprocess: SubprocessRuntime,
    executablePath: string,
    signal?: AbortSignal,
  ): Promise<AgentAuthStatus | undefined> {
    const timeout = AbortSignal.timeout(3_000)
    const combinedSignal = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
    try {
      const handle = subprocess.spawn({
        argv: [executablePath, 'auth', 'status', '--json'],
        cwd: homedir(),
        env: buildSanitizedChildEnv(),
        stdio: { stdin: 'ignore', stdout: { maxBytes: 16_384 }, stderr: { maxBytes: 4_096 } },
        graceMs: 1_000,
        signal: combinedSignal,
      })
      const outcome = await handle.done
      if (outcome.exitCode !== 0) return undefined
      return parseClaudeAuthStatus(handle.collected.stdout?.readFrom(0).text ?? '')
    } catch {
      return undefined
    }
  }

  async probeCommands(
    subprocess: SubprocessRuntime,
    cwd: string,
    signal?: AbortSignal,
  ): Promise<readonly AgentCommandOption[]> {
    let executablePath: string
    try {
      executablePath = await resolveAgentExecutable(subprocess, this.command, signal)
    } catch {
      return []
    }
    const targetCwd = cwd.trim() === '' ? homedir() : cwd
    const initCatalog = await this.probeClaudeCatalog(subprocess, executablePath, targetCwd, signal).catch(() => ({
      commands: [],
      models: [],
    }))
    return initCatalog.commands
  }

  private async probeClaudeCatalog(
    subprocess: SubprocessRuntime,
    executablePath: string,
    cwd: string = homedir(),
    signal?: AbortSignal,
  ): Promise<{
    readonly commands: readonly AgentCommandOption[]
    readonly models: readonly AgentModelOption[]
    readonly error?: string
  }> {
    const controller = new AbortController()
    const onAbort = (): void => { controller.abort(signal?.reason) }
    signal?.addEventListener('abort', onAbort, { once: true })
    const timeout = setTimeout(() => { controller.abort(new Error('Claude initialize probe timeout')) }, 4_500)
    try {
      const handle = subprocess.spawn({
        argv: [
          executablePath,
          '-p',
          '--verbose',
          '--output-format', 'stream-json',
          '--input-format', 'stream-json',
        ],
        cwd,
        env: buildSanitizedChildEnv(),
        stdio: { stdin: 'pipe', stdout: 'pipe', stderr: { maxBytes: 16_384 } },
        graceMs: 1_000,
        signal: controller.signal,
      })
      if (handle.stdin === undefined || handle.stdout === undefined) {
        try { handle.terminate() } catch { /* ignore */ }
        return { commands: [], models: [] }
      }
      handle.stdin.write(`${JSON.stringify({
        type: 'control_request',
        request_id: 'probe-init',
        request: { subtype: 'initialize' },
      })}\n`)
      let catalog: { readonly commands: readonly AgentCommandOption[]; readonly models: readonly AgentModelOption[] } = {
        commands: [],
        models: [],
      }
      let terminateRequested = false
      let readError: string | undefined
      try {
        await readNdjsonLines(handle, async (line) => {
          let parsed: unknown
          try {
            parsed = JSON.parse(line)
          } catch {
            return
          }
          const extracted = parseClaudeInitResponse(parsed)
          if (extracted.commands.length > 0 || extracted.models.length > 0) {
            catalog = extracted
            terminateRequested = true
            try { handle.stdin?.end() } catch { /* ignore */ }
            try { handle.terminate() } catch { /* ignore */ }
          }
        })
      } catch (error) {
        if (!terminateRequested) {
          readError = error instanceof Error ? error.message : String(error)
        }
      }
      await handle.done.catch(() => {})
      return readError === undefined ? catalog : { ...catalog, error: readError }
    } catch (error) {
      return {
        commands: [],
        models: [],
        error: error instanceof Error ? error.message : String(error),
      }
    } finally {
      clearTimeout(timeout)
      signal?.removeEventListener('abort', onAbort)
    }
  }

  async runTurn(subprocess: SubprocessRuntime, request: ExternalTurnRequest): Promise<ExternalTurnOutcome> {
    const executablePath = await resolveAgentExecutable(subprocess, this.command, request.signal)
    const permissionMode = request.permissionMode ?? (request.permissionPolicy === 'allow' ? this.defaultPermissionMode : 'dontAsk')
    checkClaudeRootSudoPreflight(permissionMode)

    const images = request.images ?? []
    const mcpServers = request.mcpServers ?? []
    let tempMcpDir: string | undefined
    let mcpConfigPath: string | undefined
    let allowedMcpTools: string[] | undefined
    if (mcpServers.length > 0) {
      tempMcpDir = mkdtempSync(join(tmpdir(), 'dsh-claude-mcp-'))
      mcpConfigPath = join(tempMcpDir, 'mcp.json')
      const mcpConfigPayload: Record<string, { type: 'http'; url: string; headers: Readonly<Record<string, string>> }> = {}
      for (const srv of mcpServers) {
        mcpConfigPayload[srv.name] = { type: 'http', url: srv.url, headers: srv.headers }
      }
      writeFileSync(mcpConfigPath, JSON.stringify({ mcpServers: mcpConfigPayload }), { encoding: 'utf8', mode: 0o600 })
      allowedMcpTools = resolveClaudeAllowedMcpTools(permissionMode, request.permissionPolicy, mcpServers)
    }

    const args = buildClaudeRunArgs(request, permissionMode, images.length > 0, mcpConfigPath, allowedMcpTools)
    const userFrame = `${buildClaudeStreamUserMessage(request.prompt, images)}\n`
    const isResume = request.externalSessionId !== undefined && request.externalSessionId !== ''
    const usageBaseline = isResume
      ? captureClaudeUsageBaseline(request.cwd, request.externalSessionId!)
      : undefined
    const errorResultGraceMs = this.options.errorResultGraceMs ?? DEFAULT_ERROR_RESULT_GRACE_MS
    const steerSettleMs = this.options.steerSettleMs ?? DEFAULT_CLAUDE_STEER_SETTLE_MS

    let errorLingerTimer: ReturnType<typeof setTimeout> | undefined
    let steerSettleTimer: ReturnType<typeof setTimeout> | undefined
    const pendingSteers = new Map<string, (accepted: boolean) => void>()
    const clearSteerSettleTimer = (): void => {
      if (steerSettleTimer !== undefined) {
        clearTimeout(steerSettleTimer)
        steerSettleTimer = undefined
      }
    }
    const settleSteer = (uuid: string, accepted: boolean): void => {
      const resolve = pendingSteers.get(uuid)
      if (resolve === undefined) return
      pendingSteers.delete(uuid)
      if (pendingSteers.size === 0) clearSteerSettleTimer()
      resolve(accepted)
    }
    const resolvePendingSteers = (accepted: boolean): void => {
      clearSteerSettleTimer()
      const entries = [...pendingSteers.values()]
      pendingSteers.clear()
      for (const resolve of entries) resolve(accepted)
    }
    try {
      let handle: SubprocessHandle
      try {
        handle = subprocess.spawn({
          argv: [executablePath, ...args],
          cwd: request.cwd,
          env: buildSanitizedChildEnv(),
          stdio: {
            stdin: 'pipe',
            stdout: 'pipe',
            stderr: { maxBytes: 100_000 },
          },
          graceMs: 3_000,
          signal: request.signal,
        })
      } catch (error) {
        throw diagnoseSpawnError(error, executablePath)
      }

      if (handle.stdin === undefined) {
        try { handle.terminate() } catch { /* ignore */ }
        throw new Error('claude stream-json subprocess did not expose stdin pipe')
      }
      const stdin = handle.stdin
      let writeChain = new Promise<void>((resolve, reject) => {
        stdin.write(userFrame, (err) => {
          if (err != null) reject(err)
          else resolve()
        })
      }).catch(() => {})

      let pendingControls = 0
      let closeRequested = false
      const maybeCloseStdin = (): void => {
        if (!closeRequested || pendingControls > 0) return
        void writeChain.finally(() => {
          try { stdin.end() } catch { /* ignore */ }
        })
      }
      request.registerSteer?.(async (input) => {
        if (closeRequested) return false
        const uuid = randomUUID()
        const frame = `${buildClaudeStreamUserMessage(input.prompt, input.images ?? [], uuid)}\n`
        return await new Promise<boolean>((resolve) => {
          pendingSteers.set(uuid, resolve)
          const writePromise = writeChain.then(() => new Promise<void>((res, rej) => {
            stdin.write(frame, (err) => {
              if (err != null) rej(err)
              else res()
            })
          }))
          writeChain = writePromise.catch(() => {})
          writePromise.catch(() => { settleSteer(uuid, false) })
        })
      })

      const state: ClaudeParseState = {
        sawStreamDeltas: false,
        lastText: '',
        isResume,
        ...(usageBaseline === undefined ? {} : { usageBaseline }),
        streamUsage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
        seenUsageMessageIds: new Set<string>(),
      }

      const [outcome] = await Promise.all([
        handle.done,
        readNdjsonLines(handle, async (line) => {
          let parsed: unknown
          try {
            parsed = JSON.parse(line)
          } catch {
            return
          }
          const record = typeof parsed === 'object' && parsed !== null
            ? parsed as Record<string, unknown>
            : undefined
          if (record !== undefined) {
            const controlReply = buildClaudeControlResponse(record, request.permissionPolicy)
            if (controlReply !== undefined) {
              pendingControls += 1
              writeChain = writeChain.then(() => new Promise<void>((resolve) => {
                stdin.write(`${controlReply}\n`, () => resolve())
              })).finally(() => {
                pendingControls -= 1
                maybeCloseStdin()
              })
              return
            }
            if (record.type === 'user' && typeof record.uuid === 'string') {
              settleSteer(record.uuid, true)
            }
          }

          for (const event of parseClaudeLine(line, state)) {
            await request.onEvent(event)
          }

          if (record?.type === 'result') {
            if (typeof record.message_undelivered === 'string') {
              for (const uuid of [...pendingSteers.keys()]) settleSteer(uuid, false)
            }
            if (pendingSteers.size === 0) {
              clearSteerSettleTimer()
              closeRequested = true
              maybeCloseStdin()
            } else if (steerSettleTimer === undefined) {
              steerSettleTimer = setTimeout(() => {
                steerSettleTimer = undefined
                const entries = [...pendingSteers.entries()]
                pendingSteers.clear()
                for (const [, resolve] of entries) resolve(false)
              }, steerSettleMs)
            }
            if (pendingSteers.size === 0 && state.errorText !== undefined && errorLingerTimer === undefined) {
              errorLingerTimer = setTimeout(() => {
                try { handle.terminate() } catch { /* ignore */ }
              }, errorResultGraceMs)
            }
          }
        }),
      ])

      resolvePendingSteers(false)
      if (errorLingerTimer !== undefined) {
        clearTimeout(errorLingerTimer)
        errorLingerTimer = undefined
      }

      if (request.signal.aborted) {
        throw request.signal.reason ?? new DOMException('Aborted', 'AbortError')
      }

      const stderr = handle.collected.stderr?.readFrom(0).text.trim() ?? ''
      const sessionChangedOnResume = isResume
        && state.externalSessionId !== undefined
        && state.externalSessionId !== request.externalSessionId

      if (state.errorText !== undefined) {
        if (
          state.resumeRejected === true
          || (isResume && (sessionChangedOnResume || isClaudeResumeRejectedText(state.errorText, stderr)))
        ) {
          throw new ResumeRejectedError(state.errorText)
        }
        throw new Error(state.errorText)
      }

      if (outcome.exitCode !== 0 && outcome.signal === null) {
        const msg = stderr !== '' ? stderr : `claude exited with code ${String(outcome.exitCode)}`
        if (isResume && (sessionChangedOnResume || isClaudeResumeRejectedText(msg))) {
          throw new ResumeRejectedError(msg)
        }
        throw new Error(msg)
      }

      if (!state.sawResult) {
        throw new Error('claude exited without emitting a terminal result event')
      }

      return {
        ...(state.externalSessionId === undefined ? {} : { externalSessionId: state.externalSessionId }),
        finalText: state.resultText !== undefined && state.resultText !== '' ? state.resultText : deliverableText(state),
      }
    } finally {
      resolvePendingSteers(false)
      if (errorLingerTimer !== undefined) {
        clearTimeout(errorLingerTimer)
      }
      if (tempMcpDir !== undefined) {
        try { rmSync(tempMcpDir, { recursive: true, force: true }) } catch { /* ignore */ }
      }
    }
  }
}
