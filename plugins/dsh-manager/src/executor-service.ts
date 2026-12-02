/**
 * The Executor: dispatches accepted tickets into per-ticket Executor
 * Sessions (spec §8). A dispatch starts through the durable effects queue,
 * runs under the concurrency ceiling (default 3), works inside a dedicated
 * agent preset with its own model, and reports through the `submit_report`
 * tool — the ticket's state never follows the dispatch's. Deliverables stay
 * in the executor's session log (the `present` tool's
 * `deliverables/presented` events) and are served as "Session id + turn"
 * references, never copied. The boot sweep marks interrupted runs so a crash
 * mid-dispatch never makes work silently disappear.
 */
import { existsSync, realpathSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { Service, type Context } from '@deepseek-ai/cordis'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { setSandboxMode } from '@deepseek-ai/dsh-sandbox-policy'
import { setApprovalPolicy } from '@deepseek-ai/dsh-user-approval'
import { SessionLogOffset, type Session, type SessionEvent, type SessionId, type SessionSeq } from '@deepseek-ai/dsh-session'
import { buildForkSeed } from '@deepseek-ai/dsh-session/fork'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-tool-present/types'
import type {} from '@deepseek-ai/dsh-workspace-changes/types'
import z from '@deepseek-ai/schemastery'
import type { TicketRecord, TicketWorktreePlan } from './board-domain.ts'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-user-approval'
import { answerAttention, askAttention, classifyConfirmationAnswer, isEscalationAttention, settleMatchingPendingAttentions, settlePendingEscalationAttentions, type AttentionAction, type AttentionRecord, type AttentionStorePort } from './attention/attention-core.ts'
import type { NotificationOrigin } from './notifications/notification-core.ts'
import { categorizeTool, requiresApproval } from './approval/approval-policy.ts'
import { resolveAgentModelOptions, type ModelOptionLayer } from './agent-model-options.ts'
import { createDomainAttentionStore } from './attention/storage-store.ts'
import { attentionAnswerInputSchema, attentionListInputSchema, type AttentionAnswerInput, type AttentionListInput, type AttentionView } from './attention/wire-types.ts'
import { cancelDispatch, enqueueDispatch, latestExternalSession, rebindDispatchSession, recordDispatchPrompt, recordExternalSession, recordReport, startDispatch, touchDispatch, interruptDispatch, type DispatchPromptRecord, type DispatchRecord, type DispatchStorePort } from './dispatch/dispatch-core.ts'
import { buildExternalCliPrompt, resolveExternalAgentsPort, runDelegatedCliBackend, type ExternalAgentKind } from './dispatch/cli-backend.ts'
import type { AgentKind, FlowDef, FlowStepDef } from './flow/flow-ir.ts'
import { MAX_RENDERED_PROMPT_BYTES, PromptBudgetExceededError, buildExecutorContinuationPrompt, buildExecutorTurnPrompt, truncateUtf8Bytes } from './prompt/prompt-builder.ts'
import { ensureTicketWorktree, inspectTicketWorktree, removeTicketWorktree, runGit, worktreeBranchFor, worktreePathFor } from './dispatch/worktree.ts'
import { decideRepoRoot, detectTicketTargetRepo } from './dispatch/worktree-target.ts'
import { shouldRemoveWorktree } from './review/close-policy.ts'
import { resolveTaskScratchDir } from './dispatch/scratch-artifacts.ts'
import { discoverWorkspaceSkills, type DiscoveredSkill, type HostSkillsPort } from './dispatch/workspace-skills.ts'
import { checkBranchRebaseStatus, createMrOrPr, localMergeBranch, pushBranch } from './dispatch/landing-ops.ts'
import { recordReview, type ReviewStorePort } from './review/review-core.ts'
import { SessionGovernor } from './session/governor.ts'
import {
  continueTicketInputSchema,
  dispatchCancelInputSchema,
  dispatchListInputSchema,
  dispatchTicketInputSchema,
  ticketChangeDiffInputSchema,
  ticketDetailInputSchema,
  type ChangesRef, type ContinueTicketInput, type ContinueTicketResult, type DeliverableRef, type DispatchCancelInput, type DispatchListInput, type DispatchMessageView,
  type DispatchTicketInput, type DispatchView, type FileDiffView, type ReportView,
  type TicketChangeDiffInput, type TicketDetailInput, type TicketDetailView, type TicketLinkView,
  type WorktreeInspectionView,
} from './dispatch/wire-types.ts'
import { flowChain, flowTimelineOf, type FlowTimelineView } from './flow/flow-core.ts'
import { appendTimelineEvent, artifactsOf, type TimelineActivity } from './timeline/timeline-core.ts'
import { backfillTimeline, type TimelineEvent } from './timeline/timeline-core.ts'
import { unresolvedDependencies } from './board/dependency-core.ts'
import { activeNode } from './job/job-plan.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** The executor dispatch API served to the Dsh Manager client. */
    dshManagerExecutor: DshManagerExecutor
  }
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The addressed ticket does not exist. */
    'dshManager/ticket-not-found': { readonly id: string }
    /** The ticket already has a dispatch that has not ended. */
    'dshManager/dispatch-active': { readonly id: string }
    /** The ticket is waiting on unresolved prerequisite dependencies or a dependency update failed validation. */
    'dshManager/ticket-blocked': { readonly id: string; readonly waitingOn?: readonly string[] }
    /** The addressed dispatch does not exist. */
    'dshManager/dispatch-not-found': { readonly id: string }
    /** The addressed attention is missing or no longer pending. */
    'dshManager/attention-not-found': { readonly id: string }
    /** The ticket still has a pending attention; answer it before continuing. */
    'dshManager/attention-pending': { readonly id: string }
    /** The continuation instruction was empty. */
    'dshManager/empty-instruction': Record<string, never>
  }
}

/** Executor facet configuration. */
export interface ExecutorConfig {
  /** The LLM provider route executor Sessions use; defaults to the profile default. */
  provider?: string
  /** The model executor Sessions use; defaults to the profile default. */
  model?: string
  /** The dispatch concurrency ceiling; defaults to 3. */
  maxConcurrent?: number
  /** The working directory for tickets without a mapped repo; defaults to the process cwd. */
  cwd?: string
  /** The executor turn budget in milliseconds; defaults to 5 minutes. */
  turnTimeoutMs?: number
  /** The idle scheduler tick in milliseconds; defaults to 5s. */
  tickMs?: number
}

export const ExecutorConfig: z<ExecutorConfig> = z.object({
  provider: z.string(),
  model: z.string(),
  maxConcurrent: z.natural(),
  cwd: z.string(),
  turnTimeoutMs: z.natural(),
  tickMs: z.natural(),
})

/** The dispatch effect kind: starting one Executor Session. */
const DISPATCH_EFFECT_KIND = 'dispatch-start'

/** The effect kind that delivers one answered attention into its Executor Session. */
const ANSWER_EFFECT_KIND = 'attention-answer'

/** The dedicated executor agent preset this service registers. */
const EXECUTOR_PRESET_ID = 'dsh-manager-executor'

/** The scheduler tick while idle. */
const DEFAULT_TICK_MS = 5_000

/** Build a recognizable DSH sidebar session title for an executor dispatch. */
function formatExecutorSessionTitle(ticket: TicketRecord): string {
  const externalKey = ticket.externalKey?.trim()
  const hasRealKey = externalKey !== undefined
    && externalKey !== ''
    && !externalKey.startsWith('manual-')
    && !externalKey.startsWith('ticket-')
  const label = hasRealKey ? `${externalKey} · ${ticket.title}` : ticket.title
  return `[工单] ${label}`
}

function isSessionAlreadyOwnedError(error: unknown): boolean {
  return error instanceof Error && error.name === 'SessionAlreadyOwnedError'
}

/**
 * The human-facing approval line. Merge approvals name the exact target branch
 * so the answer is an informed "merge into test?" decision, not a generic tool
 * prompt.
 */
function approvalQuestion(category: string, toolName: string, payload: unknown): string {
  if (category === 'merge-mr' && typeof payload === 'object' && payload !== null) {
    const target = (payload as { targetBranch?: unknown }).targetBranch
    if (typeof target === 'string' && target.trim() !== '') {
      return `approve merging this ticket's branch into "${target.trim()}"? (${toolName})`
    }
  }
  return `the executor requested ${category} through ${toolName}`
}

function latestCompletedPrefixBoundary(events: readonly SessionEvent[]): SessionSeq | undefined {
  const lastTurnEnd = events.findLast(event => event.type === 'turn/end')
  if (lastTurnEnd === undefined) return undefined
  let boundary = lastTurnEnd.seq
  for (const next of events.slice(boundary + 1)) {
    if (next.type === 'turn/start'
      || (next.type === 'user/message' && (next as { readonly surfaceOp?: string }).surfaceOp === 'append')
      || next.type === 'agent/inbox/spliced') break
    boundary = next.seq
  }
  return events[boundary]?.seq === boundary ? boundary : undefined
}

/** The concurrency ceiling when unconfigured. */
const DEFAULT_MAX_CONCURRENT = 3

export class DshManagerExecutor extends TypertRemoteService {
  /** Host services the executor reads. */
  static inject = ['agents', 'agentPresets', 'sessions', 'subprocess', 'workspaceRegistry', 'sandboxPolicy', 'workspaceChanges', 'dshManagerSettings', 'dshManagerBoard', 'dshManagerMappings', 'dshManagerEffects', 'dshManagerNotifications', 'dshManagerChannel', 'dshManagerPolicy', 'dshManagerFlow']

  static Config: z<ExecutorConfig> = ExecutorConfig

  /** The gate every dispatch session passes before it is created or resumed. */
  private governor!: SessionGovernor

  private config: ExecutorConfig
  private pumping = false
  private disposed = false

  /** True once service teardown or its Cordis fiber unloading/disposal has begun. */
  private isDisposing(): boolean {
    const fiber = (this.ctx as unknown as { fiber?: { state?: number; uid?: number | null } }).fiber
    // Cordis FiberState: DISPOSED = 4, UNLOADING = 5 (const enum, not exported at runtime).
    return this.disposed || fiber?.uid === null || fiber?.state === 4 || fiber?.state === 5
  }
  private readonly activeRuns = new Set<Promise<void>>()
  private ticker?: ReturnType<typeof setInterval>
  /** The live executor agents by dispatch id; answer delivery follows up here. */
  /** Last assistant sentence mirrored per dispatch; re-emissions of it are not new speech. */
  private readonly lastAssistantBody = new Map<string, string>()
  private readonly sessionEventUnsubs = new Map<string, () => void>()
  private readonly nudgedMissingReportDispatches = new Set<string>()
  private readonly activeSettlers = new Map<string, Promise<void>>()
  private liveAgents = new Map<string, Agent>()
  /** The owning handles keyed by session id so prior writers always release before re-resume. */
  private liveHandlesBySession = new Map<string, { readonly dispatchId: string; readonly handle: AgentHandle }>()
  /** In-flight handle disposals keyed by session id so reopen/resume awaits lock release. */
  private disposingSessions = new Map<string, Promise<void>>()
  /** Abort controllers for active dispatches (external CLIs and built-in turns). */
  private activeControllers = new Map<string, AbortController>()
  /** The parked approval decisions by attention id; the board's answer resolves them. */
  private parkedApprovals = new Map<string, (answer: string) => void>()

  constructor(ctx: Context, config: ExecutorConfig) {
    super(ctx, 'dshManagerExecutor', { namespace: 'dshManager' })
    this.config = config
  }

  protected async [Service.init](): Promise<void> {
    this.governor = new SessionGovernor({
      store: this.ctx.dshManagerBoard.sessionStore(),
      policy: () => this.ctx.dshManagerSettings.sessionGuardPolicy(),
      onRefused: refusal => {
        this.ctx.logger?.warn('dsh-manager: %s', refusal.message)
      },
      onBreach: breach => {
        this.ctx.logger?.warn('dsh-manager: session breach: %s', breach.message)
        this.ctx.get('dshManagerSteward')?.pause(breach.message)
      },
    })
    // A crash mid-run left `running` dispatches behind; this process owns
    // none of them, so every leftover is marked interrupted — queryable on
    // the ticket detail, never silently gone.
    const store = this.ctx.dshManagerBoard.dispatchStore()
    for (const record of store.listDispatches()) {
      if (record.state === 'running') await interruptDispatch(store, record.id, Date.now())
    }
    // The dedicated executor preset: the tools the dispatched work needs —
    // files and a shell for local edits and test runs, `present` for
    // deliverables. The shell row is platform-conditional (pwsh on Windows,
    // bash elsewhere). `workspace-changes` is deliberately absent: the host
    // loads it once at the root and observes every top-level session there —
    // a preset row would provide its service a second time and fail.
    const unregisterPreset = await this.ctx.agentPresets.register({
      id: EXECUTOR_PRESET_ID,
      name: 'Dsh Manager Executor',
      description: 'Per-ticket executor: local edits, diffs, and present deliverables.',
      plugins: [
        { id: 'tool-fs', name: '@deepseek-ai/dsh-tool-fs' },
        { id: 'tool-bash', name: '@deepseek-ai/dsh-tool-bash', disabled: { __jsExpr: "process.platform === 'win32'" } },
        { id: 'tool-pwsh', name: '@deepseek-ai/dsh-tool-pwsh', disabled: { __jsExpr: "process.platform !== 'win32'" } },
        { id: 'present', name: '@deepseek-ai/dsh-tool-present' },
      ],
    })
    this.ctx.effect(() => unregisterPreset, 'dsh-manager: unregister executor preset')
    // The durable intent to start: the queue's delivery pumps the scheduler,
    // and the tick keeps it live between deliveries.
    this.ctx.dshManagerEffects.register(DISPATCH_EFFECT_KIND, async () => { void this.pump() })
    // An answered attention rides the same durable queue into its session.
    this.ctx.dshManagerEffects.register(ANSWER_EFFECT_KIND, async delivery => {
      const attentionId = (delivery.payload as { attentionId?: string }).attentionId
      if (typeof attentionId === 'string') await this.deliverAnswer(attentionId)
    })
    const tickMs = this.config.tickMs ?? DEFAULT_TICK_MS
    this.ticker = setInterval(() => { void this.pump() }, tickMs)
    this.ctx.effect(() => async () => {
      this.disposed = true
      clearInterval(this.ticker)
      for (const controller of this.activeControllers.values()) {
        controller.abort(new Error('dsh-manager: executor disposed'))
      }
      for (const unsub of this.sessionEventUnsubs.values()) {
        unsub()
      }
      this.sessionEventUnsubs.clear()
      if (this.activeRuns.size > 0) {
        await Promise.allSettled([...this.activeRuns])
      }
      const pendingDisposals = [
        ...this.disposingSessions.values(),
        ...[...this.liveHandlesBySession.keys()].map(id => this.releaseSessionHandle(id)),
      ]
      if (pendingDisposals.length > 0) {
        await Promise.allSettled(pendingDisposals)
      }
    }, 'dsh-manager: stop executor tick')
  }

  /** Queue one ticket's dispatch; the effects queue starts its Executor Session. */
  @Remote
  async dispatchTicket(rawInput: DispatchTicketInput): Promise<DispatchView> {
    const input = dispatchTicketInputSchema.parse(rawInput)
    const store = this.ctx.dshManagerBoard.dispatchStore()
    const ticket = this.ctx.dshManagerBoard.ticketRecord(input.ticketId)
    if (ticket === undefined) {
      throw new RemoteError('dshManager/ticket-not-found', `ticket ${input.ticketId} does not exist`, { id: input.ticketId })
    }
    const waitingOn = unresolvedDependencies(this.ctx.dshManagerBoard.ticketRecords(), ticket)
    if (waitingOn.length > 0) {
      throw new RemoteError(
        'dshManager/ticket-blocked',
        `ticket ${input.ticketId} is waiting on unresolved dependencies (${waitingOn.map(dep => dep.id).join(', ')})`,
        { id: input.ticketId, waitingOn: waitingOn.map(dep => dep.id) },
      )
    }
    const active = store.listDispatches()
      .find(record => record.ticketId === input.ticketId && record.state !== 'ended')
    if (active !== undefined) {
      throw new RemoteError('dshManager/dispatch-active', `ticket ${input.ticketId} already has dispatch ${active.id}`, { id: active.id })
    }
    const record = await enqueueDispatch(store, input.ticketId, Date.now())
    await settleMatchingPendingAttentions(
      this.attentionStore(),
      att => isEscalationAttention(att) || (att.details?.startsWith('watchdog:stall:') ?? false),
      're-dispatched',
      Date.now(),
      input.ticketId,
    )
    await this.ctx.dshManagerEffects.enqueue(DISPATCH_EFFECT_KIND, { dispatchId: record.id })
    void this.pump()
    return this.viewOf(record)
  }

