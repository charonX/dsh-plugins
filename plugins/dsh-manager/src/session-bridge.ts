import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { DispatchId, DispatchRecord, stewardDomain } from './domain.ts'
import { applySessionTitle, resolveAgentModelOptions, type MainSessionManager } from './main-session.ts'
import { getOptionalService } from './optional-service.ts'
import type { DispatchStatus, DispatchView } from './wire-types.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'plugin:steward': { kind: 'plugin:steward' }
  }
}

interface DshImCompanionLike {
  deliverSessionText?(
    sessionId: string,
    text: string,
    options?: { readonly format?: 'plain' | 'markdown' },
  ): Promise<{ readonly sent: boolean; readonly reason?: string }>
}

function deriveTitle(prompt: string, explicitTitle?: string): string {
  if (explicitTitle !== undefined && explicitTitle.trim() !== '') return explicitTitle.trim()
  const firstLine = prompt.trim().split(/\r?\n/)[0]?.trim() ?? ''
  if (firstLine === '') return 'Spawned Session'
  return firstLine.length > 60 ? `${firstLine.slice(0, 57)}...` : firstLine
}

function extractLastAssistantSummary(session: Session): string | undefined {
  const events = session.snapshotEvents()
  for (let idx = events.length - 1; idx >= 0; idx -= 1) {
    const event = events[idx]
    if (event?.type !== 'assistant/message') continue
    const data = event.data as {
      readonly message?: { readonly content?: readonly { readonly type?: string; readonly text?: string }[] }
      readonly content?: readonly { readonly type?: string; readonly text?: string }[]
    } | undefined
    const blocks = data?.message?.content ?? data?.content ?? []
    const text = blocks
      .filter(block => block.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '')
      .map(block => block.text!.trim())
      .join('\n')
      .trim()
    if (text === '') continue
    return text.length > 600 ? `${text.slice(0, 597)}...` : text
  }
  return undefined
}

export class SessionBridge {
  private readonly childHandles = new Map<string, AgentHandle>()
  private dispatchQueue = Promise.resolve()
  private disposed = false

  constructor(
    private readonly ctx: Context,
    private readonly domain: Domain<typeof stewardDomain>,
    private readonly mainSession: MainSessionManager,
  ) {}

