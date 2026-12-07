import { existsSync, realpathSync } from 'node:fs'
import { Service, type Context } from '@deepseek-ai/cordis'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { Agent, AgentCancelCause, AgentHandle } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { setApprovalPolicy } from '@deepseek-ai/dsh-user-approval'
import { setSandboxMode } from '@deepseek-ai/dsh-sandbox-policy'
import type { Session, SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    'dshManager/ticket-not-found': { readonly id: string }
    /** The ticket already has an active run that has not ended. */
    'dshManager/dispatch-active': { readonly id: string }
    /** The ticket is waiting on unresolved prerequisite dependencies or a dependency update failed validation. */
    'dshManager/ticket-blocked': { readonly id: string; readonly waitingOn?: readonly string[] }
    'dshManager/dispatch-not-found': { readonly id: string }
    /** The addressed attention is missing or no longer pending. */
    'dshManager/attention-not-found': { readonly id: string }
    /** The ticket still has a pending attention; answer it before continuing. */
    'dshManager/attention-pending': { readonly id: string }
    'dshManager/empty-instruction': Record<string, never>
  }
}
import { resolveAgentModelOptions } from '../agent-model-options.ts'
import {
  askAttention,
  answerAttention,
  classifyConfirmationAnswer,
  isEscalationAttention,
  isOwnerCloseConfirmation,
  settleMatchingPendingAttentions,
  settlePendingEscalationAttentions,
  type AttentionRecord,
  type AttentionStorePort,
} from '../attention/attention-core.ts'
import {
  attentionAnswerInputSchema,
  attentionListInputSchema,
  type AttentionAnswerInput,
  type AttentionListInput,
  type AttentionView,
} from '../attention/wire-types.ts'
import type { TicketRecord, TicketView, TicketWorktreePlan } from '../board-domain.ts'
import { unresolvedDependencies } from '../board/dependency-core.ts'
import {
  type DispatchStorePort,
} from '../dispatch/dispatch-core.ts'
import { resolveTicketScratchDir } from '../dispatch/scratch-artifacts.ts'
import { ensureTicketWorktree } from '../dispatch/worktree.ts'
import { cleanupTicketWorktreeOnEnd } from '../dispatch/worktree-cleanup.ts'
import { resolveTicketWorktreeSpec, type ResolvedTicketWorktreeSpec } from '../dispatch/worktree-target.ts'
import {
  continueTicketInputSchema,
  dispatchTicketInputSchema,
  ticketChangeDiffInputSchema,
  ticketDetailInputSchema,
  type ContinueTicketInput,
  type ContinueTicketResult,
  type DispatchTicketInput,
  type DispatchView,
  type FileDiffView,
  type TicketChangeDiffInput,
  type TicketDetailInput,
  type TicketDetailView,
  type TicketLinkView,
  type WorktreeInspectionView,
} from '../dispatch/wire-types.ts'
import type { FlowTimelineView } from '../flow/flow-core.ts'
import type { FlowDef } from '../flow/flow-ir.ts'
import type { NotificationOrigin } from '../notifications/notification-core.ts'
import { effectiveClosePolicy } from '../review/close-policy.ts'
import { recordReview, type ReviewStorePort } from '../review/review-core.ts'
import type { SessionQueryReadPort } from '../session/session-events-read.ts'
import {
  appendTimelineEvent,
  type TimelineActivity,
  type TimelineStorePort,
} from '../timeline/timeline-core.ts'
import { checkOwnerVerdictGate, resolveOwnerContracts } from './owner-contracts.ts'
import { installOwnerApprovalGate, registerOwnerLandingTools, type OwnerChannelPort } from './owner-landing-tools.ts'
import { buildOwnerSeed, interruptedNotice } from './owner-prompt.ts'
import {
  buildFlowTimelineView,
  buildTicketDetailView,
  inspectTicketWorktreeView,
  readTicketChangeDiff,
  removeTicketWorktreeView,
  type OwnerQueryContext,
} from './owner-queries.ts'
import {
  captureOwnerSessionEvent,
  readSessionEventsForInspection,
  type WorkspaceChangesSummaryPort,
} from './owner-session-mirror.ts'
import { ownerRecordOf, putOwnerRecord } from './owner-state.ts'
import { OWNER_CLOSE_QUESTION, OWNER_CLOSE_REF, ownerSessionAnchor, ownerSessionIdOf, ownerSessionTitleOf, type OwnerPhase, type OwnerRecord } from './owner-types.ts'

const OWNER_PRESET_ID = 'dsh-manager-owner'

function isOwnerCloseAttention(record: Pick<AttentionRecord, 'ref' | 'kind' | 'dispatchId' | 'question'>): boolean {
  return record.ref === OWNER_CLOSE_REF
    || (record.kind === 'review' && record.dispatchId === '')
    || record.question === OWNER_CLOSE_QUESTION
}

function isReadOnlyTicketIntent(ticket: Pick<TicketRecord, 'title' | 'mandate'>): boolean {
  const text = `${ticket.title}\n${ticket.mandate?.scope ?? ''}`
  return /只读|不改(?:任何)?代码|不修改(?:任何)?代码|\bread-?only\b/i.test(text)
}

function isSessionNotFoundError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  return error.name === 'SessionPersistenceNotFoundError'
    || /^session\b.*\bnot found$/i.test(error.message)
    || error.message === 'no stored session'
}

export interface OwnerWorkspace {
  readonly id: string
  readonly path: string
  attachSession?(sessionId: SessionId): Promise<void>
}

interface OwnerBoardPort {
  ticketRecord(id: string): TicketRecord | undefined
  ticketRecords(): readonly TicketRecord[]
  ticketView?(id: string): TicketView | undefined
  ticketLinks?(id: string): { parent?: TicketLinkView; children: readonly TicketLinkView[] }
  patchTicket(id: string, patch: Partial<Pick<TicketRecord, 'ownerSessionId' | 'playbookId' | 'workspaceMode' | 'state'>>): Promise<TicketRecord | undefined>
  attentionStore(): AttentionStorePort
  dispatchStore?(): DispatchStorePort
  reviewStore?(): ReviewStorePort
  mintFollowUp?(input: { readonly parentId: string; readonly title: string; readonly scope: string }, now: number): Promise<TicketRecord | undefined>
  updateWorktreePlan?(id: string, patch: TicketWorktreePlan): Promise<TicketRecord | undefined>
  finishTicket?(id: string, now: number, options?: { readonly reason?: string }): Promise<TicketRecord | undefined>
  reopenStageTicket?(id: string, options?: { readonly reason?: string; readonly author?: 'steward' | 'user' }): Promise<TicketRecord | undefined>
  timelineStore?(): TimelineStorePort
  flowsRoot?(): string
}

export interface OwnerFlowPort {
  require(flowId: string): FlowDef
  list(): readonly FlowDef[]
}

export interface OwnerNotificationsPort {
  notify(payload: {
    readonly id: string
    readonly kind: 'attention' | 'progress'
    readonly attentionId: string
    readonly ticketId: string
    readonly title: string
    readonly at: number
    readonly attentionKind?: string
    readonly details?: string
    readonly origin?: NotificationOrigin
  }): Promise<void>
}

export interface OwnerConfig {
  provider?: string
  model?: string
}

export interface OwnerSessionView {
  readonly ticketId: string
  readonly sessionId: string
  readonly phase: OwnerPhase
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    dshManagerOwner: DshManagerOwner
  }
}

export class DshManagerOwner extends TypertRemoteService {
  static inject = ['agents', 'agentPresets', 'sessions', 'sandboxPolicy', 'dshManagerBoard', 'dshManagerFlow']
  private readonly live = new Map<string, AgentHandle>()
  private readonly runs = new Set<Promise<void>>()
  private readonly driving = new Map<string, Promise<void>>()
  private readonly abortedTickets = new Set<string>()
  private readonly lifecycleLocks = new Map<string, Promise<void>>()
  private readonly stateLocks = new Map<string, Promise<void>>()
  private readonly attentionLocks = new Map<string, Promise<void>>()
  private readonly parkedApprovals = new Map<string, (answer: string) => void>()
  private readonly parkedApprovalTickets = new Map<string, string>()
  private readonly finishingFromTurn = new Set<string>()
  private readonly lastAssistantBody = new Map<string, string>()
  private readonly lastActivityAt = new Map<string, number>()
  private readonly configuredHostAgents = new WeakSet<Agent>()
  private readonly config: OwnerConfig
  private disposed = false