  /**
   * Continue one ticket from the board: deliver the instruction into a running
   * turn, queue it behind a busy turn, or reopen an ended ticket and resume its
   * Executor Session. The ticket's timeline records the instruction either way.
   */
  @Remote
  async continueTicket(rawInput: ContinueTicketInput): Promise<ContinueTicketResult> {
    const input = continueTicketInputSchema.parse(rawInput)
    const text = input.text.trim()
    if (text === '') {
      throw new RemoteError('dshManager/empty-instruction', 'the instruction is empty', {})
    }
    const board = this.ctx.dshManagerBoard
    const ticket = board.ticketRecord(input.ticketId)
    if (ticket === undefined) {
      throw new RemoteError('dshManager/ticket-not-found', `ticket ${input.ticketId} does not exist`, { id: input.ticketId })
    }
    const pending = this.attentionStore().listAttentions()
      .filter(record => record.ticketId === ticket.id && record.status === 'pending')
    if (pending.length > 0) {
      throw new RemoteError('dshManager/attention-pending', `ticket ${ticket.id} has a pending attention`, { id: ticket.id })
    }
    if (ticket.state === 'attention') {
      throw new RemoteError('dshManager/attention-pending', `ticket ${ticket.id} is waiting for an answer`, { id: ticket.id })
    }
    const now = Date.now()
    const store = board.dispatchStore()
    const dispatches = store.listDispatches()
      .filter(record => record.ticketId === ticket.id)
      .sort((left, right) => right.createdAt - left.createdAt)
    const running = dispatches.filter(record => record.state === 'running')
    // A live built-in executor takes the instruction mid-turn; the harness
    // queues it into the current loop when it cannot interrupt.
    const live = running
      .map(record => [record, this.liveAgents.get(record.id)] as const)
      .find(([, agent]) => agent !== undefined)
    if (live !== undefined) {
      const [prior, agent] = live
      if (agent !== undefined) {
        await this.appendEvent(ticket.id, 'instruction', 'user', 'sent', text, now, prior.id)
        const sessionId = (prior.sessionId ?? `dsh-manager-exec-${prior.id}`) as SessionId
        this.ensureSessionEventListener(prior, sessionId)
        agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
        if (!this.activeSettlers.has(prior.id)) {
          const settlement = this.runTrackedTurn(prior, agent, sessionId).finally(() => {
            this.activeRuns.delete(settlement)
            if (this.activeSettlers.get(prior.id) === settlement) this.activeSettlers.delete(prior.id)
          })
          this.activeRuns.add(settlement)
          this.activeSettlers.set(prior.id, settlement)
        }
        return { ok: true, mode: 'delivered', dispatchId: prior.id }
      }
    }
    // A running external CLI (or a built-in turn without a live agent) cannot
    // take text now: queue one turn that resumes the same session when it ends.
    if (running.length > 0) {
      const prior = running[0]!
      const queued = await enqueueDispatch(store, ticket.id, now, {
        ...(prior.sessionId === undefined ? {} : { sessionId: prior.sessionId }),
        resumeOf: prior.id,
        instruction: text,
      })
      await this.appendEvent(ticket.id, 'instruction', 'user', 'queued', text, now, queued.id)
      void this.pump()
      return { ok: true, mode: 'queued', dispatchId: queued.id }
    }
    if (ticket.state === 'todo') {
      const waitingOn = unresolvedDependencies(board.ticketRecords(), ticket)
      if (waitingOn.length > 0) {
        throw new RemoteError(
          'dshManager/ticket-blocked',
          `ticket ${ticket.id} is waiting on unresolved dependencies (${waitingOn.map(dep => dep.id).join(', ')})`,
          { id: ticket.id, waitingOn: waitingOn.map(dep => dep.id) },
        )
      }
    }
    const last = dispatches.find(record => record.sessionId !== undefined && record.sessionId !== '')
    const resume = input.newSession !== true && last !== undefined
    if (ticket.state === 'ended') {
      await board.reopenStageTicket(ticket.id, { reason: text, author: 'user' })
    }
    const record = await enqueueDispatch(store, ticket.id, now, resume
      ? { sessionId: last!.sessionId!, resumeOf: last!.id, instruction: text }
      : { instruction: text })
    await this.appendEvent(ticket.id, 'instruction', 'user', resume ? 'resumed' : 'started', text, now, record.id)
    await settleMatchingPendingAttentions(
      this.attentionStore(),
      att => isEscalationAttention(att) || (att.details?.startsWith('watchdog:stall:') ?? false),
      're-dispatched',
      now,
      ticket.id,
    )
    await this.ctx.dshManagerEffects.enqueue(DISPATCH_EFFECT_KIND, { dispatchId: record.id })
    void this.pump()
    return { ok: true, mode: resume ? 'resumed' : 'started', dispatchId: record.id }
  }

  /** Append one ticket-ledger event, best effort so a ledger hiccup never blocks work. */
  private async appendEvent(
    ticketId: string,
    kind: 'instruction' | 'system' | 'attention' | 'artifact',
    author: 'user' | 'executor' | 'steward' | 'system',
    code: string,
    body: string,
    at: number,
    turnId?: string,
    extra?: {
      readonly id?: string
      readonly sessionId?: string
      readonly turn?: number
      readonly sourceSeq?: number
      readonly activity?: TimelineActivity
      readonly backfilled?: boolean
    },
  ): Promise<void> {
    try {
      await appendTimelineEvent(this.ctx.dshManagerBoard.timelineStore(), {
        ticketId,
        kind,
        author,
        code,
        body,
        at,
        ...(turnId === undefined ? {} : { turnId }),
        ...(extra?.id === undefined ? {} : { id: extra.id }),
        ...(extra?.sessionId === undefined ? {} : { sessionId: extra.sessionId }),
        ...(extra?.turn === undefined ? {} : { turn: extra.turn }),
        ...(extra?.sourceSeq === undefined ? {} : { sourceSeq: extra.sourceSeq }),
        ...(extra?.activity === undefined ? {} : { activity: extra.activity }),
        ...(extra?.backfilled === undefined ? {} : { backfilled: extra.backfilled }),
      })
    } catch (error) {
      this.ctx.logger?.warn('dsh-manager: ticket timeline append failed: %s', error instanceof Error ? error.message : String(error))
    }
  }

  /** The dispatch store the executor drives; the board owns the domain. */
  private attentionStore(): AttentionStorePort {
    return this.ctx.dshManagerBoard.attentionStore()
  }

  /** The review store the acceptance answers write; the board owns the domain. */
  private reviewStore(): ReviewStorePort {
    return this.ctx.dshManagerBoard.reviewStore()
  }

  /**
   * Answer one attention through the durable effects queue: the record is
   * marked answered first, then the delivery follows the answer up into the
   * Executor Session as a new user message.
   */
  @Remote
  async answerAttention(rawInput: AttentionAnswerInput): Promise<AttentionView> {
    return await this.answerAttentionWithOrigin(rawInput, 'web')
  }

  /**
   * Answer one attention while preserving caller origin so IM-tool answers do
   * not echo a duplicate confirmation back into IM.
   */
  async answerAttentionWithOrigin(rawInput: AttentionAnswerInput, origin: NotificationOrigin = 'web'): Promise<AttentionView> {
    const input = attentionAnswerInputSchema.parse(rawInput)
    const now = Date.now()
    const answered = await answerAttention(this.attentionStore(), input.attentionId, input.answer, now)
    if (answered === undefined) {
      throw new RemoteError('dshManager/attention-not-found', `attention ${input.attentionId} is not pending`, { id: input.attentionId })
    }
    await this.ctx.dshManagerNotifications.notify({
      id: `progress-att-${answered.id}-${now}`,
      kind: 'progress',
      attentionId: answered.id,
      ticketId: answered.ticketId,
      title: `已处理待办 (${answered.kind}): ${input.answer}`,
      at: now,
      origin,
    })
    // A job-level gate (optional node, human verify, failure, close) is the
    // steward's state machine: hand the answer over before legacy handling.
    const steward = this.ctx.get('dshManagerSteward') as
      {
        handleJobAttention?: (attention: AttentionRecord) => Promise<boolean>
        handleStewardQuestionAnswer?: (attention: AttentionRecord) => Promise<boolean>
        routeDirectTicket?: (ticketId: string) => Promise<boolean>
      } | undefined
    if (await steward?.handleJobAttention?.(answered) === true) return this.attentionViewOf(answered)
    // A non-skip Steward ask_human (whether kind='question' or kind='review'
    // without a `job-*` ref) belongs to the Steward plan runtime when a job
    // exists, rather than legacy flow-acceptance auto-close/rework.
    if ((answered.kind === 'question' || answered.kind === 'review') && answered.dispatchId === 'steward' && !answered.question.startsWith('[skip]')) {
      const verdict = classifyConfirmationAnswer(input.answer)
      if (answered.kind === 'question' && verdict === 'reroute') {
        await steward?.routeDirectTicket?.(answered.ticketId)
        return this.attentionViewOf(answered)
      }
      if (await steward?.handleStewardQuestionAnswer?.(answered) === true) {
        return this.attentionViewOf(answered)
      }
      if (answered.kind === 'question') {
        if (verdict === 'confirm' || verdict === 'custom') {
          await this.dispatchIfIdleAndUnblocked(answered.ticketId)
        }
        return this.attentionViewOf(answered)
      }
    }
    // An approval's answer resolves the parked tool call in place: approved
    // lets the body run, a rejection denies with the opinion as the reason.
    const parked = this.parkedApprovals.get(answered.id)
    if (answered.kind === 'approval' && parked !== undefined) {
      parked(input.answer)
      return this.attentionViewOf(answered)
    }
    if (answered.kind === 'review') {
      // An acceptance's answer closes the flow chain (when at/past the last stage)
      // or advances an intermediate manually-passed stage; returning re-dispatches
      // (onto the preceding execution stage when reviewing a read-only review stage).
      if (input.answer.startsWith('approved')) {
        const ticket = this.ctx.dshManagerBoard.ticketRecord(answered.ticketId)
        if (ticket?.flow !== undefined) {
          const liveCount = (() => {
            try { return this.ctx.dshManagerFlow.require(ticket.flow.pipelineId).steps.length } catch { return ticket.flow.stageCount }
          })()
          if (ticket.flow.stageIndex < liveCount - 1) {
            await this.ctx.dshManagerEffects.enqueue('flow-advance', { ticketId: answered.ticketId })
            return this.attentionViewOf(answered)
          }
        }
        await this.ctx.dshManagerBoard.finishTicket(answered.ticketId, Date.now())
      } else {
        const opinion = input.answer.replace(/^rejected:\s*/, '')
        const ticket = this.ctx.dshManagerBoard.ticketRecord(answered.ticketId)
        const targetTicketId = this.reworkTargetTicketIdOf(ticket)
        const targetDispatchId = targetTicketId === answered.ticketId
          ? answered.dispatchId
          : (this.latestDispatchIdOf(targetTicketId) ?? answered.dispatchId)
        await recordReview(this.reviewStore(), {
          ticketId: targetTicketId,
          dispatchId: targetDispatchId,
          verdict: 'rework',
          feedback: opinion,
          origin: 'human',
        }, Date.now())
        await this.ctx.dshManagerBoard.reopenStageTicket(targetTicketId, { reason: opinion, author: 'user' })
        await this.dispatchIfIdleAndUnblocked(targetTicketId)
      }
      return this.attentionViewOf(answered)
    }
    if (answered.kind === 'policy') {
      // A policy proposal: only the user's confirmation mints the next
      // version, exactly as proposed; a rejection leaves the Policy
      // untouched. The Steward has no direct-write path at all.
      if (input.answer.startsWith('approved')) {
        const payload = answered.action?.payload as { readonly change: string; readonly statement: string } | undefined
        const change = payload?.change
        if (payload !== undefined && (change === 'add-preference' || change === 'add-rejection' || change === 'relax-approval')) {
          await this.ctx.dshManagerPolicy.applyConfirmedProposal({ change, statement: payload.statement }, Date.now())
        }
      }
      return this.attentionViewOf(answered)
    }
    if (answered.kind === 'suggest-end') {
      // A suggested close: the human's confirmation is the ending authority
      // on its own (spec story 66); ignoring just answers the suggestion —
      // the ticket stays open and no session follows up.
      if (classifyConfirmationAnswer(input.answer) === 'confirm') {
        await this.ctx.dshManagerBoard.finishTicket(answered.ticketId, Date.now())
      }
      return this.attentionViewOf(answered)
    }
    if (answered.kind === 'question' && answered.dispatchId === 'steward' && answered.question.startsWith('[skip]')) {
      // A steward skip proposal: accept both button `'confirmed'` and natural affirmative replies.
      const decisionKind = classifyConfirmationAnswer(input.answer)
      await this.ctx.dshManagerEffects.enqueue('flow-advance', {
        ticketId: answered.ticketId,
        skipDecision: decisionKind === 'confirm' ? 'approved' : 'rejected',
      })
      return this.attentionViewOf(answered)
    }
    if (answered.kind === 'question' && answered.dispatchId === 'watchdog') {
      const verdict = classifyConfirmationAnswer(input.answer)
      if (answered.details?.startsWith('watchdog:stall:') === true) {
        const targetDispatchId = answered.details.slice('watchdog:stall:'.length)
        const dispatchStore = this.ctx.dshManagerBoard.dispatchStore()
        const target = dispatchStore.getDispatch(targetDispatchId)
        if (verdict === 'reject') {
          if (target !== undefined && target.state !== 'ended') {
            await cancelDispatch(dispatchStore, targetDispatchId, now, 'cancelled from stall attention')
          }
          this.activeControllers.get(targetDispatchId)?.abort(new Error('dsh-manager: cancelled by user'))
          this.cleanupDispatchLiveState(targetDispatchId, true)
          if (target !== undefined && target.state !== 'ended') {
            await this.notifyStewardDispatchSettled(answered.ticketId, targetDispatchId)
          }
        } else if (target !== undefined && target.state !== 'ended') {
          await touchDispatch(dispatchStore, targetDispatchId, now)
        }
        return this.attentionViewOf(answered)
      }
      if (verdict === 'confirm') {
        await this.dispatchIfIdleAndUnblocked(answered.ticketId)
      }
      return this.attentionViewOf(answered)
    }
    if (answered.kind === 'approval' && answered.action?.category === 'mandate-expansion') {
      // A follow-up's widened mandate was approved: mint the ticket and hand it
      // to Steward routing / Executor so approved follow-ups execute automatically.
      if (input.answer.startsWith('approved')) {
        const payload = answered.action.payload as { readonly parentTicketId: string; readonly title: string; readonly scope: string }
        const minted = await this.ctx.dshManagerBoard.mintFollowUp({
          parentId: payload.parentTicketId,
          title: payload.title,
          scope: payload.scope,
        }, Date.now())
        if (minted === undefined) {
          this.ctx.logger?.warn('the approved follow-up for %s could not mint (no ticket or mandate)', payload.parentTicketId)
        } else {
          const routed = await this.ctx.get('dshManagerSteward')?.routeDirectTicket(minted.id).catch(() => false)
          if (routed !== true) {
            await this.dispatchIfIdleAndUnblocked(minted.id)
          }
        }
      }
      return this.attentionViewOf(answered)
    }
    if (answered.kind === 'approval') {
      // Orphaned approval answered after a host restart (`parked === undefined`):
      // if approved and the ticket has no live runner, resume via dispatch.
      if (input.answer.startsWith('approved')) {
        await this.dispatchIfIdleAndUnblocked(answered.ticketId)
      }
      return this.attentionViewOf(answered)
    }
    if (isEscalationAttention(answered)) {
      if (classifyConfirmationAnswer(input.answer) === 'confirm') {
        await settlePendingEscalationAttentions(this.attentionStore(), answered.ticketId, input.answer, now)
        const ticket = this.ctx.dshManagerBoard.ticketRecord(answered.ticketId)
        if (ticket?.flow !== undefined) {
          const liveCount = (() => {
            try { return this.ctx.dshManagerFlow.require(ticket.flow.pipelineId).steps.length } catch { return ticket.flow.stageCount }
          })()
          if (ticket.flow.stageIndex < liveCount - 1) {
            await this.ctx.dshManagerEffects.enqueue('flow-advance', { ticketId: answered.ticketId })
            return this.attentionViewOf(answered)
          }
        }
        await this.ctx.dshManagerBoard.finishTicket(answered.ticketId, Date.now())
        return this.attentionViewOf(answered)
      }
      const opinion = input.answer.replace(/^rejected:\s*/, '').trim()
      if (opinion !== '') {
        await settlePendingEscalationAttentions(this.attentionStore(), answered.ticketId, input.answer, now)
        const targetTicketId = this.reworkTargetTicketIdOf(this.ctx.dshManagerBoard.ticketRecord(answered.ticketId))
        await recordReview(this.reviewStore(), {
          ticketId: targetTicketId,
          dispatchId: this.latestDispatchIdOf(targetTicketId) ?? answered.dispatchId,
          verdict: 'rework',
          feedback: opinion,
          origin: 'human',
        }, Date.now())
        await this.ctx.dshManagerBoard.reopenStageTicket(targetTicketId, { reason: opinion, author: 'user' })
        await this.dispatchIfIdleAndUnblocked(targetTicketId)
      }
      return this.attentionViewOf(answered)
    }
    await this.ctx.dshManagerEffects.enqueue(ANSWER_EFFECT_KIND, { attentionId: answered.id })
    return this.attentionViewOf(answered)
  }

  /**
   * Abort every queued/running dispatch and answer/dismiss pending attentions for `ticketId`
   * when manually closing a ticket so no runner or parked approval remains alive.
   */
  async abortTicketWork(ticketId: string, reason?: string): Promise<void> {
    const now = Date.now()
    const dispatchStore = this.ctx.dshManagerBoard.dispatchStore()
    const cancelReason = reason?.trim() ? `closed: ${reason.trim()}` : 'closed by user'
    for (const record of dispatchStore.listDispatches()) {
      if (record.ticketId !== ticketId || record.state === 'ended') continue
      await cancelDispatch(dispatchStore, record.id, now, cancelReason)
      this.activeControllers.get(record.id)?.abort(new Error(`dsh-manager: ${cancelReason}`))
      this.cleanupDispatchLiveState(record.id, true)
    }
    const attentionStore = this.attentionStore()
    const closeAnswer = reason?.trim() ? `rejected: ${reason.trim()}` : 'rejected: closed by user'
    for (const att of attentionStore.listAttentions()) {
      if (att.ticketId !== ticketId || att.status !== 'pending') continue
      await answerAttention(attentionStore, att.id, closeAnswer, now)
      const parked = this.parkedApprovals.get(att.id)
      if (parked !== undefined) {
        parked(closeAnswer)
      }
    }
  }

