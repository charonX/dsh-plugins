import { createHash } from 'node:crypto'
import {
  closeSync,
  constants as fsConstants,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { SubprocessHandle, SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import type { AgentCommandOption, AgentModelOption, AgentQuotaSnapshot, AgentReasoning } from '../types.ts'
import { parseContextSizeString } from '../context-windows.ts'
import {
  ResumeRejectedError,
  buildSanitizedChildEnv,
  diagnoseSpawnError,
  nonNegativeInt,
  normalizeCommandList,
  normalizeModelList,
  probeAgentVersion,
  readNdjsonLines,
  resolveAgentExecutable,
  stringifyToolPayload,
  type ExternalAgentAdapter,
  type ExternalProbeResult,
  type ExternalTurnEvent,
  type ExternalTurnOutcome,
  type ExternalTurnRequest,
} from './base.ts'

const DEFAULT_PI_MODELS: readonly AgentModelOption[] = [
  { id: 'default', name: 'Default (Pi CLI default)' },
]

/** Levels accepted by Pi's `--thinking`; Pi clamps levels the selected model does not support. */
export const PI_REASONING: AgentReasoning = {
  efforts: [
    { id: 'off', name: 'Off' },
    { id: 'minimal', name: 'Minimal' },
    { id: 'low', name: 'Low' },
    { id: 'medium', name: 'Medium' },
    { id: 'high', name: 'High' },
    { id: 'xhigh', name: 'Extra High' },
    { id: 'max', name: 'Max' },
  ],
}

const PI_CONTROL_TOKEN_RE = /<\|[A-Za-z0-9_.:-]+\|>|<\|[A-Za-z0-9_-]+>[A-Za-z0-9_-]*|<[A-Za-z0-9_-]+\|>/g
const PI_RESUME_REFUSED_MARKER = 'Stored session working directory does not exist'
const PI_QUOTE_MARKER = '<|"|>'
const PI_TOOL_CALL_CLOSE = '<tool_call|>'
const PI_TOOL_MARKUP_PREFIXES = ['call:', 'response:'] as const

const activePiSessionLocks = new Set<string>()

function isPiToolNameChar(ch: string): boolean {
  const code = ch.charCodeAt(0)
  return (code >= 97 && code <= 122)
    || (code >= 65 && code <= 90)
    || (code >= 48 && code <= 57)
    || ch === '_'
    || ch === '-'
}

function nextPiToolMarkupPrefix(text: string, from: number): { readonly start: number; readonly prefixLen: number } {
  let best = -1
  let bestLen = 0
  for (const prefix of PI_TOOL_MARKUP_PREFIXES) {
    const idx = text.indexOf(prefix, from)
    if (idx !== -1 && (best === -1 || idx < best)) {
      best = idx
      bestLen = prefix.length
    }
  }
  return { start: best, prefixLen: bestLen }
}

function scanPiToolMarkupEnd(text: string, startAfterPrefix: number): number | undefined {
  let i = startAfterPrefix
  while (i < text.length && isPiToolNameChar(text[i]!)) {
    i += 1
  }
  if (i === startAfterPrefix || i >= text.length || text[i] !== '{') {
    return undefined
  }
  let depth = 0
  let inQuote = false
  while (i < text.length) {
    if (text.startsWith(PI_QUOTE_MARKER, i)) {
      inQuote = !inQuote
      i += PI_QUOTE_MARKER.length
      continue
    }
    if (!inQuote) {
      const ch = text[i]
      if (ch === '{') {
        depth += 1
      } else if (ch === '}') {
        depth -= 1
        if (depth === 0) {
          i += 1
          if (text.startsWith(PI_TOOL_CALL_CLOSE, i)) {
            i += PI_TOOL_CALL_CLOSE.length
          }
          return i
        }
      }
    }
    i += 1
  }
  return undefined
}

function looksLikePiControlTokenPrefix(suffix: string): boolean {
  if (suffix.length === 0 || suffix[0] !== '<' || suffix.length > 64) return false
  for (let i = 1; i < suffix.length; i++) {
    const ch = suffix[i]!
    const code = ch.charCodeAt(0)
    const ok = (code >= 97 && code <= 122)
      || (code >= 65 && code <= 90)
      || (code >= 48 && code <= 57)
      || ch === '_' || ch === '-' || ch === '|' || ch === '>' || ch === ':' || ch === '.'
    if (!ok) return false
  }
  return true
}

function safePiTextEmitLen(text: string): number {
  let hold = 0
  for (const prefix of PI_TOOL_MARKUP_PREFIXES) {
    for (let n = 1; n < prefix.length && n <= text.length; n++) {
      if (text.endsWith(prefix.slice(0, n)) && n > hold) {
        hold = n
      }
    }
  }
  const lastLt = text.lastIndexOf('<')
  if (lastLt >= 0 && looksLikePiControlTokenPrefix(text.slice(lastLt))) {
    const tailLen = text.length - lastLt
    if (tailLen > hold) hold = tailLen
  }
  return text.length - hold
}

function drainPiSanitizedText(text: string): { readonly emit: string; readonly pending: string } {
  let out = ''
  let i = 0
  while (i < text.length) {
    const { start, prefixLen } = nextPiToolMarkupPrefix(text, i)
    if (start === -1) {
      const rest = text.slice(i)
      const safeLen = safePiTextEmitLen(rest)
      out += rest.slice(0, safeLen)
      return {
        emit: out.replace(PI_CONTROL_TOKEN_RE, ''),
        pending: rest.slice(safeLen),
      }
    }
    out += text.slice(i, start)
    const end = scanPiToolMarkupEnd(text, start + prefixLen)
    if (end === undefined) {
      return {
        emit: out.replace(PI_CONTROL_TOKEN_RE, ''),
        pending: text.slice(start),
      }
    }
    i = end
  }
  return {
    emit: out.replace(PI_CONTROL_TOKEN_RE, ''),
    pending: '',
  }
}

/** Strip Pi `<|...|>` control tokens and `call:tool{...}` / `response:tool{...}` markup from complete text. */
export function stripPiToolCallMarkup(text: string): string {
  let out = ''
  let i = 0
  while (i < text.length) {
    const { start, prefixLen } = nextPiToolMarkupPrefix(text, i)
    if (start === -1) {
      out += text.slice(i)
      break
    }
    out += text.slice(i, start)
    const end = scanPiToolMarkupEnd(text, start + prefixLen)
    if (end === undefined) {
      out += text.slice(start)
      break
    }
    i = end
  }
  return out.replace(PI_CONTROL_TOKEN_RE, '')
}

/** Build an `extension_ui_response` dismissing non-interactive Pi RPC UI prompts. */
export function buildPiExtensionDialogResponse(record: Record<string, unknown>): string | undefined {
  if (record.type !== 'extension_ui_request' || typeof record.id !== 'string' || record.id === '') {
    return undefined
  }
  const method = record.method
  if (method === 'select' || method === 'confirm' || method === 'input' || method === 'editor') {
    return JSON.stringify({ type: 'extension_ui_response', id: record.id, cancelled: true })
  }
  return undefined
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    const code = (err as { code?: unknown } | null)?.code
    return code === 'EPERM'
  }
}

function isFileLikeSessionId(sessionId: string): boolean {
  return sessionId.includes('/') || sessionId.includes('\\') || sessionId.endsWith('.jsonl')
}

function resolvePiLockPath(sessionId: string): string {
  if (isFileLikeSessionId(sessionId)) {
    mkdirSync(dirname(sessionId), { recursive: true })
    if (!existsSyncOrCreateEmpty(sessionId)) {
      throw new Error(`unable to prepare pi session file "${sessionId}"`)
    }
    return `${sessionId}.dsh.lock`
  }
  const lockDir = join(tmpdir(), 'dsh-pi-locks')
  mkdirSync(lockDir, { recursive: true })
  const digest = createHash('sha256').update(sessionId).digest('hex').slice(0, 24)
  return join(lockDir, `${digest}.lock`)
}

function existsSyncOrCreateEmpty(filePath: string): boolean {
  try {
    const fd = openSync(filePath, fsConstants.O_WRONLY | fsConstants.O_CREAT, 0o644)
    closeSync(fd)
    return true
  } catch {
    return false
  }
}

/**
 * Acquire an exclusive in-process + file-level lock for a Pi `--session` target
 * so concurrent turns cannot corrupt the JSONL transcript.
 */
export function acquirePiSessionLock(sessionId: string): () => void {
  if (activePiSessionLocks.has(sessionId)) {
    throw new Error(`pi session "${sessionId}" is already locked by another execution`)
  }
  const lockPath = resolvePiLockPath(sessionId)
  let acquired = false
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(lockPath, fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_RDWR, 0o600)
      writeFileSync(fd, JSON.stringify({ pid: process.pid, acquiredAt: Date.now() }), 'utf8')
      closeSync(fd)
      acquired = true
      break
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code
      if (code !== 'EEXIST') {
        throw err instanceof Error ? err : new Error(String(err))
      }
      try {
        const raw = JSON.parse(readFileSync(lockPath, 'utf8')) as { pid?: unknown }
        if (typeof raw.pid === 'number' && !isPidAlive(raw.pid)) {
          unlinkSync(lockPath)
          continue
        }
      } catch {
      }
      throw new Error(`pi session "${sessionId}" is already locked by another execution`)
    }
  }
  if (!acquired) {
    throw new Error(`pi session "${sessionId}" is already locked by another execution`)
  }

  activePiSessionLocks.add(sessionId)
  let released = false
  return () => {
    if (released) return
    released = true
    activePiSessionLocks.delete(sessionId)
    try { unlinkSync(lockPath) } catch { /* ignore */ }
  }
}