  constructor(ctx: Context, config: OwnerConfig = {}) {
    super(ctx, 'dshManagerOwner', { namespace: 'dshManager' })
    this.config = config
  }

  private configLayer(): { readonly provider?: string; readonly model?: string } {
    return {
      ...(this.config.provider === undefined ? {} : { provider: this.config.provider }),
      ...(this.config.model === undefined ? {} : { model: this.config.model }),
    }
  }

  private get board(): OwnerBoardPort { return this.ctx.dshManagerBoard }
  private get flows(): OwnerFlowPort { return this.ctx.dshManagerFlow }
  private get notifications(): OwnerNotificationsPort | undefined {
    return this.ctx.get('dshManagerNotifications') as OwnerNotificationsPort | undefined
  }

  protected async [Service.init](): Promise<void> {
    const unregister = await this.ctx.agentPresets.register({
      id: OWNER_PRESET_ID,
      name: 'Dsh Manager Owner',
      description: 'Per-ticket owner: reads one playbook, coordinates subagents, asks the human.',
      plugins: [
        { id: 'tool-fs', name: '@deepseek-ai/dsh-tool-fs' },
        { id: 'tool-bash', name: '@deepseek-ai/dsh-tool-bash', disabled: { __jsExpr: "process.platform === 'win32'" } },
        { id: 'tool-pwsh', name: '@deepseek-ai/dsh-tool-pwsh', disabled: { __jsExpr: "process.platform !== 'win32'" } },
        { id: 'tool-subagent', name: '@deepseek-ai/dsh-tool-subagent', config: { provider: 'spawn', toolName: 'subagent' } },
        { id: 'present', name: '@deepseek-ai/dsh-tool-present' },
      ],
    })
    this.ctx.effect(() => unregister, 'dsh-manager: unregister owner preset')
    this.ctx.on('session/event', (session, event) => {
      this.handleSessionEvent(session, event)
    })
    this.ctx.effect(() => async () => {
      this.disposed = true
      for (const [attentionId, resolve] of this.parkedApprovals.entries()) {
        this.parkedApprovals.delete(attentionId)
        this.parkedApprovalTickets.delete(attentionId)
        resolve('rejected: service stopped')
      }
      await Promise.allSettled([...this.runs])
    }, 'dsh-manager: dispose owner sessions')
    for (const ticket of this.board.ticketRecords()) {
      if (ticket.ownerSessionId === undefined || ticket.state !== 'running') continue
      void this.recover(ticket)
    }
  }

  private track(run: Promise<void>): void {
    this.runs.add(run)
    void run.catch(error => {
      if (this.disposed) return
      this.ctx.logger?.warn(`dsh-manager: owner turn failed: ${String(error)}`)
    }).finally(() => { this.runs.delete(run) })
  }

  private enqueueKeyed<T>(locks: Map<string, Promise<void>>, key: string, task: () => Promise<T>): Promise<T> {
    const previous = locks.get(key) ?? Promise.resolve()
    const run = previous.then(task, task)
    const settled = run.then(() => undefined, () => undefined)
    locks.set(key, settled)
    return run.finally(() => {
      if (locks.get(key) === settled) locks.delete(key)
    })
  }

  private isTicketHalted(ticketId: string): boolean {
    return this.disposed
      || this.abortedTickets.has(ticketId)
      || this.board.ticketRecord(ticketId)?.state === 'ended'
  }

  private ticketForOwnerSession(sessionId: string): TicketRecord | undefined {
    const byOwner = this.board.ticketRecords().find(record => record.ownerSessionId === sessionId)
    if (byOwner !== undefined) return byOwner
    if (sessionId.startsWith('dsh-manager-owner-')) {
      return this.board.ticketRecord(sessionId.slice('dsh-manager-owner-'.length))
    }
    return undefined
  }

  private handleSessionEvent(session: Session, event: SessionEvent): void {
    if (this.disposed) return
    const ticket = this.ticketForOwnerSession(session.id)
    if (ticket === undefined || this.isTicketHalted(ticket.id)) return
    this.lastActivityAt.set(ticket.id, typeof event.time === 'number' ? event.time : Date.now())
    const timeline = this.board.timelineStore?.()
    if (timeline !== undefined) {
      captureOwnerSessionEvent({
        ticketId: ticket.id,
        sessionId: session.id,
        event,
        timelineStore: timeline,
        workspaceChanges: this.workspaceChangesService(),
        lastAssistantBody: this.lastAssistantBody,
        onWarn: message => { this.ctx.logger?.warn(message) },
      })
    }
    if (event.type === 'turn/start') {
      const scratchDir = this.scratchDirOf(ticket)
      this.track(this.enqueueStateWrite(scratchDir, async () => {
        const current = await ownerRecordOf(scratchDir, ticket.id)
        if (current?.phase === 'closed' || current?.phase === 'running' || this.isTicketHalted(ticket.id)) return
        await this.writePhaseRecord(ticket, scratchDir, 'running')
      }))
      return
    }
    if (event.type === 'turn/end') {
      const scratchDir = this.scratchDirOf(ticket)
      const reason = event.data.reason
      this.track(this.enqueueStateWrite(scratchDir, async () => {
        const current = await ownerRecordOf(scratchDir, ticket.id)
        if (current?.phase === 'closed' || this.isTicketHalted(ticket.id)) return
        if (reason.kind !== 'completed' && reason.kind !== 'forked') {
          const detail = reason.kind === 'error' ? reason.error.message : `owner turn ${reason.kind}`
          await this.writePhaseRecord(ticket, scratchDir, 'interrupted', detail)
          return
        }
        const pending = this.board.attentionStore().listAttentions().some(att => att.ticketId === ticket.id && att.status === 'pending')
        await this.writePhaseRecord(ticket, scratchDir, pending ? 'awaiting_human' : 'awaiting_children', undefined, this.lastChildOf(session))
      }))
    }
  }

  lastActivityOf(ticketId: string): number | undefined {
    return this.lastActivityAt.get(ticketId)
  }

  touchTicketActivity(ticketId: string, now = Date.now()): void {
    this.lastActivityAt.set(ticketId, now)
  }

  private async drainSubagentDescendants(roots: readonly Agent[]): Promise<void> {
    const unique = [...new Set(roots)]
    if (unique.length === 0) return
    const subagents = (this.ctx as unknown as {
      get?(name: 'subagents'): { drainDescendants?(parents: readonly Agent[]): Promise<void> } | undefined
    }).get?.('subagents')
    if (subagents?.drainDescendants === undefined) return
    await subagents.drainDescendants(unique).catch((error: unknown) => {
      if (!this.disposed) this.ctx.logger?.warn('dsh-manager: subagent drain failed: %s', String(error))
    })
  }

  private cancelAgentIfSupported(agent: Agent, reason?: string): void {
    const trimmed = reason?.trim()
    const cause: AgentCancelCause = trimmed !== undefined && trimmed !== ''
      ? { kind: 'hook', reason: trimmed }
      : { kind: 'user' }
    const cancellable = agent as Agent & { cancel?(cause: AgentCancelCause): void }
    try {
      cancellable.cancel?.(cause)
    } catch (error) {
      if (!this.disposed) this.ctx.logger?.warn('dsh-manager: owner agent cancel failed: %s', String(error))
    }
  }

  private async disposeLiveSession(sessionId: SessionId, reason?: string, drain = true): Promise<void> {
    const hostAgent = this.hostLiveAgent(sessionId)
    const liveHandle = this.live.get(sessionId)
    this.live.delete(sessionId)
    if (drain) {
      const roots: Agent[] = []
      if (hostAgent !== undefined) roots.push(hostAgent)
      if (liveHandle !== undefined) roots.push(liveHandle.agent)
      if (roots.length > 0) await this.drainSubagentDescendants(roots)
    }
    if (hostAgent !== undefined) this.cancelAgentIfSupported(hostAgent, reason)
    if (liveHandle !== undefined) {
      this.cancelAgentIfSupported(liveHandle.agent, reason)
      await liveHandle.dispose().catch(error => {
        if (!this.disposed) this.ctx.logger?.warn('dsh-manager: owner dispose failed for %s: %s', String(sessionId), String(error))
      })
    }
  }

  private async teardownAfterTurn(ticketId: string, sessionId: SessionId, reason?: string): Promise<void> {
    const active = this.live.get(sessionId)?.agent ?? this.hostLiveAgent(sessionId)
    if (active !== undefined) {
      await active.whenIdle().catch(error => {
        if (!this.disposed) this.ctx.logger?.warn('dsh-manager: owner idle await failed for %s: %s', ticketId, String(error))
      })
    }
    await this.disposeLiveSession(sessionId, reason, true)
  }