  private latestDispatchIdOf(ticketId: string): string | undefined {
    return this.ctx.dshManagerBoard.dispatchStore().listDispatches()
      .filter(record => record.ticketId === ticketId)
      .sort((left, right) => right.createdAt - left.createdAt)[0]?.id
  }

  /** When rejecting a step with `onFail`, return to its configured target step ticket if present. */
  private reworkTargetTicketIdOf(ticket: TicketRecord | undefined): string {
    if (ticket?.flow === undefined) return ticket?.id ?? ''
    try {
      const flow = this.ctx.dshManagerFlow.require(ticket.flow.pipelineId)
      const step = flow.steps[ticket.flow.stageIndex]
      if (step?.onFail === undefined || step.onFail === 'self') return ticket.id
      const targetIndex = flow.steps.findIndex(entry => entry.id === step.onFail)
      if (targetIndex === -1) return ticket.id
      const chain = flowChain(this.ctx.dshManagerBoard.ticketRecords(), ticket.id)
      const targetTicket = chain?.stages.find(entry => entry.flow.stageIndex === targetIndex)
      return targetTicket?.id ?? ticket.id
    } catch {
      return ticket.id
    }
  }

  /** Enqueue a dispatch when `ticketId` is open, unblocked, and has no running/queued dispatch. */
  private async dispatchIfIdleAndUnblocked(ticketId: string): Promise<void> {
    const ticket = this.ctx.dshManagerBoard.ticketRecord(ticketId)
    if (ticket === undefined || ticket.state === 'ended') return
    if (unresolvedDependencies(this.ctx.dshManagerBoard.ticketRecords(), ticket).length > 0) return
    const active = this.ctx.dshManagerBoard.dispatchStore().listDispatches()
      .some(record => record.ticketId === ticketId && record.state !== 'ended')
    if (active) return
    await this.dispatchTicket({ ticketId }).catch(error => {
      this.ctx.logger?.warn('failed to dispatch ticket %s: %s', ticketId, String(error))
    })
  }

  /** List attentions, newest first, optionally one ticket's. */
  @Remote
  async attentionList(rawInput: AttentionListInput): Promise<{ readonly attentions: readonly AttentionView[] }> {
    const input = attentionListInputSchema.parse(rawInput ?? {})
    const attentions = this.attentionStore().listAttentions()
      .filter(record => input.ticketId === undefined || record.ticketId === input.ticketId)
      .sort((left, right) => right.createdAt - left.createdAt)
      .map(record => this.attentionViewOf(record))
    return { attentions }
  }

  /** The pending attention views, for the board's 待人工 projection. */
  pendingAttentionTicketIds(): ReadonlySet<string> {
    return new Set(this.attentionStore().listAttentions()
      .filter(record => record.status === 'pending')
      .map(record => record.ticketId))
  }

  /** Follow one answered attention up inside its Executor Session (or resume via dispatch when ended). */
  private async deliverAnswer(attentionId: string): Promise<void> {
    const attention = this.attentionStore().getAttention(attentionId)
    if (attention === undefined) return
    // An approval's outcome already reaches the model in-turn: the approved
    // action's body result, or the denial reason carrying the opinion.
    if (attention.kind === 'approval') return
    const dispatch = this.ctx.dshManagerBoard.dispatchStore().getDispatch(attention.dispatchId)
    const agent = dispatch?.state === 'running' ? this.liveAgents.get(attention.dispatchId) : undefined
    if (agent !== undefined && dispatch !== undefined) {
      const sessionId = (dispatch.sessionId ?? `dsh-manager-exec-${dispatch.id}`) as SessionId
      this.ensureSessionEventListener(dispatch, sessionId)
      // Send exactly what the human typed: the question is already in this
      // session, and any wrapper would make the answer read as new work.
      agent.followup(createUserMessage({
        content: [{ type: 'text', text: attention.answer ?? '' }],
        source: { kind: 'user' },
      }))
      const existing = this.activeSettlers.get(dispatch.id)
      if (existing !== undefined) {
        await existing
      } else {
        const settlement = this.runTrackedTurn(dispatch, agent, sessionId).finally(() => {
          if (this.activeSettlers.get(dispatch.id) === settlement) this.activeSettlers.delete(dispatch.id)
        })
        this.activeSettlers.set(dispatch.id, settlement)
        await settlement
      }
      return
    }
    // Session ended, headless CLI stopped, or host restarted before the user
    // replied. Resume the same Executor Session with just the answer; never
    // replay the full dispatch prompt.
    const answer = attention.answer ?? ''
    const store = this.ctx.dshManagerBoard.dispatchStore()
    const dispatches = store.listDispatches()
      .filter(record => record.ticketId === attention.ticketId)
      .sort((left, right) => right.createdAt - left.createdAt)
    const last = dispatches.find(record => record.sessionId !== undefined && record.sessionId !== '')
    if (dispatch?.state === 'running' && last !== undefined) {
      // The old dispatch lost its live agent (host restart): park it so the
      // resumed dispatch is the only runnable turn for this node.
      await interruptDispatch(store, dispatch.id, Date.now())
    }
    if (last?.sessionId !== undefined) {
      const now = Date.now()
      const record = await enqueueDispatch(store, attention.ticketId, now, {
        sessionId: last.sessionId,
        resumeOf: last.id,
        instruction: answer,
      })
      await this.appendEvent(attention.ticketId, 'instruction', 'user', 'resumed', answer, now, record.id)
      await this.ctx.dshManagerEffects.enqueue(DISPATCH_EFFECT_KIND, { dispatchId: record.id })
      void this.pump()
      return
    }
    await this.dispatchIfIdleAndUnblocked(attention.ticketId)
  }

  /** One attention as the wire sees it. */
  private attentionViewOf(record: AttentionRecord): AttentionView {
    return record
  }

  /** List dispatches, newest first, optionally one ticket's history. */
  @Remote
  async dispatchList(rawInput: DispatchListInput): Promise<{ readonly dispatches: readonly DispatchView[] }> {
    const input = dispatchListInputSchema.parse(rawInput ?? {})
    const dispatches = this.ctx.dshManagerBoard.dispatchStore().listDispatches()
      .filter(record => input.ticketId === undefined || record.ticketId === input.ticketId)
      .sort((left, right) => right.createdAt - left.createdAt)
      .map(record => this.viewOf(record))
    return { dispatches }
  }

  /** Cancel a queued or running dispatch and terminate its active runner if any. */
  @Remote
  async dispatchCancel(rawInput: DispatchCancelInput): Promise<{ readonly cancelled: boolean; readonly dispatch: DispatchView }> {
    const input = dispatchCancelInputSchema.parse(rawInput)
    const store = this.ctx.dshManagerBoard.dispatchStore()
    const current = store.getDispatch(input.dispatchId)
    if (current === undefined) {
      throw new RemoteError('dshManager/dispatch-not-found', `dispatch ${input.dispatchId} does not exist`, { id: input.dispatchId })
    }
    if (current.state === 'ended') {
      return { cancelled: false, dispatch: this.viewOf(current) }
    }
    const updated = await cancelDispatch(store, input.dispatchId, Date.now(), 'cancelled by user')
    const controller = this.activeControllers.get(input.dispatchId)
    controller?.abort(new Error('dsh-manager: cancelled by user'))
    this.cleanupDispatchLiveState(input.dispatchId, true)
    if (updated !== undefined) {
      await this.notifyStewardDispatchSettled(current.ticketId, input.dispatchId)
    }
    return { cancelled: updated !== undefined, dispatch: this.viewOf(updated ?? current) }
  }

  /** One ticket's whole detail: card, dispatch history, and deliverable refs. */
  @Remote
  async ticketDetail(rawInput: TicketDetailInput): Promise<TicketDetailView> {
    const input = ticketDetailInputSchema.parse(rawInput)
    const ticket = this.ctx.dshManagerBoard.ticketView(input.ticketId)
    if (ticket === undefined) {
      throw new RemoteError('dshManager/ticket-not-found', `ticket ${input.ticketId} does not exist`, { id: input.ticketId })
    }
    const rawDispatches = this.ctx.dshManagerBoard.dispatchStore().listDispatches()
      .filter(record => record.ticketId === input.ticketId)
      .sort((left, right) => right.createdAt - left.createdAt)
    let events = await this.eventsOfTicket(input.ticketId, rawDispatches)
    if (rawDispatches.length > 0 && !events.some(event => event.code === 'artifacts-scanned')) {
      await this.backfillArtifacts(input.ticketId, rawDispatches)
      events = await this.eventsOfTicket(input.ticketId, rawDispatches)
    }
    const ledger = artifactsOf(events)
    const deliverables: DeliverableRef[] = ledger.deliverables.map((artifact, index) => ({
      sessionId: artifact.sessionId as SessionId,
      turn: artifact.turn,
      index,
      path: artifact.path,
      ...(artifact.description === undefined ? {} : { description: artifact.description }),
    }))
    const changes: ChangesRef[] = ledger.changes.map(artifact => ({
      sessionId: artifact.sessionId as SessionId,
      seq: artifact.seq,
      turn: artifact.turn,
      files: artifact.files,
    }))
    const seenDeliverables = new Set(deliverables.map(ref => `${String(ref.sessionId)}:${ref.path}`))
    const seenChanges = new Set(changes.map(ref => `${String(ref.sessionId)}:${ref.seq}`))
    const dispatches: DispatchView[] = rawDispatches.map(record => {
      const session = record.sessionId !== undefined && (record.agentKind === undefined || record.agentKind === 'builtin')
        ? this.ctx.sessions.get(record.sessionId as SessionId)
        : undefined
      if (session !== undefined && record.sessionId !== undefined) {
        for (const ref of this.presentedOf(record.sessionId, session)) {
          const key = `${record.sessionId}:${ref.path}`
          if (seenDeliverables.has(key)) continue
          seenDeliverables.add(key)
          deliverables.push(ref)
        }
        for (const ref of this.changesOf(record.sessionId, session)) {
          const key = `${record.sessionId}:${ref.seq}`
          if (seenChanges.has(key)) continue
          seenChanges.add(key)
          changes.push(ref)
        }
      }
      return this.viewOf(record, session)
    })
    const job = this.ctx.dshManagerBoard.jobStore().getJob(input.ticketId)
    return {
      ticket,
      dispatches,
      deliverables,
      changes,
      events,
      ...this.followUpLinks(input.ticketId),
      ...(job === undefined ? {} : {
        job: {
          ticketId: job.ticketId,
          ...(job.pipelineName === undefined ? {} : { pipelineName: job.pipelineName }),
          cursor: job.cursor,
          nodes: job.plan.map(node => ({
            id: node.id,
            title: node.title,
            stepId: node.stepId,
            optional: node.optional,
            humanVerify: node.humanVerify,
            status: node.status,
            attempts: node.attempts,
            dispatchCount: node.dispatchIds.length,
            skipReason: node.skipReason,
            summary: node.summary,
          })),
          context: job.context.map(entry => ({ at: entry.at, kind: entry.kind, text: entry.text })),
        },
      }),
    }
  }

  /**
   * The ticket's ledger in chronological order. A ticket created before the
   * ledger existed has its history folded in from dispatches and attentions on
   * first read — deterministic ids keep the fold idempotent, and later appends
   * continue the same sequence.
   */
  private async eventsOfTicket(ticketId: string, dispatches: readonly DispatchRecord[]): Promise<readonly TimelineEvent[]> {
    const store = this.ctx.dshManagerBoard.timelineStore()
    const existing = store.getTimeline(ticketId)
    if (existing !== undefined) return existing.events
    const attentions = this.ctx.dshManagerBoard.attentionStore().listAttentions().filter(record => record.ticketId === ticketId)
    if (dispatches.length === 0 && attentions.length === 0) return []
    const folded = backfillTimeline(ticketId, dispatches, attentions, Date.now())
    await store.putTimeline(folded)
    return folded.events
  }

  /**
   * Fold deliverables from persisted Session logs into the ledger once, so a
   * drawer opened after a restart still lists them. A terminal marker keeps a
   * ticket with no deliverables from rescanning on every open; diffs are not
   * recovered because the host computes them from live workspace state.
   */
  private async backfillArtifacts(ticketId: string, dispatches: readonly DispatchRecord[]): Promise<void> {
    const query = this.ctx.get('sessionQuery') as {
      inspectSession<T>(sessionId: SessionId, read: (session: Session) => T, signal?: AbortSignal): Promise<T>
    } | undefined
    let scanned = 0
    for (const record of dispatches.slice(0, 10)) {
      if (record.sessionId === undefined) continue
      if (record.agentKind !== undefined && record.agentKind !== 'builtin') continue
      const sessionId = record.sessionId as SessionId
      if (query !== undefined) {
        try {
          const refs = await query.inspectSession(sessionId, session => this.presentedOf(sessionId, session), AbortSignal.timeout(5_000))
          for (const ref of refs) {
            await this.appendEvent(ticketId, 'artifact', 'executor', 'deliverable', ref.description ?? '', Date.now(), record.id, {
              id: `deliverable:${sessionId}:${ref.turn}:${ref.index}`,
              sessionId,
              turn: ref.turn,
              activity: { category: 'file', target: ref.path },
              backfilled: true,
            })
          }
        } catch (error) {
          this.ctx.logger?.warn('dsh-manager: deliverable backfill failed: %s', error instanceof Error ? error.message : String(error))
        }
      }
      scanned += 1
    }
    await this.appendEvent(ticketId, 'system', 'system', 'artifacts-scanned', String(scanned), Date.now(), undefined, { backfilled: true })
  }

  /** The follow-up chain of one ticket, for the detail view. */
  private followUpLinks(ticketId: string): { followUpOf?: TicketLinkView; followUps: readonly TicketLinkView[] } {
    const links = this.ctx.dshManagerBoard.ticketLinks(ticketId)
    return {
      ...(links.parent === undefined ? {} : { followUpOf: links.parent }),
      followUps: links.children,
    }
  }

  /**
   * One ticket's pipeline walk: the stage tickets the walk minted, their
   * states, skip reasons, and per-stage deliverables. A ticket outside any
   * walk reads as no timeline.
   */
  @Remote
  async flowTimeline(rawInput: TicketDetailInput): Promise<FlowTimelineView | undefined> {
    const input = ticketDetailInputSchema.parse(rawInput)
    const chain = flowChain(this.ctx.dshManagerBoard.ticketRecords(), input.ticketId)
    if (chain === undefined) return undefined
    const store = this.ctx.dshManagerBoard.dispatchStore()
    const decorate = (ticket: { readonly id: string }): { readyReport?: string; deliverables?: readonly string[] } => {
      const dispatches = store.listDispatches().filter(record => record.ticketId === ticket.id)
      const ready = [...dispatches]
        .sort((left, right) => left.createdAt - right.createdAt)
        .map(record => [...record.reports].reverse().find(report => report.kind === 'ready'))
        .find(report => report !== undefined)
      const deliverables: string[] = []
      for (const record of dispatches) {
        if (record.sessionId === undefined) continue
        const session = this.ctx.sessions.get(record.sessionId as SessionId)
        if (session === undefined) continue
        deliverables.push(...this.presentedOf(record.sessionId, session).map(ref => ref.path))
      }
      return {
        ...(ready === undefined ? {} : { readyReport: ready.message }),
        ...(deliverables.length === 0 ? {} : { deliverables }),
      }
    }
    return flowTimelineOf(chain, decorate, (flowId) => {
      try {
        const flow = this.ctx.dshManagerFlow.require(flowId)
        const stageMemberNames = flow.steps.map(step => step.name)
        return { name: flow.name, stageCount: flow.steps.length, stageMemberNames }
      } catch {
        return undefined
      }
    })
  }

  /**
   * One changed file's comparison, served straight from the harness diff
   * view by Session id, event seq, and file index — the same comparison the
   * harness UI renders, never a copy.
   */
  @Remote
  async ticketChangeDiff(rawInput: TicketChangeDiffInput): Promise<{ readonly diff?: FileDiffView }> {
    const input = ticketChangeDiffInputSchema.parse(rawInput)
    const diff = await this.ctx.workspaceChanges.diff(input.sessionId as SessionId, input.seq, input.index, new AbortController().signal)
    return { ...(diff === undefined ? {} : { diff: diff as FileDiffView }) }
  }

  /** Inspect the ticket's mapped git worktree (`status`, `--stat`, and unified diff). */
  @Remote
  async ticketWorktree(rawInput: TicketDetailInput): Promise<{ readonly worktree?: WorktreeInspectionView }> {
    const input = ticketDetailInputSchema.parse(rawInput)
    const ticket = this.ctx.dshManagerBoard.ticketRecord(input.ticketId)
    if (ticket === undefined) {
      throw new RemoteError('dshManager/ticket-not-found', `ticket ${input.ticketId} does not exist`, { id: input.ticketId })
    }
    const projectId = this.projectOfTicket(ticket)
    const workspace = projectId === undefined ? undefined : this.ctx.workspaceRegistry.get(projectId as WorkspaceId)
    const spec = this.resolveWorktreeSpec(ticket, workspace?.path)
    if (spec.repoRoot === undefined) return {}
    const worktree = await inspectTicketWorktree(this.ctx.subprocess, spec.repoRoot, spec.rootTicketId, {
      branch: spec.branch,
      ...(spec.path === undefined ? {} : { path: spec.path }),
    })
    return { worktree }
  }

