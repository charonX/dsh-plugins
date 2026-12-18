import type { Context } from '@deepseek-ai/cordis'
import { emitAgentEvent, type Agent, type AssistantStreamFrame } from '@deepseek-ai/dsh-agent'
import type { AttachmentStore } from '@deepseek-ai/dsh-attachment'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  AssistantStreamAccumulator,
  BlockAssembler,
  boundContextSummary,
  createAssistantMessage,
  createToolResultMessage,
  createUserMessage,
  type AssistantStreamRecord,
  type ContentBlock,
  type LlmAttemptId,
  type MessageId,
  type StreamChunk,
  type TokenUsage,
  type ToolCallId,
} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-llm/types'
import { TOOL_NOT_STARTED, type SessionEventMap, type SessionSeq, type UserMessage } from '@deepseek-ai/dsh-session'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { estimateTokensFromText, resolveFallbackContextWindow } from './context-windows.ts'
import { StreamingExternalLinkNormalizer, normalizeExternalFileLinks } from './external-links.ts'
import type { ExternalAgentCatalog } from './llm-providers.ts'
import { applyScheduleBindingForTurn } from './schedule-binding.ts'
import type {
  AgentQuotaSnapshot,
  ExternalAgentId,
  ScheduleAgentBinding,
} from './types.ts'
import {
  agentIdFromPreset,
  agentIdFromProvider,
} from './types.ts'
import {
  ExternalResumeRejectedError,
  explainExecFormatError,
  isBackgroundCapableTool,
  isResumeRejectedError,
  type ExternalAgentAdapter,
  type ExternalAsyncEvent,
  type ExternalImageInput,
  type ExternalMcpServerConfig,
  type ExternalPermissionPolicy,
  type ExternalSteerHandler,
  type ExternalTurnEvent,
  type ExternalTurnOutcome,
  type ExternalUsageReport,
} from './adapters/index.ts'
import type { ExternalSessionStore } from './session-store.ts'

declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    'external-wakeup': {
      readonly kind: 'external-wakeup'
      readonly form: 'notice'
      readonly summary: string
    }
  }
}

const IMMEDIATE_TASK_TOOL_RE = /^(?:agent|task|subagent|invoke_subagent|swarm|schedule)$/iu

interface BackgroundToolMeta {
  readonly callId: string
  readonly name: string
  readonly toolName?: string
  readonly title?: string
  readonly kind?: string
  readonly arguments: string
  readonly startedAt: number
}

interface BgCoordinator {
  unsubscribe?: () => void
  wakeupQueued: boolean
  pendingWakeupAfterRun: boolean
  readonly backgroundMeta: Map<string, BackgroundToolMeta>
}

function reportRecoveryFailure(label: string, error: unknown): void {
  const detail = error instanceof Error ? error.message : String(error)
  console.warn(`[external-agents] ${label} failed: ${detail}`)
}

function appendIgnoringFailure<K extends 'tool/result' | 'step/end'>(
  agent: Agent,
  type: K,
  data: SessionEventMap[K],
  label: string,
): void {
  try {
    if (type === 'tool/result') {
      agent.session.append('tool/result', data as unknown as SessionEventMap['tool/result'], { surfaceOp: 'append' })
    } else {
      agent.session.append('step/end', data as unknown as SessionEventMap['step/end'])
    }
  } catch (error) {
    reportRecoveryFailure(label, error)
  }
}

function taskLabelForTool(name: string, toolName?: string, subagentType?: string): string {
  if (subagentType !== undefined && subagentType !== '') return subagentType
  const raw = (toolName ?? name).trim()
  if (raw === 'run_command') return 'Command'
  if (raw === 'schedule') return 'Timer'
  if (raw !== '') return raw
  return 'Task'
}

function taskDescriptionForTool(name: string, argumentsJson: string, title?: string): string {
  try {
    const parsed = JSON.parse(argumentsJson) as Record<string, unknown>
    for (const key of ['description', 'toolSummary', 'ToolSummary', 'CommandLine', 'command', 'Prompt', 'title']) {
      const value = parsed[key]
      if (typeof value === 'string' && value.trim() !== '') return value.trim()
    }
  } catch {
  }
  return title !== undefined && title !== '' ? title : name
}

function taskSubagentTypeForTool(argumentsJson: string): string | undefined {
  try {
    const parsed = JSON.parse(argumentsJson) as Record<string, unknown>
    if (typeof parsed.subagent_type === 'string' && parsed.subagent_type !== '') {
      return parsed.subagent_type
    }
  } catch {
  }
  return undefined
}

function createWakeupUserMessage(): UserMessage {
  return createUserMessage({
    content: [{ type: 'text', text: '' }],
    source: {
      kind: 'external-wakeup',
      form: 'notice',
      summary: boundContextSummary('Background task update'),
    },
  })
}

interface AgentStreamCounter {
  attempt: number
  revision: number
}

class LiveExternalAttempt {
  private readonly accumulator = new AssistantStreamAccumulator()
  private readonly assembler = new BlockAssembler()
  private readonly attemptId: LlmAttemptId
  private index = 0
  private started = false
  private ended = false
  private currentTextIndex: number | undefined
  private currentThinkingIndex: number | undefined
  private nextBlockIndex = 0
  private readonly linkNormalizer = new StreamingExternalLinkNormalizer()

  constructor(
    private readonly ctx: Context,
    private readonly agent: Agent,
    private readonly turn: number,
    private readonly step: number,
    private readonly counters: AgentStreamCounter,
  ) {
    this.attemptId = brandString<LlmAttemptId>(`${agent.id}:${++counters.attempt}`)
  }

  private emitFrame(frame: AssistantStreamFrame): void {
    emitAgentEvent(this.ctx, this.agent, 'agent/assistant-stream', { frame })
  }

  ensureStarted(): void {
    if (this.started) return
    this.started = true
    this.emitFrame({
      type: 'start',
      attemptId: this.attemptId,
      revision: ++this.counters.revision,
      turn: this.turn,
      step: this.step,
    })
  }

  pushChunk(chunk: StreamChunk): void {
    this.ensureStarted()
    const timed = this.accumulator.push({ time: Date.now(), chunk })
    this.assembler.push(timed.chunk)
    this.emitFrame({
      type: 'chunk',
      attemptId: this.attemptId,
      revision: this.counters.revision,
      index: this.index++,
      time: timed.time,
      chunk: timed.chunk,
    })
  }

  pushThinkingDelta(delta: string): void {
    if (delta === '') return
    if (this.currentThinkingIndex === undefined) {
      this.closeOpenTextBlock()
      const idx = this.nextBlockIndex++
      this.currentThinkingIndex = idx
      this.pushChunk({ type: 'block-start', index: idx, blockType: 'reasoning' })
    }
    this.pushChunk({ type: 'reasoning-delta', index: this.currentThinkingIndex, text: delta })
  }

  pushTextDelta(delta: string): void {
    if (delta === '') return
    const normalized = this.linkNormalizer.push(delta)
    if (normalized === '') return
    this.emitNormalizedTextDelta(normalized)
  }

