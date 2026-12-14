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
import { applySessionTitle, resolveAgentModelOptions, type BotManager } from './bot-manager.ts'
import type { BotRecord, DispatchId, DispatchRecord, stewardDomain } from './domain.ts'
import { deliverToBoundIm } from './im-delivery.ts'
import { agentPresetFields } from './agent-preset.ts'
import { getOptionalService } from './optional-service.ts'
import { DEFAULT_BOT_ID, type DispatchStatus, type DispatchView } from './wire-types.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'plugin:steward': { kind: 'plugin:steward' }
  }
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
  private readonly changeListeners = new Set<() => void>()
  private dispatchQueue = Promise.resolve()
  private disposed = false

  constructor(
    private readonly ctx: Context,
    private readonly domain: Domain<typeof stewardDomain>,
    private readonly botManager: BotManager,
  ) {}

  onChanged(listener: () => void): () => void {
    this.changeListeners.add(listener)
    return () => {
      this.changeListeners.delete(listener)
    }
  }

  private notifyChanged(): void {
    for (const listener of [...this.changeListeners]) {
      listener()
    }
  }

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
      this.changeListeners.clear()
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
    return record !== undefined && !this.botManager.isAnyBotSession(record.id)
  }

  listViews(options: { readonly botId?: string | undefined; readonly limit?: number | undefined } = {}): DispatchView[] {
    const limit = options.limit ?? 30
    const agents = getOptionalService<Context['agents']>(this.ctx, 'agents')
    return [...this.domain.table('dispatches').entries()]
      .map(([, record]) => record)
      .filter(record => options.botId === undefined || (record.botId ?? DEFAULT_BOT_ID) === options.botId)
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
          botId: record.botId ?? DEFAULT_BOT_ID,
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

  async spawn(
    callerBot: BotRecord,
    input: {
      readonly cwd: string
      readonly prompt: string
      readonly title?: string
      readonly provider?: string
      readonly model?: string
    },
  ): Promise<{ readonly sessionId: string; readonly title: string; readonly cwd: string; readonly status: 'running' }> {
    if (!callerBot.enabled) {
      throw new Error(`Bot '${callerBot.id}' is disabled`)
    }
    if (!callerBot.enableDispatch) {
      throw new Error(`Dispatch capability is disabled for bot '${callerBot.name}'`)
    }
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
    const owner = await this.botManager.ensureBot(callerBot.id)
    const sessionId = brandString<SessionId>(`steward-task-${randomUUID()}`)
    const title = deriveTitle(input.prompt, input.title)
    const agentOptions = resolveAgentModelOptions(this.ctx, {
      provider: input.provider ?? owner.modelOverride?.provider,
      model: input.model ?? owner.modelOverride?.model,
      reasoningEffort: owner.modelOverride?.reasoningEffort,
    })

    const preset = agentPresetFields(this.ctx)
    const handle = await agents.create({
      sessionId,
      agentOptions,
      meta: { cwd: resolvedCwd, ...preset.meta },
      ...(preset.setup === undefined ? {} : { setup: preset.setup }),
    })
    applySessionTitle(this.ctx, handle.agent.session, title)
    this.trackChildHandle(handle)

    await this.serialize(async () => {
      const now = Date.now()
      const record: DispatchRecord = {
        id: sessionId,
        botId: owner.id,
        title,
        cwd: resolvedCwd,
        parentSessionId: owner.sessionId,
        promptPreview: input.prompt.slice(0, 200),
        status: 'running',
        managedTurnActive: true,
        reportedThisTurn: false,
        createdAt: now,
        updatedAt: now,
      }
      await this.domain.table('dispatches').put(sessionId as unknown as DispatchId, record)
      this.notifyChanged()
      handle.agent.followup(createUserMessage({
        content: [{ type: 'text', text: input.prompt }],
        source: { kind: 'user' },
      }))
    })

    return { sessionId, title, cwd: resolvedCwd, status: 'running' }
  }

  async send(
    callerBot: BotRecord,
    input: { readonly sessionId: string; readonly message: string },
  ): Promise<{ readonly sessionId: string; readonly delivered: 'followup' | 'steer'; readonly status: string }> {
    if (!callerBot.enabled || !callerBot.enableDispatch) {
      throw new Error(`Dispatch capability is disabled for bot '${callerBot.name}'`)
    }
    if (this.botManager.isAnyBotSession(input.sessionId)) {
      throw new Error('Cannot target a Steward / Bot root session with steward_session_send')
    }
    const existing = this.domain.table('dispatches').get(input.sessionId as DispatchId)
    if (existing === undefined) {
      throw new Error(`Unknown dispatched session: ${input.sessionId}`)
    }
    if ((existing.botId ?? DEFAULT_BOT_ID) !== callerBot.id) {
      throw new Error(`Dispatched session ${input.sessionId} belongs to another bot (${existing.botId})`)
    }
    const agents = getOptionalService<Context['agents']>(this.ctx, 'agents')
    if (agents === undefined) {
      throw new Error('dsh-manager: agents service is unavailable')
    }
    const targetId = brandString<SessionId>(existing.id)
    let resolvedAgent = agents.get(targetId)
    if (resolvedAgent === undefined) {
      const preset = agentPresetFields(this.ctx)
      const resumed = await agents.resume({
        resumeSessionId: targetId,
        agentOptions: resolveAgentModelOptions(this.ctx, callerBot.modelOverride),
        ...(preset.setup === undefined ? {} : { setup: preset.setup }),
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

  async stop(
    callerBot: BotRecord,
    sessionId: string,
  ): Promise<{ readonly sessionId: string; readonly stopped: boolean }> {
    if (!callerBot.enabled || !callerBot.enableDispatch) {
      throw new Error(`Dispatch capability is disabled for bot '${callerBot.name}'`)
    }
    const existing = this.domain.table('dispatches').get(sessionId as DispatchId)
    if (existing === undefined) {
      throw new Error(`Unknown dispatched session: ${sessionId}`)
    }
    if ((existing.botId ?? DEFAULT_BOT_ID) !== callerBot.id) {
      throw new Error(`Dispatched session ${sessionId} belongs to another bot (${existing.botId})`)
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
    if (this.botManager.isAnyBotSession(callerAgent.id)) {
      throw new Error('Steward / Bot root session cannot call steward_report_back on itself')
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
    return await this.relayToOwnerAndIm(updated, input.summary, input.needsDecision === true)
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
      await this.relayToOwnerAndIm(current, text, false)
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

  private async relayToOwnerAndIm(
    record: DispatchRecord,
    summary: string,
    needsDecision: boolean,
  ): Promise<{ readonly deliveredToMain: boolean; readonly deliveredToIm: boolean }> {
    const ownerBotId = record.botId ?? DEFAULT_BOT_ID
    const ownerBot = this.botManager.getRecord(ownerBotId)
    if (ownerBot === undefined || !ownerBot.enabled) {
      return { deliveredToMain: false, deliveredToIm: false }
    }

    const tag = needsDecision ? 'NEEDS DECISION' : 'SESSION REPORT'
    const mainText = `[${tag}] sessionId=${record.id} title=${JSON.stringify(record.title)} cwd=${JSON.stringify(record.cwd)}\n${summary}`
    let deliveredToMain = false

    try {
      const mainAgent = await this.botManager.ensureLiveAgent(ownerBot.id)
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
    } catch (error) {
      const logger = (this.ctx as unknown as { logger?: { warn?: (message: string) => void } }).logger
      logger?.warn?.(`dsh-manager: failed to relay report-back to bot '${ownerBot.id}': ${String(error)}`)
    }

    const ownerSessionId = this.botManager.getSessionId(ownerBot.id) ?? ownerBot.sessionId
    const deliveredToIm = ownerSessionId !== ''
      ? await deliverToBoundIm(this.ctx, ownerSessionId, `[${record.title}] (${record.id})\n${summary}`)
      : false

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
  botManager: BotManager,
): {
  readonly tools: readonly ToolDefinition[]
  readonly canDispatch: (agent: Agent | undefined) => boolean
} {
  const resolveDispatchCaller = (agent: Agent | undefined): BotRecord => {
    const bot = botManager.resolveBotBySession(agent?.id)
    if (bot === undefined || !bot.enabled) {
      throw new Error('This tool can only be called from an active Steward / Bot session')
    }
    if (!bot.enableDispatch) {
      throw new Error(`Dispatch tools are disabled for bot '${bot.name}'`)
    }
    return bot
  }

  const canDispatch = (agent: Agent | undefined): boolean => {
    const bot = botManager.resolveBotBySession(agent?.id)
    return bot !== undefined && bot.enabled && bot.enableDispatch
  }

  const tools: readonly ToolDefinition[] = [
    defineTool({
      name: 'steward_spawn_session',
      description: 'Spawn an independent workspace Root Session scoped to the calling Bot, returning its sessionId.',
      parameters: {
        cwd: { type: 'string', required: true, description: 'Existing target repository or workspace directory.' },
        prompt: { type: 'string', required: true, description: 'Full task prompt including any playbook paths or worktree instructions.' },
        title: { type: 'string', description: 'Optional short session title.' },
        provider: { type: 'string', description: 'Optional LLM provider override; defaults to bot or host default.' },
        model: { type: 'string', description: 'Optional LLM model override; defaults to bot or host default.' },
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
        const callerBot = resolveDispatchCaller(exec.agent)
        return await bridge.spawn(callerBot, {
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
      description: 'Send a follow-up prompt or live steer message to an independent session dispatched by this Bot.',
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
        const callerBot = resolveDispatchCaller(exec.agent)
        return await bridge.send(callerBot, {
          sessionId: String(args.sessionId),
          message: String(args.message),
        })
      },
      presentCall: args => ({ card: 'generic', title: 'steward_session_send', rawInput: args }),
    }),
    defineTool({
      name: 'steward_session_list',
      description: 'List recent and active sessions dispatched by the calling Bot (or all dispatches when called outside a Bot).',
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
                  botId: { type: 'string', required: true },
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
      async execute(args, exec) {
        const callerBot = botManager.resolveBotBySession(exec.agent?.id)
        const rows = bridge.listViews({
          ...(callerBot === undefined ? {} : { botId: callerBot.id }),
          limit: typeof args.limit === 'number' ? args.limit : 30,
        })
        return {
          dispatches: rows.map(row => ({
            sessionId: row.sessionId,
            botId: row.botId,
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
      description: 'Cancel an active turn in an independent session dispatched by this Bot.',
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
        const callerBot = resolveDispatchCaller(exec.agent)
        return await bridge.stop(callerBot, String(args.sessionId))
      },
      presentCall: args => ({ card: 'generic', title: 'steward_session_stop', rawInput: args }),
    }),
  ]

  return { tools, canDispatch }
}

export function createReportBackTool(bridge: SessionBridge): ToolDefinition {
  return defineTool({
    name: 'steward_report_back',
    description: 'Send a concise status update, blocker, or final outcome back to the owning Bot / Steward session and bound IM chat.',
    parameters: {
      summary: { type: 'string', required: true, description: 'Concise outcome, blocker, or question for the Bot / user.' },
      needsDecision: { type: 'boolean', description: 'Set true when the Bot or user must decide before continuing.' },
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