  async startTicket(ticketId: string, initialInstruction?: string): Promise<OwnerSessionView> {
    if (this.board.ticketRecord(ticketId)?.state !== 'ended') {
      this.abortedTickets.delete(ticketId)
    }
    return await this.enqueueKeyed(this.lifecycleLocks, ticketId, async () => {
      let ticket = this.requireTicket(ticketId)
      const fallbackSessionId = (ticket.ownerSessionId ?? ownerSessionIdOf(ticket.id)) as SessionId
      if (this.isTicketHalted(ticket.id)) {
        return { ticketId: ticket.id, sessionId: fallbackSessionId, phase: 'closed' }
      }
      if (initialInstruction === undefined && ticket.state === 'running' && ticket.ownerSessionId !== undefined && this.driving.has(ticket.id)) {
        return { ticketId: ticket.id, sessionId: ticket.ownerSessionId as SessionId, phase: 'running' }
      }
      const flow = this.optionalFlowOf(ticket)
      ticket = await this.prepareWorktreeIfNeeded(ticket, flow)
      if (this.isTicketHalted(ticket.id)) {
        return { ticketId: ticket.id, sessionId: fallbackSessionId, phase: 'closed' }
      }
      const prepared = await this.ensureAgent(ticket, { deferBoardRunning: true })
      if (prepared === undefined || this.isTicketHalted(ticket.id)) {
        return { ticketId: ticket.id, sessionId: fallbackSessionId, phase: 'closed' }
      }
      const contracts = await resolveOwnerContracts(prepared.cwd)
      if (this.isTicketHalted(ticket.id)) {
        return { ticketId: ticket.id, sessionId: prepared.sessionId, phase: 'closed' }
      }
      const seed = buildOwnerSeed({
        ticket,
        ...(flow === undefined ? {} : { flow }),
        ...(flow === undefined
          ? { catalog: this.flows.list().filter(entry => entry.enabled).map(entry => ({ id: entry.id, name: entry.name, when: entry.when })) }
          : {}),
        cwd: prepared.cwd,
        scratchDir: prepared.scratchDir,
        ownerRulesText: contracts.ownerText,
        ownerRulesPath: contracts.ownerPath,
        workerRulesPath: contracts.workerPath,
        ...(ticket.worktree?.repoRoot === undefined || ticket.worktree.branch === undefined
          ? {}
          : {
              worktree: {
                plan: {
                  repoRoot: ticket.worktree.repoRoot,
                  branch: ticket.worktree.branch,
                  baseBranch: ticket.worktree.baseBranch ?? 'main',
                },
                path: prepared.cwd,
              },
            }),
      })
      const extra = initialInstruction?.trim()
      const seedText = extra !== undefined && extra !== '' ? `${seed.text}\n\n## 补充指令\n\n${extra}` : seed.text
      const now = Date.now()
      this.lastActivityAt.set(ticket.id, now)
      prepared.agent.followup(createUserMessage({ content: [{ type: 'text', text: seedText }], source: { kind: 'user' } }))
      await this.board.patchTicket(ticket.id, { ownerSessionId: prepared.sessionId as string, state: 'running' })
      await this.writePhase(ticket, prepared.scratchDir, 'running')
      await this.appendTimeline(ticket.id, 'system', 'system', 'owner-started', prepared.sessionId, prepared.sessionId)
      this.track(this.drive(ticket, prepared.agent, prepared.sessionId, prepared.scratchDir))
      return { ticketId: ticket.id, sessionId: prepared.sessionId, phase: 'running' }
    })
  }

  @Remote
  async dispatchTicket(rawInput: DispatchTicketInput): Promise<DispatchView> {
    const input = dispatchTicketInputSchema.parse(rawInput)
    const ticket = this.board.ticketRecord(input.ticketId)
    if (ticket === undefined) {
      throw new RemoteError('dshManager/ticket-not-found', `ticket ${input.ticketId} does not exist`, { id: input.ticketId })
    }
    if (ticket.state === 'running' && ticket.ownerSessionId !== undefined) {
      throw new RemoteError('dshManager/dispatch-active', `ticket ${input.ticketId} is owned by session ${ticket.ownerSessionId}`, { id: ticket.ownerSessionId })
    }
    const waitingOn = unresolvedDependencies(this.board.ticketRecords(), ticket)
    if (waitingOn.length > 0) {
      throw new RemoteError(
        'dshManager/ticket-blocked',
        `ticket ${input.ticketId} is waiting on unresolved dependencies (${waitingOn.map(dep => dep.id).join(', ')})`,
        { id: input.ticketId, waitingOn: waitingOn.map(dep => dep.id) },
      )
    }
    const now = Date.now()
    await settleMatchingPendingAttentions(
      this.board.attentionStore(),
      att => isEscalationAttention(att) || (att.details?.startsWith('watchdog:stall:') ?? false),
      're-dispatched',
      now,
      input.ticketId,
    )
    const view = await this.startTicket(input.ticketId)
    return {
      id: view.sessionId,
      ticketId: view.ticketId,
      state: view.phase === 'closed' ? 'ended' : 'running',
      sessionId: view.sessionId,
      reports: [],
      createdAt: now,
      updatedAt: now,
    }
  }

  async continueOwnerSession(ticketId: string, message: string): Promise<OwnerSessionView> {
    const trimmed = message.trim()
    if (trimmed === '') {
      throw new RemoteError('dshManager/empty-instruction', 'the instruction is empty', {})
    }
    if (this.board.ticketRecord(ticketId)?.state !== 'ended') {
      this.abortedTickets.delete(ticketId)
    }
    return await this.enqueueKeyed(this.lifecycleLocks, ticketId, async () => {
      const ticket = this.requireTicket(ticketId)
      const fallbackSessionId = (ticket.ownerSessionId ?? ownerSessionIdOf(ticket.id)) as SessionId
      if (this.isTicketHalted(ticket.id)) {
        return { ticketId: ticket.id, sessionId: fallbackSessionId, phase: 'closed' }
      }
      const prepared = await this.ensureAgent(ticket)
      if (prepared === undefined || this.isTicketHalted(ticket.id)) {
        return { ticketId: ticket.id, sessionId: fallbackSessionId, phase: 'closed' }
      }
      this.lastActivityAt.set(ticket.id, Date.now())
      await this.appendTimeline(ticket.id, 'instruction', 'user', 'resumed', trimmed, prepared.sessionId)
      await this.writePhase(ticket, prepared.scratchDir, 'running')
      prepared.agent.followup(createUserMessage({ content: [{ type: 'text', text: message }], source: { kind: 'user' } }))
      this.track(this.drive(ticket, prepared.agent, prepared.sessionId, prepared.scratchDir))
      return { ticketId: ticket.id, sessionId: prepared.sessionId, phase: 'running' }
    })
  }

  @Remote
  async continueTicket(rawInput: ContinueTicketInput): Promise<ContinueTicketResult> {
    const input = continueTicketInputSchema.parse(rawInput)
    const text = input.text.trim()
    if (text === '') {
      throw new RemoteError('dshManager/empty-instruction', 'the instruction is empty', {})
    }
    const ticket = this.board.ticketRecord(input.ticketId)
    if (ticket === undefined) {
      throw new RemoteError('dshManager/ticket-not-found', `ticket ${input.ticketId} does not exist`, { id: input.ticketId })
    }
    const pending = this.board.attentionStore().listAttentions()
      .filter(record => record.ticketId === ticket.id && record.status === 'pending')
    if (pending.length > 0) {
      throw new RemoteError('dshManager/attention-pending', `ticket ${ticket.id} has a pending attention`, { id: ticket.id })
    }
    if (ticket.state === 'todo' && ticket.ownerSessionId === undefined) {
      const waitingOn = unresolvedDependencies(this.board.ticketRecords(), ticket)
      if (waitingOn.length > 0) {
        throw new RemoteError(
          'dshManager/ticket-blocked',
          `ticket ${ticket.id} is waiting on unresolved dependencies (${waitingOn.map(dep => dep.id).join(', ')})`,
          { id: ticket.id, waitingOn: waitingOn.map(dep => dep.id) },
        )
      }
    }
    if (input.newSession === true && ticket.ownerSessionId !== undefined) {
      await this.abortTicket(ticket.id, 'new session requested')
    }
    if (ticket.state === 'ended') {
      await this.board.reopenStageTicket?.(ticket.id, { reason: text, author: 'user' })
    }
    if (ticket.ownerSessionId === undefined || input.newSession === true) {
      const view = await this.startTicket(ticket.id, text)
      return { ok: true, mode: input.newSession === true ? 'new-session' : 'started', dispatchId: view.sessionId }
    }
    const view = await this.continueOwnerSession(ticket.id, text)
    return { ok: true, mode: 'resumed', dispatchId: view.sessionId }
  }