  private emitNormalizedTextDelta(text: string): void {
    if (this.currentTextIndex === undefined) {
      this.closeOpenThinkingBlock()
      const idx = this.nextBlockIndex++
      this.currentTextIndex = idx
      this.pushChunk({ type: 'block-start', index: idx, blockType: 'text' })
    }
    this.pushChunk({ type: 'text-delta', index: this.currentTextIndex, text })
  }

  private closeOpenThinkingBlock(): void {
    if (this.currentThinkingIndex === undefined) return
    const idx = this.currentThinkingIndex
    this.currentThinkingIndex = undefined
    const existing = this.assembler.interruptedBlocks().find((_, pos) => pos === idx)
    const text = existing?.type === 'reasoning' ? existing.text : ''
    this.pushChunk({ type: 'block-end', index: idx, block: { type: 'reasoning', text } })
  }

  private closeOpenTextBlock(): void {
    const tail = this.linkNormalizer.flush()
    if (tail !== '') {
      this.emitNormalizedTextDelta(tail)
    }
    if (this.currentTextIndex === undefined) return
    const idx = this.currentTextIndex
    this.currentTextIndex = undefined
    const existing = this.assembler.interruptedBlocks().find((_, pos) => pos === idx)
    const text = existing?.type === 'text' ? existing.text : ''
    this.pushChunk({ type: 'block-end', index: idx, block: { type: 'text', text } })
  }

  closeNarrativeBlocks(): void {
    this.closeOpenThinkingBlock()
    this.closeOpenTextBlock()
  }

  hasAnyOutput(): boolean {
    return this.started
  }

  isEnded(): boolean {
    return this.ended
  }

  blocksForPersistence(): ContentBlock[] {
    this.closeNarrativeBlocks()
    return this.assembler.interruptedBlocks()
  }

  finishAndAppendMessage(
    provider: string,
    model: string,
    extraToolBlocks: readonly ContentBlock[] = [],
    interrupted = false,
    usage?: TokenUsage,
  ): SessionSeq {
    this.closeNarrativeBlocks()
    const blocks: ContentBlock[] = [...this.blocksForPersistence(), ...extraToolBlocks]
    if (usage !== undefined && this.started) {
      this.pushChunk({ type: 'usage', usage })
    }
    if (this.started) {
      this.pushChunk({
        type: 'finish',
        reason: extraToolBlocks.length > 0 ? { kind: 'tool-calls' } : { kind: 'stop' },
      })
    }
    const message = createAssistantMessage({
      content: blocks,
      source: { provider, model },
    })
    const seq = this.agent.session.append('assistant/message', {
      turn: this.turn,
      step: this.step,
      message,
      stream: [...this.accumulator.snapshot()] as AssistantStreamRecord[],
      ...(usage === undefined ? {} : { usage }),
      ...(interrupted ? { interrupted: true as const } : {}),
    }, { surfaceOp: 'append' }).seq
    const wasStarted = this.started
    const wasEnded = this.ended
    this.ended = true
    if (wasStarted && !wasEnded) {
      this.emitFrame({
        type: 'end',
        attemptId: this.attemptId,
        revision: this.counters.revision,
        index: this.index,
        outcome: { kind: 'committed', eventType: 'assistant/message', seq },
      })
    }
    return seq
  }

  abandonIfStarted(): void {
    if (!this.started || this.ended) return
    this.ended = true
    this.emitFrame({
      type: 'end',
      attemptId: this.attemptId,
      revision: this.counters.revision,
      index: this.index,
      outcome: { kind: 'abandoned' },
    })
  }
}

export function extractUserPrompt(messages: readonly UserMessage[]): string {
  const sections: string[] = []
  for (const message of messages) {
    const parts: string[] = []
    for (const block of message.content) {
      if (block.type === 'text') {
        parts.push(block.text)
      } else if (block.type === 'image') {
        parts.push(`[image attachment: ${block.attachment.mediaType}]`)
      } else if (block.type === 'file') {
        parts.push(`[file attachment: ${block.attachment.name}]`)
      }
    }
    const text = parts.join('\n').trim()
    if (text !== '') sections.push(text)
  }
  return sections.join('\n\n')
}

export async function extractUserTurnPayload(
  messages: readonly UserMessage[],
  attachments: AttachmentStore | undefined,
  signal?: AbortSignal,
): Promise<{ readonly prompt: string; readonly images: readonly ExternalImageInput[] }> {
  const sections: string[] = []
  const images: ExternalImageInput[] = []
  for (const message of messages) {
    const parts: string[] = []
    for (const block of message.content) {
      if (block.type === 'text') {
        parts.push(block.text)
      } else if (block.type === 'image') {
        if (attachments !== undefined) {
          try {
            const stored = await attachments.readImage(block.attachment, signal)
            const hostPath = attachments.imageHostPath(block.attachment)
            images.push({
              mediaType: stored.ref.mediaType,
              base64: Buffer.from(stored.data).toString('base64'),
              ...(hostPath === undefined ? {} : { hostPath }),
              ...(stored.ref.name === undefined ? {} : { name: stored.ref.name }),
              width: stored.ref.width,
              height: stored.ref.height,
            })
            continue
          } catch {
          }
        }
        parts.push(`[image attachment: ${block.attachment.mediaType}]`)
      } else if (block.type === 'file') {
        const hostPath = attachments?.fileHostPath(block.attachment)
        parts.push(
          hostPath !== undefined
            ? `[file attachment: ${block.attachment.name} (${hostPath})]`
            : `[file attachment: ${block.attachment.name}]`,
        )
      }
    }
    const text = parts.join('\n').trim()
    if (text !== '') sections.push(text)
  }
  return {
    prompt: sections.join('\n\n'),
    images,
  }
}

export interface TurnDriverDeps {
  readonly ctx: Context
  readonly adapters: ReadonlyMap<ExternalAgentId, ExternalAgentAdapter>
  readonly store: ExternalSessionStore
  readonly getSubprocess: () => SubprocessRuntime | undefined
  readonly getPermissionPolicy: () => ExternalPermissionPolicy
  readonly resolvePresetForSession: (agent: Agent) => string | null
  readonly getDefaultModel?: (agentId: ExternalAgentId) => string | undefined
  readonly getDefaultReasoningEffort?: (agentId: ExternalAgentId) => string | undefined
  readonly getModelContextWindow?: (agentId: ExternalAgentId, model: string) => number | undefined
  readonly resolveMcpServers?: (dshSessionId: string) => Promise<readonly ExternalMcpServerConfig[]>
  readonly onQuotaUpdate?: (agentId: ExternalAgentId, snapshot: AgentQuotaSnapshot) => void
  readonly getScheduleBinding?: (scheduleId: string) => ScheduleAgentBinding | undefined
  readonly catalog?: ExternalAgentCatalog
}

/**
 * Resolve which external agent (if any) owns this session:
 * explicit store binding takes priority, then `AgentPreset` binding (`ext-*`),
 * and finally an unpresetted `ext-*` model selection (for automated/headless tasks).
 */
export function resolveSessionExternalAgent(
  agent: Agent,
  store: ExternalSessionStore,
  resolvePresetForSession: (agent: Agent) => string | null,
  modelProvider?: string,
): ExternalAgentId | undefined {
  const binding = store.get(agent.id)
  if (binding !== undefined) {
    return binding.agentId === 'native' ? undefined : binding.agentId
  }
  const preset = resolvePresetForSession(agent)
  const fromPreset = agentIdFromPreset(preset)
  if (fromPreset !== undefined) return fromPreset
  if (preset === null) {
    const fromModel = agentIdFromProvider(modelProvider)
    if (fromModel !== undefined) {
      store.setAgent(agent.id, fromModel)
      return fromModel
    }
  }
  return undefined
}

