/**
 * The owner runtime: one durable Agent session per ticket.
 *
 * The owner session is the coordinator the playbook describes. It reads its
 * playbook prose, spawns subagents for the work, asks the human through
 * `ask_user`, and closes through `finish_ticket`. The runtime owns every
 * state transition (owner-state.json), so a crash never leaves a ticket that
 * claims work it did not do; it never executes a step list, because there is
 * none.
 */
import { existsSync, realpathSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { setApprovalPolicy } from '@deepseek-ai/dsh-user-approval'
import { setSandboxMode } from '@deepseek-ai/dsh-sandbox-policy'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import { resolveAgentModelOptions } from './agent-model-options.ts'
import { askAttention, answerAttention, type AttentionStorePort } from './attention/attention-core.ts'
import type { TicketRecord } from './board-domain.ts'
import { resolveTaskScratchDir } from './dispatch/scratch-artifacts.ts'
import type { FlowDef } from './flow/flow-ir.ts'
import { buildOwnerSeed, childFinishedNotice, interruptedNotice } from './owner-prompt.ts'
import { ownerRecordOf, putOwnerRecord } from './owner-state.ts'
import { ownerSessionIdOf, ownerSessionTitleOf, type OwnerPhase, type OwnerRecord } from './owner-types.ts'
import { effectiveClosePolicy } from './review/close-policy.ts'

const OWNER_PRESET_ID = 'dsh-manager-owner'

const TURN_TIMEOUT_MS = 60 * 60 * 1000

export interface OwnerBoardPort {
  ticketRecord(id: string): TicketRecord | undefined
  ticketRecords(): readonly TicketRecord[]
  patchTicket(id: string, patch: Partial<Pick<TicketRecord, 'ownerSessionId' | 'playbookId' | 'workspaceMode' | 'state'>>): Promise<TicketRecord | undefined>
  attentionStore(): AttentionStorePort
}

export interface OwnerFlowPort {
  require(flowId: string): FlowDef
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

export class DshManagerOwner {
  private readonly live = new Map<string, AgentHandle>()
  private readonly driving = new Map<string, Promise<void>>()
  private disposed = false

  constructor(
    private readonly ctx: Context,
    private readonly deps: DshManagerOwnerDeps,
  ) {}

  /** Register the owner preset and resume tickets a previous process left running. */
  async start(): Promise<void> {
    const unregister = await this.ctx.agentPresets.register({
      id: OWNER_PRESET_ID,
      name: 'Dsh Manager Owner',
      description: 'Per-ticket owner: reads one playbook, coordinates subagents, asks the human.',
      plugins: [
        { id: 'tool-fs', name: '@deepseek-ai/dsh-tool-fs' },
        { id: 'tool-bash', name: '@deepseek-ai/dsh-tool-bash', disabled: { __jsExpr: "process.platform === 'win32'" } },
        { id: 'tool-pwsh', name: '@deepseek-ai/dsh-tool-pwsh', disabled: { __jsExpr: "process.platform !== 'win32'" } },
        { id: 'tool-subagent', name: '@deepseek-ai/dsh-tool-subagent' },
        { id: 'present', name: '@deepseek-ai/dsh-tool-present' },
      ],
    })
    this.ctx.effect(() => unregister, 'dsh-manager: unregister owner preset')
    this.ctx.effect(() => async () => {
      this.disposed = true
      for (const handle of this.live.values()) await handle.dispose().catch(() => {})
      this.live.clear()
    }, 'dsh-manager: dispose owner sessions')
    for (const ticket of this.deps.board.ticketRecords()) {
      if (ticket.ownerSessionId === undefined || ticket.state !== 'running') continue
      void this.recover(ticket)
    }
  }

  /** Start (or resume) the owner turn for one ticket. */
  async startTicket(ticketId: string): Promise<OwnerSessionView> {
    const ticket = this.requireTicket(ticketId)
    const { agent, sessionId, scratchDir } = await this.ensureAgent(ticket)
    const flow = this.flowOf(ticket)
    const seed = buildOwnerSeed({
      ticket,
      flow,
      cwd: this.workingDirOf(ticket),
      scratchDir,
      ...(ticket.worktree?.repoRoot === undefined || ticket.worktree.branch === undefined
        ? {}
        : { worktree: { plan: { repoRoot: ticket.worktree.repoRoot, branch: ticket.worktree.branch, baseBranch: ticket.worktree.baseBranch ?? 'test' }, path: this.workingDirOf(ticket) } }),
    })
    await this.writePhase(ticket, scratchDir, 'running')
    agent.followup(createUserMessage({ content: [{ type: 'text', text: seed.text }], source: { kind: 'user' } }))
    void this.drive(ticket, agent, sessionId, scratchDir)
    return { ticketId: ticket.id, sessionId, phase: 'running' }
  }

  /** Continue a ticket whose owner turn already exists (child finished, answer arrived). */
  async continueTicket(ticketId: string, message?: string): Promise<OwnerSessionView> {
    const ticket = this.requireTicket(ticketId)
    const { agent, sessionId, scratchDir } = await this.ensureAgent(ticket)
    if (message !== undefined && message.trim() !== '') {
      agent.followup(createUserMessage({ content: [{ type: 'text', text: message }], source: { kind: 'user' } }))
      void this.drive(ticket, agent, sessionId, scratchDir)
    }
    return { ticketId: ticket.id, sessionId, phase: (await ownerRecordOf(scratchDir, ticket.id))?.phase ?? 'running' }
  }

  /** Answer a pending attention and hand the answer to the owner session. */
  async answerTicketAttention(attentionId: string, answer: string): Promise<void> {
    const store = this.deps.board.attentionStore()
    const record = await answerAttention(store, attentionId, answer, Date.now())
    if (record === undefined) return
    const ticket = this.deps.board.ticketRecord(record.ticketId)
    if (ticket === undefined) return
    await this.continueTicket(ticket.id, `用户回答：${answer}`)
  }

  /** Crash recovery: mark interrupted and hand the owner a resume hint. */
  private async recover(ticket: TicketRecord): Promise<void> {
    const scratchDir = this.scratchDirOf(ticket)
    const record = await ownerRecordOf(scratchDir, ticket.id)
    if (record === undefined) return
    await this.writePhase(ticket, scratchDir, 'interrupted', '进程重启：owner turn 未完成')
    const { agent, sessionId } = await this.ensureAgent(ticket)
    agent.followup(createUserMessage({
      content: [{ type: 'text', text: interruptedNotice('进程重启，上一次 owner turn 未完成') }],
      source: { kind: 'user' },
    }))
    void this.drive(ticket, agent, sessionId, scratchDir)
  }

  private requireTicket(ticketId: string): TicketRecord {
    const ticket = this.deps.board.ticketRecord(ticketId)
    if (ticket === undefined) throw new Error(`dsh-manager: ticket ${ticketId} does not exist`)
    return ticket
  }

  private flowOf(ticket: TicketRecord): FlowDef {
    const flowId = ticket.playbookId ?? 'code-dev'
    try {
      return this.deps.flows.require(flowId)
    } catch {
      return this.deps.flows.require('code-dev')
    }
  }

  private scratchDirOf(ticket: TicketRecord): string {
    return resolveTaskScratchDir({
      ticketId: ticket.id,
      ...(ticket.scratchDir === undefined ? {} : { ticketScratchDir: ticket.scratchDir }),
      text: [ticket.mandate?.scope, ticket.acceptanceCriteria].filter((item): item is string => item !== undefined).join('\n'),
      basePath: this.workingDirOf(ticket),
    })
  }

  private workingDirOf(ticket: TicketRecord): string {
    const planned = ticket.worktree?.path
    if (planned !== undefined && existsSync(planned)) return realpathSync(planned)
    if (ticket.worktree?.repoRoot !== undefined && existsSync(ticket.worktree.repoRoot)) return realpathSync(ticket.worktree.repoRoot)
    return process.cwd()
  }

  private async ensureAgent(ticket: TicketRecord): Promise<{ readonly agent: Agent; readonly sessionId: SessionId; readonly scratchDir: string }> {
    const scratchDir = this.scratchDirOf(ticket)
    const cwd = this.workingDirOf(ticket)
    const sessionId = (ticket.ownerSessionId ?? ownerSessionIdOf(ticket.id)) as SessionId
    const existing = this.live.get(sessionId)
    if (existing !== undefined) return { agent: existing.agent, sessionId, scratchDir }
    const agentOptions = resolveAgentModelOptions(this.ctx)
    const setup = this.makeSetup(ticket, scratchDir)
    const handle = await this.ctx.agents.resume({ resumeSessionId: sessionId, agentOptions, setup })
    this.live.set(sessionId, handle)
    this.ctx.effect(() => async () => {
      this.live.delete(sessionId)
      await handle.dispose().catch(() => {})
    }, `dsh-manager: dispose owner session ${sessionId}`)
    await this.deps.board.patchTicket(ticket.id, { ownerSessionId: sessionId as string, state: 'running' })
    return { agent: handle.agent, sessionId, scratchDir }
  }

  private makeSetup(ticket: TicketRecord, scratchDir: string): (agentCtx: Context) => Promise<void> {
    const self = this
    return async (agentCtx: Context): Promise<void> => {
      await self.ctx.agentPresets.mount(agentCtx, OWNER_PRESET_ID)
      const session = agentCtx.sessions.get(agentCtx.agent?.id as SessionId)
      if (session !== undefined) {
        setApprovalPolicy(session, 'never')
        setSandboxMode(session, 'workspace-write')
        self.sandboxRoot(agentCtx, session, self.workingDirOf(ticket))
        self.sandboxRoot(agentCtx, session, scratchDir)
      }
      agentCtx.tools.register(self.askTool(ticket))
      agentCtx.tools.register(self.finishTool(ticket, scratchDir))
    }
  }

  private sandboxRoot(agentCtx: Context, session: unknown, dir: string): void {
    try {
      agentCtx.effect(() => agentCtx.sandboxPolicy.registerWritableRoot(session as never, realpathSync(dir)), `dsh-manager: owner sandbox ${dir}`)
    } catch {
      // A non-writable scratch root is not fatal: the ticket still runs, only
      // its artifacts need the default writable workspace.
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
        const attention = await askAttention(self.deps.board.attentionStore(), {
          ticketId: ticket.id,
          question: args.question,
          ...(args.details === '' ? {} : { details: args.details }),
        }, Date.now())
        await self.deps.notifications?.notify({
          id: attention.id,
          kind: 'attention',
          attentionId: attention.id,
          ticketId: ticket.id,
          title: attention.question,
          at: attention.createdAt,
          ...(attention.details === undefined ? {} : { details: attention.details }),
        }).catch(() => {})
        await self.writePhase(ticket, self.scratchDirOf(ticket), 'awaiting_human')
        return { attentionId: attention.id }
      },
    })
  }

  private finishTool(ticket: TicketRecord, scratchDir: string) {
    const self = this
    return defineTool({
      name: 'finish_ticket',
      description: 'Close the ticket when the work is complete and evidenced; the human closes it unless the ticket is auto-close.',
      parameters: {
        summary: { type: 'string', required: true, description: 'What changed, how it was proven, and what is left.' },
      },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { closed: { type: 'boolean' } } },
        render: (_args, value) => [{ type: 'text', text: value.closed ? 'ticket closed' : 'ticket awaiting acceptance' }],
      },
      async execute(args) {
        const policy = effectiveClosePolicy(ticket)
        const closed = policy === 'auto'
        await self.writePhase(ticket, scratchDir, 'closed', undefined, args.summary)
        if (!closed) {
          const attention = await askAttention(self.deps.board.attentionStore(), {
            ticketId: ticket.id,
            question: 'owner 已完成，验收并关闭工单？',
            details: args.summary,
          }, Date.now())
          await self.deps.notifications?.notify({
            id: attention.id,
            kind: 'attention',
            attentionId: attention.id,
            ticketId: ticket.id,
            title: attention.question,
            at: attention.createdAt,
            ...(attention.details === undefined ? {} : { details: attention.details }),
          }).catch(() => {})
        }
        return { closed }
      },
    })
  }

  private async drive(ticket: TicketRecord, agent: Agent, sessionId: SessionId, scratchDir: string): Promise<void> {
    if (this.disposed) return
    const running = this.driving.get(ticket.id)
    if (running !== undefined) await running.catch(() => {})
    const task = (async () => {
      await agent.whenIdle()
      if (this.disposed) return
      const session = this.ctx.sessions.get(sessionId)
      const lastTurnEnd = session?.snapshotEvents().findLast((event: SessionEvent) => event.type === 'turn/end')
      const reason = lastTurnEnd?.data.reason
      if (reason !== undefined && reason.kind !== 'end') {
        const detail = reason.kind === 'error' ? reason.error.message : `owner turn ${reason.kind}`
        await this.writePhase(ticket, scratchDir, 'interrupted', detail)
        return
      }
      const pending = this.deps.board.attentionStore().listAttentions()
        .some(att => att.ticketId === ticket.id && att.status === 'pending')
      if (pending) {
        await this.writePhase(ticket, scratchDir, 'awaiting_human')
        return
      }
      await this.writePhase(ticket, scratchDir, 'awaiting_children')
    })()
    this.driving.set(ticket.id, task)
    try {
      await task
    } finally {
      this.driving.delete(ticket.id)
    }
  }

  private async writePhase(
    ticket: TicketRecord,
    scratchDir: string,
    phase: OwnerPhase,
    error?: string,
    summary?: string,
  ): Promise<void> {
    const current = await ownerRecordOf(scratchDir, ticket.id)
    const record: OwnerRecord = {
      ticketId: ticket.id,
      sessionId: (current?.sessionId ?? ticket.ownerSessionId ?? ownerSessionIdOf(ticket.id)) as string,
      flowId: ticket.playbookId ?? 'code-dev',
      phase,
      ...(current?.currentStep === undefined ? {} : { currentStep: current.currentStep }),
      startedAt: current?.startedAt ?? Date.now(),
      updatedAt: Date.now(),
      turnCount: (current?.turnCount ?? 0) + (phase === 'running' ? 1 : 0),
      ...(error === undefined ? {} : { lastError: error }),
    }
    await putOwnerRecord(scratchDir, record)
    await this.deps.board.patchTicket(ticket.id, {
      state: phase === 'closed' ? (effectiveClosePolicy(ticket) === 'auto' ? 'ended' : 'attention') : phase === 'awaiting_human' ? 'attention' : 'running',
      ...(summary === undefined ? {} : { acceptanceCriteria: ticket.acceptanceCriteria }),
    }).catch(() => {})
  }

  /** Title a freshly created owner session; exported for the board's create path. */
  async titleOf(ticket: TicketRecord): Promise<string> {
    return ownerSessionTitleOf(ticket.id, ticket.title)
  }

  childNotice(childName: string, status: string, note?: string): string {
    return childFinishedNotice(childName, status, note)
  }

  private async touchScratch(scratchDir: string): Promise<void> {
    await mkdir(scratchDir, { recursive: true })
    if (!existsSync(join(scratchDir, 'owner-state.json'))) await this.writePhaseEmpty(scratchDir)
  }

  private async writePhaseEmpty(scratchDir: string): Promise<void> {
    await putOwnerRecord(scratchDir, {
      ticketId: '',
      sessionId: '',
      flowId: '',
      phase: 'idle',
      startedAt: 0,
      updatedAt: 0,
      turnCount: 0,
    })
  }
}
