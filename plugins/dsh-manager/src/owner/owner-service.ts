import { existsSync, realpathSync } from 'node:fs'
import { Service, type Context } from '@deepseek-ai/cordis'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { setApprovalPolicy } from '@deepseek-ai/dsh-user-approval'
import { setSandboxMode } from '@deepseek-ai/dsh-sandbox-policy'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import { resolveAgentModelOptions } from '../agent-model-options.ts'
import { askAttention, answerAttention, isOwnerCloseConfirmation, type AttentionRecord, type AttentionStorePort } from '../attention/attention-core.ts'
import type { TicketRecord, TicketWorktreePlan } from '../board-domain.ts'
import { resolveTicketScratchDir } from '../dispatch/scratch-artifacts.ts'
import { ensureTicketWorktree } from '../dispatch/worktree.ts'
import { resolveTicketWorktreeSpec } from '../dispatch/worktree-target.ts'
import type { FlowDef } from '../flow/flow-ir.ts'
import { appendTimelineEvent, type TimelineStorePort } from '../timeline/timeline-core.ts'
import { buildOwnerSeed, interruptedNotice } from './owner-prompt.ts'
import { checkOwnerVerdictGate, resolveOwnerContracts } from './owner-contracts.ts'
import { ownerRecordOf, putOwnerRecord } from './owner-state.ts'
import { OWNER_CLOSE_QUESTION, OWNER_CLOSE_REF, ownerSessionAnchor, ownerSessionIdOf, ownerSessionTitleOf, type OwnerPhase, type OwnerRecord } from './owner-types.ts'
import { effectiveClosePolicy } from '../review/close-policy.ts'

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
  patchTicket(id: string, patch: Partial<Pick<TicketRecord, 'ownerSessionId' | 'playbookId' | 'workspaceMode' | 'state'>>): Promise<TicketRecord | undefined>
  attentionStore(): AttentionStorePort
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
    readonly kind: 'attention'
    readonly attentionId: string
    readonly ticketId: string
    readonly title: string
    readonly at: number
    readonly attentionKind?: string
    readonly details?: string
  }): Promise<void>
}

export interface DshManagerOwnerDeps {
  readonly board: OwnerBoardPort
  readonly flows: OwnerFlowPort
  readonly notifications?: OwnerNotificationsPort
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

export class DshManagerOwner extends Service {
  static inject = ['agents', 'agentPresets', 'sessions', 'sandboxPolicy', 'dshManagerBoard', 'dshManagerFlow']
  private readonly live = new Map<string, AgentHandle>()
  private readonly runs = new Set<Promise<void>>()
  private readonly driving = new Map<string, Promise<void>>()
  private readonly abortedTickets = new Set<string>()
  private readonly lifecycleLocks = new Map<string, Promise<void>>()
  private readonly stateLocks = new Map<string, Promise<void>>()
  private readonly configuredHostAgents = new WeakSet<Agent>()
  private disposed = false