  @Remote
  async attentionList(rawInput: AttentionListInput): Promise<{ readonly attentions: readonly AttentionView[] }> {
    const input = attentionListInputSchema.parse(rawInput ?? {})
    const attentions = this.board.attentionStore().listAttentions()
      .filter(record => input.ticketId === undefined || record.ticketId === input.ticketId)
      .sort((left, right) => right.createdAt - left.createdAt)
    return { attentions }
  }

  @Remote
  async answerAttention(rawInput: AttentionAnswerInput): Promise<AttentionView> {
    return await this.answerAttentionWithOrigin(rawInput, 'web')
  }

  async answerAttentionWithOrigin(rawInput: AttentionAnswerInput, origin: NotificationOrigin = 'web'): Promise<AttentionView> {
    const input = attentionAnswerInputSchema.parse(rawInput)
    return await this.enqueueKeyed(this.attentionLocks, input.attentionId, async () => {
      const now = Date.now()
      const previous = this.board.attentionStore().getAttention(input.attentionId)
      const answered = await answerAttention(this.board.attentionStore(), input.attentionId, input.answer, now)
      if (answered === undefined) {
        throw new RemoteError('dshManager/attention-not-found', `attention ${input.attentionId} is not pending`, { id: input.attentionId })
      }
      try {
        await this.deliverAttentionAnswer(answered, input.answer)
      } catch (error) {
        if (previous !== undefined && previous.status === 'pending') {
          const current = this.board.attentionStore().getAttention(answered.id)
          if (current?.status === 'answered' && current.updatedAt === answered.updatedAt) {
            await this.board.attentionStore().putAttention(previous).catch(() => {})
          }
        }
        throw error
      }
      await this.notifications?.notify({
        id: `progress-att-${answered.id}-${now}`,
        kind: 'progress',
        attentionId: answered.id,
        ticketId: answered.ticketId,
        title: `已处理待办 (${answered.kind}): ${input.answer}`,
        at: now,
        origin,
      }).catch(error => {
        if (!this.disposed) this.ctx.logger?.warn('dsh-manager: owner notification failed for %s: %s', answered.id, String(error))
      })
      return answered
    })
  }

  async deliverAttentionAnswer(record: AttentionRecord, answer: string): Promise<void> {
    const now = Date.now()
    const parked = this.parkedApprovals.get(record.id)
    if (record.kind === 'approval' && parked !== undefined) {
      parked(answer)
      return
    }
    if (record.kind === 'suggest-end') {
      if (classifyConfirmationAnswer(answer) === 'confirm') {
        await this.finishOrPatchTicket(record.ticketId, now, 'external object settled')
      }
      return
    }
    if (record.kind === 'question' && record.dispatchId === 'watchdog') {
      const verdict = classifyConfirmationAnswer(answer)
      if (record.details?.startsWith('watchdog:stall:') === true && record.ticketId !== '') {
        if (verdict === 'reject') {
          await this.abortTicket(record.ticketId, 'cancelled from stall attention')
          await this.finishOrPatchTicket(record.ticketId, now, 'cancelled from stall attention')
        } else {
          this.touchTicketActivity(record.ticketId, now)
        }
      }
      return
    }
    if (record.kind === 'approval' && record.action?.category === 'mandate-expansion') {
      if (answer.startsWith('approved') && this.board.mintFollowUp !== undefined) {
        const payload = record.action.payload as { readonly parentTicketId: string; readonly title: string; readonly scope: string }
        const minted = await this.board.mintFollowUp({
          parentId: payload.parentTicketId,
          title: payload.title,
          scope: payload.scope,
        }, now)
        if (minted !== undefined) {
          const steward = this.ctx.get('dshManagerSteward') as { routeDirectTicket?(ticketId: string): Promise<boolean> } | undefined
          if (steward?.routeDirectTicket !== undefined) {
            await steward.routeDirectTicket(minted.id)
          } else {
            await this.startTicket(minted.id)
          }
        }
      }
      return
    }
    const ticket = this.board.ticketRecord(record.ticketId)
    if (ticket === undefined) return
    if (isOwnerCloseAttention(record)) {
      if (isOwnerCloseConfirmation(answer)) {
        await this.finishOrPatchTicket(ticket.id, now, 'accepted by human')
        return
      }
      const wasEnded = ticket.state === 'ended'
      if (wasEnded) {
        await this.board.reopenStageTicket?.(ticket.id, { reason: answer, author: 'user' })
      }
      const opinion = answer.replace(/^rejected:\s*/i, '').trim() || answer.trim()
      try {
        if (ticket.ownerSessionId === undefined) {
          await this.startTicket(ticket.id, `用户退回验收：${opinion}`)
        } else {
          await this.continueOwnerSession(ticket.id, `用户退回验收：${opinion}`)
        }
      } catch (error) {
        if (wasEnded) await this.board.patchTicket(ticket.id, { state: 'ended' }).catch(() => {})
        throw error
      }
      return
    }
    if (isEscalationAttention(record)) {
      if (classifyConfirmationAnswer(answer) === 'confirm') {
        await settlePendingEscalationAttentions(this.board.attentionStore(), ticket.id, answer, now)
        await this.finishOrPatchTicket(ticket.id, now, 'accepted by human')
        return
      }
      const opinion = answer.replace(/^rejected:\s*/, '').trim()
      if (opinion !== '') {
        await settlePendingEscalationAttentions(this.board.attentionStore(), ticket.id, answer, now)
        const reviewStore = this.board.reviewStore?.()
        if (reviewStore !== undefined) {
          await recordReview(reviewStore, {
            ticketId: ticket.id,
            dispatchId: '',
            verdict: 'rework',
            feedback: opinion,
            origin: 'human',
          }, now)
        }
        if (ticket.state === 'ended') {
          await this.board.reopenStageTicket?.(ticket.id, { reason: opinion, author: 'user' })
        }
      }
    }
    if (ticket.ownerSessionId === undefined) {
      await this.startTicket(ticket.id, `用户回答：${answer}`)
      return
    }
    await this.continueOwnerSession(ticket.id, `用户回答：${answer}`)
  }

  private async finishOrPatchTicket(ticketId: string, now: number, reason: string): Promise<void> {
    if (this.board.finishTicket !== undefined) {
      await this.board.finishTicket(ticketId, now, { reason })
      return
    }
    await this.board.patchTicket(ticketId, { state: 'ended' })
  }

  async answerTicketAttention(attentionId: string, answer: string): Promise<void> {
    await this.answerAttentionWithOrigin({ attentionId, answer }, 'web')
  }