export function installExternalTurnDriver(deps: TurnDriverDeps): () => void {
  const countersByAgent = new WeakMap<Agent, AgentStreamCounter>()
  const coordinators = new Map<string, BgCoordinator>()
  const settledExternalTurns = new WeakMap<Agent, Set<number>>()
  const guardedAgents = new WeakSet<Agent>()
  const guardDisposers = new Set<() => void>()

  const markTurnSettled = (agent: Agent, turn: number): void => {
    let turns = settledExternalTurns.get(agent)
    if (turns === undefined) {
      turns = new Set<number>()
      settledExternalTurns.set(agent, turns)
    }
    turns.add(turn)
  }

  const installOuterGuard = (agent: Agent): void => {
    if (guardedAgents.has(agent) || typeof agent.ctx?.on !== 'function') return
    guardedAgents.add(agent)
    // Register after preset setup (`agent/created`) with `prepend: true` so
    // preset `agent/pre-step` wrappers (`time-context`, `tool-skill`, etc.)
    // cannot re-populate `decision.messages` after `external-agents` already
    // finished the turn and trigger a stray DSH `llm.stream()` on `ext-*`.
    const disposeGuard = agent.ctx.on('agent/pre-step', async (payload, next) => {
      const decision = await next()
      const turns = settledExternalTurns.get(payload.agent)
      if (decision.kind === 'enter' && turns?.has(payload.turn)) {
        turns.delete(payload.turn)
        return { kind: 'enter', messages: [] }
      }
      return decision
    }, { prepend: true })
    guardDisposers.add(disposeGuard)
  }

  for (const existing of deps.ctx.agents?.list?.() ?? []) {
    installOuterGuard(existing)
  }

  const disposeCreatedObserver = deps.ctx.on('agent/created', ({ agent }) => {
    installOuterGuard(agent)
  }, { global: true })

  const getCounter = (agent: Agent): AgentStreamCounter => {
    let entry = countersByAgent.get(agent)
    if (entry === undefined) {
      entry = { attempt: 0, revision: 0 }
      countersByAgent.set(agent, entry)
    }
    return entry
  }

  const getCoordinator = (sessionId: string): BgCoordinator => {
    let coord = coordinators.get(sessionId)
    if (coord === undefined) {
      coord = {
        wakeupQueued: false,
        pendingWakeupAfterRun: false,
        backgroundMeta: new Map(),
      }
      coordinators.set(sessionId, coord)
    }
    return coord
  }

  const scheduleWakeupIfReady = (agent: Agent, coord: BgCoordinator): void => {
    if (coord.wakeupQueued || deps.store.isRunning(agent.id)) return
    coord.wakeupQueued = true
    coord.pendingWakeupAfterRun = false
    try {
      agent.followup(createWakeupUserMessage())
    } catch {
      coord.wakeupQueued = false
    }
  }

  /**
   * An external turn is driven entirely inside `agent/pre-step` and returns an
   * empty decision. The native loop treats that as a completed turn and stops
   * without claiming inbox work that arrived while the external CLI was busy.
   * Re-submit any stranded pending input once the driver is idle so steering
   * and queued follow-ups actually run.
   */
  const wakePendingAfterIdle = (agent: Agent): void => {
    void agent.whenIdle().then(() => {
      if (agent.status !== 'idle') return
      const nextSteps = agent.inbox.nextStep
      if (nextSteps.some(message => message.source.kind === 'user')) {
        // Re-submit the tail so the original order is preserved; claiming the
        // wake turn still takes every pending next-step message in order.
        const lastStep = nextSteps[nextSteps.length - 1]
        if (lastStep !== undefined && agent.inbox.remove(lastStep.id)) agent.steer(lastStep)
        return
      }
      const lastTurn = agent.inbox.nextTurn.at(-1)
      if (lastTurn !== undefined && agent.inbox.remove(lastTurn.id)) agent.followup(lastTurn)
    }).catch(() => {})
  }

  const ensureSubscribed = (agent: Agent, adapter: ExternalAgentAdapter, coord: BgCoordinator): void => {
    if (coord.unsubscribe !== undefined || adapter.subscribeBackground === undefined) return
    coord.unsubscribe = adapter.subscribeBackground(agent.id, (asyncEvt: ExternalAsyncEvent) => {
      if (asyncEvt.type === 'tool_progress') {
        deps.store.updateTask(agent.id, asyncEvt.callId, {
          ...(asyncEvt.title === undefined ? {} : { lastToolName: asyncEvt.title }),
          ...(asyncEvt.summary === undefined ? {} : { summary: asyncEvt.summary }),
        })
        return
      }
      if (asyncEvt.type === 'tool_result') {
        deps.store.updateTask(agent.id, asyncEvt.callId, {
          status: asyncEvt.isError ? 'failed' : 'completed',
          ...(asyncEvt.content !== '' ? { summary: asyncEvt.content.slice(0, 160) } : {}),
        })
        return
      }
      if (asyncEvt.type === 'wakeup_ready') {
        coord.pendingWakeupAfterRun = true
        scheduleWakeupIfReady(agent, coord)
        return
      }
      if (asyncEvt.type === 'process_exit') {
        for (const task of deps.store.getTasks(agent.id)) {
          if (task.status === 'running') {
            deps.store.updateTask(agent.id, task.taskId, {
              status: 'stopped',
              ...(asyncEvt.reason === undefined ? {} : { summary: asyncEvt.reason }),
            })
          }
        }
        deps.store.setBackgroundActive(agent.id, false)
        coord.backgroundMeta.clear()
      }
    })
  }

  const disposeAgentObserver = deps.ctx.on('agent/disposed', ({ agent }) => {
    const coord = coordinators.get(agent.id)
    if (coord !== undefined) {
      coord.unsubscribe?.()
      coord.backgroundMeta.clear()
      coordinators.delete(agent.id)
    }
  }, { global: true })

  const disposePreStep = deps.ctx.on('agent/pre-step', async (payload, next) => {
    const { agent, messages, turn, step: payloadStep, signal, modelSelection } = payload
    if (deps.getScheduleBinding !== undefined) {
      applyScheduleBindingForTurn({
        sessionId: agent.id,
        turn,
        step: payloadStep,
        messages,
        store: deps.store,
        getScheduleBinding: deps.getScheduleBinding,
        ...(deps.getDefaultModel === undefined ? {} : { getDefaultModel: deps.getDefaultModel }),
        ...(deps.catalog === undefined ? {} : { catalog: deps.catalog }),
      })
    }
    const externalAgentId = resolveSessionExternalAgent(
      agent,
      deps.store,
      deps.resolvePresetForSession,
      modelSelection.provider,
    )

    if (externalAgentId === undefined) {
      const modelAgent = agentIdFromProvider(modelSelection.provider)
      if (modelAgent !== undefined) {
        throw new Error(
          `Session is using DSH Native agent; model "${modelSelection.provider}/${modelSelection.model}" belongs to ${modelAgent}. Select a native model to continue.`,
        )
      }
      return next()
    }

    const modelAgent = agentIdFromProvider(modelSelection.provider)
    if (modelAgent !== undefined && modelAgent !== externalAgentId) {
      throw new Error(
        `Session is locked to "${externalAgentId}" and cannot use "${modelSelection.provider}/${modelSelection.model}". Switch to a model under ext-${externalAgentId}.`,
      )
    }

    const adapter = deps.adapters.get(externalAgentId)
    if (adapter === undefined) {
      throw new Error(`External agent adapter "${externalAgentId}" is not registered`)
    }
    const subprocess = deps.getSubprocess()
    if (subprocess === undefined) {
      throw new Error('Subprocess runtime service is unavailable for external agents')
    }

    const realMessages = messages.filter(m => m.source.kind !== 'external-wakeup')
    const hasWakeupMarker = messages.some(m => m.source.kind === 'external-wakeup')

    const attachments = deps.ctx.get('attachments') as AttachmentStore | undefined
    const payloadData = await extractUserTurnPayload(realMessages, attachments, signal)
    const promptText = payloadData.prompt
    const promptImages = payloadData.images
    const isWakeupOnlyTurn = hasWakeupMarker && promptText === '' && promptImages.length === 0
    if (promptText === '' && promptImages.length === 0 && !isWakeupOnlyTurn) {
      markTurnSettled(agent, turn)
      return { kind: 'enter', messages: [] }
    }

    const coord = getCoordinator(agent.id)
    if (hasWakeupMarker) {
      coord.wakeupQueued = false
    }
    ensureSubscribed(agent, adapter, coord)

    const priorBinding = deps.store.get(agent.id)
    const releaseLock = deps.store.acquireRun(agent.id, priorBinding?.externalSessionId)
    const counters = getCounter(agent)
    const providerLabel = `ext-${externalAgentId}`
    const boundModel = priorBinding?.agentId === externalAgentId ? priorBinding.model : undefined
    const boundEffort = priorBinding?.agentId === externalAgentId ? priorBinding.reasoningEffort : undefined
    const effectiveModel = boundModel
      ?? (modelAgent === externalAgentId ? modelSelection.model : undefined)
      ?? deps.getDefaultModel?.(externalAgentId)
      ?? 'default'
    const effectiveReasoningEffort = boundEffort !== undefined
      ? (boundEffort === null ? undefined : boundEffort)
      : (modelAgent === externalAgentId && modelSelection.reasoningEffort !== undefined
          ? String(modelSelection.reasoningEffort)
          : deps.getDefaultReasoningEffort?.(externalAgentId))
    const cwd = agent.session.header.cwd ?? process.cwd()

    let step = 1
    let stepOpen = false
    let attempt = new LiveExternalAttempt(deps.ctx, agent, turn, step, counters)
    let stepHasTools = false
    const pendingToolCalls = new Map<string, BackgroundToolMeta>()
    const startedToolIds = new Set<string>()
    const stepAdvertisedIds = new Set<string>()
    const syntheticTaskCalls = new Map<string, string>()
    const turnCreatedTaskIds = new Set<string>()
    let fallbackText = ''
    let streamedNarrativeText = ''
    let latestUsage: ExternalUsageReport | undefined
    let latestContextWindow: number | undefined
    let latestContextUsed: number | undefined
    let lastAppendedContextWindow = agent.session.requestContext()?.contextWindow
    let currentPromptText = promptText
    let currentPromptImages = promptImages
    let currentMessages: readonly UserMessage[] = realMessages
    let currentWakeupOnly = isWakeupOnlyTurn
    let attemptIndex = 0
    let turnHadOutput = false
    let turnHadTools = false

    const syncRequestContextIfNeeded = (contextWindow: number | undefined): void => {
      if (contextWindow === undefined || contextWindow <= 0) return
      if (lastAppendedContextWindow === contextWindow) return
      lastAppendedContextWindow = contextWindow
      agent.session.append('request/context', {
        provider: providerLabel,
        model: effectiveModel,
        contextWindow,
      })
    }

    const upsertBackgroundTaskFromMeta = (meta: BackgroundToolMeta): void => {
      turnCreatedTaskIds.add(meta.callId)
      const subagentType = taskSubagentTypeForTool(meta.arguments)
      const label = taskLabelForTool(meta.name, meta.toolName, subagentType)
      const description = taskDescriptionForTool(meta.name, meta.arguments, meta.title)
      deps.store.upsertTask(agent.id, {
        taskId: meta.callId,
        toolUseId: meta.callId,
        label,
        description,
        ...(subagentType === undefined ? {} : { subagentType }),
        status: 'running',
        startedAt: meta.startedAt,
        updatedAt: Date.now(),
      })
    }

    const promoteOpenToolsToTasks = (excludeCallId?: string): void => {
      for (const [openId, meta] of pendingToolCalls) {
        if (openId === excludeCallId) continue
        if (!isBackgroundCapableTool(meta)) continue
        if (deps.store.getTasks(agent.id).some(t => t.taskId === openId || t.toolUseId === openId)) continue
        upsertBackgroundTaskFromMeta(meta)
      }
    }

    const buildFinalUsage = (): TokenUsage => {
      if (latestUsage !== undefined) {
        const input = latestUsage.inputTokens > 0
          ? latestUsage.inputTokens
          : (latestContextUsed ?? 0)
        return {
          inputTokens: input,
          outputTokens: latestUsage.outputTokens,
          ...(latestUsage.cacheReadTokens === undefined ? {} : { cacheReadTokens: latestUsage.cacheReadTokens }),
          ...(latestUsage.cacheWriteTokens === undefined ? {} : { cacheWriteTokens: latestUsage.cacheWriteTokens }),
          ...(latestUsage.reasoningTokens === undefined ? {} : { reasoningTokens: latestUsage.reasoningTokens }),
        }
      }
      if (latestContextUsed !== undefined) {
        return {
          inputTokens: latestContextUsed,
          outputTokens: estimateTokensFromText(fallbackText),
        }
      }
      return {
        inputTokens: estimateTokensFromText(currentPromptText) + currentPromptImages.length * 256,
        outputTokens: estimateTokensFromText(fallbackText),
      }
    }

    const openStep = (nextStep: number): void => {
      step = nextStep
      stepOpen = true
      stepHasTools = false
      streamedNarrativeText = ''
      stepAdvertisedIds.clear()
      attempt = new LiveExternalAttempt(deps.ctx, agent, turn, step, counters)
    }

    const takePendingSteering = async (): Promise<{
      readonly messages: UserMessage[]
      readonly promptText: string
      readonly promptImages: readonly ExternalImageInput[]
    } | undefined> => {
      for (;;) {
        const snapshot = [...agent.inbox.nextStep]
        if (snapshot.length === 0) return undefined
        // Read attachments before removing anything so a failed/aborted read
        // leaves the pending steering in the inbox.
        const payload = await extractUserTurnPayload(snapshot, attachments, signal)
        signal.throwIfAborted()
        const currentIds = new Set(agent.inbox.nextStep.map(message => message.id))
        if (snapshot.some(message => !currentIds.has(message.id))) continue
        const removed: UserMessage[] = []
        for (const message of snapshot) {
          if (agent.inbox.remove(message.id)) removed.push(message)
        }
        if (removed.length === 0) continue
        return { messages: removed, promptText: payload.prompt, promptImages: payload.images }
      }
    }

    const advertiseToolCall = (
      callId: ToolCallId,
      name: string,
      argumentsJson: string,
      pendingMeta: BackgroundToolMeta,
      resetsNarration = true,
    ): boolean => {
      if (stepAdvertisedIds.has(callId) || pendingToolCalls.has(callId)) return false
      const toolBlock: ContentBlock = {
        type: 'tool-call',
        id: callId,
        name,
        arguments: argumentsJson,
      }
      if (!stepHasTools) {
        stepHasTools = true
        attempt.finishAndAppendMessage(providerLabel, effectiveModel, [toolBlock], false)
      } else {
        // Advertise parallel/additional tool calls in the same step so V4 `assistant/message`
        // lifecycle tracking always sees every `tool/call` before it starts.
        const extraAttempt = new LiveExternalAttempt(deps.ctx, agent, turn, step, counters)
        extraAttempt.finishAndAppendMessage(providerLabel, effectiveModel, [toolBlock], false)
      }
      stepAdvertisedIds.add(callId)
      pendingToolCalls.set(callId, pendingMeta)
      agent.session.append('tool/call', {
        turn,
        step,
        callId,
        name,
        arguments: argumentsJson,
      })
      startedToolIds.add(callId)
      if (resetsNarration) streamedNarrativeText = ''
      return true
    }

    const closeStepIfOpen = (label = 'step/end'): void => {
      if (!stepOpen) return
      try {
        appendIgnoringFailure(agent, 'step/end', { turn, step }, label)
      } finally {
        stepOpen = false
      }
    }

    const claimPendingTool = (rawId: string): BackgroundToolMeta | undefined => {
      const meta = pendingToolCalls.get(rawId)
      if (meta === undefined) return undefined
      pendingToolCalls.delete(rawId)
      return meta
    }

    const flushPendingToolsBeforeStepClose = (
      mode: 'background' | 'interrupted' | 'error',
      persistentPendingSet?: ReadonlySet<string>,
    ): void => {
      for (const rawId of [...pendingToolCalls.keys()]) {
        const meta = claimPendingTool(rawId)
        if (meta === undefined) continue
        const wasStarted = startedToolIds.delete(rawId)
        const brandedCallId = brandString<ToolCallId>(rawId)
        if (!wasStarted) {
          appendIgnoringFailure(agent, 'tool/result', {
            turn,
            step,
            message: {
              ...createToolResultMessage({
                callId: brandedCallId,
                content: [{ type: 'text', text: 'The tool call was interrupted before the Harness recorded it as started. Retry it if it is still needed.' }],
                isError: true,
              }),
              id: brandString<MessageId>(`interrupted-tool-result-${rawId}-0`),
            },
            error: { name: 'ToolNotStartedError', code: TOOL_NOT_STARTED },
          }, 'tool/result for an unstarted tool')
          continue
        }
        if (mode === 'background') {
          const isExplicitPersistent = persistentPendingSet !== undefined && persistentPendingSet.has(rawId)
          const showAsBackground = isExplicitPersistent || isBackgroundCapableTool(meta)
          if (persistentPendingSet === undefined || isExplicitPersistent) {
            coord.backgroundMeta.set(rawId, meta)
            if (showAsBackground) {
              upsertBackgroundTaskFromMeta(meta)
            }
          }
          appendIgnoringFailure(agent, 'tool/result', {
            turn,
            step,
            message: createToolResultMessage({
              callId: brandedCallId,
              content: [{
                type: 'text',
                text: showAsBackground
                  ? 'Running in background (output will follow when completed).'
                  : 'Completed without explicit tool output.',
              }],
              isError: false,
            }),
          }, 'tool/result for a background tool')
        } else {
          appendIgnoringFailure(agent, 'tool/result', {
            turn,
            step,
            message: createToolResultMessage({
              callId: brandedCallId,
              content: [],
              isError: true,
            }),
            error: {
              name: mode === 'interrupted' ? 'Interrupted' : 'ExternalAgentError',
              code: mode === 'interrupted' ? 'interrupted' : 'EXTERNAL_AGENT_ERROR',
            },
          }, mode === 'interrupted' ? 'interrupted tool/result' : 'failed tool/result')
        }
      }
    }

    const emitBackgroundResultCard = (
      bgMeta: BackgroundToolMeta,
      content: string,
      isError: boolean,
      errorName: 'ExternalToolError' | 'ExternalTaskError',
      errorCode: 'EXTERNAL_TOOL_ERROR' | 'EXTERNAL_TASK_ERROR',
    ): void => {
      ensureStepForToolStart()
      const resultCallId = brandString<ToolCallId>(`${bgMeta.callId}:bg-result`)
      const resultName = bgMeta.title ?? bgMeta.name
      const advertised = advertiseToolCall(resultCallId, resultName, bgMeta.arguments, {
        callId: resultCallId,
        name: resultName,
        arguments: bgMeta.arguments,
        startedAt: bgMeta.startedAt,
      }, false)
      if (!advertised) return
      agent.session.append('tool/result', {
        turn,
        step,
        message: createToolResultMessage({
          callId: resultCallId,
          content: content === '' ? [] : [{ type: 'text', text: content }],
          isError,
        }),
        ...(isError ? { error: { name: errorName, code: errorCode, reason: content.slice(0, 200) } } : {}),
      }, { surfaceOp: 'append' })
      pendingToolCalls.delete(resultCallId)
      startedToolIds.delete(resultCallId)
    }

    const advanceToNextStep = (): void => {
      // Close any unresolved tool calls in the current step before emitting `step/end`
      // so the persisted V4 log never leaves open tool lifecycles across step boundaries.
      if (pendingToolCalls.size > 0) {
        flushPendingToolsBeforeStepClose('background')
      }
      agent.session.append('step/end', { turn, step })
      stepOpen = false
      openStep(step + 1)
      agent.session.append('step/start', { turn, step })
      stepOpen = true
    }

    const ensureOpenNarrativeAttempt = (): void => {
      if (attempt.isEnded()) {
        advanceToNextStep()
        return
      }
      if (pendingToolCalls.size > 0) {
        promoteOpenToolsToTasks()
      }
    }

    const ensureStepForToolStart = (): void => {
      if (attempt.isEnded() && pendingToolCalls.size === 0) {
        advanceToNextStep()
      }
    }

    const handleTurnEvent = async (event: ExternalTurnEvent): Promise<void> => {
      if (event.type === 'session') {
        deps.store.recordExternalSessionId(agent.id, externalAgentId, event.externalSessionId)
        return
      }
      if (event.type === 'rate_limit') {
        deps.onQuotaUpdate?.(externalAgentId, event.snapshot)
        return
      }
      if (event.type === 'usage') {
        if (event.contextWindow !== undefined) {
          latestContextWindow = event.contextWindow
          syncRequestContextIfNeeded(event.contextWindow)
        }
        if (event.contextUsedTokens !== undefined) {
          latestContextUsed = event.contextUsedTokens
        }
        const cacheRead = event.cacheReadTokens ?? latestUsage?.cacheReadTokens
        const cacheWrite = event.cacheWriteTokens ?? latestUsage?.cacheWriteTokens
        const reasoning = event.reasoningTokens ?? latestUsage?.reasoningTokens
        latestUsage = {
          inputTokens: event.inputTokens || latestUsage?.inputTokens || 0,
          outputTokens: event.outputTokens || latestUsage?.outputTokens || 0,
          ...(cacheRead === undefined ? {} : { cacheReadTokens: cacheRead }),
          ...(cacheWrite === undefined ? {} : { cacheWriteTokens: cacheWrite }),
          ...(reasoning === undefined ? {} : { reasoningTokens: reasoning }),
          ...(latestContextWindow === undefined ? {} : { contextWindow: latestContextWindow }),
          ...(latestContextUsed === undefined ? {} : { contextUsedTokens: latestContextUsed }),
        }
        return
      }
      if (event.type === 'task_started') {
        const now = Date.now()
        turnCreatedTaskIds.add(event.taskId)
        deps.store.upsertTask(agent.id, {
          taskId: event.taskId,
          ...(event.toolUseId === undefined ? {} : { toolUseId: event.toolUseId }),
          label: event.subagentType ?? 'Subagent',
          description: event.description,
          ...(event.subagentType === undefined ? {} : { subagentType: event.subagentType }),
          status: 'running',
          startedAt: now,
          updatedAt: now,
        })
        if (event.toolUseId === undefined || !pendingToolCalls.has(event.toolUseId)) {
          ensureStepForToolStart()
          const syntheticId = `ext-task-${event.taskId}`
          if (syntheticTaskCalls.has(event.taskId) || pendingToolCalls.has(syntheticId) || stepAdvertisedIds.has(syntheticId)) {
            return
          }
          const brandedCallId = brandString<ToolCallId>(syntheticId)
          const argsJson = JSON.stringify({
            description: event.description,
            ...(event.subagentType === undefined ? {} : { subagent_type: event.subagentType }),
          })
          const meta: BackgroundToolMeta = {
            callId: syntheticId,
            name: 'subagent',
            toolName: 'subagent',
            arguments: argsJson,
            startedAt: now,
          }
          if (advertiseToolCall(brandedCallId, 'subagent', argsJson, meta)) {
            syntheticTaskCalls.set(event.taskId, syntheticId)
          }
        }
        return
      }
      if (event.type === 'task_progress') {
        deps.store.updateTask(agent.id, event.taskId, {
          ...(event.description === undefined ? {} : { description: event.description }),
          ...(event.subagentType === undefined ? {} : { subagentType: event.subagentType }),
          ...(event.lastToolName === undefined ? {} : { lastToolName: event.lastToolName }),
          ...(event.summary === undefined ? {} : { summary: event.summary }),
          ...(event.totalTokens === undefined ? {} : { totalTokens: event.totalTokens }),
          ...(event.toolUses === undefined ? {} : { toolUses: event.toolUses }),
        })
        return
      }
      if (event.type === 'task_completed') {
        deps.store.updateTask(agent.id, event.taskId, {
          status: event.status,
          ...(event.summary === undefined ? {} : { summary: event.summary }),
          ...(event.totalTokens === undefined ? {} : { totalTokens: event.totalTokens }),
          ...(event.toolUses === undefined ? {} : { toolUses: event.toolUses }),
        })
        const syntheticId = syntheticTaskCalls.get(event.taskId) ?? `ext-task-${event.taskId}`
        syntheticTaskCalls.delete(event.taskId)
        const isError = event.status === 'failed'
        if (pendingToolCalls.delete(syntheticId)) {
          startedToolIds.delete(syntheticId)
          const brandedCallId = brandString<ToolCallId>(syntheticId)
          agent.session.append('tool/result', {
            turn,
            step,
            message: createToolResultMessage({
              callId: brandedCallId,
              content: event.summary ? [{ type: 'text', text: event.summary }] : [],
              isError,
            }),
            ...(isError ? { error: { name: 'ExternalTaskError', code: 'EXTERNAL_TASK_ERROR', reason: (event.summary ?? 'Task failed').slice(0, 200) } } : {}),
          }, { surfaceOp: 'append' })
          return
        }
        const bgMeta = coord.backgroundMeta.get(syntheticId)
        if (bgMeta !== undefined) {
          coord.backgroundMeta.delete(syntheticId)
          emitBackgroundResultCard(bgMeta, event.summary ?? '', isError, 'ExternalTaskError', 'EXTERNAL_TASK_ERROR')
        }
        return
      }
      if (event.type === 'tool_progress') {
        deps.store.updateTask(agent.id, event.callId, {
          ...(event.title === undefined ? {} : { lastToolName: event.title }),
          ...(event.summary === undefined ? {} : { summary: event.summary }),
        })
        return
      }
      if (event.type === 'thinking_delta') {
        ensureOpenNarrativeAttempt()
        attempt.pushThinkingDelta(event.delta)
        return
      }
      if (event.type === 'text_delta') {
        ensureOpenNarrativeAttempt()
        streamedNarrativeText += event.delta
        attempt.pushTextDelta(event.delta)
        return
      }
      if (event.type === 'text') {
        ensureOpenNarrativeAttempt()
        streamedNarrativeText += event.text
        attempt.pushTextDelta(event.text)
        return
      }
      if (event.type === 'tool_start') {
        ensureStepForToolStart()
        if (pendingToolCalls.has(event.callId) || stepAdvertisedIds.has(event.callId)) {
          return
        }
        promoteOpenToolsToTasks(event.callId)
        const now = Date.now()
        const meta: BackgroundToolMeta = {
          callId: event.callId,
          name: event.name,
          ...(event.toolName === undefined ? {} : { toolName: event.toolName }),
          ...(event.title === undefined ? {} : { title: event.title }),
          ...(event.kind === undefined ? {} : { kind: event.kind }),
          arguments: event.arguments,
          startedAt: now,
        }
        const brandedCallId = brandString<ToolCallId>(event.callId)
        advertiseToolCall(brandedCallId, event.name, event.arguments, meta)
        if (IMMEDIATE_TASK_TOOL_RE.test(event.toolName ?? event.name)) {
          upsertBackgroundTaskFromMeta(meta)
        }
        return
      }
      if (event.type === 'tool_result') {
        const bgMeta = coord.backgroundMeta.get(event.callId)
        if (bgMeta !== undefined) {
          coord.backgroundMeta.delete(event.callId)
        }
        deps.store.updateTask(agent.id, event.callId, {
          status: event.isError ? 'failed' : 'completed',
          ...(event.content !== '' ? { summary: event.content.slice(0, 160) } : {}),
        })

        if (pendingToolCalls.delete(event.callId)) {
          startedToolIds.delete(event.callId)
          const brandedCallId = brandString<ToolCallId>(event.callId)
          agent.session.append('tool/result', {
            turn,
            step,
            message: createToolResultMessage({
              callId: brandedCallId,
              content: event.content === '' ? [] : [{ type: 'text', text: event.content }],
              isError: event.isError,
            }),
            ...(event.isError ? { error: { name: 'ExternalToolError', code: 'EXTERNAL_TOOL_ERROR', reason: event.content.slice(0, 200) } } : {}),
          }, { surfaceOp: 'append' })
          return
        }

        if (bgMeta !== undefined) {
          emitBackgroundResultCard(bgMeta, event.content, event.isError, 'ExternalToolError', 'EXTERNAL_TOOL_ERROR')
        }
      }
    }

    let isWakeupRun = false
    let turnAborted = false
    try {
      for (;;) {
        signal.throwIfAborted()
        if (attemptIndex > 0) {
          if (attempt.hasAnyOutput()) turnHadOutput = true
          if (stepHasTools || startedToolIds.size > 0) turnHadTools = true
          pendingToolCalls.clear()
          startedToolIds.clear()
          fallbackText = ''
          latestUsage = undefined
          isWakeupRun = false
          currentWakeupOnly = false
          openStep(step + 1)
        }
        attemptIndex += 1
        agent.session.append('step/start', { turn, step })
        stepOpen = true
        if (!currentWakeupOnly) {
          for (const message of currentMessages) {
            agent.session.append('user/message', message, { surfaceOp: 'append' })
          }
        }

        const attemptAbort = new AbortController()
        const onOuterAbort = (): void => { attemptAbort.abort(signal.reason) }
        if (signal.aborted) attemptAbort.abort(signal.reason)
        else signal.addEventListener('abort', onOuterAbort, { once: true })
        let liveSteer: ExternalSteerHandler | undefined
        let attemptActive = true
        let steeringInterrupted = false
        const queuedSteeringIds: MessageId[] = []
        let steerPumpScheduled = false
        let steerPump: Promise<void> = Promise.resolve()
        const interruptForSteering = (): void => {
          if (!attemptActive || signal.aborted || steeringInterrupted) return
          steeringInterrupted = true
          queuedSteeringIds.length = 0
          attemptAbort.abort(new Error('external steering'))
        }
        const scheduleSteerPump = (): void => {
          if (steerPumpScheduled) return
          steerPumpScheduled = true
          steerPump = steerPump.then(async () => {
            steerPumpScheduled = false
            while (attemptActive && !steeringInterrupted && queuedSteeringIds.length > 0) {
              const id = queuedSteeringIds[0]
              if (id === undefined) break
              const message = agent.inbox.nextStep.find(candidate => candidate.id === id)
              if (message === undefined) {
                queuedSteeringIds.shift()
                continue
              }
              const handler = liveSteer
              if (handler === undefined) {
                // Live-capable adapters register their handler once the CLI is
                // ready; keep the message queued instead of aborting startup and
                // losing the initial prompt from the CLI context.
                if (adapter.supportsLiveSteer === true) return
                interruptForSteering()
                return
              }
              let accepted = false
              try {
                const payload = await extractUserTurnPayload([message], attachments, signal)
                if (!agent.inbox.nextStep.some(candidate => candidate.id === message.id)) {
                  queuedSteeringIds.shift()
                  continue
                }
                if (!attemptActive || steeringInterrupted || signal.aborted) return
                accepted = await handler({
                  prompt: payload.prompt,
                  ...(payload.images.length > 0 ? { images: payload.images } : {}),
                })
              } catch {
                accepted = false
              }
              if (accepted) {
                // `true` is the adapter's delivery acknowledgement. Consume it
                // even if the attempt is ending concurrently; leaving it in the
                // inbox would make the post-run fallback resend accepted input.
                if (!signal.aborted && agent.inbox.remove(message.id)) {
                  agent.session.append('user/message', message, { surfaceOp: 'append' })
                }
                queuedSteeringIds.shift()
                if (signal.aborted) return
                continue
              }
              queuedSteeringIds.length = 0
              if (attemptActive) interruptForSteering()
              return
            }
          }).catch(() => {})
        }
        const disposeInboxListener = agent.ctx.on('agent/inbox/inserted', ({ message }) => {
          if (!attemptActive || steeringInterrupted || message.source.kind !== 'user') return
          if (!agent.inbox.nextStep.some(candidate => candidate.id === message.id)) return
          if (!queuedSteeringIds.includes(message.id)) queuedSteeringIds.push(message.id)
          scheduleSteerPump()
        })
        for (const message of agent.inbox.nextStep) {
          if (message.source.kind === 'user' && !queuedSteeringIds.includes(message.id)) {
            queuedSteeringIds.push(message.id)
          }
        }
        if (queuedSteeringIds.length > 0) scheduleSteerPump()
        const cleanupAttemptSteering = async (): Promise<void> => {
          attemptActive = false
          disposeInboxListener()
          signal.removeEventListener('abort', onOuterAbort)
          await steerPump.catch(() => {})
        }

        const initialWindow = deps.getModelContextWindow?.(externalAgentId, effectiveModel)
          ?? resolveFallbackContextWindow(externalAgentId, effectiveModel)
        syncRequestContextIfNeeded(initialWindow)

        const effectivePermissionMode = priorBinding?.permissionMode ?? adapter.defaultPermissionMode
        let outcome: ExternalTurnOutcome | undefined
        try {
          if (currentWakeupOnly && adapter.drainWakeupTurn !== undefined) {
            isWakeupRun = true
            outcome = await adapter.drainWakeupTurn(agent.id, attemptAbort.signal, handleTurnEvent)
          } else {
            coord.pendingWakeupAfterRun = false
            const mcpServers = deps.resolveMcpServers ? await deps.resolveMcpServers(agent.id) : []
            let attemptedExternalSessionId = deps.store.get(agent.id)?.externalSessionId ?? priorBinding?.externalSessionId
            let retriedFreshSession = false
            while (true) {
              try {
                const candidate = await adapter.runTurn(subprocess, {
                  prompt: currentPromptText,
                  ...(currentPromptImages.length > 0 ? { images: currentPromptImages } : {}),
                  cwd,
                  dshSessionId: agent.id,
                  model: effectiveModel,
                  ...(effectiveReasoningEffort === undefined ? {} : { reasoningEffort: effectiveReasoningEffort }),
                  ...(attemptedExternalSessionId === undefined ? {} : { externalSessionId: attemptedExternalSessionId }),
                  ...(effectivePermissionMode === undefined ? {} : { permissionMode: effectivePermissionMode }),
                  permissionPolicy: deps.getPermissionPolicy(),
                  ...(mcpServers.length > 0 ? { mcpServers } : {}),
                  signal: attemptAbort.signal,
                  onEvent: handleTurnEvent,
                  registerSteer: (handler) => {
                    if (!attemptActive || steeringInterrupted) return
                    liveSteer = handler
                    scheduleSteerPump()
                  },
                })
                if (steeringInterrupted && !signal.aborted) {
                  if (candidate.externalSessionId !== undefined) {
                    deps.store.recordExternalSessionId(agent.id, externalAgentId, candidate.externalSessionId)
                  }
                  throw new Error('external steering interrupted')
                }
                if (candidate.resumeRejected === true && attemptedExternalSessionId !== undefined && !signal.aborted) {
                  deps.store.clearExternalSessionId(agent.id, externalAgentId, attemptedExternalSessionId)
                  if (
                    !retriedFreshSession
                    && !turnHadOutput
                    && !turnHadTools
                    && !stepHasTools
                    && !attempt.hasAnyOutput()
                    && startedToolIds.size === 0
                  ) {
                    retriedFreshSession = true
                    attemptedExternalSessionId = undefined
                    continue
                  }
                  throw new ExternalResumeRejectedError(
                    candidate.error ?? `${externalAgentId} rejected resumed session "${attemptedExternalSessionId}"`,
                  )
                }
                outcome = candidate
                break
              } catch (runErr) {
                if (steeringInterrupted && !signal.aborted) throw runErr
                if (
                  !signal.aborted
                  && attemptedExternalSessionId !== undefined
                  && isResumeRejectedError(runErr)
                ) {
                  deps.store.clearExternalSessionId(agent.id, externalAgentId, attemptedExternalSessionId)
                  if (
                    !retriedFreshSession
                    && !turnHadOutput
                    && !turnHadTools
                    && !stepHasTools
                    && !attempt.hasAnyOutput()
                    && startedToolIds.size === 0
                  ) {
                    retriedFreshSession = true
                    attemptedExternalSessionId = undefined
                    continue
                  }
                }
                throw runErr
              }
            }
          }
          if (steeringInterrupted && !signal.aborted) throw new Error('external steering interrupted')
        } catch (error) {
          await cleanupAttemptSteering()
          if (steeringInterrupted && !signal.aborted) {
            if (outcome?.externalSessionId !== undefined) {
              deps.store.recordExternalSessionId(agent.id, externalAgentId, outcome.externalSessionId)
            }
            flushPendingToolsBeforeStepClose('interrupted')
            if (stepOpen && !stepHasTools && attempt.hasAnyOutput()) {
              try {
                attempt.finishAndAppendMessage(providerLabel, effectiveModel, [], true)
              } catch {
                attempt.abandonIfStarted()
              }
            } else {
              attempt.abandonIfStarted()
            }
            closeStepIfOpen('step/end after steering interrupt')
            const steering = await takePendingSteering()
            if (steering === undefined) {
              markTurnSettled(agent, turn)
              return { kind: 'enter', messages: [] }
            }
            currentPromptText = steering.promptText
            currentPromptImages = steering.promptImages
            currentMessages = steering.messages
            continue
          }
          throw error
        }
        await cleanupAttemptSteering()
        if (outcome === undefined) throw new Error('external turn finished without an outcome')

        if (outcome.terminalConfirmed === false) {
          throw new Error(outcome.error ?? `${externalAgentId} stream ended without a terminal completion frame`)
        }

        fallbackText = normalizeExternalFileLinks(outcome.finalText)
        if (outcome.externalSessionId !== undefined) {
          deps.store.recordExternalSessionId(agent.id, externalAgentId, outcome.externalSessionId)
        }

        const persistentPendingSet = new Set(outcome.pendingToolCallIds ?? [])
        flushPendingToolsBeforeStepClose('background', persistentPendingSet)
        for (const rawId of [...coord.backgroundMeta.keys()]) {
          if (!persistentPendingSet.has(rawId)) {
            coord.backgroundMeta.delete(rawId)
          }
        }
        for (const task of deps.store.getTasks(agent.id)) {
          if (task.status !== 'running') continue
          const stillPending = persistentPendingSet.has(task.taskId)
            || (task.toolUseId !== undefined && persistentPendingSet.has(task.toolUseId))
          if (!stillPending) {
            deps.store.updateTask(agent.id, task.taskId, { status: 'completed' })
          }
        }
        deps.store.setBackgroundActive(agent.id, persistentPendingSet.size > 0)

        const finalUsage = buildFinalUsage()

        if (stepHasTools) {
          closeStepIfOpen()
          if (streamedNarrativeText !== '' || fallbackText.trim() !== '') {
            openStep(step + 1)
            agent.session.append('step/start', { turn, step })
            stepOpen = true
            if (streamedNarrativeText === '' && fallbackText.trim() !== '') {
              attempt.pushTextDelta(fallbackText)
            }
            attempt.finishAndAppendMessage(providerLabel, effectiveModel, [], false, finalUsage)
            closeStepIfOpen()
          }
        } else {
          const hasVisibleReply = streamedNarrativeText.trim() !== '' || fallbackText.trim() !== ''
          if (streamedNarrativeText.trim() === '' && fallbackText.trim() !== '') {
            attempt.pushTextDelta(fallbackText)
          }
          if (isWakeupRun && !attempt.hasAnyOutput() && fallbackText.trim() === '') {
            closeStepIfOpen()
          } else if (
            !isWakeupRun
            && persistentPendingSet.size === 0
            && attempt.hasAnyOutput()
            && !hasVisibleReply
          ) {
            throw new Error(
              `${adapter.label} finished without a final reply (no final message text was returned). Retry or switch models.`,
            )
          } else {
            attempt.finishAndAppendMessage(providerLabel, effectiveModel, [], false, finalUsage)
            closeStepIfOpen()
          }
        }

        // Steering that arrived while the CLI was busy is claimed here: the
        // external adapter owns the whole non-native turn, so the native loop
        // never gets a step boundary to claim it from the inbox itself.
        const steering = await takePendingSteering()
        if (steering !== undefined) {
          currentPromptText = steering.promptText
          currentPromptImages = steering.promptImages
          currentMessages = steering.messages
          continue
        }
        markTurnSettled(agent, turn)
        return { kind: 'enter', messages: [] }
      }
    } catch (error) {
      turnAborted = signal.aborted
      if (signal.aborted) {
        coord.backgroundMeta.clear()
        coord.pendingWakeupAfterRun = false
        deps.store.clearBackgroundState(agent.id)
        void adapter.closeSession?.(agent.id).catch(() => {})
      } else {
        for (const taskId of turnCreatedTaskIds) {
          coord.backgroundMeta.delete(taskId)
          const existing = deps.store.getTasks(agent.id).find(t => t.taskId === taskId || t.toolUseId === taskId)
          if (existing?.status === 'running') {
            deps.store.updateTask(agent.id, existing.taskId, { status: 'failed' })
          }
        }
        if (!deps.store.getTasks(agent.id).some(t => t.status === 'running')) {
          deps.store.setBackgroundActive(agent.id, false)
        }
      }
      flushPendingToolsBeforeStepClose(signal.aborted ? 'interrupted' : 'error')

      if (stepOpen && !stepHasTools && attempt.hasAnyOutput()) {
        try {
          attempt.finishAndAppendMessage(providerLabel, effectiveModel, [], signal.aborted)
        } catch {
          attempt.abandonIfStarted()
        }
      } else {
        attempt.abandonIfStarted()
      }
      closeStepIfOpen(signal.aborted ? 'step/end after interrupt' : 'step/end after error')
      throw explainExecFormatError(error)
    } finally {
      releaseLock()
      if (coord.pendingWakeupAfterRun && !deps.store.isRunning(agent.id)) {
        scheduleWakeupIfReady(agent, coord)
      }
      if (!turnAborted) wakePendingAfterIdle(agent)
    }
  }, { global: true, prepend: true })

  return () => {
    disposePreStep()
    disposeCreatedObserver()
    disposeAgentObserver()
    for (const disposeGuard of guardDisposers) disposeGuard()
    guardDisposers.clear()
    for (const coord of coordinators.values()) {
      coord.unsubscribe?.()
      coord.backgroundMeta.clear()
    }
    coordinators.clear()
  }
}