  /** Remove the ticket's per-ticket git worktree when no dispatch is actively running. */
  @Remote
  async ticketWorktreeRemove(rawInput: TicketDetailInput): Promise<{ readonly removed: boolean }> {
    const input = ticketDetailInputSchema.parse(rawInput)
    const ticket = this.ctx.dshManagerBoard.ticketRecord(input.ticketId)
    if (ticket === undefined) {
      throw new RemoteError('dshManager/ticket-not-found', `ticket ${input.ticketId} does not exist`, { id: input.ticketId })
    }
    const store = this.ctx.dshManagerBoard.dispatchStore()
    const active = store.listDispatches().find(record => record.ticketId === ticket.id && record.state !== 'ended')
    if (active !== undefined) {
      throw new RemoteError('dshManager/dispatch-active', `ticket ${ticket.id} still has active dispatch ${active.id}`, { id: active.id })
    }
    const projectId = this.projectOfTicket(ticket)
    const workspace = projectId === undefined ? undefined : this.ctx.workspaceRegistry.get(projectId as WorkspaceId)
    const spec = this.resolveWorktreeSpec(ticket, workspace?.path)
    if (spec.repoRoot === undefined) return { removed: false }
    return await removeTicketWorktree(this.ctx.subprocess, spec.repoRoot, spec.rootTicketId, {
      branch: spec.branch,
      ...(spec.path === undefined ? {} : { path: spec.path }),
    })
  }

  /**
   * Remove a ended ticket's per-ticket worktree when nothing in it would be lost.
   * Tickets without a flow never reach a landing step, so this is their only
   * cleanup path; dirty trees and unmerged branches stay on disk with a reason.
   */
  async cleanupWorktreeOnEnd(ticketId: string): Promise<{ readonly removed: boolean; readonly keptBecause?: string }> {
    const ticket = this.ctx.dshManagerBoard.ticketRecord(ticketId)
    const plan = ticket?.worktree
    if (plan === undefined || plan.mode !== 'worktree') return { removed: false }
    const repoRoot = plan.repoRoot
    if (repoRoot === undefined) return { removed: false, keptBecause: 'the worktree plan names no repository root' }
    const worktreePath = plan.path ?? worktreePathFor(repoRoot, ticketId, plan.branch === undefined ? undefined : { branch: plan.branch })
    const activeDispatch = this.ctx.dshManagerBoard.dispatchStore().listDispatches()
      .some(record => record.ticketId === ticketId && record.state !== 'ended')
    const exists = existsSync(worktreePath)
    let dirty = true
    let unmergedCommits = 1
    if (exists) {
      const git = await this.ctx.subprocess.resolveExecutable('git')
      const status = await runGit(this.ctx.subprocess, git, ['status', '--porcelain'], worktreePath)
      dirty = status.exitCode !== 0 || status.stdout.trim() !== ''
      const base = plan.mergeTarget ?? plan.baseBranch
      if (!dirty && base !== undefined && plan.branch !== undefined) {
        const count = await runGit(this.ctx.subprocess, git, ['rev-list', '--count', `${base}..${plan.branch}`], repoRoot)
        unmergedCommits = count.exitCode === 0 ? Number.parseInt(count.stdout.trim(), 10) || 0 : 1
      }
    }
    const decision = shouldRemoveWorktree({ exists, dirty, unmergedCommits, activeDispatch })
    if (!decision.remove) {
      return { removed: false, ...(decision.keptBecause === undefined ? {} : { keptBecause: decision.keptBecause }) }
    }
    const result = await removeTicketWorktree(this.ctx.subprocess, repoRoot, ticketId, {
      ...(plan.branch === undefined ? {} : { branch: plan.branch }),
      path: worktreePath,
    })
    return { removed: result.removed }
  }

  /**
   * Start every queued dispatch within the concurrency ceiling, oldest first.
   * The scheduler, the effects delivery, and the tests share this path; each
   * started executor runs detached, so the pump never blocks on a turn.
   */
  async pump(): Promise<void> {
    if (this.pumping || this.isDisposing()) return
    this.pumping = true
    try {
      const store = this.ctx.dshManagerBoard.dispatchStore()
      const tickets = this.ctx.dshManagerBoard.ticketRecords()
      const dispatches = store.listDispatches()
      const ticketsWithDispatches = new Set(dispatches.map(record => record.ticketId))
      const pendingAttentions = this.ctx.dshManagerBoard.pendingAttentionTicketIds()
      // Wake tickets (both flow stages and single-step fallbacks) whose prerequisite dependencies have all ended.
      for (const candidate of tickets) {
        if (candidate.state !== 'todo' || candidate.flow?.pendingSkip !== undefined) continue
        if (candidate.dependsOn === undefined || candidate.dependsOn.length === 0) continue
        if (ticketsWithDispatches.has(candidate.id) || pendingAttentions.has(candidate.id)) continue
        if (unresolvedDependencies(tickets, candidate).length > 0) continue
        const queuedRecord = await enqueueDispatch(store, candidate.id, Date.now())
        await this.ctx.dshManagerEffects.enqueue(DISPATCH_EFFECT_KIND, { dispatchId: queuedRecord.id })
      }
      const records = store.listDispatches()
      const byTicket = new Map(tickets.map(ticket => [ticket.id, ticket]))
      let slots = (this.config.maxConcurrent ?? DEFAULT_MAX_CONCURRENT) - records.filter(record => record.state === 'running').length
      const queued = records.filter(record => record.state === 'queued')
        .sort((left, right) => left.createdAt - right.createdAt)
      for (const next of queued) {
        if (slots <= 0 || this.isDisposing()) break
        const targetTicket = byTicket.get(next.ticketId)
        if (targetTicket !== undefined && unresolvedDependencies(tickets, targetTicket).length > 0) continue
        // A resumed turn reuses the predecessor's session; never start it while
        // that session still has a running dispatch (one live agent per session).
        if (next.resumeOf !== undefined) {
          const prior = records.find(record => record.id === next.resumeOf)
          if (prior !== undefined && prior.state !== 'ended') continue
        }
        const sessionId = (next.sessionId ?? `dsh-manager-exec-${next.id}`) as SessionId
        if (records.some(record => record.id !== next.id && record.state === 'running' && record.sessionId === sessionId)) continue
        const started = await startDispatch(store, next.id, sessionId, Date.now())
        if (started === undefined || this.isDisposing()) continue
        slots--
        const runPromise = this.runExecutor(started).catch(error => {
          if (!this.isDisposing()) this.ctx.logger?.error(error)
        }).finally(() => {
          this.activeRuns.delete(runPromise)
        })
        this.activeRuns.add(runPromise)
      }
    } finally {
      this.pumping = false
    }
  }

  /** Drive one executor turn for one started dispatch — either built-in DSH Session or Multica-style local CLI backend. */
  private async runExecutor(record: DispatchRecord): Promise<void> {
    const store = this.ctx.dshManagerBoard.dispatchStore()
    const ticket = this.ctx.dshManagerBoard.ticketRecord(record.ticketId)
    if (ticket === undefined) {
      await recordReport(store, record.id, 'failed', 'the ticket no longer exists', Date.now())
      return
    }
    // A mapped ticket works inside its planned (or fallback) git worktree;
    // Steward can also designate `mode: 'none'` for read-only work or point
    // `repoRoot` to a nested sub-repo inside an aggregate workspace.
    const projectId = this.projectOfTicket(ticket)
    let cwd = this.config.cwd ?? process.cwd()
    let scratchBase = cwd
    let workspacePath: string | undefined
    if (projectId !== undefined) {
      const workspace = this.ctx.workspaceRegistry.get(projectId as WorkspaceId)
      if (workspace === undefined) {
        await this.failDispatchAndSettle(store, record, `the mapped project ${projectId} has no workspace`, Date.now())
        return
      }
      workspacePath = workspace.path
      scratchBase = workspace.path
    }
    const worktreeSpec = this.resolveWorktreeSpec(ticket, workspacePath)
    if (worktreeSpec.targetRepoError !== undefined) {
      await this.escalateTargetRepo(store, record, ticket, worktreeSpec.targetRepoError)
      return
    }
    if (projectId !== undefined) {
      if (worktreeSpec.mode === 'worktree' && worktreeSpec.repoRoot !== undefined) {
        try {
          cwd = await ensureTicketWorktree(this.ctx.subprocess, worktreeSpec.repoRoot, worktreeSpec.rootTicketId, {
            branch: worktreeSpec.branch,
            baseBranch: worktreeSpec.baseBranch,
            ...(worktreeSpec.path === undefined ? {} : { path: worktreeSpec.path }),
            onWarn: message => this.ctx.logger?.warn('dsh-manager: %s', message),
          })
          if (ticket.worktree?.path !== cwd) {
            await this.ctx.dshManagerBoard.updateWorktreePlan(worktreeSpec.rootTicketId, {
              mode: 'worktree',
              repoRoot: worktreeSpec.repoRoot,
              baseBranch: worktreeSpec.baseBranch,
              branch: worktreeSpec.branch,
              ...(worktreeSpec.mergeTarget === undefined ? {} : { mergeTarget: worktreeSpec.mergeTarget }),
              path: cwd,
            })
          }
        } catch (error) {
          await this.failDispatchAndSettle(store, record, `the worktree failed to prepare: ${String(error)}`, Date.now())
          return
        }
      } else {
        cwd = worktreeSpec.repoRoot ?? workspacePath ?? cwd
      }
    }
    const taskScratchDir = projectId === undefined ? undefined : this.taskScratchDirOf(ticket, scratchBase)
    if (taskScratchDir !== undefined) {
      await mkdir(taskScratchDir, { recursive: true }).catch(() => {})
    }
    const stepMeta = this.stepMetaOf(ticket)
    const step = stepMeta.step
    const readOnly = step?.readOnly === true
    const repoRoot = worktreeSpec.repoRoot ?? (projectId === undefined ? cwd : scratchBase)
    const isGitRepo = existsSync(join(cwd, '.git')) || (worktreeSpec.repoRoot !== undefined && existsSync(join(worktreeSpec.repoRoot, '.git')))
    // The align card holds scope, behaviours and slices; the prompt only points at it.
    const alignCardPath = taskScratchDir !== undefined && existsSync(join(taskScratchDir, 'align-card.md'))
      ? join(taskScratchDir, 'align-card.md')
      : undefined
    const agentKind: AgentKind = step?.agent?.kind ?? 'builtin'
    const lastRework = [...this.reviewStore().listReviews()]
      .filter(review => review.ticketId === ticket.id && review.verdict === 'rework')
      .sort((left, right) => right.decidedAt - left.decidedAt)[0]

    if (agentKind !== 'builtin') {
      await this.runExternalCliExecutor(store, record, ticket, agentKind, step, projectId, workspacePath, cwd, lastRework, taskScratchDir, readOnly, alignCardPath, worktreeSpec)
      return
    }

    const initialSessionId = (record.sessionId ?? `dsh-manager-exec-${record.id}`) as SessionId
    let agent: Agent
    let executorSessionId: SessionId
    let hasHistory: boolean
    try {
      const created = await this.createExecutorAgent(record, ticket, initialSessionId, cwd, repoRoot, projectId, taskScratchDir, readOnly, step)
      agent = created.agent
      executorSessionId = created.sessionId
      hasHistory = created.hasHistory
    } catch (error) {
      await this.failDispatchAndSettle(store, record, `the executor session failed to start: ${String(error)}`, Date.now())
      return
    }
    const activeRecord = executorSessionId === record.sessionId
      ? record
      : { ...record, sessionId: executorSessionId }
    this.ensureSessionEventListener(activeRecord, executorSessionId)
    try {
      const isResumedContinuation = hasHistory && record.instruction !== undefined && record.instruction.trim() !== ''
      const skills = isResumedContinuation ? [] : await discoverWorkspaceSkills(cwd, this.hostSkills())
      const projectName = projectId === undefined ? undefined : this.ctx.workspaceRegistry.get(projectId as WorkspaceId)?.title
      const rendered = this.renderExecutorPrompt(
        ticket,
        projectId,
        projectName,
        cwd,
        skills,
        taskScratchDir,
        readOnly,
        alignCardPath,
        worktreeSpec,
        lastRework,
        hasHistory,
        record.instruction,
      )
      await recordDispatchPrompt(store, record.id, rendered.record, Date.now())
      agent.followup(createUserMessage({ content: [{ type: 'text', text: rendered.text }], source: { kind: 'user' } }))
      const settlement = this.runTrackedTurn(activeRecord, agent, executorSessionId).finally(() => {
        if (this.activeSettlers.get(record.id) === settlement) this.activeSettlers.delete(record.id)
      })
      this.activeSettlers.set(record.id, settlement)
      await settlement
    } catch (error) {
      if (error instanceof PromptBudgetExceededError) {
        await this.escalatePromptBudget(store, record, ticket, error)
        this.cleanupDispatchLiveState(record.id, true)
        return
      }
      // A crashed prompt render leaves the dispatch running with its history;
      // the watchdog and the boot sweep account for it.
      this.ctx.logger?.error(error)
    }
  }

  /** Keep mirroring session events and heartbeats across all turns of a live dispatch. */
  private ensureSessionEventListener(record: DispatchRecord, executorSessionId: SessionId): void {
    if (this.sessionEventUnsubs.has(record.id)) return
    const store = this.ctx.dshManagerBoard.dispatchStore()
    let lastHeartbeatAt = Date.now()
    const offSessionEvent = this.ctx.on('session/event', (session, event) => {
      if (session.id !== executorSessionId) return
      this.captureSessionEvent(record, event)
      const now = Date.now()
      if (now - lastHeartbeatAt < 15_000) return
      lastHeartbeatAt = now
      void touchDispatch(store, record.id, now).catch(() => undefined)
    })
    this.sessionEventUnsubs.set(record.id, offSessionEvent)
  }

  /** Release any live handle owned by `dsh-manager` for `sessionId` and await its close. */
  private async releaseSessionHandle(sessionId: string): Promise<void> {
    const entry = this.liveHandlesBySession.get(sessionId)
    if (entry !== undefined) {
      this.liveHandlesBySession.delete(sessionId)
      this.liveAgents.delete(entry.dispatchId)
      const disposal = entry.handle.dispose().catch(error => {
        if (!this.isDisposing()) {
          this.ctx.logger?.warn('dsh-manager: failed to dispose session handle %s: %s', sessionId, String(error))
        }
      }).finally(() => {
        if (this.disposingSessions.get(sessionId) === disposal) {
          this.disposingSessions.delete(sessionId)
        }
      })
      this.disposingSessions.set(sessionId, disposal)
      await disposal
      return
    }
    const pending = this.disposingSessions.get(sessionId)
    if (pending !== undefined) {
      await pending
    }
  }

  /** Dispose live session mirroring and per-dispatch turn tracking once a dispatch settles or is replaced. */
  private cleanupDispatchLiveState(dispatchId: string, clearAgent = false): void {
    const unsub = this.sessionEventUnsubs.get(dispatchId)
    if (unsub !== undefined) {
      this.sessionEventUnsubs.delete(dispatchId)
      unsub()
    }
    this.lastAssistantBody.delete(dispatchId)
    this.nudgedMissingReportDispatches.delete(dispatchId)
    this.activeControllers.delete(dispatchId)
    if (clearAgent) {
      this.liveAgents.delete(dispatchId)
    }
  }

  /** Notify the Steward that a dispatch has reached a terminal state. */
  private async notifyStewardDispatchSettled(ticketId: string, dispatchId: string): Promise<void> {
    const steward = this.ctx.get('dshManagerSteward') as
      { onDispatchSettled?: (ticketId: string, dispatchId: string) => Promise<void> } | undefined
    await steward?.onDispatchSettled?.(ticketId, dispatchId)
  }

  /** Record a terminal failure report, settle stall attentions, clean live state, and wake Steward. */
  private async failDispatchAndSettle(
    store: DispatchStorePort,
    record: DispatchRecord,
    message: string,
    at: number,
    meta?: Parameters<typeof recordReport>[5],
  ): Promise<void> {
    await recordReport(store, record.id, 'failed', message, at, meta)
    await settleMatchingPendingAttentions(
      this.attentionStore(),
      att => att.details === `watchdog:stall:${record.id}`,
      'dispatch ended',
      at,
      record.ticketId,
    )
    this.cleanupDispatchLiveState(record.id, true)
    await this.notifyStewardDispatchSettled(record.ticketId, record.id)
  }

  /** Run one live executor turn under the abort controller and turn timeout budget. */
  private async runTrackedTurn(
    record: DispatchRecord,
    agent: Agent,
    executorSessionId: SessionId,
  ): Promise<void> {
    const controller = new AbortController()
    this.activeControllers.set(record.id, controller)
    const onCancel = (): void => { agent.cancel({ kind: 'hook', reason: 'dsh-manager: cancelled by user' }) }
    controller.signal.addEventListener('abort', onCancel, { once: true })
    const timer = this.config.turnTimeoutMs === undefined
      ? undefined
      : setTimeout(() => {
          agent.cancel({ kind: 'hook', reason: 'dsh-manager: executor turn timed out' })
        }, this.config.turnTimeoutMs)
    try {
      await this.awaitAndSettleBuiltinTurn(record, agent, executorSessionId)
    } catch (error) {
      if (!this.isDisposing()) this.ctx.logger?.error(error)
    } finally {
      if (timer !== undefined) clearTimeout(timer)
      controller.signal.removeEventListener('abort', onCancel)
      if (this.activeControllers.get(record.id) === controller) {
        this.activeControllers.delete(record.id)
      }
    }
  }