  async abortTicket(ticketId: string, reason?: string, options?: { readonly skipAwaitDriving?: boolean }): Promise<void> {
    this.abortedTickets.add(ticketId)
    this.lastAssistantBody.delete(ticketId)
    const existingTicket = this.board.ticketRecord(ticketId)
    const existingSessionId = (existingTicket?.ownerSessionId ?? ownerSessionIdOf(ticketId)) as SessionId
    for (const [attentionId, ownerTicketId] of this.parkedApprovalTickets.entries()) {
      if (ownerTicketId !== ticketId) continue
      const resolve = this.parkedApprovals.get(attentionId)
      this.parkedApprovals.delete(attentionId)
      this.parkedApprovalTickets.delete(attentionId)
      resolve?.(reason?.trim() ? `rejected: ${reason.trim()}` : 'rejected: closed by user')
    }
    const writeClosedState = async (ticket: TicketRecord | undefined, sessionId: SessionId): Promise<void> => {
      if (ticket === undefined) return
      const scratchDir = this.scratchDirOf(ticket)
      await this.enqueueStateWrite(scratchDir, async () => {
        const current = await ownerRecordOf(scratchDir, ticket.id)
        await putOwnerRecord(scratchDir, {
          ticketId: ticket.id,
          sessionId: (current?.sessionId ?? sessionId) as string,
          flowId: ticket.playbookId ?? current?.flowId ?? 'code-dev',
          phase: 'closed',
          ...(current?.currentStep === undefined ? {} : { currentStep: current.currentStep }),
          startedAt: current?.startedAt ?? Date.now(),
          updatedAt: Date.now(),
          turnCount: current?.turnCount ?? 0,
          ...(reason?.trim() ? { lastError: `closed: ${reason.trim()}` } : {}),
        })
      }).catch(error => {
        if (!this.disposed) this.ctx.logger?.warn('dsh-manager: owner abort state write failed for %s: %s', ticketId, String(error))
      })
    }
    if (this.finishingFromTurn.has(ticketId)) {
      await writeClosedState(existingTicket, existingSessionId)
      this.track(this.teardownAfterTurn(ticketId, existingSessionId, reason))
      return
    }
    await this.disposeLiveSession(existingSessionId, reason, true)
    const runCleanup = async (): Promise<void> => {
      const ticket = this.board.ticketRecord(ticketId)
      const sessionId = (ticket?.ownerSessionId ?? ownerSessionIdOf(ticketId)) as SessionId
      await this.disposeLiveSession(sessionId, reason, false)
      if (!options?.skipAwaitDriving) {
        const inflight = this.driving.get(ticketId)
        if (inflight !== undefined) await inflight.catch(() => {})
      }
      await writeClosedState(ticket, sessionId)
    }
    if (options?.skipAwaitDriving) {
      await runCleanup()
    } else {
      await this.enqueueKeyed(this.lifecycleLocks, ticketId, runCleanup)
    }
  }

  async resetReopenedPhase(ticket: TicketRecord): Promise<void> {
    this.abortedTickets.delete(ticket.id)
    const scratchDir = this.scratchDirOf(ticket)
    await this.enqueueStateWrite(scratchDir, async () => {
      const current = await ownerRecordOf(scratchDir, ticket.id)
      if (current === undefined || current.phase !== 'closed') return
      await putOwnerRecord(scratchDir, {
        ...current,
        phase: 'idle',
        updatedAt: Date.now(),
      })
    }).catch(error => {
      if (!this.disposed) this.ctx.logger?.warn('dsh-manager: failed to reset reopened owner phase for %s: %s', ticket.id, String(error))
    })
  }

  private queryContext(): OwnerQueryContext {
    return {
      ticketRecord: id => this.board.ticketRecord(id),
      ticketRecords: () => this.board.ticketRecords(),
      ...(this.board.ticketView === undefined ? {} : { ticketView: id => this.board.ticketView!(id) }),
      ...(this.board.ticketLinks === undefined ? {} : { ticketLinks: id => this.board.ticketLinks!(id) }),
      attentionStore: () => this.board.attentionStore(),
      ...(this.board.dispatchStore === undefined ? {} : { dispatchStore: () => this.board.dispatchStore!() }),
      ...(this.board.timelineStore === undefined ? {} : { timelineStore: () => this.board.timelineStore!() }),
      flowById: flowId => this.flowById(flowId),
      resolveSpec: ticket => this.resolveSpec(ticket),
      getLiveSession: sessionId => this.ctx.sessions.get(sessionId),
      sessionQuery: () => this.sessionQueryService(),
      workspaceChanges: () => this.workspaceChangesService(),
      subprocess: () => this.subprocessService(),
      appendTimeline: (ticketId, kind, author, code, body, sessionId, extra) =>
        this.appendTimeline(ticketId, kind, author, code, body, sessionId, extra),
    }
  }

  @Remote
  async ticketDetail(rawInput: TicketDetailInput): Promise<TicketDetailView> {
    return await buildTicketDetailView(this.queryContext(), ticketDetailInputSchema.parse(rawInput))
  }

  @Remote
  async flowTimeline(rawInput: TicketDetailInput): Promise<FlowTimelineView | undefined> {
    return await buildFlowTimelineView(this.queryContext(), ticketDetailInputSchema.parse(rawInput))
  }

  @Remote
  async ticketChangeDiff(rawInput: TicketChangeDiffInput): Promise<{ readonly diff?: FileDiffView }> {
    return await readTicketChangeDiff(this.queryContext(), ticketChangeDiffInputSchema.parse(rawInput))
  }

  @Remote
  async ticketWorktree(rawInput: TicketDetailInput): Promise<{ readonly worktree?: WorktreeInspectionView }> {
    return await inspectTicketWorktreeView(this.queryContext(), ticketDetailInputSchema.parse(rawInput))
  }

  @Remote
  async ticketWorktreeRemove(rawInput: TicketDetailInput): Promise<{ readonly removed: boolean }> {
    return await removeTicketWorktreeView(this.queryContext(), ticketDetailInputSchema.parse(rawInput))
  }

  async cleanupWorktreeOnEnd(ticketId: string): Promise<{ readonly removed: boolean; readonly keptBecause?: string }> {
    const ticket = this.board.ticketRecord(ticketId)
    const activeRun = this.driving.has(ticketId)
    return await cleanupTicketWorktreeOnEnd({
      subprocess: this.subprocessService(),
      ticket,
      activeRun,
    })
  }

  private async recover(ticket: TicketRecord): Promise<void> {
    try {
      await this.enqueueKeyed(this.lifecycleLocks, ticket.id, async () => {
        if (this.isTicketHalted(ticket.id)) return
        const prepared = await this.ensureAgent(ticket)
        if (prepared === undefined || this.isTicketHalted(ticket.id)) return
        await this.writePhase(ticket, prepared.scratchDir, 'interrupted', '进程重启：owner turn 未完成')
        prepared.agent.followup(createUserMessage({
          content: [{ type: 'text', text: interruptedNotice('进程重启，上一次 owner turn 未完成') }],
          source: { kind: 'user' },
        }))
        this.track(this.drive(ticket, prepared.agent, prepared.sessionId, prepared.scratchDir))
      })
    } catch (error) {
      this.ctx.logger?.warn('dsh-manager: owner recovery failed for %s: %s', ticket.id, error instanceof Error ? error.message : String(error))
    }
  }

  private requireTicket(ticketId: string): TicketRecord {
    const ticket = this.board.ticketRecord(ticketId)
    if (ticket === undefined) throw new Error(`dsh-manager: ticket ${ticketId} does not exist`)
    return ticket
  }

  private optionalFlowOf(ticket: TicketRecord): FlowDef | undefined {
    const flowId = ticket.playbookId?.trim()
    if (flowId === undefined || flowId === '') return undefined
    return this.flowById(flowId)
  }

  private flowById(flowId: string): FlowDef | undefined {
    try {
      return this.flows.require(flowId)
    } catch {
      return undefined
    }
  }

  private scratchDirOf(ticket: TicketRecord): string {
    const basePath = this.workspaceOf(ticket)?.path ?? this.board.flowsRoot?.() ?? this.workingDirOf(ticket)
    return resolveTicketScratchDir(ticket, { basePath })
  }

  private workspaceOf(ticket: TicketRecord): OwnerWorkspace | undefined {
    const projectId = ticket.projectId
    if (projectId === undefined || projectId === '') return undefined
    const registry = this.ctx.get('workspaceRegistry') as { get?(id: string): OwnerWorkspace | undefined } | undefined
    const workspace = registry?.get?.(projectId)
    if (workspace === undefined) return undefined
    return workspace.path === '' ? undefined : workspace
  }

  private workingDirectoryService(): { set?(agent: Agent, path: string): Promise<string> } | undefined {
    return this.ctx.get('workingDirectory') as { set?(agent: Agent, path: string): Promise<string> } | undefined
  }

  private subprocessService(): SubprocessRuntime | undefined {
    return this.ctx.get('subprocess') as SubprocessRuntime | undefined
  }

  private sessionQueryService(): SessionQueryReadPort | undefined {
    return this.ctx.get('sessionQuery') as SessionQueryReadPort | undefined
  }

  private workspaceChangesService(): (WorkspaceChangesSummaryPort & {
    diff?(sessionId: SessionId, seq: number, index: number, signal?: AbortSignal): Promise<unknown>
  }) | undefined {
    return this.ctx.get('workspaceChanges') as (WorkspaceChangesSummaryPort & {
      diff?(sessionId: SessionId, seq: number, index: number, signal?: AbortSignal): Promise<unknown>
    }) | undefined
  }

  private resolveSpec(ticket: TicketRecord): ResolvedTicketWorktreeSpec {
    return resolveTicketWorktreeSpec(ticket, {
      mappedRoot: this.workspaceOf(ticket)?.path,
      fallbackRepoRoot: this.board.flowsRoot?.(),
    })
  }