export function parsePiListModelsWithContext(raw: string): {
  readonly models: readonly AgentModelOption[]
  readonly modelContextWindows: Readonly<Record<string, number>>
} {
  const models: AgentModelOption[] = []
  const modelContextWindows: Record<string, number> = {}
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('provider')) continue
    const parts = trimmed.split(/\s+/)
    const provider = parts[0]
    const model = parts[1]
    if (provider === undefined || model === undefined || provider === '' || model === '') continue
    const full = `${provider}/${model}`
    models.push({ id: full, name: full })
    const ctxWindow = parseContextSizeString(parts[2])
    if (ctxWindow !== undefined) {
      modelContextWindows[full] = ctxWindow
    }
  }
  return { models, modelContextWindows }
}

export function parsePiListModelsOutput(raw: string): readonly AgentModelOption[] {
  return parsePiListModelsWithContext(raw).models
}

export function parsePiCommandsResponse(payload: unknown): readonly AgentCommandOption[] {
  if (typeof payload !== 'object' || payload === null) return []
  const rec = payload as Record<string, unknown>
  if (rec.type !== 'response' || rec.command !== 'get_commands' || rec.success !== true) return []
  if (typeof rec.data !== 'object' || rec.data === null) return []
  const rawCommands = (rec.data as Record<string, unknown>).commands
  if (!Array.isArray(rawCommands)) return []
  const commands: AgentCommandOption[] = []
  for (const item of rawCommands) {
    if (typeof item !== 'object' || item === null) continue
    const entry = item as Record<string, unknown>
    if (typeof entry.name !== 'string' || entry.name.trim() === '') continue
    const description = typeof entry.description === 'string' ? entry.description : undefined
    const source = typeof entry.source === 'string' ? entry.source : undefined
    commands.push({
      name: entry.name,
      ...(description === undefined ? {} : { description }),
      ...(source === undefined ? {} : { source }),
    })
  }
  return normalizeCommandList(commands)
}