  constructor(ctx: Context) {
    super(ctx, 'dshManagerOwner')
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
    this.ctx.effect(() => async () => {
      this.disposed = true
      await Promise.allSettled([...this.runs])
      for (const handle of this.live.values()) await handle.dispose().catch(() => {})
      this.live.clear()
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

  async startTicket(ticketId: string): Promise<OwnerSessionView> {
    if (this.board.ticketRecord(ticketId)?.state !== 'ended') {
      this.abortedTickets.delete(ticketId)
    }
    return await this.enqueueKeyed(this.lifecycleLocks, ticketId, async () => {
      let ticket = this.requireTicket(ticketId)
      const fallbackSessionId = (ticket.ownerSessionId ?? ownerSessionIdOf(ticket.id)) as SessionId
      if (this.isTicketHalted(ticket.id)) {
        return { ticketId: ticket.id, sessionId: fallbackSessionId, phase: 'closed' }
      }
      const flow = this.optionalFlowOf(ticket)
      ticket = await this.prepareWorktreeIfNeeded(ticket, flow)
      if (this.isTicketHalted(ticket.id)) {
        return { ticketId: ticket.id, sessionId: fallbackSessionId, phase: 'closed' }
      }
      const prepared = await this.ensureAgent(ticket)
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
      await this.writePhase(ticket, prepared.scratchDir, 'running')
      await this.appendTimeline(ticket.id, 'system', 'system', 'owner-started', prepared.sessionId, prepared.sessionId)
      prepared.agent.followup(createUserMessage({ content: [{ type: 'text', text: seed.text }], source: { kind: 'user' } }))
      this.track(this.drive(ticket, prepared.agent, prepared.sessionId, prepared.scratchDir))
      return { ticketId: ticket.id, sessionId: prepared.sessionId, phase: 'running' }
    })
  }

  async continueTicket(ticketId: string, message: string): Promise<OwnerSessionView> {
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
      if (message.trim() !== '') {
        await this.appendTimeline(ticket.id, 'instruction', 'user', 'resumed', message.trim(), prepared.sessionId)
        prepared.agent.followup(createUserMessage({ content: [{ type: 'text', text: message }], source: { kind: 'user' } }))
        await this.writePhase(ticket, prepared.scratchDir, 'running')
        this.track(this.drive(ticket, prepared.agent, prepared.sessionId, prepared.scratchDir))
      }
      return { ticketId: ticket.id, sessionId: prepared.sessionId, phase: 'running' }
    })
  }

  async deliverAttentionAnswer(record: AttentionRecord, answer: string): Promise<void> {
    const ticket = this.board.ticketRecord(record.ticketId)
    if (ticket === undefined) return
    if (isOwnerCloseAttention(record)) {
      if (isOwnerCloseConfirmation(answer)) {
        if (this.board.finishTicket !== undefined) {
          await this.board.finishTicket(ticket.id, Date.now(), { reason: 'accepted by human' })
        } else {
          await this.board.patchTicket(ticket.id, { state: 'ended' })
        }
        return
      }
      const wasEnded = ticket.state === 'ended'
      if (wasEnded) {
        await this.board.reopenStageTicket?.(ticket.id, { reason: answer, author: 'user' })
      }
      const opinion = answer.replace(/^rejected:\s*/i, '').trim() || answer.trim()
      try {
        await this.continueTicket(ticket.id, `用户退回验收：${opinion}`)
      } catch (error) {
        if (wasEnded) await this.board.patchTicket(ticket.id, { state: 'ended' }).catch(() => {})
        throw error
      }
      return
    }
    await this.continueTicket(ticket.id, `用户回答：${answer}`)
  }

  async answerTicketAttention(attentionId: string, answer: string): Promise<void> {
    const previous = this.board.attentionStore().getAttention(attentionId)
    const record = await answerAttention(this.board.attentionStore(), attentionId, answer, Date.now())
    if (record === undefined) return
    try {
      await this.deliverAttentionAnswer(record, answer)
    } catch (error) {
      if (previous !== undefined && previous.status === 'pending') {
        const current = this.board.attentionStore().getAttention(record.id)
        if (current?.status === 'answered' && current.updatedAt === record.updatedAt) {
          await this.board.attentionStore().putAttention(previous).catch(() => {})
        }
      }
      throw error
    }
  }

  async abortTicket(ticketId: string, reason?: string): Promise<void> {
    this.abortedTickets.add(ticketId)
    const existingTicket = this.board.ticketRecord(ticketId)
    const existingSessionId = (existingTicket?.ownerSessionId ?? ownerSessionIdOf(ticketId)) as SessionId
    const liveHandle = this.live.get(existingSessionId)
    this.live.delete(existingSessionId)
    if (liveHandle !== undefined) {
      await liveHandle.dispose().catch(error => {
        if (!this.disposed) this.ctx.logger?.warn('dsh-manager: owner dispose failed for %s: %s', ticketId, String(error))
      })
    }
    await this.enqueueKeyed(this.lifecycleLocks, ticketId, async () => {
      const ticket = this.board.ticketRecord(ticketId)
      const sessionId = (ticket?.ownerSessionId ?? ownerSessionIdOf(ticketId)) as SessionId
      const handle = this.live.get(sessionId)
      this.live.delete(sessionId)
      if (handle !== undefined) {
        await handle.dispose().catch(error => {
          if (!this.disposed) this.ctx.logger?.warn('dsh-manager: owner dispose failed for %s: %s', ticketId, String(error))
        })
      }
      const inflight = this.driving.get(ticketId)
      if (inflight !== undefined) {
        await inflight.catch(() => {})
      }
      if (ticket !== undefined) {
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
    const subprocess = this.ctx.get('subprocess') as SubprocessRuntime | undefined
    if (subprocess === undefined) return ticket
    const mappedRoot = this.workspaceOf(ticket)?.path
    const fallbackRepoRoot = this.board.flowsRoot?.()
    const spec = resolveTicketWorktreeSpec(ticket, { mappedRoot, fallbackRepoRoot })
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

  private ensureOwnerTools(agent: Agent, ticket: TicketRecord): void {
    const agentCtx = (agent as { ctx?: Context & { tools?: { get?(name: string, scope: Agent): unknown; register(tool: unknown): () => void } } }).ctx
    if (agentCtx === undefined) return
    const tools = agentCtx.tools
    if (tools === undefined) return
    try {
      agentCtx.fiber?.assertActive?.()
      if (tools.get?.('ask_user', agent) === undefined) tools.register(this.askTool(ticket))
      if (tools.get?.('select_playbook', agent) === undefined) tools.register(this.selectPlaybookTool(ticket))
      if (tools.get?.('finish_ticket', agent) === undefined) tools.register(this.finishTool(ticket))
    } catch (error) {
      this.ctx.logger?.warn('dsh-manager: failed to ensure owner tools on %s: %s', ticket.id, String(error))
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
  ): Promise<{ readonly agent: Agent; readonly sessionId: SessionId; readonly scratchDir: string; readonly cwd: string } | undefined> {
    this.ensureOwnerTools(hostLive, ticket)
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
    await this.board.patchTicket(ticket.id, { ownerSessionId: sessionId as string, state: 'running' })
    return { agent: hostLive, sessionId, scratchDir, cwd }
  }

  private async ensureAgent(ticket: TicketRecord): Promise<{ readonly agent: Agent; readonly sessionId: SessionId; readonly scratchDir: string; readonly cwd: string } | undefined> {
    const scratchDir = this.scratchDirOf(ticket)
    const cwd = this.workingDirOf(ticket)
    const sessionId = (ticket.ownerSessionId ?? ownerSessionIdOf(ticket.id)) as SessionId
    const existing = this.live.get(sessionId)
    if (existing !== undefined) return { agent: existing.agent, sessionId, scratchDir, cwd }
    const agentOptions = resolveAgentModelOptions(this.ctx)
    const setup = this.makeSetup(ticket, sessionId)
    const workspace = this.workspaceOf(ticket)
    const workingDirectory = this.workingDirectoryService()
    const hostLive = this.hostLiveAgent(sessionId)
    if (hostLive !== undefined) {
      return await this.adoptHostLiveAgent(hostLive, ticket, sessionId, scratchDir, cwd, workspace, workingDirectory)
    }
    // Harness `workspace.attachSession` requires `header.cwd === workspace.path`.
    // Anchor a fresh owner session to the mapped workspace root and move the
    // agent into the ticket directory afterwards, so the session groups under
    // its project instead of "Ungrouped".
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
        return await this.adoptHostLiveAgent(racedLive, ticket, sessionId, scratchDir, cwd, workspace, workingDirectory)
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
      await handle.dispose().catch(() => {})
    }, `dsh-manager: dispose owner session ${sessionId}`)
    await this.configureLiveAgent(handle.agent, ticket, sessionId, scratchDir, cwd, sessionMetaCwd, workspace, workingDirectory)
    if (this.isTicketHalted(ticket.id)) {
      this.live.delete(sessionId)
      await handle.dispose().catch(() => {})
      return undefined
    }
    await this.board.patchTicket(ticket.id, { ownerSessionId: sessionId as string, state: 'running' })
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

  private makeSetup(ticket: TicketRecord, sessionId: SessionId): (agentCtx: Context) => Promise<void> {
    const self = this
    return async (agentCtx: Context): Promise<void> => {
      await self.ctx.agentPresets.mount(agentCtx, OWNER_PRESET_ID)
      agentCtx.tools.register(self.askTool(ticket))
      agentCtx.tools.register(self.selectPlaybookTool(ticket))
      agentCtx.tools.register(self.finishTool(ticket))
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
        if (steward?.bindPlaybook === undefined) throw new Error('dshManagerSteward is unavailable; cannot bind a playbook')
        await steward.bindPlaybook(ticket.id, flow.id)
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

  /**
   * Attempt to finish an owner ticket after verifying any required `verdict.md` gate.
   */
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
      await this.board.finishTicket?.(ticket.id, Date.now(), { reason: summary })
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
    await this.notifications?.notify({
      id: attention.id,
      kind: 'attention',
      attentionId: attention.id,
      ticketId: attention.ticketId,
      title: attention.question,
      at: attention.createdAt,
      ...(attention.details === undefined ? {} : { details: attention.details }),
      ...(attention.kind === undefined ? {} : { attentionKind: attention.kind }),
    }).catch(() => {})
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
      const lastTurnEnd = session?.snapshotEvents().findLast((event: SessionEvent) => event.type === 'turn/end')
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

  private lastChildOf(session: ReturnType<Context['sessions']['get']>): string | undefined {
    if (session === undefined) return undefined
    const start = session.snapshotEvents().findLast((event: SessionEvent) => (event.type as string) === 'subagent/catalog')
    const data = start?.data as { readonly name?: string } | undefined
    return data?.name
  }

  private enqueueStateWrite<T>(scratchDir: string, task: () => Promise<T>): Promise<T> {
    return this.enqueueKeyed(this.stateLocks, scratchDir, task)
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
    const latest = await this.enqueueStateWrite(scratchDir, async () => {
      const current = await ownerRecordOf(scratchDir, ticket.id)
      const head = this.board.ticketRecord(ticket.id) ?? ticket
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
      return head
    })
    if (!skipBoardPatch) {
      const state = phase === 'closed'
        ? (effectiveClosePolicy(latest, undefined) === 'auto' ? 'ended' : 'attention')
        : phase === 'awaiting_human' || phase === 'interrupted'
          ? 'attention'
          : 'running'
      await this.board.patchTicket(latest.id, { state }).catch(patchError => {
        if (!this.disposed) this.ctx.logger?.warn('dsh-manager: owner patchTicket failed for %s: %s', latest.id, String(patchError))
      })
    }
    if (summary !== undefined && phase === 'closed') {
      this.ctx.logger?.info('dsh-manager: ticket %s finished: %s', latest.id, summary)
    }
  }

  private async appendTimeline(
    ticketId: string,
    kind: 'instruction' | 'report' | 'system',
    author: 'user' | 'executor' | 'system',
    code: string,
    body: string,
    sessionId?: string,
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
      })
    } catch (error) {
      this.ctx.logger?.warn('dsh-manager: owner timeline append failed for %s: %s', ticketId, error instanceof Error ? error.message : String(error))
    }
  }
}