  private workingDirOf(ticket: TicketRecord): string {
    const planned = ticket.worktree?.path
    if (planned !== undefined && existsSync(planned)) return realpathSync(planned)
    if (ticket.worktree?.repoRoot !== undefined && existsSync(ticket.worktree.repoRoot)) return realpathSync(ticket.worktree.repoRoot)
    const workspacePath = this.workspaceOf(ticket)?.path
    if (workspacePath !== undefined && existsSync(workspacePath)) return realpathSync(workspacePath)
    const flowsRoot = this.board.flowsRoot?.()
    if (flowsRoot !== undefined && existsSync(flowsRoot)) return realpathSync(flowsRoot)
    return process.cwd()
  }

  private shouldPrepareWorktree(ticket: TicketRecord, flow: FlowDef | undefined): boolean {
    if (ticket.workspaceMode === 'none' || ticket.workspaceMode === 'in-place') return false
    if (ticket.worktree?.mode === 'none' || ticket.worktree?.mode === 'in-place') return false
    if (flow !== undefined) {
      if (flow.workspaceMode === 'none' || flow.workspaceMode === 'in-place') return false
      if (flow.requiresVerdict === false && ticket.workspaceMode !== 'worktree' && flow.workspaceMode !== 'worktree') {
        return false
      }
      return true
    }
    if (ticket.workspaceMode === 'worktree' || ticket.worktree?.mode === 'worktree') return true
    return !isReadOnlyTicketIntent(ticket)
  }

  private async prepareWorktreeIfNeeded(ticket: TicketRecord, flow: FlowDef | undefined): Promise<TicketRecord> {
    if (ticket.worktree?.path !== undefined && existsSync(ticket.worktree.path)) return ticket
    if (!this.shouldPrepareWorktree(ticket, flow)) return ticket
    const subprocess = this.subprocessService()
    if (subprocess === undefined) return ticket
    const spec = this.resolveSpec(ticket)
    if (spec.mode !== 'worktree' || spec.repoRoot === undefined || spec.targetRepoError !== undefined) return ticket
    try {
      const wtPath = await ensureTicketWorktree(subprocess, spec.repoRoot, spec.rootTicketId, {
        branch: spec.branch,
        baseBranch: spec.baseBranch,
        ...(spec.path === undefined ? {} : { path: spec.path }),
        onWarn: message => { this.ctx.logger?.warn('dsh-manager: owner worktree warn for %s: %s', ticket.id, message) },
      })
      const updated = await this.board.updateWorktreePlan?.(spec.rootTicketId, {
        mode: 'worktree',
        repoRoot: spec.repoRoot,
        baseBranch: spec.baseBranch,
        branch: spec.branch,
        ...(spec.mergeTarget === undefined ? {} : { mergeTarget: spec.mergeTarget }),
        path: wtPath,
      })
      return updated ?? this.board.ticketRecord(ticket.id) ?? ticket
    } catch (error) {
      this.ctx.logger?.warn('dsh-manager: owner worktree setup failed for %s: %s', ticket.id, String(error))
      return ticket
    }
  }

  private hostLiveAgent(sessionId: SessionId): Agent | undefined {
    return (this.ctx.agents as { get?(id: SessionId): Agent | undefined } | undefined)?.get?.(sessionId)
  }

  private ensureOwnerTools(agent: Agent, ticket: TicketRecord, cwd: string): void {
    const agentCtx = (agent as { ctx?: Context & { tools?: { get?(name: string, scope: Agent): unknown; register(tool: unknown): () => void } } }).ctx
    if (agentCtx === undefined) return
    const tools = agentCtx.tools
    if (tools === undefined) return
    try {
      agentCtx.fiber?.assertActive?.()
      if (tools.get?.('ask_user', agent) === undefined) tools.register(this.askTool(ticket))
      if (tools.get?.('select_playbook', agent) === undefined) tools.register(this.selectPlaybookTool(ticket))
      if (tools.get?.('finish_ticket', agent) === undefined) tools.register(this.finishTool(ticket))
      if (tools.get?.('check_branch_rebase', agent) === undefined) {
        const landing = this.landingContext(ticket, cwd)
        registerOwnerLandingTools(agentCtx, landing)
        installOwnerApprovalGate(agentCtx, landing)
      }
    } catch (error) {
      this.ctx.logger?.warn('dsh-manager: failed to ensure owner tools on %s: %s', ticket.id, String(error))
    }
  }

  private landingContext(ticket: TicketRecord, cwd: string) {
    const channel = (this.ctx as unknown as { get?(name: string): OwnerChannelPort | undefined }).get?.('dshManagerChannel')
    return {
      ticket,
      cwd,
      spec: this.resolveSpec(ticket),
      subprocess: this.subprocessService(),
      channel,
      attentionStore: () => this.board.attentionStore(),
      notify: (attention: AttentionRecord) => this.notify(attention),
      parkedApprovals: this.parkedApprovals,
      parkedApprovalTickets: this.parkedApprovalTickets,
    }
  }

  private async configureLiveAgent(
    agent: Agent,
    ticket: TicketRecord,
    sessionId: SessionId,
    scratchDir: string,
    cwd: string,
    sessionMetaCwd: string,
    workspace: OwnerWorkspace | undefined,
    workingDirectory: { set?(agent: Agent, path: string): Promise<string> } | undefined,
  ): Promise<void> {
    const session = this.ctx.sessions.get(sessionId)
    if (session !== undefined) {
      setApprovalPolicy(session, 'never')
      setSandboxMode(session, 'workspace-write')
      this.grantRoot(sessionId, cwd)
      this.grantRoot(sessionId, scratchDir)
    }
    this.titleSession(session, ticket)
    if (workspace !== undefined && sessionMetaCwd === workspace.path && typeof workspace.attachSession === 'function') {
      await workspace.attachSession(sessionId).catch(error => {
        this.ctx.logger?.warn('dsh-manager: failed to attach owner session %s to workspace %s: %s', sessionId, workspace.id, String(error))
      })
    }
    if (workingDirectory?.set !== undefined && cwd !== sessionMetaCwd) {
      await workingDirectory.set(agent, cwd).catch(error => {
        this.ctx.logger?.warn('dsh-manager: failed to switch owner working directory to %s: %s', cwd, String(error))
      })
    }
  }

  private async adoptHostLiveAgent(
    hostLive: Agent,
    ticket: TicketRecord,
    sessionId: SessionId,
    scratchDir: string,
    cwd: string,
    workspace: OwnerWorkspace | undefined,
    workingDirectory: { set?(agent: Agent, path: string): Promise<string> } | undefined,
    deferBoardRunning: boolean,
  ): Promise<{ readonly agent: Agent; readonly sessionId: SessionId; readonly scratchDir: string; readonly cwd: string } | undefined> {
    this.ensureOwnerTools(hostLive, ticket, cwd)
    const sessionCwd = (this.ctx.sessions.get(sessionId) as { header?: { cwd?: string } } | undefined)?.header?.cwd
    const sessionMetaCwd = sessionCwd ?? workspace?.path ?? cwd
    if (!this.configuredHostAgents.has(hostLive)) {
      this.configuredHostAgents.add(hostLive)
      await this.configureLiveAgent(hostLive, ticket, sessionId, scratchDir, cwd, sessionMetaCwd, workspace, workingDirectory)
    } else if (workingDirectory?.set !== undefined && sessionCwd !== cwd) {
      await workingDirectory.set(hostLive, cwd).catch(error => {
        this.ctx.logger?.warn('dsh-manager: failed to switch owner working directory to %s: %s', cwd, String(error))
      })
    }
    if (this.isTicketHalted(ticket.id)) return undefined
    if (!deferBoardRunning) {
      await this.board.patchTicket(ticket.id, { ownerSessionId: sessionId as string, state: 'running' })
    }
    return { agent: hostLive, sessionId, scratchDir, cwd }
  }