  private serialize<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.dispatchQueue.then(fn, fn)
    this.dispatchQueue = run.then(() => undefined, () => undefined)
    return run
  }

  installLifecycle(): void {
    void this.serialize(() => this.reconcileStaleRunning()).catch(() => {})
    const offStatus = this.ctx.on('agent/status', ({ agent, status }) => {
      const record = this.domain.table('dispatches').get(agent.id as never as DispatchId)
      if (record === undefined) return
      void this.serialize(() => this.handleSpawnedStatus(agent, record.id, status)).catch(() => {})
    })
    const offDisposed = this.ctx.on('agent/disposed', ({ agent }) => {
      const record = this.domain.table('dispatches').get(agent.id as never as DispatchId)
      if (record === undefined) return
      void this.serialize(() => this.markEnded(record.id)).catch(() => {})
    })
    this.ctx.effect(() => () => {
      this.disposed = true
      offStatus()
      offDisposed()
    }, 'dsh-manager: unregister session bridge listeners')
  }

  private async reconcileStaleRunning(): Promise<void> {
    if (this.disposed) return
    const agents = getOptionalService<Context['agents']>(this.ctx, 'agents')
    if (agents === undefined) return
    const now = Date.now()
    for (const [, record] of this.domain.table('dispatches').entries()) {
      if (record.status !== 'running') continue
      if (agents.get(brandString<SessionId>(record.id)) !== undefined) continue
      await this.domain.table('dispatches').put(record.id as DispatchId, {
        ...record,
        status: 'ended',
        managedTurnActive: false,
        updatedAt: now,
      })
    }
  }

  isSpawnedSession(sessionId: string): boolean {
    const record = this.domain.table('dispatches').get(sessionId as DispatchId)
    return record !== undefined && record.id !== this.mainSession.getSessionId()
  }

  listViews(limit = 30): DispatchView[] {
    const agents = getOptionalService<Context['agents']>(this.ctx, 'agents')
    return [...this.domain.table('dispatches').entries()]
      .map(([, record]) => record)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, limit)
      .map((record) => {
        const live = agents?.get(brandString<SessionId>(record.id))
        let status: DispatchStatus
        if (live !== undefined) {
          status = live.status
        } else if (record.status === 'running') {
          status = 'ended'
        } else {
          status = record.status
        }
        return {
          sessionId: record.id,
          title: record.title,
          cwd: record.cwd,
          parentSessionId: record.parentSessionId,
          promptPreview: record.promptPreview,
          status,
          ...(record.lastSummary === undefined ? {} : { lastSummary: record.lastSummary }),
          createdAt: record.createdAt,
          updatedAt: record.updatedAt,
        }
      })
  }

  async spawn(input: {
    readonly cwd: string
    readonly prompt: string
    readonly title?: string
    readonly provider?: string
    readonly model?: string
  }): Promise<{ readonly sessionId: string; readonly title: string; readonly cwd: string; readonly status: 'running' }> {
    const resolvedCwd = resolve(input.cwd)
    let isDir = false
    try {
      isDir = statSync(resolvedCwd).isDirectory()
    } catch {
      isDir = false
    }
    if (!isDir) {
      throw new Error(`Target cwd does not exist or is not a directory: ${input.cwd}`)
    }
    const agents = getOptionalService<Context['agents']>(this.ctx, 'agents')
    if (agents === undefined) {
      throw new Error('dsh-manager: agents service is unavailable')
    }
    const main = await this.mainSession.ensure()
    const sessionId = brandString<SessionId>(`steward-task-${randomUUID()}`)
    const title = deriveTitle(input.prompt, input.title)
    const agentOptions = resolveAgentModelOptions(this.ctx, {
      provider: input.provider,
      model: input.model,
    })

    const handle = await agents.create({
      sessionId,
      agentOptions,
      meta: { cwd: resolvedCwd },
    })
    applySessionTitle(this.ctx, handle.agent.session, title)
    this.trackChildHandle(handle)

    await this.serialize(async () => {
      const now = Date.now()
      const record: DispatchRecord = {
        id: sessionId,
        title,
        cwd: resolvedCwd,
        parentSessionId: main.sessionId,
        promptPreview: input.prompt.slice(0, 200),
        status: 'running',
        managedTurnActive: true,
        reportedThisTurn: false,
        createdAt: now,
        updatedAt: now,
      }
      await this.domain.table('dispatches').put(sessionId as unknown as DispatchId, record)
      handle.agent.followup(createUserMessage({
        content: [{ type: 'text', text: input.prompt }],
        source: { kind: 'user' },
      }))
    })

    return { sessionId, title, cwd: resolvedCwd, status: 'running' }
  }

  async send(input: { readonly sessionId: string; readonly message: string }): Promise<{ readonly sessionId: string; readonly delivered: 'followup' | 'steer'; readonly status: string }> {
    const mainId = this.mainSession.getSessionId()
    if (input.sessionId === mainId) {
      throw new Error('Cannot target Steward Main session with steward_session_send')
    }
    const existing = this.domain.table('dispatches').get(input.sessionId as DispatchId)
    if (existing === undefined) {
      throw new Error(`Unknown dispatched session: ${input.sessionId}`)
    }
    const agents = getOptionalService<Context['agents']>(this.ctx, 'agents')
    if (agents === undefined) {
      throw new Error('dsh-manager: agents service is unavailable')
    }
    const targetId = brandString<SessionId>(existing.id)
    let resolvedAgent = agents.get(targetId)
    if (resolvedAgent === undefined) {
      const resumed = await agents.resume({
        resumeSessionId: targetId,
        agentOptions: resolveAgentModelOptions(this.ctx),
      })
      this.trackChildHandle(resumed)
      resolvedAgent = resumed.agent
    }
    const agent = resolvedAgent

    return await this.serialize(async () => {
      const latest = this.domain.table('dispatches').get(existing.id as DispatchId) ?? existing
      await this.domain.table('dispatches').put(latest.id as DispatchId, {
        ...latest,
        status: 'running',
        managedTurnActive: true,
        reportedThisTurn: false,
        updatedAt: Date.now(),
      })

      const msg = createUserMessage({
        content: [{ type: 'text', text: input.message }],
        source: { kind: 'user' },
      })
      if (agent.status === 'idle') {
        agent.followup(msg)
        return { sessionId: latest.id, delivered: 'followup' as const, status: 'running' }
      }
      agent.steer(msg)
      return { sessionId: latest.id, delivered: 'steer' as const, status: 'running' }
    })
  }

  async stop(sessionId: string): Promise<{ readonly sessionId: string; readonly stopped: boolean }> {
    const existing = this.domain.table('dispatches').get(sessionId as DispatchId)
    if (existing === undefined) {
      throw new Error(`Unknown dispatched session: ${sessionId}`)
    }
    return await this.serialize(async () => {
      const latest = this.domain.table('dispatches').get(sessionId as DispatchId) ?? existing
      const agents = getOptionalService<Context['agents']>(this.ctx, 'agents')
      const live = agents?.get(brandString<SessionId>(sessionId))
      await this.domain.table('dispatches').put(latest.id as DispatchId, {
        ...latest,
        managedTurnActive: false,
        status: live === undefined ? 'ended' : 'idle',
        updatedAt: Date.now(),
      })
      if (live !== undefined) {
        live.cancel({ kind: 'user' }, { keepInbox: false })
        return { sessionId, stopped: true }
      }
      return { sessionId, stopped: false }
    })
  }

  async reportBack(
    callerAgent: Agent,
    input: { readonly summary: string; readonly needsDecision?: boolean },
  ): Promise<{ readonly deliveredToMain: boolean; readonly deliveredToIm: boolean }> {
    const mainId = this.mainSession.getSessionId()
    if (mainId === undefined) {
      throw new Error('Steward Main session is not initialized')
    }
    if (callerAgent.id === mainId) {
      throw new Error('Steward Main session cannot call steward_report_back on itself')
    }
    const existing = this.domain.table('dispatches').get(callerAgent.id as unknown as DispatchId)
    if (existing === undefined) {
      throw new Error(`Session ${callerAgent.id} is not tracked as a spawned session`)
    }
    const updated = await this.serialize(async () => {
      const latest = this.domain.table('dispatches').get(existing.id as DispatchId) ?? existing
      const next: DispatchRecord = {
        ...latest,
        reportedThisTurn: true,
        lastSummary: input.summary,
        updatedAt: Date.now(),
      }
      await this.domain.table('dispatches').put(latest.id as DispatchId, next)
      return next
    })
    return await this.relayToMainAndIm(updated, input.summary, input.needsDecision === true)
  }

  private async handleSpawnedStatus(agent: Agent, sessionId: string, status: 'idle' | 'running'): Promise<void> {
    if (this.disposed) return
    const current = this.domain.table('dispatches').get(sessionId as DispatchId)
    if (current === undefined) return
    if (status === 'running') {
      await this.domain.table('dispatches').put(current.id as DispatchId, {
        ...current,
        status: 'running',
        updatedAt: Date.now(),
      })
      return
    }
    const summary = extractLastAssistantSummary(agent.session)
    const shouldAutoRelay = current.managedTurnActive && !current.reportedThisTurn
    await this.domain.table('dispatches').put(current.id as DispatchId, {
      ...current,
      status: 'idle',
      managedTurnActive: false,
      ...(summary === undefined ? {} : { lastSummary: summary }),
      updatedAt: Date.now(),
    })
    if (shouldAutoRelay) {
      const text = summary ?? 'Dispatched turn completed without assistant text.'
      await this.relayToMainAndIm(current, text, false)
    }
  }

  private async markEnded(sessionId: string): Promise<void> {
    if (this.disposed) return
    const current = this.domain.table('dispatches').get(sessionId as DispatchId)
    if (current === undefined) return
    await this.domain.table('dispatches').put(current.id as DispatchId, {
      ...current,
      status: 'ended',
      managedTurnActive: false,
      updatedAt: Date.now(),
    })
  }

  private async relayToMainAndIm(
    record: DispatchRecord,
    summary: string,
    needsDecision: boolean,
  ): Promise<{ readonly deliveredToMain: boolean; readonly deliveredToIm: boolean }> {
    const tag = needsDecision ? 'NEEDS DECISION' : 'SESSION REPORT'
    const mainText = `[${tag}] sessionId=${record.id} title=${JSON.stringify(record.title)} cwd=${JSON.stringify(record.cwd)}\n${summary}`
    let deliveredToMain = false
    let deliveredToIm = false

    try {
      const mainAgent = await this.mainSession.ensureLiveAgent()
      const msg = createUserMessage({
        content: [{ type: 'text', text: mainText }],
        source: { kind: 'plugin:steward' },
      })
      if (mainAgent.status === 'idle') {
        mainAgent.followup(msg)
      } else {
        mainAgent.inject(msg)
      }
      deliveredToMain = true
    } catch {
    }

    const mainId = this.mainSession.getSessionId()
    const dshIm = getOptionalService<DshImCompanionLike>(this.ctx, 'dshIm')
    if (mainId !== undefined && dshIm?.deliverSessionText !== undefined) {
      try {
        const imRes = await dshIm.deliverSessionText(mainId, `[${record.title}] (${record.id})\n${summary}`, { format: 'markdown' })
        deliveredToIm = imRes.sent
      } catch {
      }
    }

    return { deliveredToMain, deliveredToIm }
  }

  private trackChildHandle(handle: AgentHandle): void {
    this.childHandles.set(handle.agent.id, handle)
    this.ctx.effect(() => async () => {
      if (this.childHandles.get(handle.agent.id) === handle) {
        this.childHandles.delete(handle.agent.id)
      }
      await handle.dispose().catch(() => {})
    }, `dsh-manager: dispose spawned session ${handle.agent.id}`)
  }
}