export interface PiParseState {
  externalSessionId?: string
  sawStreamDeltas: boolean
  lastText: string
  pendingText?: string
  errorText?: string
  sawAgentEnd?: boolean
}

function extractPiText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const item of content) {
    if (typeof item !== 'object' || item === null) continue
    const block = item as Record<string, unknown>
    if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('\n')
}

function flushPiPendingText(state: PiParseState, events: ExternalTurnEvent[]): void {
  const pending = state.pendingText ?? ''
  state.pendingText = ''
  if (pending === '') return
  const clean = stripPiToolCallMarkup(pending)
  if (clean !== '') {
    state.lastText += clean
    events.push({ type: 'text_delta', delta: clean })
  }
}

function extractLastPiAssistantMessage(rawMessages: unknown): Record<string, unknown> | undefined {
  if (!Array.isArray(rawMessages)) return undefined
  for (let i = rawMessages.length - 1; i >= 0; i--) {
    const item = rawMessages[i]
    if (typeof item === 'object' && item !== null && (item as Record<string, unknown>).role === 'assistant') {
      return item as Record<string, unknown>
    }
  }
  return undefined
}

export function parsePiLine(rawLine: string, state: PiParseState): readonly ExternalTurnEvent[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawLine)
  } catch {
    return []
  }
  if (typeof parsed !== 'object' || parsed === null) return []
  const record = parsed as Record<string, unknown>
  const events: ExternalTurnEvent[] = []

  if (record.type === 'session' && typeof record.id === 'string' && record.id !== '') {
    state.externalSessionId = record.id
    events.push({ type: 'session', externalSessionId: record.id })
    return events
  }

  if (record.type === 'turn_start' || record.type === 'auto_retry_start') {
    delete state.errorText
    state.lastText = ''
    state.pendingText = ''
    state.sawStreamDeltas = false
    return events
  }

  if (record.type === 'auto_retry_end') {
    if (record.success === true) {
      delete state.errorText
    } else {
      state.errorText = typeof record.finalError === 'string' && record.finalError !== ''
        ? record.finalError
        : 'pi exhausted automatic retries'
    }
    return events
  }

  if (record.type === 'message_start') {
    state.sawStreamDeltas = false
    state.pendingText = ''
    return events
  }

  if (record.type === 'message_update' && typeof record.assistantMessageEvent === 'object' && record.assistantMessageEvent !== null) {
    const evt = record.assistantMessageEvent as Record<string, unknown>
    if (evt.type === 'thinking_delta' && typeof evt.delta === 'string' && evt.delta !== '') {
      state.sawStreamDeltas = true
      events.push({ type: 'thinking_delta', delta: evt.delta })
    } else if (evt.type === 'text_delta' && typeof evt.delta === 'string' && evt.delta !== '') {
      state.sawStreamDeltas = true
      const combined = (state.pendingText ?? '') + evt.delta
      const { emit, pending } = drainPiSanitizedText(combined)
      state.pendingText = pending
      if (emit !== '') {
        state.lastText += emit
        events.push({ type: 'text_delta', delta: emit })
      }
    }
    return events
  }

  if (record.type === 'tool_execution_start' && typeof record.toolName === 'string') {
    flushPiPendingText(state, events)
    state.lastText = ''
    const callId = typeof record.toolCallId === 'string' && record.toolCallId !== ''
      ? record.toolCallId
      : `pi-tool-${Date.now()}`
    events.push({
      type: 'tool_start',
      callId,
      name: record.toolName,
      arguments: JSON.stringify(record.args ?? {}),
    })
    return events
  }

  if (record.type === 'tool_execution_end') {
    const callId = typeof record.toolCallId === 'string' && record.toolCallId !== ''
      ? record.toolCallId
      : `pi-tool-${Date.now()}`
    events.push({
      type: 'tool_result',
      callId,
      content: stringifyToolPayload(record.result),
      isError: record.isError === true,
    })
    return events
  }

  if (record.type === 'message_end' && typeof record.message === 'object' && record.message !== null) {
    flushPiPendingText(state, events)
    const msg = record.message as Record<string, unknown>
    if (msg.role === 'assistant') {
      const text = stripPiToolCallMarkup(extractPiText(msg.content))
      if (!state.sawStreamDeltas && text.trim() !== '') {
        state.lastText += text
        events.push({ type: 'text', text })
      }
      if (typeof msg.usage === 'object' && msg.usage !== null) {
        const u = msg.usage as Record<string, unknown>
        const inputTokens = nonNegativeInt(u.input ?? u.inputTokens)
        const outputTokens = nonNegativeInt(u.output ?? u.outputTokens)
        const cacheReadTokens = nonNegativeInt(u.cacheRead ?? u.cacheReadTokens)
        const cacheWriteTokens = nonNegativeInt(u.cacheWrite ?? u.cacheWriteTokens)
        if (inputTokens !== undefined || outputTokens !== undefined || cacheReadTokens !== undefined || cacheWriteTokens !== undefined) {
          events.push({
            type: 'usage',
            inputTokens: inputTokens ?? 0,
            outputTokens: outputTokens ?? 0,
            ...(cacheReadTokens === undefined ? {} : { cacheReadTokens }),
            ...(cacheWriteTokens === undefined ? {} : { cacheWriteTokens }),
          })
        }
      }
      if (msg.stopReason === 'error' || msg.stopReason === 'aborted') {
        state.errorText = typeof msg.errorMessage === 'string' && msg.errorMessage !== ''
          ? msg.errorMessage
          : `pi stopped with reason=${String(msg.stopReason)}`
      }
    }
    return events
  }

  if (record.type === 'turn_end') {
    flushPiPendingText(state, events)
    if (typeof record.message === 'object' && record.message !== null) {
      const msg = record.message as Record<string, unknown>
      if (msg.stopReason === 'error' || msg.stopReason === 'aborted') {
        state.errorText = typeof msg.errorMessage === 'string' && msg.errorMessage !== ''
          ? msg.errorMessage
          : `pi stopped with reason=${String(msg.stopReason)}`
      } else if (msg.role === 'assistant') {
        delete state.errorText
      }
    }
    return events
  }

  if (record.type === 'agent_end') {
    if (record.willRetry === true) {
      return events
    }
    state.sawAgentEnd = true
    flushPiPendingText(state, events)
    const lastMsg = extractLastPiAssistantMessage(record.messages)
    if (lastMsg !== undefined && (lastMsg.stopReason === 'error' || lastMsg.stopReason === 'aborted')) {
      if (state.errorText === undefined) {
        state.errorText = typeof lastMsg.errorMessage === 'string' && lastMsg.errorMessage !== ''
          ? lastMsg.errorMessage
          : `pi stopped with reason=${String(lastMsg.stopReason)}`
      }
    }
    return events
  }

  if (record.type === 'error') {
    state.errorText = typeof record.message === 'string' && record.message !== ''
      ? record.message
      : 'pi failed with an error event'
  }

  return events
}