  private async ensureAgent(
    ticket: TicketRecord,
    options?: { readonly deferBoardRunning?: boolean },
  ): Promise<{ readonly agent: Agent; readonly sessionId: SessionId; readonly scratchDir: string; readonly cwd: string } | undefined> {
    const scratchDir = this.scratchDirOf(ticket)
    const cwd = this.workingDirOf(ticket)
    const sessionId = (ticket.ownerSessionId ?? ownerSessionIdOf(ticket.id)) as SessionId
    const deferBoardRunning = options?.deferBoardRunning === true
    const existing = this.live.get(sessionId)
    if (existing !== undefined) return { agent: existing.agent, sessionId, scratchDir, cwd }
    const agentOptions = resolveAgentModelOptions(this.ctx, this.configLayer())
    const setup = this.makeSetup(ticket, sessionId, cwd)
    const workspace = this.workspaceOf(ticket)
    const workingDirectory = this.workingDirectoryService()
    const hostLive = this.hostLiveAgent(sessionId)
    if (hostLive !== undefined) {
      return await this.adoptHostLiveAgent(hostLive, ticket, sessionId, scratchDir, cwd, workspace, workingDirectory, deferBoardRunning)
    }
    const sessionMetaCwd = ownerSessionAnchor({
      cwd,
      ...(workspace === undefined ? {} : { workspacePath: workspace.path }),
      canSwitchWorkingDirectory: workingDirectory?.set !== undefined,
    })
    let handle: AgentHandle | undefined
    try {
      handle = await this.ctx.agents.resume({ resumeSessionId: sessionId, agentOptions, setup })
    } catch (error) {
      const racedLive = this.hostLiveAgent(sessionId)
      if (racedLive !== undefined) {
        return await this.adoptHostLiveAgent(racedLive, ticket, sessionId, scratchDir, cwd, workspace, workingDirectory, deferBoardRunning)
      }
      if (!isSessionNotFoundError(error)) throw error
      handle = await this.ctx.agents.create({ sessionId, agentOptions, meta: { cwd: sessionMetaCwd }, setup })
    }
    if (this.isTicketHalted(ticket.id)) {
      await handle.dispose().catch(() => {})
      return undefined
    }
    this.live.set(sessionId, handle)
    this.ctx.effect(() => async () => {
      this.live.delete(sessionId)
      await this.drainSubagentDescendants([handle.agent])
      await handle.dispose().catch(error => {
        if (!this.disposed) this.ctx.logger?.warn('dsh-manager: owner dispose failed for %s: %s', String(sessionId), String(error))
      })
    }, `dsh-manager: dispose owner session ${sessionId}`)
    await this.configureLiveAgent(handle.agent, ticket, sessionId, scratchDir, cwd, sessionMetaCwd, workspace, workingDirectory)
    if (this.isTicketHalted(ticket.id)) {
      this.live.delete(sessionId)
      await handle.dispose().catch(() => {})
      return undefined
    }
    if (!deferBoardRunning) {
      await this.board.patchTicket(ticket.id, { ownerSessionId: sessionId as string, state: 'running' })
    }
    return { agent: handle.agent, sessionId, scratchDir, cwd }
  }

  private grantRoot(sessionId: SessionId, dir: string): void {
    const session = this.ctx.sessions.get(sessionId)
    if (session === undefined || !existsSync(dir)) return
    try {
      const dispose = this.ctx.sandboxPolicy.registerWritableRoot(session, realpathSync(dir))
      this.ctx.effect(() => dispose, `dsh-manager: owner writable root ${dir}`)
    } catch {
    }
  }

  private titleSession(session: ReturnType<Context['sessions']['get']>, ticket: TicketRecord): void {
    if (session === undefined) return
    const title = ownerSessionTitleOf(ticket.id, ticket.title)
    const sessionTitle = (this.ctx as unknown as { get?(name: string): unknown }).get?.('sessionTitle') as
      | { rename?(target: unknown, title: string): unknown }
      | undefined
    try {
      if (sessionTitle?.rename !== undefined) sessionTitle.rename(session, title)
      else (session as unknown as { append(type: string, data: unknown): unknown }).append('session/title', {
        title,
        messageSeqs: [],
        source: { kind: 'user' },
      })
    } catch {
    }
  }

  private makeSetup(ticket: TicketRecord, sessionId: SessionId, cwd: string): (agentCtx: Context) => Promise<void> {
    const self = this
    return async (agentCtx: Context): Promise<void> => {
      await self.ctx.agentPresets.mount(agentCtx, OWNER_PRESET_ID)
      agentCtx.tools.register(self.askTool(ticket))
      agentCtx.tools.register(self.selectPlaybookTool(ticket))
      agentCtx.tools.register(self.finishTool(ticket))
      const landing = self.landingContext(ticket, cwd)
      registerOwnerLandingTools(agentCtx, landing)
      installOwnerApprovalGate(agentCtx, landing)
      void sessionId
    }
  }