  /**
   * Wait for the current turn to go idle and handle post-turn settlement:
   * - Clean up live listeners when the dispatch already ended.
   * - Fail-closed when the session recorded an error/abort/interrupted turn end.
   * - Nudge once when a turn completed with zero reports and no pending attention.
   */
  private async awaitAndSettleBuiltinTurn(
    record: DispatchRecord,
    agent: Agent,
    executorSessionId: SessionId,
  ): Promise<void> {
    const store = this.ctx.dshManagerBoard.dispatchStore()
    await agent.whenIdle()
    if (this.isDisposing()) return
    const current = store.getDispatch(record.id)
    if (current === undefined || current.state === 'ended') {
      this.cleanupDispatchLiveState(record.id, true)
      return
    }
    const session = this.ctx.sessions.get(executorSessionId)
    const lastTurnEnd = session?.snapshotEvents()
      .filter((evt): evt is Extract<SessionEvent, { type: 'turn/end' }> => evt.type === 'turn/end')
      .at(-1)
    const endReason = lastTurnEnd?.data.reason
    if (endReason !== undefined && (endReason.kind === 'error' || endReason.kind === 'aborted' || endReason.kind === 'interrupted')) {
      const detail = endReason.kind === 'error'
        ? endReason.error.message
        : endReason.kind === 'aborted'
          ? `executor turn aborted (${endReason.reason.kind})`
          : 'executor turn interrupted'
      const failedAt = Date.now()
      await this.failDispatchAndSettle(store, record, detail, failedAt, { category: 'error', target: 'failed' })
      return
    }
    const hasPendingAttention = this.attentionStore().listAttentions()
      .some(att => att.ticketId === record.ticketId && att.status === 'pending')
    if (hasPendingAttention) return

    if (current.reports.length === 0 && !this.nudgedMissingReportDispatches.has(record.id)) {
      this.nudgedMissingReportDispatches.add(record.id)
      agent.followup(createUserMessage({
        content: [{
          type: 'text',
          text: 'You finished the turn without calling submit_report or ask_user. Call submit_report now (ready, waiting, blocked, or failed), or call ask_user if you need the user to decide or confirm.',
        }],
        source: { kind: 'user' },
      }))
      await this.awaitAndSettleBuiltinTurn(record, agent, executorSessionId)
    }
  }

  /**
   * Mirror one builtin Session event into the ticket ledger. Ids derive from
   * `(session, seq)`, so a cold resume that replays nothing and a live turn
   * that emits once both land one row per event.
   */
  private captureSessionEvent(record: DispatchRecord, event: SessionEvent): void {
    try {
      const at = event.time
      const id = `session:${record.sessionId ?? record.id}:${event.seq}`
      if (event.type === 'assistant/message') {
        const text = event.data.message.content
          .flatMap(part => (part.type === 'text' ? [part.text] : []))
          .join('\n')
          .trim()
        if (text === '') return
        if (this.lastAssistantBody.get(record.id) === text) return
        this.lastAssistantBody.set(record.id, text)
        void appendTimelineEvent(this.ctx.dshManagerBoard.timelineStore(), {
          ticketId: record.ticketId,
          id,
          kind: 'assistant',
          author: 'executor',
          at,
          turnId: record.id,
          body: text,
        }).catch((error: unknown) => {
          this.ctx.logger?.warn('dsh-manager: assistant timeline mirror failed: %s', String(error))
        })
        return
      }
      if (event.type === 'tool/call') {
        const args = event.data.arguments
        void appendTimelineEvent(this.ctx.dshManagerBoard.timelineStore(), {
          ticketId: record.ticketId,
          id,
          kind: 'tool',
          author: 'executor',
          at,
          turnId: record.id,
          code: 'tool-call',
          activity: {
            category: 'tool',
            toolName: event.data.name,
            ...(args === '' ? {} : { target: args.length > 80 ? `${args.slice(0, 80)}…` : args }),
          },
        }).catch((error: unknown) => {
          this.ctx.logger?.warn('dsh-manager: tool timeline mirror failed: %s', String(error))
        })
        return
      }
      if (event.type === 'deliverables/presented') {
        const sessionId = record.sessionId
        if (sessionId === undefined) return
        const store = this.ctx.dshManagerBoard.timelineStore()
        const data = event.data
        data.files.forEach((file, index) => {
          void appendTimelineEvent(store, {
            ticketId: record.ticketId,
            id: `deliverable:${sessionId}:${data.turn}:${index}`,
            kind: 'artifact',
            author: 'executor',
            at,
            turnId: record.id,
            code: 'deliverable',
            body: file.description ?? '',
            sessionId,
            turn: data.turn,
            activity: { category: 'file', target: file.path },
          }).catch((error: unknown) => {
            this.ctx.logger?.warn('dsh-manager: deliverable timeline mirror failed: %s', String(error))
          })
        })
        return
      }
      if (event.type === 'workspace/changes') {
        const sessionId = record.sessionId
        if (sessionId === undefined) return
        const summary = this.ctx.workspaceChanges.summary(sessionId as SessionId, event.seq)
        if (summary === undefined || summary.total === 0) return
        void appendTimelineEvent(this.ctx.dshManagerBoard.timelineStore(), {
          ticketId: record.ticketId,
          id: `change:${sessionId}:${event.seq}`,
          kind: 'artifact',
          author: 'executor',
          at,
          turnId: record.id,
          code: 'change',
          body: String(summary.total),
          sessionId,
          turn: typeof event.data.turn === 'number' ? event.data.turn : 0,
          sourceSeq: event.seq,
          activity: { category: 'file' },
        }).catch((error: unknown) => {
          this.ctx.logger?.warn('dsh-manager: change timeline mirror failed: %s', String(error))
        })
      }
    } catch (error) {
      this.ctx.logger?.warn('dsh-manager: timeline capture failed: %s', String(error))
    }
  }

  /**
   * Headless external CLI execution (`claude-code`, `codex`, `agy`, `cursor`, `pi`):
   * delegates execution to `ctx.get('externalAgents').runHeadlessTurn`, streams
   * normalized progress into dispatch reports, persists sticky external session
   * ids for rework resume, and settles as `ready` or `failed`.
   */
  private async runExternalCliExecutor(
    store: DispatchStorePort,
    record: DispatchRecord,
    ticket: TicketRecord,
    agentKind: ExternalAgentKind,
    step: FlowStepDef | undefined,
    projectId: string | undefined,
    _workspacePath: string | undefined,
    cwd: string,
    lastRework: { readonly origin: 'steward' | 'human'; readonly feedback: string } | undefined,
    taskScratchDir?: string,
    readOnly = false,
    alignCardPath?: string,
    worktreeSpec?: ReturnType<DshManagerExecutor['resolveWorktreeSpec']>,
  ): Promise<void> {
    const resumeSessionId = latestExternalSession(store, ticket.id, agentKind)
    await recordExternalSession(store, record.id, agentKind, resumeSessionId, Date.now())
    const isResumedContinuation = resumeSessionId !== undefined && record.instruction !== undefined && record.instruction.trim() !== ''
    const skills = (resumeSessionId !== undefined && lastRework !== undefined) || isResumedContinuation
      ? []
      : await discoverWorkspaceSkills(cwd, this.hostSkills())
    const projectName = projectId === undefined ? undefined : this.ctx.workspaceRegistry.get(projectId as WorkspaceId)?.title
    let rendered: { readonly text: string; readonly record: DispatchPromptRecord }
    try {
      rendered = this.renderExternalCliPrompt(ticket, projectId, projectName, cwd, lastRework, resumeSessionId !== undefined, skills, taskScratchDir, readOnly, alignCardPath, worktreeSpec, record.instruction)
    } catch (error) {
      if (error instanceof PromptBudgetExceededError) {
        await this.escalatePromptBudget(store, record, ticket, error)
        return
      }
      throw error
    }
    await recordDispatchPrompt(store, record.id, rendered.record, Date.now())
    const prompt = rendered.text
    const idleTimeoutMs = this.config.turnTimeoutMs
    const controller = new AbortController()
    this.activeControllers.set(record.id, controller)
    let idleTimer: ReturnType<typeof setTimeout> | undefined
    const resetIdleTimer = (): void => {
      if (idleTimeoutMs === undefined) return
      if (idleTimer !== undefined) clearTimeout(idleTimer)
      idleTimer = setTimeout(() => {
        controller.abort(new Error(`dsh-manager: external cli executor timed out after ${Math.round(idleTimeoutMs / 1000)}s of inactivity`))
      }, idleTimeoutMs)
    }
    resetIdleTimer()
    const disposeAbort = this.ctx.effect(() => () => { controller.abort(new Error('dsh-manager: executor disposed')) }, `dsh-manager: abort cli dispatch ${record.id}`)

    let lastProgressAt = 0
    let lastHeartbeatAt = Date.now()
    const noteActivity = async (now = Date.now()): Promise<void> => {
      resetIdleTimer()
      if (now - lastHeartbeatAt < 15_000) return
      lastHeartbeatAt = now
      await touchDispatch(store, record.id, now)
    }
    let progressCount = 0
    let lastTextAt = 0
    let textCount = 0
    let lastLoggedText = ''
    let bufferedDelta = ''
    try {
      const outcome = await runDelegatedCliBackend(resolveExternalAgentsPort(this.ctx), {
        kind: agentKind,
        cwd,
        prompt,
        writable: projectId !== undefined,
        ...(step?.agent?.model === undefined ? {} : { model: step.agent.model }),
        ...(resumeSessionId === undefined ? {} : { resumeSessionId }),
        signal: controller.signal,
        onActivity: () => noteActivity(),
        onEvent: async (event) => {
          const now = Date.now()
          await noteActivity(now)
          let recorded = false
          if (event.type === 'init') {
            await recordExternalSession(store, record.id, agentKind, event.externalSessionId, now)
          } else if (event.type === 'progress' && progressCount < 80) {
            if (now - lastProgressAt >= 1200) {
              lastProgressAt = now
              progressCount += 1
              recorded = true
              await recordReport(store, record.id, 'progress', `[${agentKind}] ${event.message}`, now, event.activity)
            }
          } else if (event.type === 'text_delta' && textCount < 16) {
            bufferedDelta += event.delta
            const trimmed = bufferedDelta.trim()
            if (trimmed !== '' && trimmed !== lastLoggedText && now - lastTextAt >= 1500) {
              lastTextAt = now
              textCount += 1
              lastLoggedText = trimmed
              recorded = true
              await recordReport(store, record.id, 'progress', trimmed.slice(0, 1500), now, { category: 'message', target: 'reply' })
            }
          } else if (event.type === 'text' && textCount < 16) {
            const trimmed = event.text.trim()
            if (trimmed !== '' && trimmed !== lastLoggedText && now - lastTextAt >= 1000) {
              lastTextAt = now
              textCount += 1
              lastLoggedText = trimmed
              recorded = true
              await recordReport(store, record.id, 'progress', trimmed.slice(0, 1500), now, { category: 'message', target: 'reply' })
            }
          }
          if (recorded) {
            lastHeartbeatAt = now
          }
        },
      })
      if (outcome.externalSessionId !== undefined) {
        await recordExternalSession(store, record.id, agentKind, outcome.externalSessionId, Date.now())
      }
      const abortReason = controller.signal.aborted && controller.signal.reason instanceof Error
        ? controller.signal.reason.message
        : undefined
      const terminalOutput = !outcome.ok && abortReason !== undefined
        ? `${abortReason}${outcome.output ? `\n${outcome.output}` : ''}`
        : outcome.output
      const finishedAt = Date.now()
      await recordReport(
        store,
        record.id,
        outcome.ok ? 'ready' : 'failed',
        terminalOutput.slice(0, 16_000),
        finishedAt,
        outcome.ok ? { category: 'message', target: 'completed' } : { category: 'error', target: 'failed' },
      )
      await settleMatchingPendingAttentions(
        this.attentionStore(),
        att => att.details === `watchdog:stall:${record.id}`,
        'dispatch ended',
        finishedAt,
        ticket.id,
      )
      await this.notifyStewardDispatchSettled(ticket.id, record.id)
    } catch (error) {
      if (store.getDispatch(record.id)?.state !== 'ended') {
        const failedAt = Date.now()
        await this.failDispatchAndSettle(store, record, `[${agentKind}] failed to run: ${String(error)}`, failedAt, { category: 'error', target: 'exception' })
      }
    } finally {
      if (idleTimer !== undefined) clearTimeout(idleTimer)
      disposeAbort()
      this.activeControllers.delete(record.id)
    }
  }

  private hostSkills(): HostSkillsPort | undefined {
    return (this.ctx as unknown as { get?: (key: string) => unknown }).get?.('skills') as HostSkillsPort | undefined
  }

  /** Resolve the Flow IR definition and current step/job-node behind the ticket, if any. */
  private stepMetaOf(ticket: TicketRecord): {
    readonly flow?: FlowDef
    readonly pipelineName?: string
    readonly step?: FlowStepDef
    readonly stepIndex?: number
    readonly stepCount?: number
  } {
    let flow: FlowDef | undefined
    if (ticket.flow !== undefined) {
      try {
        flow = this.ctx.dshManagerFlow.require(ticket.flow.pipelineId)
      } catch {
        flow = undefined
      }
    }
    const job = this.ctx.dshManagerBoard.jobStore().getJob(ticket.id)
    if (job !== undefined) {
      const runningIdx = job.plan.findIndex(entry => entry.status === 'running')
      const active = runningIdx >= 0 ? job.plan[runningIdx] : activeNode(job)
      const activeIdx = runningIdx >= 0
        ? runningIdx
        : (active === undefined ? -1 : job.plan.findIndex(entry => entry.id === active.id))
      if (active !== undefined) {
        const flowStep = active.stepId !== '' ? flow?.steps.find(entry => entry.id === active.stepId) : undefined
        const baseGoal = active.goal ?? flowStep?.goal
        const goal = active.summary !== undefined && active.attempts > 0
          ? `${baseGoal ?? ''}\n\nPrevious attempt failed: ${active.summary}`.trim()
          : baseGoal
        const skills = active.skills.length > 0 ? [...active.skills] : [...(flowStep?.skills ?? [])]
        const readOnly = active.readOnly ?? flowStep?.readOnly
        const agent = active.agent ?? flowStep?.agent
        const step: FlowStepDef = {
          id: active.stepId !== '' ? active.stepId : active.id,
          name: active.title,
          skills,
          ...(goal === undefined || goal === '' ? {} : { goal }),
          ...(readOnly === undefined ? {} : { readOnly }),
          ...(agent === undefined ? {} : { agent }),
        }
        return {
          ...(flow === undefined ? {} : { flow }),
          ...(job.pipelineName === undefined ? {} : { pipelineName: job.pipelineName }),
          step,
          stepIndex: activeIdx >= 0 ? activeIdx : 0,
          stepCount: Math.max(1, job.plan.length),
        }
      }
      return {
        ...(flow === undefined ? {} : { flow }),
        ...(job.pipelineName === undefined ? {} : { pipelineName: job.pipelineName }),
      }
    }
    if (flow === undefined || ticket.flow === undefined) return {}
    const step = flow.steps[ticket.flow.stageIndex]
    return {
      flow,
      pipelineName: flow.name,
      ...(step === undefined ? {} : { step }),
      stepIndex: ticket.flow.stageIndex,
      stepCount: Math.max(flow.steps.length, ticket.flow.stageIndex + 1),
    }
  }

  /**
   * Resolve the ticket id whose git worktree this dispatch operates in.
   * All stages of one pipeline walk share their root ticket's worktree.
   */
  private worktreeTicketIdOf(ticket: TicketRecord): string {
    if (ticket.flow === undefined) return ticket.id
    return flowChain(this.ctx.dshManagerBoard.ticketRecords(), ticket.id)?.root.id ?? ticket.id
  }

