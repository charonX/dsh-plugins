import { existsSync, realpathSync } from 'node:fs'
import { Service, type Context } from '@deepseek-ai/cordis'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { setApprovalPolicy } from '@deepseek-ai/dsh-user-approval'
import { setSandboxMode } from '@deepseek-ai/dsh-sandbox-policy'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import { resolveAgentModelOptions } from '../agent-model-options.ts'
import { askAttention, answerAttention, type AttentionRecord, type AttentionStorePort } from '../attention/attention-core.ts'
import type { TicketRecord } from '../board-domain.ts'
import { resolveTaskScratchDir } from '../dispatch/scratch-artifacts.ts'
import type { FlowDef } from '../flow/flow-ir.ts'
import { buildOwnerSeed, interruptedNotice } from './owner-prompt.ts'
import { checkOwnerVerdictGate, resolveOwnerContracts } from './owner-contracts.ts'
import { ownerRecordOf, putOwnerRecord } from './owner-state.ts'
import { ownerSessionAnchor, ownerSessionIdOf, ownerSessionTitleOf, type OwnerPhase, type OwnerRecord } from './owner-types.ts'
import { effectiveClosePolicy } from '../review/close-policy.ts'

const OWNER_PRESET_ID = 'dsh-manager-owner'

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

  async startTicket(ticketId: string): Promise<OwnerSessionView> {
    const ticket = this.requireTicket(ticketId)
    const prepared = await this.ensureAgent(ticket)
    const contracts = await resolveOwnerContracts(prepared.cwd)
    const flow = this.optionalFlowOf(ticket)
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
                baseBranch: ticket.worktree.baseBranch ?? 'test',
              },
              path: prepared.cwd,
            },
          }),
    })
    await this.writePhase(ticket, prepared.scratchDir, 'running')
    prepared.agent.followup(createUserMessage({ content: [{ type: 'text', text: seed.text }], source: { kind: 'user' } }))
    this.track(this.drive(ticket, prepared.agent, prepared.sessionId, prepared.scratchDir))
    return { ticketId: ticket.id, sessionId: prepared.sessionId, phase: 'running' }
  }

  async continueTicket(ticketId: string, message: string): Promise<OwnerSessionView> {
    const ticket = this.requireTicket(ticketId)
    const prepared = await this.ensureAgent(ticket)
    if (message.trim() !== '') {
      prepared.agent.followup(createUserMessage({ content: [{ type: 'text', text: message }], source: { kind: 'user' } }))
      await this.writePhase(ticket, prepared.scratchDir, 'running')
      this.track(this.drive(ticket, prepared.agent, prepared.sessionId, prepared.scratchDir))
    }
    return { ticketId: ticket.id, sessionId: prepared.sessionId, phase: 'running' }
  }

  async answerTicketAttention(attentionId: string, answer: string): Promise<void> {
    const record = await answerAttention(this.board.attentionStore(), attentionId, answer, Date.now())
    if (record === undefined) return
    const ticket = this.board.ticketRecord(record.ticketId)
    if (ticket === undefined) return
    await this.continueTicket(ticket.id, `用户回答：${answer}`)
  }

  private async recover(ticket: TicketRecord): Promise<void> {
    try {
      const prepared = await this.ensureAgent(ticket)
      await this.writePhase(ticket, prepared.scratchDir, 'interrupted', '进程重启：owner turn 未完成')
      prepared.agent.followup(createUserMessage({
        content: [{ type: 'text', text: interruptedNotice('进程重启，上一次 owner turn 未完成') }],
        source: { kind: 'user' },
      }))
      this.track(this.drive(ticket, prepared.agent, prepared.sessionId, prepared.scratchDir))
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
    const flowId = ticket.playbookId ?? 'code-dev'
    try {
      return this.flows.require(flowId)
    } catch {
      return undefined
    }
  }

  private scratchDirOf(ticket: TicketRecord): string {
    return resolveTaskScratchDir({
      rootTicketId: ticket.id,
      ...(ticket.scratchDir === undefined ? {} : { scratchDir: ticket.scratchDir }),
      ...(ticket.mandate?.scope === undefined ? {} : { scope: ticket.mandate.scope }),
      ...(ticket.acceptanceCriteria === undefined ? {} : { acceptanceCriteria: ticket.acceptanceCriteria }),
      basePath: this.workingDirOf(ticket),
    })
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
    return process.cwd()
  }

  private async ensureAgent(ticket: TicketRecord): Promise<{ readonly agent: Agent; readonly sessionId: SessionId; readonly scratchDir: string; readonly cwd: string }> {
    const scratchDir = this.scratchDirOf(ticket)
    const cwd = this.workingDirOf(ticket)
    const sessionId = (ticket.ownerSessionId ?? ownerSessionIdOf(ticket.id)) as SessionId
    const existing = this.live.get(sessionId)
    if (existing !== undefined) return { agent: existing.agent, sessionId, scratchDir, cwd }
    const agentOptions = resolveAgentModelOptions(this.ctx)
    const setup = this.makeSetup(ticket, sessionId)
    const workspace = this.workspaceOf(ticket)
    const workingDirectory = this.workingDirectoryService()
    // Harness `workspace.attachSession` requires `header.cwd === workspace.path`.
    // Anchor a fresh owner session to the mapped workspace root and move the
    // agent into the ticket directory afterwards, so the session groups under
    // its project instead of "Ungrouped".
    const sessionMetaCwd = ownerSessionAnchor({
      cwd,
      ...(workspace === undefined ? {} : { workspacePath: workspace.path }),
      canSwitchWorkingDirectory: workingDirectory?.set !== undefined,
    })
    let handle: AgentHandle
    try {
      handle = await this.ctx.agents.resume({ resumeSessionId: sessionId, agentOptions, setup })
    } catch {
      handle = await this.ctx.agents.create({ sessionId, agentOptions, meta: { cwd: sessionMetaCwd }, setup })
    }
    this.live.set(sessionId, handle)
    this.ctx.effect(() => async () => {
      this.live.delete(sessionId)
      await handle.dispose().catch(() => {})
    }, `dsh-manager: dispose owner session ${sessionId}`)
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
      await workingDirectory.set(handle.agent, cwd).catch(error => {
        this.ctx.logger?.warn('dsh-manager: failed to switch owner working directory to %s: %s', cwd, String(error))
      })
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
        // The steward owns the serialized write; without it there is no safe path.
        if (steward?.bindPlaybook === undefined) throw new Error('dshManagerSteward is unavailable; cannot bind a playbook')
        await steward.bindPlaybook(ticket.id, flow.id)
        await self.writePhase(ticket, self.scratchDirOf(ticket), 'running', undefined, `playbook：${flow.name}（${args.rationale}）`)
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
      await steward?.ensurePlaybook?.(ticketId).catch(() => undefined)
      ticket = this.requireTicket(ticketId)
    }
    const scratchDir = this.scratchDirOf(ticket)
    const flow = this.optionalFlowOf(ticket)
    const gate = await checkOwnerVerdictGate({ scratchDir, requiresVerdict: flow?.requiresVerdict })
    if (!gate.ok) {
      return { closed: false, blockedReason: gate.reason ?? 'verdict gate failed' }
    }
    const closed = effectiveClosePolicy(ticket, undefined) === 'auto'
    await this.writePhase(ticket, scratchDir, 'closed', undefined, summary)
    if (!closed) {
      const attention = await askAttention(this.board.attentionStore(), {
        ticketId: ticket.id,
        dispatchId: '',
        question: 'owner 已完成，验收并关闭工单？',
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
      if (this.disposed) return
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

  private async writePhase(
    ticket: TicketRecord,
    scratchDir: string,
    phase: OwnerPhase,
    error?: string,
    summary?: string,
    currentStep?: string,
  ): Promise<void> {
    const current = await ownerRecordOf(scratchDir, ticket.id)
    // The caller may hold a pre-binding snapshot; the record and the phase
    // patch must describe the ticket as it is now.
    const latest = this.board.ticketRecord(ticket.id) ?? ticket
    const record: OwnerRecord = {
      ticketId: ticket.id,
      sessionId: (current?.sessionId ?? latest.ownerSessionId ?? ownerSessionIdOf(ticket.id)) as string,
      flowId: latest.playbookId ?? 'code-dev',
      phase,
      ...((currentStep ?? current?.currentStep) === undefined ? {} : { currentStep: (currentStep ?? current?.currentStep) as string }),
      startedAt: current?.startedAt ?? Date.now(),
      updatedAt: Date.now(),
      turnCount: (current?.turnCount ?? 0) + (phase === 'running' ? 1 : 0),
      ...(error === undefined ? {} : { lastError: error }),
    }
    await putOwnerRecord(scratchDir, record)
    const state = phase === 'closed'
      ? (effectiveClosePolicy(latest, undefined) === 'auto' ? 'ended' : 'attention')
      : phase === 'awaiting_human' || phase === 'interrupted'
        ? 'attention'
        : 'running'
    await this.board.patchTicket(latest.id, { state }).catch(() => {})
    if (summary !== undefined && phase === 'closed') {
      this.ctx.logger?.info('dsh-manager: ticket %s finished: %s', latest.id, summary)
    }
  }
}