  private askTool(ticket: TicketRecord) {
    const self = this
    return defineTool({
      name: 'ask_user',
      description: 'Ask the human when the work needs their decision or confirmation; the answer arrives as your next message.',
      parameters: {
        question: { type: 'string', required: true, description: 'The question, in one or two sentences.' },
        details: { type: 'string', required: true, description: 'Background that helps the human answer; empty string when there is none.' },
      },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { attentionId: { type: 'string' } } },
        render: (_args, value) => [{ type: 'text', text: `asked: ${String(value.attentionId)}` }],
      },
      async execute(args) {
        const attention = await askAttention(self.board.attentionStore(), {
          ticketId: ticket.id,
          dispatchId: '',
          question: args.question,
          ...(args.details === '' ? {} : { details: args.details }),
        }, Date.now())
        await self.notify(attention)
        await self.writePhase(ticket, self.scratchDirOf(ticket), 'awaiting_human')
        return { attentionId: attention.id }
      },
    })
  }

  private selectPlaybookTool(ticket: TicketRecord) {
    const self = this
    return defineTool({
      name: 'select_playbook',
      description: 'Bind this ticket to one playbook from the seed catalog and receive its full body to follow.',
      parameters: {
        flowId: { type: 'string', required: true, description: 'The playbook id listed in the seed catalog.' },
        rationale: { type: 'string', required: true, description: 'Why this playbook fits the ticket.' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            flowId: { type: 'string' },
            name: { type: 'string' },
            body: { type: 'string' },
          },
        },
        render: (_args, value) => [{ type: 'text', text: `playbook ${String(value.flowId)} "${String(value.name)}"\n\n${String(value.body)}` }],
      },
      async execute(args) {
        const flow = self.flows.require(args.flowId)
        if (!flow.enabled) throw new Error(`playbook ${flow.id} is disabled`)
        const steward = self.ctx.get('dshManagerSteward') as { bindPlaybook?(ticketId: string, flowId: string): Promise<void> } | undefined
        if (steward?.bindPlaybook !== undefined) {
          await steward.bindPlaybook(ticket.id, flow.id)
        } else {
          await self.board.patchTicket(ticket.id, { playbookId: flow.id })
        }
        const latest = await self.prepareWorktreeIfNeeded(self.requireTicket(ticket.id), flow)
        const nextPath = latest.worktree?.path
        if (nextPath !== undefined && existsSync(nextPath)) {
          const sessionId = (latest.ownerSessionId ?? ownerSessionIdOf(latest.id)) as SessionId
          self.grantRoot(sessionId, nextPath)
          const liveAgent = self.live.get(sessionId)?.agent ?? self.hostLiveAgent(sessionId)
          if (liveAgent !== undefined) {
            await self.workingDirectoryService()?.set?.(liveAgent, nextPath).catch(error => {
              if (!self.disposed) self.ctx.logger?.warn('dsh-manager: failed to switch owner working directory to %s: %s', nextPath, String(error))
            })
          }
        }
        await self.writePhase(latest, self.scratchDirOf(latest), 'running', undefined, `playbook：${flow.name}（${args.rationale}）`)
        return { flowId: flow.id, name: flow.name, body: flow.body }
      },
    })
  }

  async finishTicketFromOwner(ticketId: string, summary: string): Promise<{ readonly closed: boolean; readonly blockedReason?: string }> {
    let ticket = this.requireTicket(ticketId)
    if (ticket.playbookId === undefined) {
      const steward = this.ctx.get('dshManagerSteward') as { ensurePlaybook?(id: string): Promise<string | undefined> } | undefined
      await steward?.ensurePlaybook?.(ticketId).catch(error => {
        this.ctx.logger?.warn('dsh-manager: playbook fallback failed for %s: %s', ticketId, String(error))
      })
      ticket = this.requireTicket(ticketId)
    }
    const scratchDir = this.scratchDirOf(ticket)
    const flow = this.optionalFlowOf(ticket) ?? this.flowById('code-dev')
    const gate = await checkOwnerVerdictGate({ scratchDir, requiresVerdict: flow?.requiresVerdict })
    if (!gate.ok) {
      return { closed: false, blockedReason: gate.reason ?? 'verdict gate failed' }
    }
    const closed = effectiveClosePolicy(ticket, undefined) === 'auto'
    await this.appendTimeline(ticket.id, 'report', 'executor', 'ready', summary, ticket.ownerSessionId)
    await this.writePhase(ticket, scratchDir, 'closed', undefined, summary, undefined, closed && this.board.finishTicket !== undefined)
    if (closed) {
      this.finishingFromTurn.add(ticket.id)
      try {
        await this.board.finishTicket?.(ticket.id, Date.now(), { reason: summary })
      } finally {
        this.finishingFromTurn.delete(ticket.id)
      }
    } else {
      const attention = await askAttention(this.board.attentionStore(), {
        ticketId: ticket.id,
        dispatchId: '',
        kind: 'review',
        ref: OWNER_CLOSE_REF,
        question: OWNER_CLOSE_QUESTION,
        details: summary,
      }, Date.now())
      await this.notify(attention)
    }
    return { closed }
  }

  private finishTool(ticket: TicketRecord) {
    const self = this
    return defineTool({
      name: 'finish_ticket',
      description: 'Close the ticket when the work is complete and evidenced; the human closes it unless the ticket is auto-close.',
      parameters: {
        summary: { type: 'string', required: true, description: 'What changed, how it was proven, and what is left.' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            closed: { type: 'boolean' },
            blockedReason: { type: 'string' },
          },
        },
        render: (_args, value) => [{
          type: 'text',
          text: typeof value.blockedReason === 'string' && value.blockedReason !== ''
            ? `blocked: ${value.blockedReason}`
            : (value.closed ? 'ticket closed' : 'ticket awaiting acceptance'),
        }],
      },
      async execute(args) {
        return await self.finishTicketFromOwner(ticket.id, args.summary)
      },
    })
  }

  private async notify(attention: AttentionRecord): Promise<void> {
    if (attention.kind === 'approval') {
      this.parkedApprovalTickets.set(attention.id, attention.ticketId)
    }
    await this.notifications?.notify({
      id: attention.id,
      kind: 'attention',
      attentionId: attention.id,
      ticketId: attention.ticketId,
      title: attention.question,
      at: attention.createdAt,
      ...(attention.details === undefined ? {} : { details: attention.details }),
      ...(attention.kind === undefined ? {} : { attentionKind: attention.kind }),
    }).catch(error => {
      if (!this.disposed) this.ctx.logger?.warn('dsh-manager: owner notification failed for %s: %s', attention.id, String(error))
    })
  }

  private async drive(ticket: TicketRecord, agent: Agent, sessionId: SessionId, scratchDir: string): Promise<void> {
    if (this.disposed) return
    const inflight = this.driving.get(ticket.id)
    if (inflight !== undefined) {
      await inflight.catch(() => {})
      return
    }
    const task = (async () => {
      await agent.whenIdle()
      if (this.isTicketHalted(ticket.id)) return
      const currentOwner = await ownerRecordOf(scratchDir, ticket.id)
      if (currentOwner?.phase === 'closed') return
      const session = this.ctx.sessions.get(sessionId)
      const events = await readSessionEventsForInspection(this.sessionQueryService(), session, sessionId)
      const lastTurnEnd = events.findLast((event: SessionEvent) => event.type === 'turn/end')
      const reason = lastTurnEnd?.data.reason
      if (reason !== undefined && reason.kind !== 'completed' && reason.kind !== 'forked') {
        const detail = reason.kind === 'error' ? reason.error.message : `owner turn ${reason.kind}`
        await this.writePhase(ticket, scratchDir, 'interrupted', detail)
        return
      }
      const pending = this.board.attentionStore().listAttentions().some(att => att.ticketId === ticket.id && att.status === 'pending')
      await this.writePhase(ticket, scratchDir, pending ? 'awaiting_human' : 'awaiting_children', undefined, undefined, this.lastChildOf(session))
    })()
    this.driving.set(ticket.id, task)
    try {
      await task
    } finally {
      this.driving.delete(ticket.id)
    }
  }

  private lastChildOf(session: Session | undefined): string | undefined {
    if (session === undefined) return undefined
    // oxlint-disable-next-line typescript/no-deprecated -- Synchronous fallback for live child catalog metadata.
    const start = session.snapshotEvents().findLast((event: SessionEvent) => (event.type as string) === 'subagent/catalog')
    const data = start?.data as { readonly name?: string } | undefined
    return data?.name
  }

  private enqueueStateWrite<T>(scratchDir: string, task: () => Promise<T>): Promise<T> {
    return this.enqueueKeyed(this.stateLocks, scratchDir, task)
  }

  private async writePhaseRecord(
    ticket: TicketRecord,
    scratchDir: string,
    phase: OwnerPhase,
    error?: string,
    currentStep?: string,
    skipBoardPatch = false,
  ): Promise<TicketRecord> {
    const head = this.board.ticketRecord(ticket.id) ?? ticket
    if (head.state === 'ended' || (phase !== 'closed' && this.isTicketHalted(head.id))) {
      return head
    }
    const current = await ownerRecordOf(scratchDir, ticket.id)
    const record: OwnerRecord = {
      ticketId: ticket.id,
      sessionId: (current?.sessionId ?? head.ownerSessionId ?? ownerSessionIdOf(ticket.id)) as string,
      flowId: head.playbookId ?? 'code-dev',
      phase,
      ...((currentStep ?? current?.currentStep) === undefined ? {} : { currentStep: (currentStep ?? current?.currentStep) as string }),
      startedAt: current?.startedAt ?? Date.now(),
      updatedAt: Date.now(),
      turnCount: (current?.turnCount ?? 0) + (phase === 'running' ? 1 : 0),
      ...(error === undefined ? {} : { lastError: error }),
    }
    await putOwnerRecord(scratchDir, record)
    if (!skipBoardPatch) {
      const latestHead = this.board.ticketRecord(ticket.id) ?? head
      if (latestHead.state === 'ended' || (phase !== 'closed' && this.isTicketHalted(latestHead.id))) {
        return latestHead
      }
      const state = phase === 'closed'
        ? (effectiveClosePolicy(latestHead, undefined) === 'auto' ? 'ended' : 'attention')
        : phase === 'awaiting_human' || phase === 'interrupted'
          ? 'attention'
          : 'running'
      await this.board.patchTicket(latestHead.id, { state }).catch(patchError => {
        if (!this.disposed) this.ctx.logger?.warn('dsh-manager: owner patchTicket failed for %s: %s', latestHead.id, String(patchError))
      })
    }
    return head
  }

  private async writePhase(
    ticket: TicketRecord,
    scratchDir: string,
    phase: OwnerPhase,
    error?: string,
    summary?: string,
    currentStep?: string,
    skipBoardPatch = false,
  ): Promise<void> {
    const latest = await this.enqueueStateWrite(scratchDir, () =>
      this.writePhaseRecord(ticket, scratchDir, phase, error, currentStep, skipBoardPatch),
    )
    if (summary !== undefined && phase === 'closed') {
      this.ctx.logger?.info('dsh-manager: ticket %s finished: %s', latest.id, summary)
    }
  }

  private async appendTimeline(
    ticketId: string,
    kind: 'instruction' | 'report' | 'system' | 'artifact',
    author: 'user' | 'executor' | 'system',
    code: string,
    body: string,
    sessionId?: string,
    extra?: {
      readonly id?: string
      readonly turnId?: string
      readonly turn?: number
      readonly activity?: TimelineActivity
      readonly backfilled?: boolean
    },
  ): Promise<void> {
    const store = this.board.timelineStore?.()
    if (store === undefined) return
    try {
      await appendTimelineEvent(store, {
        ticketId,
        kind,
        author,
        code,
        body,
        at: Date.now(),
        ...(sessionId === undefined ? {} : { sessionId }),
        ...(extra?.id === undefined ? {} : { id: extra.id }),
        ...(extra?.turnId === undefined ? {} : { turnId: extra.turnId }),
        ...(extra?.turn === undefined ? {} : { turn: extra.turn }),
        ...(extra?.activity === undefined ? {} : { activity: extra.activity }),
        ...(extra?.backfilled === undefined ? {} : { backfilled: extra.backfilled }),
      })
    } catch (error) {
      this.ctx.logger?.warn('dsh-manager: owner timeline append failed for %s: %s', ticketId, error instanceof Error ? error.message : String(error))
    }
  }
}