export function createSessionBridgeTools(
  bridge: SessionBridge,
  isMainSession: (agent: Agent | undefined) => boolean,
): readonly ToolDefinition[] {
  return [
    defineTool({
      name: 'steward_spawn_session',
      description: 'Spawn an independent workspace Root Session for heavy or isolated work, returning its sessionId.',
      parameters: {
        cwd: { type: 'string', required: true, description: 'Existing target repository or workspace directory.' },
        prompt: { type: 'string', required: true, description: 'Full task prompt including any playbook paths or worktree instructions.' },
        title: { type: 'string', description: 'Optional short session title.' },
        provider: { type: 'string', description: 'Optional LLM provider override; defaults to host default.' },
        model: { type: 'string', description: 'Optional LLM model override; defaults to host default.' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            sessionId: { type: 'string', required: true },
            title: { type: 'string', required: true },
            cwd: { type: 'string', required: true },
            status: { type: 'string', required: true },
          },
        },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      async execute(args, exec) {
        if (!isMainSession(exec.agent)) {
          throw new Error('steward_spawn_session can only be called from Steward Main session')
        }
        return await bridge.spawn({
          cwd: String(args.cwd),
          prompt: String(args.prompt),
          ...(args.title === undefined ? {} : { title: String(args.title) }),
          ...(args.provider === undefined ? {} : { provider: String(args.provider) }),
          ...(args.model === undefined ? {} : { model: String(args.model) }),
        })
      },
      presentCall: args => ({ card: 'generic', title: 'steward_spawn_session', rawInput: args }),
    }),
    defineTool({
      name: 'steward_session_send',
      description: 'Send a follow-up prompt or live steer message to a dispatched independent session.',
      parameters: {
        sessionId: { type: 'string', required: true, description: 'Target dispatched sessionId.' },
        message: { type: 'string', required: true, description: 'Message or steering instruction to deliver.' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            sessionId: { type: 'string', required: true },
            delivered: { type: 'string', required: true },
            status: { type: 'string', required: true },
          },
        },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      async execute(args, exec) {
        if (!isMainSession(exec.agent)) {
          throw new Error('steward_session_send can only be called from Steward Main session')
        }
        return await bridge.send({
          sessionId: String(args.sessionId),
          message: String(args.message),
        })
      },
      presentCall: args => ({ card: 'generic', title: 'steward_session_send', rawInput: args }),
    }),
    defineTool({
      name: 'steward_session_list',
      description: 'List recent and active sessions dispatched by Steward Main.',
      parameters: {
        limit: { type: 'integer', description: 'Maximum rows to return (default 30).' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            dispatches: {
              type: 'array',
              required: true,
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  sessionId: { type: 'string', required: true },
                  title: { type: 'string', required: true },
                  cwd: { type: 'string', required: true },
                  status: { type: 'string', required: true },
                  lastSummary: { type: 'string' },
                },
              },
            },
          },
        },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      isConcurrencySafe: () => true,
      async execute(args) {
        const rows = bridge.listViews(typeof args.limit === 'number' ? args.limit : 30)
        return {
          dispatches: rows.map(row => ({
            sessionId: row.sessionId,
            title: row.title,
            cwd: row.cwd,
            status: row.status,
            ...(row.lastSummary === undefined ? {} : { lastSummary: row.lastSummary }),
          })),
        }
      },
      presentCall: args => ({ card: 'generic', title: 'steward_session_list', rawInput: args }),
    }),
    defineTool({
      name: 'steward_session_stop',
      description: 'Cancel an active turn in a dispatched independent session.',
      parameters: {
        sessionId: { type: 'string', required: true, description: 'Dispatched sessionId to stop.' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            sessionId: { type: 'string', required: true },
            stopped: { type: 'boolean', required: true },
          },
        },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      async execute(args, exec) {
        if (!isMainSession(exec.agent)) {
          throw new Error('steward_session_stop can only be called from Steward Main session')
        }
        return await bridge.stop(String(args.sessionId))
      },
      presentCall: args => ({ card: 'generic', title: 'steward_session_stop', rawInput: args }),
    }),
  ]
}

export function createReportBackTool(bridge: SessionBridge): ToolDefinition {
  return defineTool({
    name: 'steward_report_back',
    description: 'Send a concise status update, blocker, or final outcome back to Steward Main session and bound IM chat.',
    parameters: {
      summary: { type: 'string', required: true, description: 'Concise outcome, blocker, or question for Steward/user.' },
      needsDecision: { type: 'boolean', description: 'Set true when the Steward or user must decide before continuing.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          deliveredToMain: { type: 'boolean', required: true },
          deliveredToIm: { type: 'boolean', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      if (exec.agent === undefined) {
        throw new Error('steward_report_back requires a calling agent')
      }
      return await bridge.reportBack(exec.agent, {
        summary: String(args.summary),
        ...(args.needsDecision === undefined ? {} : { needsDecision: Boolean(args.needsDecision) }),
      })
    },
    presentCall: args => ({ card: 'generic', title: 'steward_report_back', rawInput: args }),
  })
}