  /**
   * Resolve effective git repository root, base branch, feature branch, and
   * merge target from Steward's ticket plan (falling back cleanly to legacy
   * workspace/ticket defaults).
   */
  private resolveWorktreeSpec(ticket: TicketRecord, fallbackRepoRoot?: string): {
    readonly rootTicketId: string
    readonly mode: 'worktree' | 'in-place' | 'none'
    readonly repoRoot?: string
    readonly baseBranch: string
    readonly branch: string
    readonly path?: string
    readonly mergeTarget?: string
    readonly targetRepoError?: string
  } {
    const root = ticket.flow === undefined
      ? undefined
      : flowChain(this.ctx.dshManagerBoard.ticketRecords(), ticket.id)?.root
    const rootTicketId = root?.id ?? ticket.id
    const plan = ticket.worktree ?? root?.worktree
    const mappedRoot = fallbackRepoRoot ?? (() => {
      const pid = this.projectOfTicket(ticket)
      return pid === undefined ? undefined : this.ctx.workspaceRegistry.get(pid as WorkspaceId)?.path
    })()
    const { flow } = this.stepMetaOf(ticket)
    // The ticket text wins over a plan/workspace root: only the sub-repo that
    // holds the code can commit it, while the aggregate workspace keeps it as
    // an untracked directory.
    const detection = detectTicketTargetRepo(
      { title: ticket.title, mandateScope: ticket.mandate?.scope, acceptanceCriteria: ticket.acceptanceCriteria },
      [mappedRoot, fallbackRepoRoot],
    )
    const decision = decideRepoRoot({ detection, planRepoRoot: plan?.repoRoot, mappedRoot })
    const repoRoot = decision.repoRoot
    const hasGitRepo = repoRoot !== undefined && existsSync(join(repoRoot, '.git'))
    let mode: 'worktree' | 'in-place' | 'none'
    if (flow?.workspaceMode === 'in-place') {
      mode = 'in-place'
    } else if (plan?.mode !== undefined) {
      mode = plan.mode
    } else if (flow?.workspaceMode === 'worktree') {
      mode = hasGitRepo ? 'worktree' : 'in-place'
    } else {
      mode = hasGitRepo ? 'worktree' : (repoRoot !== undefined ? 'in-place' : 'none')
    }
    if (mode === 'worktree' && !hasGitRepo) {
      mode = repoRoot !== undefined ? 'in-place' : 'none'
    }
    const branch = worktreeBranchFor(rootTicketId, plan?.branch)
    const baseBranch = plan?.baseBranch?.trim() || 'main'
    // A planned worktree path that sits in a different root (the stale
    // aggregate-workspace plan) is recomputed under the corrected root.
    const plannedPath = plan?.path !== undefined && plan.path.trim() !== '' ? plan.path.trim() : undefined
    const plannedPathInsideRoot = plannedPath !== undefined && repoRoot !== undefined
      && resolve(plannedPath).startsWith(`${resolve(repoRoot)}/`)
    const path = plannedPathInsideRoot
      ? plannedPath
      : (repoRoot === undefined ? undefined : worktreePathFor(repoRoot, rootTicketId, { branch: plan?.branch }))
    const mergeTarget = plan?.mergeTarget?.trim() || undefined
    return {
      rootTicketId,
      mode,
      ...(repoRoot === undefined ? {} : { repoRoot }),
      baseBranch,
      branch,
      ...(path === undefined ? {} : { path }),
      ...(mergeTarget === undefined ? {} : { mergeTarget }),
      ...(decision.targetRepoError === undefined ? {} : { targetRepoError: decision.targetRepoError }),
    }
  }

  /** Format worktree plan lines so Executor and Delivery stages stay aligned. */
  private worktreePlanPromptLines(spec: ReturnType<DshManagerExecutor['resolveWorktreeSpec']> | undefined): readonly string[] {
    if (spec === undefined) return []
    if (spec.mode === 'none') {
      return ['Worktree plan: mode=none (read-only analysis; do not create a git worktree).']
    }
    const parts = [
      `mode=${spec.mode}`,
      spec.repoRoot === undefined ? undefined : `repoRoot=${spec.repoRoot}`,
      `baseBranch=${spec.baseBranch}`,
      `branch=${spec.branch}`,
      spec.mergeTarget === undefined ? undefined : `mergeTarget=${spec.mergeTarget}`,
    ].filter((part): part is string => part !== undefined)
    return [`Worktree plan: ${parts.join(', ')}.`]
  }

  /** Resolve the shared scratch task directory for a ticket or flow walk. */
  private taskScratchDirOf(ticket: TicketRecord, basePath: string): string {
    const root = ticket.flow === undefined
      ? undefined
      : flowChain(this.ctx.dshManagerBoard.ticketRecords(), ticket.id)?.root
    const scratchDir = ticket.scratchDir ?? root?.scratchDir
    const scope = ticket.mandate?.scope ?? root?.mandate?.scope
    const acceptanceCriteria = ticket.acceptanceCriteria ?? root?.acceptanceCriteria
    return resolveTaskScratchDir({
      ...(scratchDir === undefined ? {} : { scratchDir }),
      ...(scope === undefined ? {} : { scope }),
      ...(acceptanceCriteria === undefined ? {} : { acceptanceCriteria }),
      rootTicketId: root?.id ?? ticket.id,
      basePath,
    })
  }

  /** Compact summaries of completed upstream stages in the same pipeline walk. */
  private upstreamStageLines(ticket: TicketRecord): readonly string[] {
    if (ticket.flow === undefined) return []
    const chain = flowChain(this.ctx.dshManagerBoard.ticketRecords(), ticket.id)
    if (chain === undefined) return []
    const store = this.ctx.dshManagerBoard.dispatchStore()
    const currentIndex = ticket.flow.stageIndex
    const lines: string[] = []
    for (const stageTicket of chain.stages) {
      if (stageTicket.flow.stageIndex >= currentIndex) continue
      const dispatches = store.listDispatches()
        .filter(record => record.ticketId === stageTicket.id)
        .sort((left, right) => right.createdAt - left.createdAt)
      const ready = dispatches
        .map(record => [...record.reports].reverse().find(report => report.kind === 'ready'))
        .find(report => report !== undefined)
      const deliverables: string[] = []
      for (const d of dispatches) {
        if (d.sessionId === undefined) continue
        const session = this.ctx.sessions.get(d.sessionId as SessionId)
        if (session === undefined) continue
        deliverables.push(...this.presentedOf(d.sessionId, session).map(ref => ref.path))
      }
      if (ready === undefined && deliverables.length === 0) continue
      const summary = ready === undefined ? '' : ready.message.slice(0, 260)
      const refs = deliverables.length === 0 ? '' : ` [deliverables: ${deliverables.join(', ')}]`
      lines.push(`- Stage ${stageTicket.flow.stageIndex + 1} (${stageTicket.title}): ${summary}${refs}`)
    }
    return lines.length === 0 ? [] : ['Upstream stage outputs:', ...lines]
  }

  /** Recent human answers & confirmations on `ticketId` so resumed/CLI dispatches continue cleanly. */
  private answeredAttentionLines(ticketId: string): readonly string[] {
    const answered = this.attentionStore().listAttentions()
      .filter(att => att.ticketId === ticketId && att.status === 'answered' && att.answer !== undefined && att.answer.trim() !== '')
      .sort((left, right) => left.updatedAt - right.updatedAt)
      .slice(-4)
    if (answered.length === 0) return []
    return [
      'Recent human answers / confirmations for this ticket (act on these directly):',
      ...answered.map(att => `- [${att.kind}] ${att.question} => "${att.answer}"`),
    ]
  }

  /**
   * Structured hand-off metadata plus the user's recent direction from the
   * originating discussion. Only human turns are carried: assistant replies are
   * re-derivable from the mandate and align-card, and quoting them back turned
   * the prompt into a transcript. Budget: last 3 user turns, <=200 chars each.
   */
  private handoffContextLines(ticket: TicketRecord): readonly string[] {
    const lines: string[] = []
    if (ticket.acceptanceCriteria !== undefined && ticket.acceptanceCriteria !== '') {
      lines.push(`Acceptance criteria: ${ticket.acceptanceCriteria}`)
    }
    if (ticket.handoffSessionId !== undefined && ticket.handoffSessionId !== '') {
      const originSession = this.ctx.sessions.get(ticket.handoffSessionId as SessionId)
      if (originSession !== undefined) {
        const userTurns: string[] = []
        for (const event of originSession.snapshotEvents()) {
          if (event.type !== 'user/message') continue
          const data = event.data as {
            readonly content?: readonly { readonly type?: string; readonly text?: string }[]
            readonly source?: { readonly kind?: string }
          }
          // Runtime injections (system-reminders, time samples) also arrive as
          // user/message; carrying them here made the prompt a transcript.
          if (data.source?.kind !== undefined && data.source.kind !== 'user') continue
          const blocks = data.content
          if (!Array.isArray(blocks)) continue
          const text = blocks
            .filter(block => block?.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '')
            .map(block => block.text!.trim())
            .join(' ')
            .replace(/\s+/g, ' ')
          if (text === '' || text.startsWith('<') || text.startsWith('Time sampled')) continue
          userTurns.push(text.slice(0, 160))
        }
        const recent = userTurns.slice(-2).join('\n')
        if (recent !== '') {
          lines.push('最近的人类指令：', recent.slice(0, 320))
        }
      }
    }
    return lines
  }

  /**
   * Fail a dispatch whose rendered prompt exceeds the budget: no session is
   * started, the dispatch reports failed, and one attention records the
   * over-budget sections so the ticket data itself gets fixed.
   */
  private async escalatePromptBudget(
    store: DispatchStorePort,
    record: DispatchRecord,
    ticket: TicketRecord,
    error: PromptBudgetExceededError,
  ): Promise<void> {
    const now = Date.now()
    await recordReport(store, record.id, 'failed', error.message, now)
    await askAttention(this.attentionStore(), {
      ticketId: ticket.id,
      dispatchId: record.id,
      kind: 'question',
      question: `Dispatch prompt for ticket ${ticket.id} is ${error.chars} chars, over the ${error.limit}-char budget; trim the mandate or acceptance criteria and retry.`,
      details: error.sectionSizes.map(entry => `${entry.id}: ${entry.chars} chars`).join('\n'),
    }, now)
    await this.notifyStewardDispatchSettled(ticket.id, record.id)
  }

  /**
   * Refuse a dispatch whose ticket names a sub-repo that cannot be resolved:
   * creating the worktree in the aggregate workspace only yields an
   * uncommittable untracked directory, discovered after the work is done.
   */
  private async escalateTargetRepo(
    store: DispatchStorePort,
    record: DispatchRecord,
    ticket: TicketRecord,
    reason: string,
  ): Promise<void> {
    const now = Date.now()
    await recordReport(store, record.id, 'failed', reason, now)
    await askAttention(this.attentionStore(), {
      ticketId: ticket.id,
      dispatchId: record.id,
      kind: 'question',
      question: `Cannot dispatch ticket ${ticket.id}: ${reason}. Fix the worktree plan or ticket text (the target must be the git repo that holds the code), then retry.`,
    }, now)
    await this.notifyStewardDispatchSettled(ticket.id, record.id)
  }

  private teamConfigRevision(): number {    const svc = (this.ctx as unknown as {
      get?: (key: string) => { status?: () => { readonly revision: number } } | undefined
    }).get?.('dshManagerTeamConfig')
    return svc?.status?.().revision ?? 1
  }

  /** Build prompt context from Flow step + Skills + locked contracts for executor/external-cli dispatches. */
  private renderDispatchTurnPrompt(
    turnId: 'executor' | 'external-cli',
    ticket: TicketRecord,
    projectId: string | undefined,
    projectName: string | undefined,
    cwd: string,
    skills: readonly DiscoveredSkill[],
    taskScratchDir: string | undefined,
    readOnly: boolean,
    alignCardPath: string | undefined,
    worktreeSpec: ReturnType<DshManagerExecutor['resolveWorktreeSpec']> | undefined,
    reworkLines: readonly string[],
    instruction?: string,
  ): {
    readonly text: string
    readonly record: DispatchPromptRecord
    readonly stepGoal?: string
  } {
    const { flow, pipelineName, step, stepIndex, stepCount } = this.stepMetaOf(ticket)
    const handoffLines = this.handoffContextLines(ticket)
    const upstreamLines = this.upstreamStageLines(ticket).slice(1)
    const answeredLines = this.answeredAttentionLines(ticket.id).slice(1)
    const repoRulesPath = [join(cwd, 'AGENTS.md'), join(cwd, 'CLAUDE.md')].find(path => existsSync(path))
    const worktreePlan: TicketWorktreePlan | undefined = worktreeSpec === undefined
      ? undefined
      : {
          mode: worktreeSpec.mode,
          ...(worktreeSpec.repoRoot === undefined ? {} : { repoRoot: worktreeSpec.repoRoot }),
          baseBranch: worktreeSpec.baseBranch,
          branch: worktreeSpec.branch,
          ...(worktreeSpec.mergeTarget === undefined ? {} : { mergeTarget: worktreeSpec.mergeTarget }),
          ...(worktreeSpec.path === undefined ? {} : { path: worktreeSpec.path }),
        }
    const rendered = buildExecutorTurnPrompt({
      turnId,
      ticket,
      ...(flow === undefined ? {} : { flow }),
      ...(pipelineName === undefined ? {} : { pipelineName }),
      ...(step === undefined ? {} : { step }),
      ...(stepIndex === undefined ? {} : { stepIndex }),
      ...(stepCount === undefined ? {} : { stepCount }),
      ...(projectId === undefined ? {} : { projectId }),
      ...(projectName === undefined ? {} : { projectName }),
      cwd,
      skills,
      ...(taskScratchDir === undefined ? {} : { scratchDir: taskScratchDir }),
      readOnly,
      ...(worktreePlan === undefined ? {} : { worktree: worktreePlan }),
      ...(alignCardPath === undefined ? {} : { alignCardPath }),
      ...(repoRulesPath === undefined ? {} : { repoRulesPath }),
      handoffLines,
      upstreamLines,
      answeredLines,
      ...(instruction === undefined ? {} : { instruction }),
      reworkLines,
      templateRevision: this.teamConfigRevision(),
    })
    return {
      ...rendered,
      ...(step?.goal !== undefined && step.goal !== '' ? { stepGoal: step.goal } : {}),
    }
  }

  /** Render the built-in executor prompt and capture its persisted prompt snapshot. */
  private renderExecutorPrompt(
    ticket: TicketRecord,
    projectId: string | undefined,
    projectName: string | undefined,
    cwd: string,
    skills: readonly DiscoveredSkill[],
    taskScratchDir?: string,
    readOnly = false,
    alignCardPath?: string,
    worktreeSpec?: ReturnType<DshManagerExecutor['resolveWorktreeSpec']>,
    lastRework?: { readonly origin: 'steward' | 'human'; readonly feedback: string },
    resumed = false,
    instruction?: string,
  ): { readonly text: string; readonly record: DispatchPromptRecord } {
    const reworkLines = lastRework === undefined
      ? []
      : [
          lastRework.origin === 'human'
            ? `The user returned this work with this opinion: "${lastRework.feedback}". Address it before reporting ready.`
            : `The Steward reworked this work with this opinion: "${lastRework.feedback}". Address it before reporting ready.`,
        ]
    if (resumed && instruction !== undefined && instruction.trim() !== '') {
      return buildExecutorContinuationPrompt({
        turnId: 'executor',
        ticket,
        ...(projectId === undefined ? {} : { projectId }),
        cwd,
        readOnly,
        instruction,
        templateRevision: this.teamConfigRevision(),
      })
    }
    const rendered = this.renderDispatchTurnPrompt(
      'executor',
      ticket,
      projectId,
      projectName,
      cwd,
      skills,
      taskScratchDir,
      readOnly,
      alignCardPath,
      worktreeSpec,
      reworkLines,
      instruction,
    )
    return { text: rendered.text, record: rendered.record }
  }

  /** Render the external CLI prompt (including leading `/command` extraction) and its snapshot. */
  private renderExternalCliPrompt(
    ticket: TicketRecord,
    projectId: string | undefined,
    projectName: string | undefined,
    cwd: string,
    lastRework: { readonly origin: 'steward' | 'human'; readonly feedback: string } | undefined,
    resumed: boolean,
    skills: readonly DiscoveredSkill[] = [],
    taskScratchDir?: string,
    readOnly = false,
    alignCardPath?: string,
    worktreeSpec?: ReturnType<DshManagerExecutor['resolveWorktreeSpec']>,
    instruction?: string,
  ): { readonly text: string; readonly record: DispatchPromptRecord } {
    const revision = this.teamConfigRevision()
    const reworkLines = lastRework === undefined
      ? []
      : [
          lastRework.origin === 'human'
            ? `Rework feedback from user: "${lastRework.feedback}".`
            : `Rework feedback from Steward: "${lastRework.feedback}".`,
        ]
    if (resumed && instruction !== undefined && instruction.trim() !== '') {
      const rendered = buildExecutorContinuationPrompt({
        turnId: 'external-cli',
        ticket,
        ...(projectId === undefined ? {} : { projectId }),
        cwd,
        readOnly,
        instruction,
        templateRevision: revision,
      })
      const combinedText = buildExternalCliPrompt({
        candidates: [instruction],
        bodyLines: [rendered.text],
      })
      const capped = truncateUtf8Bytes(combinedText, MAX_RENDERED_PROMPT_BYTES)
      return {
        text: capped.text,
        record: {
          ...rendered.record,
          text: capped.text,
          truncated: rendered.record.truncated || capped.truncated,
        },
      }
    }
    if (resumed && (lastRework !== undefined || this.answeredAttentionLines(ticket.id).length > 0)) {
      const answeredLines = this.answeredAttentionLines(ticket.id)
      const text = buildExternalCliPrompt({
        candidates: [lastRework?.feedback, ...answeredLines],
        bodyLines: [
          lastRework === undefined
            ? undefined
            : (lastRework.origin === 'human'
              ? `The user returned ticket ${ticket.id} with this review opinion: "${lastRework.feedback}".`
              : `The Steward returned ticket ${ticket.id} for rework with this opinion: "${lastRework.feedback}".`),
          ...answeredLines,
          projectId === undefined
            ? 'Analyze read-only and respond with the updated findings.'
            : (readOnly
              ? `Re-run the requested check in ${cwd} without modifying tracked repository files, and output a concise summary.`
              : `Apply the requested changes in ${cwd}, save verification output under ${taskScratchDir ?? cwd}, and summarize what changed and what passed.`),
        ],
      })
      const capped = truncateUtf8Bytes(text, MAX_RENDERED_PROMPT_BYTES)
      return {
        text: capped.text,
        record: {
          turnId: 'external-cli',
          text: capped.text,
          truncated: capped.truncated,
          sections: [],
          templateRevision: revision,
          renderedAt: Date.now(),
        },
      }
    }

    const rendered = this.renderDispatchTurnPrompt(
      'external-cli',
      ticket,
      projectId,
      projectName,
      cwd,
      skills,
      taskScratchDir,
      readOnly,
      alignCardPath,
      worktreeSpec,
      reworkLines,
      instruction,
    )
    const combinedText = buildExternalCliPrompt({
      candidates: [
        rendered.stepGoal,
        ticket.mandate?.scope,
        ticket.title,
      ],
      bodyLines: [rendered.text],
    })
    const capped = truncateUtf8Bytes(combinedText, MAX_RENDERED_PROMPT_BYTES)
    return {
      text: capped.text,
      record: {
        ...rendered.record,
        text: capped.text,
        truncated: rendered.record.truncated || capped.truncated,
      },
    }
  }