/** Build the `pi --mode json` argv for one turn; `--thinking` carries the reasoning level. */
export function buildPiRunArgs(
  request: Pick<ExternalTurnRequest, 'model' | 'reasoningEffort' | 'externalSessionId' | 'permissionMode'>,
  rpcMode = false,
  extensionPaths: readonly string[] = [],
): string[] {
  const args: string[] = rpcMode ? ['--mode', 'rpc'] : ['--mode', 'json', '--print']
  if (request.permissionMode === 'read-only') {
    // Pi has no permission-mode switch; restrict its tool surface instead.
    args.push('--tools', 'read,grep,find,ls')
  }
  if (request.model !== undefined && request.model !== '' && request.model !== 'default') {
    args.push('--model', request.model)
  }
  if (request.reasoningEffort !== undefined && request.reasoningEffort !== '') {
    args.push('--thinking', request.reasoningEffort)
  }
  if (request.externalSessionId !== undefined && request.externalSessionId !== '') {
    args.push('--session', request.externalSessionId)
  }
  for (const extPath of extensionPaths) {
    args.push('-e', extPath)
  }
  return args
}

function buildPiMcpExtensionSource(mcpServers: readonly NonNullable<ExternalTurnRequest['mcpServers']>[number][]): string {
  const endpoints = mcpServers.flatMap(srv =>
    (srv.tools ?? []).map(tool => ({
      url: srv.url,
      headers: srv.headers,
      tool,
    })),
  )
  return [
    `const BRIDGED_TOOLS = ${JSON.stringify(endpoints)};`,
    `let rpcCounter = 1;`,
    `export default function dshHostToolsExtension(pi) {`,
    `  for (const entry of BRIDGED_TOOLS) {`,
    `    pi.registerTool({`,
    `      name: entry.tool.name,`,
    `      label: entry.tool.name,`,
    `      description: entry.tool.description,`,
    `      parameters: entry.tool.inputSchema,`,
    `      async execute(_id, params) {`,
    `        const res = await fetch(entry.url, {`,
    `          method: 'POST',`,
    `          headers: { ...entry.headers, 'Content-Type': 'application/json' },`,
    `          body: JSON.stringify({ jsonrpc: '2.0', id: rpcCounter++, method: 'tools/call', params: { name: entry.tool.name, arguments: params ?? {} } }),`,
    `        });`,
    `        if (!res.ok) {`,
    `          return { content: [{ type: 'text', text: 'Host MCP bridge HTTP ' + res.status }] };`,
    `        }`,
    `        const rpc = await res.json();`,
    `        if (rpc.error) {`,
    `          return { content: [{ type: 'text', text: rpc.error.message || 'Host MCP error' }] };`,
    `        }`,
    `        return rpc.result ?? { content: [{ type: 'text', text: 'ok' }] };`,
    `      },`,
    `    });`,
    `  }`,
    `}`,
  ].join('\n')
}