  /** The project one ticket is mapped to, through its record or its external mapping. */
  private projectOfTicket(ticket: TicketRecord): string | undefined {
    if (ticket.projectId !== undefined) return ticket.projectId
    if (ticket.sourceConnectionId === undefined || ticket.externalKey === undefined) return undefined
    return this.ctx.dshManagerMappings.projectOf(ticket.sourceConnectionId, ticket.externalKey)
  }

  /** Whether the current dispatch should receive dynamic repository landing discovery context. */
  private isLandingStep(
    ticket: TicketRecord,
    step: FlowStepDef | undefined,
  ): boolean {
    if (ticket.flow === undefined) return true
    if (step?.readOnly === true) return true
    if (ticket.flow.stageIndex >= Math.max(0, ticket.flow.stageCount - 1)) return true
    const stepText = `${step?.name ?? ''} ${(step?.skills ?? []).join(' ')}`
    return /(?:pr|mr|ship|land|release|ship-pr|交付|合并|发布)/i.test(stepText)
  }

  /** Create or resume one Executor Session under the dedicated preset, forking if another writer owns `sessionId`. */
  private async createExecutorAgent(
    record: DispatchRecord,
    ticket: TicketRecord,
    sessionId: SessionId,
    cwd: string,
    repoRoot: string,
    projectId: string | undefined,
    taskScratchDir?: string,
    readOnly = false,
    step?: FlowStepDef,
  ): Promise<{ readonly agent: Agent; readonly sessionId: SessionId; readonly hasHistory: boolean }> {
    const mapped = projectId !== undefined
    const stepOverrides: ModelOptionLayer = {
      ...(step?.agent?.provider === undefined ? {} : { provider: step.agent.provider }),
      ...(step?.agent?.model === undefined ? {} : { model: step.agent.model }),
    }
    const agentOptions = resolveAgentModelOptions(
      this.ctx,
      {
        ...(this.config.provider === undefined ? {} : { provider: this.config.provider }),
        ...(this.config.model === undefined ? {} : { model: this.config.model }),
      },
      stepOverrides,
    )
    const makeSetup = (targetSessionId: SessionId) => async (agentCtx: Context): Promise<void> => {
      await this.ctx.agentPresets.mount(agentCtx, EXECUTOR_PRESET_ID)
      agentCtx.tools.register(this.reportTool(record))
      agentCtx.tools.register(this.askTool(record))
      agentCtx.tools.register(this.commentTool(record))
      agentCtx.tools.register(this.jiraStatusTool(record))
      agentCtx.tools.register(this.checkBranchRebaseTool(cwd))
      agentCtx.tools.register(this.localMergeBranchTool(ticket, cwd, repoRoot, projectId))
      agentCtx.tools.register(this.pushBranchTool(cwd, projectId))
      agentCtx.tools.register(this.createMrOrPrTool(cwd))
      agentCtx.tools.register(this.registerWorktreeTool(targetSessionId, ticket))
      this.installApprovalGate(agentCtx, record)
    }
    const workspace = projectId === undefined ? undefined : this.ctx.workspaceRegistry.get(projectId as WorkspaceId)
    const ctxLookup = this.ctx as unknown as {
      get?(name: string): unknown
    }
    const workingDirectory = ctxLookup.get?.('workingDirectory') as
      | { set?(agent: Agent, path: string): Promise<string> }
      | undefined
    const sessionTitle = ctxLookup.get?.('sessionTitle') as
      | { rename?(target: Session, title: string): unknown }
      | undefined
    const sessionQuery = ctxLookup.get?.('sessionQuery') as
      | {
          observeSession?(id: SessionId): Promise<{
            readonly header: { readonly cwd?: string }
            readonly events: readonly SessionEvent[]
            [Symbol.dispose]?: () => void
          }>
        }
      | undefined
    // Harness `workspace.attachSession` enforces `header.cwd === workspace.path`.
    // Anchor the session to the mapped project root when live `workingDirectory`
    // can immediately move into the isolated worktree so the session groups under
    // the mapped workspace instead of "Ungrouped".
    const sessionMetaCwd = workspace !== undefined && (cwd === workspace.path || workingDirectory?.set !== undefined)
      ? workspace.path
      : cwd
    const priorDispatchId = record.resumeOf
    // Refuses before anything is created when the dispatch session would burn
    // past the attempt/rate budget; the caller records the dispatch as failed.
    this.governor.admit('dispatch.exec', record.id)
    // Ensure any handle `dsh-manager` previously owned for `sessionId` is fully
    // released before attempting `resume` (or `create`), even across intermediate failures.
    await this.releaseSessionHandle(sessionId)

    let effectiveSessionId = sessionId
    let hasHistory = priorDispatchId !== undefined
    let handle: AgentHandle
    if (priorDispatchId !== undefined) {
      try {
        handle = await this.ctx.agents.resume({
          resumeSessionId: sessionId,
          agentOptions,
          setup: makeSetup(sessionId),
        })
      } catch (error) {
        if (!isSessionAlreadyOwnedError(error)) throw error
        // Another owner (e.g. SessionController when the user opened this session
        // in the UI, or another host process) holds the write lock on `sessionId`.
        // Fork its latest completed prefix into a new executor session so the
        // ticket continues without blocking on the external viewer.
        const fallbackSessionId = `dsh-manager-exec-${record.id}` as SessionId
        const sourceEvents = await this.readSessionEventsReadOnly(sessionId, sessionQuery)
        const boundary = sourceEvents === undefined ? undefined : latestCompletedPrefixBoundary(sourceEvents)
        if (sourceEvents !== undefined && boundary !== undefined) {
          const seed = buildForkSeed(sourceEvents, boundary)
          handle = await this.ctx.agents.create({
            sessionId: fallbackSessionId,
            seed,
            inheritedEventCount: SessionLogOffset(boundary + 1),
            agentOptions,
            meta: { cwd: sessionMetaCwd, isSeeded: true },
            setup: makeSetup(fallbackSessionId),
          })
          hasHistory = true
        } else {
          handle = await this.ctx.agents.create({
            sessionId: fallbackSessionId,
            agentOptions,
            meta: { cwd: sessionMetaCwd },
            setup: makeSetup(fallbackSessionId),
          })
          hasHistory = false
        }
        effectiveSessionId = fallbackSessionId
        await rebindDispatchSession(this.ctx.dshManagerBoard.dispatchStore(), record.id, fallbackSessionId, Date.now())
      }
    } else {
      handle = await this.ctx.agents.create({
        sessionId,
        agentOptions,
        meta: { cwd: sessionMetaCwd },
        setup: makeSetup(sessionId),
      })
    }

    this.liveAgents.set(record.id, handle.agent)
    this.liveHandlesBySession.set(effectiveSessionId, { dispatchId: record.id, handle })
    this.ctx.effect(() => async () => {
      const active = this.liveHandlesBySession.get(effectiveSessionId)
      if (active === undefined || active.handle !== handle) return
      // Mark disposed before handle.dispose() aborts the active turn: Cordis
      // disposes effects LIFO, so session teardown runs before init's disposer.
      this.disposed = true
      this.liveHandlesBySession.delete(effectiveSessionId)
      await handle.dispose()
    }, `dsh-manager: dispose executor session ${effectiveSessionId}`)
    // Sandbox mode and approval policy are durable session state: headless
    // background executors never block on native `ctx.approval` prompts
    // (external writes still gate through `tools/pre-execute` Attention).
    const session = this.ctx.sessions.get(effectiveSessionId)
    if (session !== undefined) {
      setApprovalPolicy(session, 'never')
      if (!mapped) {
        setSandboxMode(session, 'read-only')
      } else {
        setSandboxMode(session, 'workspace-write')
        const physicalDir = (dir: string): string => {
          try { return realpathSync(dir) } catch { return dir }
        }
        const disposeRoot = this.ctx.sandboxPolicy.registerWritableRoot(session, physicalDir(cwd))
        this.ctx.effect(() => disposeRoot, `dsh-manager: release executor worktree grant ${effectiveSessionId}`)
        if (taskScratchDir !== undefined) {
          const disposeScratch = this.ctx.sandboxPolicy.registerWritableRoot(session, physicalDir(taskScratchDir))
          this.ctx.effect(() => disposeScratch, `dsh-manager: release executor scratch grant ${effectiveSessionId}`)
        }
        if (repoRoot !== cwd) {
          const disposeRepoRoot = this.ctx.sandboxPolicy.registerWritableRoot(session, physicalDir(repoRoot))
          this.ctx.effect(() => disposeRepoRoot, `dsh-manager: release executor repo root grant ${effectiveSessionId}`)
        }
      }
      const title = formatExecutorSessionTitle(ticket)
      try {
        if (sessionTitle?.rename !== undefined) sessionTitle.rename(session, title)
        else {
          (session as unknown as { append(type: string, data: unknown): unknown }).append('session/title', {
            title,
            messageSeqs: [],
            source: { kind: 'user' },
          })
        }
      } catch (error) {
        this.ctx.logger?.warn('dsh-manager: failed to set executor session title %s: %s', effectiveSessionId, String(error))
      }
    }
    if (workspace !== undefined && sessionMetaCwd === workspace.path && typeof workspace.attachSession === 'function') {
      await workspace.attachSession(effectiveSessionId).catch(error => {
        this.ctx.logger?.warn('dsh-manager: failed to attach executor session %s to workspace %s: %s', effectiveSessionId, workspace.id, String(error))
      })
    }
    if (workingDirectory?.set !== undefined && cwd !== sessionMetaCwd) {
      await workingDirectory.set(handle.agent, cwd).catch(error => {
        this.ctx.logger?.warn('dsh-manager: failed to switch executor working directory to %s: %s', cwd, String(error))
      })
    }
    return { agent: handle.agent, sessionId: effectiveSessionId, hasHistory }
  }

  /** Read a session's event log read-only from memory or `sessionQuery` for fork recovery. */
  private async readSessionEventsReadOnly(
    sessionId: SessionId,
    sessionQuery?: {
      observeSession?(id: SessionId): Promise<{
        readonly events: readonly SessionEvent[]
        [Symbol.dispose]?: () => void
      }>
    },
  ): Promise<readonly SessionEvent[] | undefined> {
    const live = this.ctx.sessions.get(sessionId)
    if (live !== undefined) {
      // oxlint-disable-next-line typescript/no-deprecated -- Fork recovery snapshots the live source log before copying its completed prefix.
      return live.snapshotEvents()
    }
    if (sessionQuery?.observeSession === undefined) return undefined
    try {
      const observation = await sessionQuery.observeSession(sessionId)
      try {
        return [...observation.events]
      } finally {
        observation[Symbol.dispose]?.()
      }
    } catch {
      return undefined
    }
  }

  /**
   * The interception seam (ADR-0002): external-write tool calls park inside
   * the harness `tools/pre-execute` waterfall until the board's Approval is
   * answered — approved lets the body run, a rejection denies with the user's
   * opinion as the model-facing reason. Prompt text cannot bypass this; the
   * decision lives at the tool-call layer. Read, analyze, edit, test, and
   * draft tools are not categories and flow untouched.
   */
  private installApprovalGate(agentCtx: Context, record: DispatchRecord): void {
    agentCtx.on('tools/pre-execute', async (exec, next) => {
      const category = categorizeTool(exec.name)
      if (category === undefined || !requiresApproval(category)) return next()
      return await this.raiseApproval(record, exec.name, exec.arguments, exec.signal, category)
    })
  }

  /** Raise one approval attention, publish its notification, and hold the call until the board answers. */
  private async raiseApproval(
    record: DispatchRecord,
    toolName: string,
    payload: unknown,
    signal: AbortSignal | undefined,
    category: AttentionAction['category'],
  ) {
    const attention = await askAttention(this.attentionStore(), {
      ticketId: record.ticketId,
      dispatchId: record.id,
      kind: 'approval',
      question: approvalQuestion(category, toolName, payload),
      action: { category, tool: toolName, payload: payload ?? {} },
    }, Date.now())
    await this.ctx.dshManagerNotifications.notify({
      id: attention.id,
      kind: 'attention',
      attentionId: attention.id,
      ticketId: attention.ticketId,
      title: attention.question,
      at: attention.createdAt,
      attentionKind: attention.kind,
      ...(attention.details === undefined ? {} : { details: attention.details }),
    })
    const answer = await new Promise<string>((resolve) => {
      this.parkedApprovals.set(attention.id, resolve)
      if (signal !== undefined) {
        const onAbort = (): void => resolve('rejected')
        signal.addEventListener('abort', onAbort, { once: true })
      }
    })
    this.parkedApprovals.delete(attention.id)
    const opinion = answer.replace(/^rejected:\s*/, '')
    const decision: { kind: 'allow' } | { kind: 'deny'; reason: string } = answer.startsWith('approved')
      ? { kind: 'allow' }
      : { kind: 'deny', reason: opinion === '' ? 'the user rejected this action' : `the user rejected this action: ${opinion}` }
    return decision
  }

  /** The approved MR-comment write, replayed through the Channel. */
  private commentTool(record: DispatchRecord) {
    const self = this
    return defineTool({
      name: 'post_mr_comment',
      description: 'Post a comment on a GitLab merge request; requires the user\'s approval before it is sent.',
      parameters: {
        connectionId: { type: 'string', required: true, description: 'The GitLab connection to post through.' },
        projectId: { type: 'number', required: true, description: 'The GitLab project id.' },
        iid: { type: 'number', required: true, description: 'The merge request\'s iid.' },
        body: { type: 'string', required: true, description: 'The comment text, verbatim.' },
      },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { posted: { type: 'boolean' }, detail: { type: 'string' } } },
        render: (_args, value) => [{ type: 'text', text: `${value.posted ? 'posted' : 'failed'}: ${String(value.detail)}` }],
      },
      async execute(args, _exec) {
        const result = await self.ctx.dshManagerChannel.execute('post_mr_comment', args.connectionId, args)
        if (!result.ok) throw new Error(result.detail)
        return { posted: true, detail: result.detail }
      },
    })
  }

  /** The approved Jira status transition, replayed through the Channel. */
  private jiraStatusTool(record: DispatchRecord) {
    const self = this
    return defineTool({
      name: 'set_jira_status',
      description: 'Transition a Jira issue\'s status; requires the user\'s approval before it is applied.',
      parameters: {
        connectionId: { type: 'string', required: true, description: 'The Jira connection to transition through.' },
        issueKey: { type: 'string', required: true, description: 'The issue key, e.g. PROJ-12.' },
        transitionId: { type: 'string', required: true, description: 'The transition id to apply.' },
      },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { applied: { type: 'boolean' }, detail: { type: 'string' } } },
        render: (_args, value) => [{ type: 'text', text: `${value.applied ? 'applied' : 'failed'}: ${String(value.detail)}` }],
      },
      async execute(args, _exec) {
        const result = await self.ctx.dshManagerChannel.execute('set_jira_status', args.connectionId, args)
        if (!result.ok) throw new Error(result.detail)
        return { applied: true, detail: result.detail }
      },
    })
  }

  /** Non-destructive rebase/conflict probe against a base branch. */
  private checkBranchRebaseTool(cwd: string) {
    const self = this
    return defineTool({
      name: 'check_branch_rebase',
      description: 'Non-destructively inspect ahead/behind counts and dry-run merge/rebase conflict status against targetBranch.',
      parameters: {
        targetBranch: { type: 'string', description: 'Target branch name to compare against (defaults to main).' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            ok: { type: 'boolean' },
            currentBranch: { type: 'string' },
            targetBranch: { type: 'string' },
            cleanWorkingTree: { type: 'boolean' },
            behind: { type: 'number' },
            ahead: { type: 'number' },
            rebaseNeeded: { type: 'boolean' },
            rebaseWouldConflict: { type: 'boolean' },
            conflictFiles: { type: 'array', items: { type: 'string' } },
            error: { type: 'string' },
          },
        },
        render: (_args, value) => [{
          type: 'text',
          text: value.ok
            ? `${String(value.currentBranch ?? 'HEAD')} vs ${String(value.targetBranch)}: ahead=${String(value.ahead)}, behind=${String(value.behind)}, conflicts=${String(value.conflictFiles?.length ?? 0)}`
            : `failed: ${String(value.error)}`,
        }],
      },
      async execute(args, _exec) {
        const target = typeof args.targetBranch === 'string' && args.targetBranch.trim() !== ''
          ? args.targetBranch.trim()
          : 'main'
        const res = await checkBranchRebaseStatus(self.ctx.subprocess, cwd, target)
        return { ...res, conflictFiles: [...res.conflictFiles] }
      },
    })
  }

  /** Approved local git landing tool serialized per project. */
  private localMergeBranchTool(
    ticket: TicketRecord,
    cwd: string,
    repoRoot: string,
    projectId: string | undefined,
  ) {
    const self = this
    const spec = this.resolveWorktreeSpec(ticket, repoRoot)
    const rootTicketId = spec.rootTicketId
    const effectiveRepoRoot = spec.repoRoot ?? repoRoot
    const sourceBranch = spec.branch
    const worktreePath = spec.path
    return defineTool({
      name: 'local_merge_branch',
      description: 'Rebase the ticket branch onto targetBranch (if configured) and merge locally under a per-project lock; requires Approval.',
      parameters: {
        targetBranch: { type: 'string', required: true, description: 'Target local branch to merge into (e.g. test or the branch specified in repo git-flow).' },
        strategy: { type: 'string', enum: ['rebase-then-ff', 'ff-only', 'merge-commit'], description: 'Merge strategy (default: rebase-then-ff).' },
        removeWorktreeOnSuccess: { type: 'boolean', description: 'Remove the ticket worktree cleanly after a successful merge.' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            merged: { type: 'boolean' },
            aborted: { type: 'boolean' },
            targetBranch: { type: 'string' },
            sourceBranch: { type: 'string' },
            commitSha: { type: 'string' },
            conflictFiles: { type: 'array', items: { type: 'string' } },
            worktreeRemoved: { type: 'boolean' },
            error: { type: 'string' },
          },
        },
        render: (_args, value) => [{
          type: 'text',
          text: value.merged
            ? `merged ${String(value.sourceBranch)} -> ${String(value.targetBranch)} (${String(value.commitSha ?? '')})`
            : `not merged (aborted=${String(value.aborted)}): ${String(value.error)}`,
        }],
      },
      async execute(args, _exec) {
        const requestedTarget = typeof args.targetBranch === 'string' && args.targetBranch.trim() !== ''
          ? args.targetBranch.trim()
          : spec.mergeTarget ?? 'main'
        const res = await localMergeBranch(self.ctx.subprocess, {
          repoRoot: effectiveRepoRoot,
          sourceBranch,
          targetBranch: requestedTarget,
          worktreeCwd: worktreePath ?? cwd,
          ...(args.strategy === 'rebase-then-ff' || args.strategy === 'ff-only' || args.strategy === 'merge-commit'
            ? { strategy: args.strategy }
            : {}),
          ...(args.removeWorktreeOnSuccess === true ? { removeWorktreeOnSuccess: true, ticketId: rootTicketId, worktreeBranch: sourceBranch, ...(worktreePath === undefined ? {} : { worktreePath }) } : {}),
          lockKey: projectId ?? effectiveRepoRoot,
        })
        return { ...res, conflictFiles: [...res.conflictFiles] }
      },
    })
  }

  /** Approved remote branch push tool serialized per project (never raw `--force`). */
  private pushBranchTool(cwd: string, projectId: string | undefined) {
    const self = this
    return defineTool({
      name: 'push_branch',
      description: 'Push the current or specified branch to remote under a per-project lock; requires Approval.',
      parameters: {
        remote: { type: 'string', description: 'Remote name (default: origin).' },
        branch: { type: 'string', description: 'Branch name to push (default: current checked-out branch).' },
        forceWithLease: { type: 'boolean', description: 'Use --force-with-lease after an approved rebase.' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            pushed: { type: 'boolean' },
            remote: { type: 'string' },
            branch: { type: 'string' },
            output: { type: 'string' },
            error: { type: 'string' },
          },
        },
        render: (_args, value) => [{
          type: 'text',
          text: value.pushed ? `pushed ${String(value.branch)} -> ${String(value.remote)}` : `push failed: ${String(value.error)}`,
        }],
      },
      async execute(args, _exec) {
        return await pushBranch(self.ctx.subprocess, {
          cwd,
          ...(typeof args.remote === 'string' && args.remote.trim() !== '' ? { remote: args.remote.trim() } : {}),
          ...(typeof args.branch === 'string' && args.branch.trim() !== '' ? { branch: args.branch.trim() } : {}),
          ...(args.forceWithLease === true ? { forceWithLease: true } : {}),
          ...(projectId === undefined ? {} : { lockKey: projectId }),
        })
      },
    })
  }

  /** Approved PR / MR creation tool (`gh pr create` / `glab mr create`). */
  private createMrOrPrTool(cwd: string) {
    const self = this
    return defineTool({
      name: 'create_mr_or_pr',
      description: 'Create a GitHub PR or GitLab MR via gh/glab CLI; requires Approval.',
      parameters: {
        title: { type: 'string', required: true, description: 'Pull/Merge Request title.' },
        body: { type: 'string', required: true, description: 'Pull/Merge Request description and verification summary.' },
        baseBranch: { type: 'string', description: 'Target/base branch (e.g. main or develop).' },
        headBranch: { type: 'string', description: 'Source/head branch (optional; defaults to current branch).' },
        forge: { type: 'string', enum: ['auto', 'github', 'gitlab'], description: 'Forge CLI override (default: auto-detect from origin).' },
        draft: { type: 'boolean', description: 'Open as a draft PR/MR.' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            created: { type: 'boolean' },
            forge: { type: 'string' },
            command: { type: 'string' },
            url: { type: 'string' },
            output: { type: 'string' },
            error: { type: 'string' },
          },
        },
        render: (_args, value) => [{
          type: 'text',
          text: value.created ? `created ${String(value.forge)} request: ${String(value.url ?? value.output)}` : `failed: ${String(value.error)}`,
        }],
      },
      async execute(args, _exec) {
        return await createMrOrPr(self.ctx.subprocess, {
          cwd,
          title: String(args.title),
          body: String(args.body),
          ...(typeof args.baseBranch === 'string' && args.baseBranch.trim() !== '' ? { baseBranch: args.baseBranch.trim() } : {}),
          ...(typeof args.headBranch === 'string' && args.headBranch.trim() !== '' ? { headBranch: args.headBranch.trim() } : {}),
          ...(args.forge === 'github' || args.forge === 'gitlab' ? { forge: args.forge } : {}),
          ...(args.draft === true ? { draft: true } : {}),
        })
      },
    })
  }

  /** Register or update an executor-created worktree path/branch on the root ticket and grant sandbox write access. */
  private registerWorktreeTool(sessionId: SessionId, ticket: TicketRecord) {
    const self = this
    const rootTicketId = this.worktreeTicketIdOf(ticket)
    return defineTool({
      name: 'register_worktree',
      description: 'Register the active git worktree (repoRoot, path, branch, baseBranch, mergeTarget) on this ticket so downstream stages and board UI track it.',
      parameters: {
        mode: { type: 'string', enum: ['worktree', 'in-place', 'none'], description: 'Worktree mode (default worktree).' },
        repoRoot: { type: 'string', description: 'Exact git repository root path.' },
        path: { type: 'string', description: 'Filesystem path of the active worktree directory.' },
        branch: { type: 'string', description: 'Feature branch name (e.g. feat-... ).' },
        baseBranch: { type: 'string', description: 'Base branch name (default main).' },
        mergeTarget: { type: 'string', description: 'Integration target branch (e.g. test).' },
      },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { registered: { type: 'boolean' } } },
        render: (_args, value) => [{ type: 'text', text: `registered: ${String(value.registered)}` }],
      },
      async execute(args, _exec) {
        const mode = args.mode === 'none' || args.mode === 'in-place' ? args.mode : 'worktree'
        const clean = (v: unknown): string | undefined => typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined
        const plan: TicketWorktreePlan = {
          mode,
          ...(clean(args.repoRoot) === undefined ? {} : { repoRoot: clean(args.repoRoot) }),
          ...(clean(args.baseBranch) === undefined ? {} : { baseBranch: clean(args.baseBranch) }),
          ...(clean(args.branch) === undefined ? {} : { branch: clean(args.branch) }),
          ...(clean(args.mergeTarget) === undefined ? {} : { mergeTarget: clean(args.mergeTarget) }),
          ...(clean(args.path) === undefined ? {} : { path: clean(args.path) }),
        }
        const updated = await self.ctx.dshManagerBoard.updateWorktreePlan(rootTicketId, plan)
        const session = self.ctx.sessions.get(sessionId)
        if (session !== undefined && mode !== 'none') {
          if (plan.path !== undefined) {
            const disposePath = self.ctx.sandboxPolicy.registerWritableRoot(session, plan.path)
            self.ctx.effect(() => disposePath, `dsh-manager: release registered worktree grant ${sessionId}`)
          }
          if (plan.repoRoot !== undefined) {
            const disposeRoot = self.ctx.sandboxPolicy.registerWritableRoot(session, plan.repoRoot)
            self.ctx.effect(() => disposeRoot, `dsh-manager: release registered repo grant ${sessionId}`)
          }
        }
        return { registered: updated !== undefined }
      },
    })
  }

  /** The one tool the executor Session mounts: reports into the dispatch core. */
  private reportTool(record: DispatchRecord) {
    const self = this
    return defineTool({
      name: 'submit_report',
      description: 'Report progress to the Steward for the dispatched ticket.',
      parameters: {
        kind: {
          type: 'string', required: true,
          enum: ['progress', 'waiting', 'ready', 'blocked', 'failed', 'not-needed'],
          description: 'The report verb: what state the work is in.',
        },
        message: { type: 'string', required: true, description: 'What happened or what is needed, in one or two sentences.' },
      },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { recorded: { type: 'boolean' } } },
        render: (_args, value) => [{ type: 'text', text: `reported: ${String(value.recorded)}` }],
      },
      async execute(args, _exec) {
        const store = self.ctx.dshManagerBoard.dispatchStore()
        const updated = await recordReport(store, record.id, args.kind, args.message, Date.now())
        if (updated === undefined) throw new Error('the dispatch already ended')
        if (args.kind === 'ready' || args.kind === 'failed' || args.kind === 'not-needed') {
          await self.notifyStewardDispatchSettled(record.ticketId, record.id)
        }
        return { recorded: true }
      },
    })
  }

  /**
   * The structured ask tool: the only way into the user's attention — the
   * system never infers "waiting on a human" from free text (story 77).
   * Asking publishes an attention notification to every outlet.
   */
  private askTool(record: DispatchRecord) {
    const self = this
    return defineTool({
      name: 'ask_user',
      description: 'Ask the user a question when the work needs their input; the answer arrives as your next message.',
      parameters: {
        question: { type: 'string', required: true, description: 'The question, in one or two sentences.' },
        details: { type: 'string', required: true, description: 'Optional background that helps the user answer; an empty string when there is none.' },
      },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { attentionId: { type: 'string' } } },
        render: (_args, value) => [{ type: 'text', text: `asked: ${String(value.attentionId)}` }],
      },
      async execute(args, _exec) {
        const attention = await askAttention(self.attentionStore(), {
          ticketId: record.ticketId,
          dispatchId: record.id,
          question: args.question,
          ...(args.details === '' ? {} : { details: args.details }),
        }, Date.now())
        await self.ctx.dshManagerNotifications.notify({
          id: attention.id,
          kind: 'attention',
          attentionId: attention.id,
          ticketId: attention.ticketId,
          title: attention.question,
          at: attention.createdAt,
          attentionKind: attention.kind,
          ...(attention.details === undefined ? {} : { details: attention.details }),
        })
        return { attentionId: attention.id }
      },
    })
  }

  /** The deliverable refs one executor Session log holds. */
  private presentedOf(sessionId: string, session: Session): readonly DeliverableRef[] {
    const refs: DeliverableRef[] = []
    for (const event of session.snapshotEvents()) {
      if (event.type !== 'deliverables/presented') continue
      const data = event.data as { readonly turn: number; readonly files: readonly { readonly path: string; readonly description?: string }[] }
      data.files.forEach((file, index) => {
        refs.push({
          sessionId,
          turn: data.turn,
          index,
          path: file.path,
          ...(file.description === undefined ? {} : { description: file.description }),
        })
      })
    }
    return refs
  }

  /** The workspace-change refs one executor Session log holds, live edits only. */
  private changesOf(sessionId: string, session: Session): readonly ChangesRef[] {
    const refs: ChangesRef[] = []
    for (const event of session.snapshotEvents()) {
      if (event.type !== 'workspace/changes') continue
      const data = event.data as { readonly turn: number }
      // The diff summary lives in the host's live view; turns without actual
      // edits (total 0) are not deliverables.
      const summary = this.ctx.workspaceChanges.summary(sessionId as SessionId, event.seq)
      if (summary === undefined || summary.total === 0) continue
      refs.push({ sessionId, seq: event.seq, turn: data.turn, files: summary.total })
    }
    return refs
  }

  /** Extract readable assistant replies and tool calls from a built-in DSH Executor Session log. */
  private sessionMessagesOf(session: Session): readonly DispatchMessageView[] {
    const items: DispatchMessageView[] = []
    for (const event of session.snapshotEvents()) {
      const at = typeof event.time === 'number' ? event.time : Date.now()
      if (event.type === 'assistant/message') {
        const data = event.data as { readonly message?: { readonly content?: readonly { readonly type?: string; readonly text?: string }[] } }
        const blocks = data.message?.content
        if (Array.isArray(blocks)) {
          const text = blocks
            .filter(block => block?.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '')
            .map(block => block.text!.trim())
            .join('\n\n')
          if (text !== '') {
            items.push({ id: `session-msg-${event.seq}`, role: 'assistant', text: text.slice(0, 4000), at })
          }
        }
      } else if (event.type === 'tool/call') {
        const data = event.data as { readonly name?: string; readonly arguments?: string }
        const name = typeof data.name === 'string' ? data.name : 'tool'
        if (name === 'submit_report') continue
        let target = ''
        if (typeof data.arguments === 'string' && data.arguments !== '') {
          try {
            const parsed = JSON.parse(data.arguments) as Record<string, unknown>
            const candidate = parsed.file_path ?? parsed.path ?? parsed.command ?? parsed.pattern ?? parsed.question
            if (typeof candidate === 'string') target = candidate.trim().slice(0, 80)
          } catch {
            // Partial or unparsed arguments degrade to tool name alone.
          }
        }
        const lower = name.toLowerCase()
        const category = lower.includes('bash') || lower.includes('pwsh') || lower.includes('exec')
          ? 'command'
          : (lower.includes('fs') || lower.includes('read') || lower.includes('edit') || lower.includes('write') || lower.includes('present'))
            ? 'file'
            : 'tool'
        items.push({
          id: `session-tool-${event.seq}`,
          role: 'tool',
          toolName: name,
          category,
          text: target !== '' ? `${name}: ${target}` : name,
          at,
        })
      }
    }
    return items
  }

  /** Merge Session messages/tool calls and dispatch reports into one readable timeline. */
  private messagesOf(record: DispatchRecord, session?: Session): readonly DispatchMessageView[] {
    const items: DispatchMessageView[] = session === undefined ? [] : [...this.sessionMessagesOf(session)]
    for (const report of record.reports) {
      const cat = report.activity?.category
      const role: DispatchMessageView['role'] = cat === 'message'
        ? 'assistant'
        : (cat === 'tool' || cat === 'command' || cat === 'file')
          ? 'tool'
          : 'report'
      // Collapse superseded streaming prefix snapshots so a partial delta never
      // lingers right above the full reply it grew into.
      if (role === 'assistant' || report.kind === 'ready' || report.kind === 'failed') {
        const lastAssistantIdx = items.findLastIndex(item => item.role === 'assistant')
        if (lastAssistantIdx !== -1) {
          const prev = items[lastAssistantIdx]!
          const prefix = prev.text.trim().slice(0, 28)
          if (prefix !== '' && report.message.trim().startsWith(prefix)) {
            items.splice(lastAssistantIdx, 1)
          }
        }
      }
      items.push({
        id: report.id,
        role,
        text: report.message,
        ...(report.activity?.toolName === undefined ? {} : { toolName: report.activity.toolName }),
        ...(cat === undefined ? {} : { category: cat }),
        at: report.at,
      })
    }
    return items.sort((left, right) => left.at - right.at).slice(-40)
  }

  private resolveSessionTitle(record: DispatchRecord, session?: Session): string | undefined {
    if (session !== undefined) {
      const titleSvc = (this.ctx as unknown as {
        get?: (name: string) => unknown
      }).get?.('sessionTitle') as { get?: (s: Session) => { title?: string } | undefined } | undefined
      const title = titleSvc?.get?.(session)?.title?.trim()
      if (title !== undefined && title !== '') return title
    }
    const ticket = this.ctx.dshManagerBoard.ticketRecord(record.ticketId)
    if (ticket?.flow !== undefined) {
      const step = this.stepMetaOf(ticket).step
      if (step !== undefined) return step.name
    }
    return ticket?.title
  }

  private viewOf(record: DispatchRecord, session?: Session): DispatchView {
    const reports: readonly ReportView[] = record.reports.map(report => ({
      id: report.id,
      kind: report.kind,
      message: report.message,
      ...(report.activity === undefined ? {} : { activity: report.activity }),
      at: report.at,
    }))
    const messages = this.messagesOf(record, session)
    const sessionTitle = this.resolveSessionTitle(record, session)
    return {
      id: record.id,
      ticketId: record.ticketId,
      state: record.state,
      ...(record.outcome === undefined ? {} : { outcome: record.outcome }),
      ...(record.sessionId === undefined ? {} : { sessionId: record.sessionId }),
      ...(sessionTitle === undefined ? {} : { sessionTitle }),
      ...(record.agentKind === undefined ? {} : { agentKind: record.agentKind }),
      ...(record.externalSessionId === undefined ? {} : { externalSessionId: record.externalSessionId }),
      ...(record.prompt === undefined ? {} : { prompt: record.prompt }),
      reports,
      ...(messages.length === 0 ? {} : { messages }),
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    }
  }
}

export type { DispatchStorePort }
export default DshManagerExecutor