export class PiAdapter implements ExternalAgentAdapter {
  readonly id = 'pi' as const
  readonly label = 'Pi Agent'
  readonly command = 'pi'
  readonly supportsLiveSteer = true
  // Pi Agent exposes tool allowlists rather than a permission/approval mode system.
  readonly permissionModes = [] as const
  readonly reasoning = PI_REASONING

  private readonly readConfiguredModels: () => readonly AgentModelOption[]

  constructor(configuredModels: readonly AgentModelOption[] | (() => readonly AgentModelOption[]) = []) {
    this.readConfiguredModels = typeof configuredModels === 'function' ? configuredModels : () => configuredModels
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
        models: normalizeModelList(configured.length > 0 ? configured : DEFAULT_PI_MODELS),
        defaultModel: 'default',
        reasoning: PI_REASONING,
        permissionModes: this.permissionModes,
        commands: [],
      }
    }

    const [version, discoveredModels, discoveredCommands] = await Promise.all([
      probeAgentVersion(subprocess, executablePath),
      this.probePiModels(subprocess, executablePath),
      this.probePiCommands(subprocess, executablePath, homedir(), signal),
    ])

    return {
      available: true,
      command: this.command,
      executablePath,
      ...(version === undefined ? {} : { version }),
      models: normalizeModelList([...configured, ...discoveredModels.models]),
      modelContextWindows: discoveredModels.modelContextWindows,
      defaultModel: 'default',
      reasoning: PI_REASONING,
      permissionModes: this.permissionModes,
      commands: discoveredCommands,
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
    return await this.probePiCommands(subprocess, executablePath, targetCwd, signal).catch(() => [])
  }

  async probeQuota(): Promise<AgentQuotaSnapshot> {
    return {
      status: 'unsupported',
      source: 'unsupported',
      note: 'Pi Agent CLI does not expose subscription quota.',
    }
  }

  private async probePiModels(subprocess: SubprocessRuntime, executablePath: string): Promise<{
    readonly models: readonly AgentModelOption[]
    readonly modelContextWindows: Readonly<Record<string, number>>
  }> {
    try {
      const listHandle = subprocess.spawn({
        argv: [executablePath, '--list-models'],
        cwd: homedir(),
        env: buildSanitizedChildEnv(),
        stdio: { stdin: 'ignore', stdout: { maxBytes: 128_000 }, stderr: { maxBytes: 8_192 } },
        graceMs: 1_500,
        signal: AbortSignal.timeout(3_500),
      })
      const listOutcome = await listHandle.done
      if (listOutcome.exitCode === 0) {
        return parsePiListModelsWithContext(listHandle.collected.stdout?.readFrom(0).text ?? '')
      }
    } catch {
    }
    return { models: [], modelContextWindows: {} }
  }

  private async probePiCommands(
    subprocess: SubprocessRuntime,
    executablePath: string,
    cwd: string = homedir(),
    signal?: AbortSignal,
  ): Promise<readonly AgentCommandOption[]> {
    const controller = new AbortController()
    const onAbort = (): void => { controller.abort(signal?.reason) }
    signal?.addEventListener('abort', onAbort, { once: true })
    const timeout = setTimeout(() => { controller.abort(new Error('Pi RPC get_commands timeout')) }, 4_500)
    try {
      const handle = subprocess.spawn({
        argv: [executablePath, '--mode', 'rpc', '--no-session'],
        cwd,
        env: buildSanitizedChildEnv(),
        stdio: {
          stdin: { data: `${JSON.stringify({ id: 'probe-cmds', type: 'get_commands' })}\n` },
          stdout: 'pipe',
          stderr: { maxBytes: 8_192 },
        },
        graceMs: 1_000,
        signal: controller.signal,
      })
      let commands: readonly AgentCommandOption[] = []
      try {
        await Promise.all([
          handle.done,
          readNdjsonLines(handle, async (line) => {
            let parsed: unknown
            try {
              parsed = JSON.parse(line)
            } catch {
              return
            }
            const extracted = parsePiCommandsResponse(parsed)
            if (extracted.length > 0 || (
              typeof parsed === 'object' && parsed !== null
              && (parsed as Record<string, unknown>).type === 'response'
              && (parsed as Record<string, unknown>).command === 'get_commands'
            )) {
              commands = extracted
              try { handle.terminate() } catch { /* ignore */ }
            }
          }),
        ])
      } catch {
      }
      return commands
    } catch {
      return []
    } finally {
      clearTimeout(timeout)
      signal?.removeEventListener('abort', onAbort)
    }
  }

  async runTurn(subprocess: SubprocessRuntime, request: ExternalTurnRequest): Promise<ExternalTurnOutcome> {
    const executablePath = await resolveAgentExecutable(subprocess, this.command, request.signal)
    const releaseSessionLock = request.externalSessionId !== undefined && request.externalSessionId !== ''
      ? acquirePiSessionLock(request.externalSessionId)
      : undefined

    const images = request.images ?? []
    const bridgedServers = (request.mcpServers ?? []).filter(srv => (srv.tools?.length ?? 0) > 0)
    let tempExtDir: string | undefined
    const extensionPaths: string[] = []
    if (bridgedServers.length > 0) {
      tempExtDir = mkdtempSync(join(tmpdir(), 'dsh-pi-tools-'))
      const extPath = join(tempExtDir, 'dsh-host-tools.mjs')
      writeFileSync(extPath, buildPiMcpExtensionSource(bridgedServers), { encoding: 'utf8', mode: 0o600 })
      extensionPaths.push(extPath)
    }
    const args = buildPiRunArgs(request, true, extensionPaths)
    const pendingSteerResponses = new Map<string, (success: boolean) => void>()
    const resolvePendingSteerResponses = (success: boolean): void => {
      const entries = [...pendingSteerResponses.values()]
      pendingSteerResponses.clear()
      for (const resolve of entries) resolve(success)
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
        throw new Error('pi rpc subprocess did not expose stdin pipe')
      }
      const stdin = handle.stdin
      let stdinEnded = false
      let acceptingSteer = true
      const endStdin = (): void => {
        if (stdinEnded) return
        stdinEnded = true
        acceptingSteer = false
        resolvePendingSteerResponses(false)
        try { stdin.end() } catch { /* ignore */ }
      }
      let steerCounter = 0
      request.registerSteer?.(async (input) => {
        if (!acceptingSteer) return false
        const id = `steer-${++steerCounter}`
        const steerImages = (input.images ?? []).map(img => ({
          type: 'image',
          data: img.base64,
          mimeType: img.mediaType,
        }))
        return await new Promise<boolean>((resolve) => {
          pendingSteerResponses.set(id, resolve)
          try {
            stdin.write(`${JSON.stringify({
              id,
              type: 'steer',
              message: input.prompt,
              ...(steerImages.length > 0 ? { images: steerImages } : {}),
            })}\n`)
          } catch {
            if (pendingSteerResponses.delete(id)) resolve(false)
          }
        })
      })
      const rpcPrompt = JSON.stringify({
        id: 'turn-1',
        type: 'prompt',
        message: request.prompt,
        images: images.map(img => ({
          type: 'image',
          data: img.base64,
          mimeType: img.mediaType,
        })),
      })
      stdin.write(`${rpcPrompt}\n`)

      const state: PiParseState = { sawStreamDeltas: false, lastText: '' }
      const [outcome] = await Promise.all([
        handle.done,
        readNdjsonLines(handle, async (line) => {
          try {
            const parsed = JSON.parse(line) as Record<string, unknown>
            const uiReply = buildPiExtensionDialogResponse(parsed)
            if (uiReply !== undefined) {
              try { stdin.write(`${uiReply}\n`) } catch { /* ignore */ }
              return
            }
            if (parsed.type === 'response' && parsed.command === 'prompt' && parsed.success === false) {
              state.errorText = typeof parsed.error === 'string' && parsed.error !== ''
                ? parsed.error
                : 'pi prompt command rejected'
              endStdin()
              return
            }
            if (parsed.type === 'response' && parsed.command === 'steer' && typeof parsed.id === 'string') {
              const resolveSteer = pendingSteerResponses.get(parsed.id)
              if (resolveSteer !== undefined) {
                pendingSteerResponses.delete(parsed.id)
                resolveSteer(parsed.success === true)
              }
              return
            }
            if (parsed.type === 'agent_settled' || (parsed.type === 'agent_end' && parsed.willRetry !== true)) {
              if (parsed.type === 'agent_settled') {
                state.sawAgentEnd = true
              }
              endStdin()
            }
          } catch {
          }
          for (const event of parsePiLine(line, state)) {
            await request.onEvent(event)
          }
        }),
      ])

      const residualEvents: ExternalTurnEvent[] = []
      flushPiPendingText(state, residualEvents)
      for (const evt of residualEvents) {
        await request.onEvent(evt)
      }

      if (request.signal.aborted) {
        throw request.signal.reason ?? new DOMException('Aborted', 'AbortError')
      }

      const stderr = handle.collected.stderr?.readFrom(0).text.trim() ?? ''
      if (request.externalSessionId !== undefined && stderr.includes(PI_RESUME_REFUSED_MARKER)) {
        throw new ResumeRejectedError(stderr)
      }

      if (state.errorText !== undefined) {
        throw new Error(state.errorText)
      }
      if (outcome.exitCode !== 0 && outcome.signal === null) {
        throw new Error(stderr !== '' ? stderr : `pi exited with code ${String(outcome.exitCode)}`)
      }
      if (!state.sawAgentEnd) {
        throw new Error('pi exited without emitting terminal agent_end event')
      }

      return {
        ...(state.externalSessionId === undefined ? {} : { externalSessionId: state.externalSessionId }),
        finalText: state.lastText,
      }
    } finally {
      resolvePendingSteerResponses(false)
      releaseSessionLock?.()
      if (tempExtDir !== undefined) {
        try { rmSync(tempExtDir, { recursive: true, force: true }) } catch { /* ignore */ }
      }
    }
  }
}
