import { join, resolve } from 'node:path'
import { Service, type Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { AgentToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import z from '@deepseek-ai/schemastery'
import { BotManager } from './bot-manager.ts'
import { stewardDomain, type BotRecord } from './domain.ts'
import { describeSessionImBinding } from './im-delivery.ts'
import {
  createMemoryTools,
  DEFAULT_MEMORY_BUDGET_BYTES,
  MemoryRegistry,
  registerStewardMemoryPrompts,
} from './memory.ts'
import { getOptionalService } from './optional-service.ts'
import type { CreateBotInput, UpdateBotInput } from './remote.ts'
import { createReportBackTool, createSessionBridgeTools, SessionBridge } from './session-bridge.ts'
import {
  DEFAULT_BOT_ID,
  type BotView,
  type CoreMemoryView,
  type DispatchView,
  type MainSessionView,
  type SessionCandidateView,
  type StewardStatusView,
} from './wire-types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    dshManagerSteward: DshManagerSteward
  }
}

interface SessionPersistenceLike {
  list(): Promise<readonly {
    readonly header: {
      readonly id: string
      readonly cwd?: string
      readonly createdAt: number
      readonly origin?: string
    }
  }[]>
}

interface ProjectionCacheLike {
  cachedSnapshot?(
    header: unknown,
    keys?: readonly string[],
  ): { readonly values?: { readonly title?: { readonly title?: unknown } } } | undefined
}

interface SessionProjectionsLike {
  getProjectionsFromCache?(
    header: unknown,
    keys?: readonly string[],
  ): { readonly values?: { readonly title?: { readonly title?: unknown } } } | undefined
}

interface WorkspaceListLike {
  list(): readonly { readonly path: string; readonly sessionIds: readonly string[] }[]
}

export interface StewardConfig {
  homeRepoRoot?: string
  memoryRoot?: string
  mainSessionId?: string
  memoryBudgetBytes?: number
  requireCoreMemoryApproval?: boolean
}

export const StewardConfig: z<StewardConfig> = z.object({
  homeRepoRoot: z.string(),
  memoryRoot: z.string(),
  mainSessionId: z.string(),
  memoryBudgetBytes: z.natural(),
  requireCoreMemoryApproval: z.boolean(),
})

function configuredPath(value: string | undefined, fallback: string): string {
  const trimmed = value?.trim()
  return resolve(trimmed === undefined || trimmed === '' ? fallback : trimmed)
}

export class DshManagerSteward extends TypertRemoteService {
  static inject = ['storageDomain']

  static Config: z<StewardConfig> = StewardConfig

  private domain?: Domain<typeof stewardDomain>
  private homeRepoRoot: string
  private memoryRoot: string
  private mainSessionId: string | undefined
  private botManager?: BotManager
  private memoryRegistry?: MemoryRegistry
  private bridge?: SessionBridge

  constructor(ctx: Context, private readonly config: StewardConfig) {
    super(ctx, 'dshManagerSteward', { namespace: 'dshManager' })
    this.homeRepoRoot = configuredPath(config.homeRepoRoot, process.cwd())
    this.memoryRoot = configuredPath(config.memoryRoot, join(this.homeRepoRoot, 'memory'))
    const pinned = config.mainSessionId?.trim()
    this.mainSessionId = pinned === undefined || pinned === '' ? undefined : pinned
  }

  protected async [Service.init](): Promise<void> {
    const domain = await this.ctx.storageDomain.open(stewardDomain)
    this.domain = domain
    this.ctx.effect(() => async () => { await domain.close() }, 'dsh-manager: close steward domain')

    const botManager = new BotManager(this.ctx, domain, this.homeRepoRoot, this.mainSessionId)
    await botManager.migrateLegacyIfNeeded()
    const memoryRegistry = new MemoryRegistry(
      this.homeRepoRoot,
      this.memoryRoot,
      this.config.memoryBudgetBytes ?? DEFAULT_MEMORY_BUDGET_BYTES,
      this.config.requireCoreMemoryApproval ?? true,
    )
    const bridge = new SessionBridge(this.ctx, domain, botManager)
    this.botManager = botManager
    this.memoryRegistry = memoryRegistry
    this.bridge = bridge

    this.ctx.effect(() => () => { botManager.dispose() }, 'dsh-manager: dispose bot manager')
    bridge.installLifecycle()

    registerStewardMemoryPrompts(this.ctx, botManager, memoryRegistry)

    const homeRepoRoot = this.homeRepoRoot
    this.ctx.inject(['tools'], (toolsCtx) => {
      const mainStatusTool = defineTool({
        name: 'steward_main_status',
        description: 'Inspect current Bot / Steward session id, workspace root, and dispatched session summary.',
        parameters: {},
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              homeRepoRoot: { type: 'string', required: true },
              botId: { type: 'string' },
              botName: { type: 'string' },
              cwd: { type: 'string' },
              mainSessionId: { type: 'string' },
              activeDispatches: { type: 'integer', required: true },
            },
          },
          render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
        },
        isConcurrencySafe: () => true,
        execute: async (_args, exec) => {
          const callerBot = botManager.resolveBotBySession(exec.agent?.id) ?? botManager.getRecord(DEFAULT_BOT_ID)
          const dispatches = callerBot === undefined
            ? bridge.listViews()
            : bridge.listViews({ botId: callerBot.id })
          const sessionId = callerBot?.sessionId && callerBot.sessionId !== '' ? callerBot.sessionId : undefined
          return {
            homeRepoRoot,
            ...(callerBot === undefined ? {} : { botId: callerBot.id, botName: callerBot.name, cwd: callerBot.cwd }),
            ...(sessionId === undefined ? {} : { mainSessionId: sessionId }),
            activeDispatches: dispatches.filter(item => item.status === 'running').length,
          }
        },
        presentCall: args => ({ card: 'generic', title: 'steward_main_status', rawInput: args }),
      })
      toolsCtx.effect(() => toolsCtx.tools.register(mainStatusTool), 'dsh-manager: register steward_main_status')

      const agentTools = new AgentToolRegistry()
      const memoryTools = createMemoryTools(this.ctx, botManager, memoryRegistry)
      for (const tool of memoryTools.tools) {
        agentTools.register(tool)
      }

      const bridgeTools = createSessionBridgeTools(bridge, botManager)
      const conditionalBridgeTools: ToolDefinition[] = []
      for (const tool of bridgeTools.tools) {
        if (tool.name === 'steward_session_list') {
          toolsCtx.effect(() => toolsCtx.tools.register(tool), `dsh-manager: register ${tool.name}`)
        } else {
          conditionalBridgeTools.push(tool)
          agentTools.register(tool)
        }
      }

      const reportBackTool = createReportBackTool(bridge)
      agentTools.register(reportBackTool)

      toolsCtx.effect(() => toolsCtx.tools.include(agentTools), 'dsh-manager: include agent-scoped tools')

      const syncAgentTools = (agent: Agent): void => {
        const visible: string[] = []
        if (memoryTools.canUseMemory(agent)) {
          for (const tool of memoryTools.tools) visible.push(tool.name)
        }
        if (bridgeTools.canDispatch(agent)) {
          for (const tool of conditionalBridgeTools) visible.push(tool.name)
        }
        if (bridge.isSpawnedSession(agent.id)) {
          visible.push(reportBackTool.name)
        }
        agentTools.set(agent, visible)
      }

      const syncAllAgentTools = (): void => {
        const agents = getOptionalService<Context['agents']>(toolsCtx, 'agents')
        if (agents === undefined) return
        for (const agent of agents.list()) {
          syncAgentTools(agent)
        }
      }

      syncAllAgentTools()
      toolsCtx.on('agent/created', ({ agent }) => {
        syncAgentTools(agent)
      })
      toolsCtx.effect(() => botManager.onChanged(syncAllAgentTools), 'dsh-manager: sync tools on bot changes')
      toolsCtx.effect(() => bridge.onChanged(syncAllAgentTools), 'dsh-manager: sync tools on dispatch changes')
    })

    this.ctx.inject(['agents'], () => {
      void botManager.ensureBoot().catch((error) => {
        const logger = (this.ctx as unknown as { logger?: { warn?: (message: string) => void } }).logger
        logger?.warn?.(`dsh-manager: steward boot initialization failed: ${String(error)}`)
      })
    })
  }

  private async enrichBotView(record: BotRecord): Promise<BotView> {
    const memoryPath = this.memoryRegistry?.storeForBot(record)?.corePath
    const view = this.botManager!.viewOf(record, memoryPath)
    const imBinding = await describeSessionImBinding(this.ctx, record.sessionId)
    return imBinding === undefined ? view : { ...view, imBinding }
  }

  @Remote
  async status(): Promise<StewardStatusView> {
    const botManager = this.botManager
    const records = botManager?.listRecords() ?? []
    const bots = await Promise.all(records.map(record => this.enrichBotView(record)))
    const defaultRecord = botManager?.getRecord(DEFAULT_BOT_ID) ?? records[0]
    const main = botManager?.mainViewOf(defaultRecord)
    return {
      homeRepoRoot: this.homeRepoRoot,
      bots,
      ...(main === undefined ? {} : { main }),
      dispatches: this.bridge?.listViews() ?? [],
      memory: await this.readCoreMemory(defaultRecord === undefined ? undefined : { botId: defaultRecord.id }),
    }
  }

  @Remote
  async listBots(): Promise<{ readonly bots: readonly BotView[] }> {
    if (this.botManager === undefined) {
      throw new Error('dsh-manager: service is not initialized')
    }
    const records = this.botManager.listRecords()
    return { bots: await Promise.all(records.map(record => this.enrichBotView(record))) }
  }

  @Remote
  async createBot(input: CreateBotInput): Promise<BotView> {
    if (this.botManager === undefined) {
      throw new Error('dsh-manager: service is not initialized')
    }
    const record = await this.botManager.createBot(input)
    return await this.enrichBotView(record)
  }

  @Remote
  async updateBot(input: UpdateBotInput): Promise<BotView> {
    if (this.botManager === undefined) {
      throw new Error('dsh-manager: service is not initialized')
    }
    const record = await this.botManager.updateBot(input)
    return await this.enrichBotView(record)
  }

  @Remote
  async deleteBot(input: { readonly botId: string }): Promise<{ readonly deleted: boolean; readonly botId: string }> {
    if (this.botManager === undefined) {
      throw new Error('dsh-manager: service is not initialized')
    }
    const deleted = await this.botManager.deleteBot(input.botId)
    return { deleted, botId: input.botId }
  }

  @Remote
  async ensureBotSession(input: { readonly botId: string }): Promise<BotView> {
    if (this.botManager === undefined) {
      throw new Error('dsh-manager: service is not initialized')
    }
    const record = await this.botManager.ensureBot(input.botId)
    return await this.enrichBotView(record)
  }

  @Remote
  async setBotSession(input: { readonly botId: string; readonly sessionId?: string | null }): Promise<{ readonly bot?: BotView }> {
    if (this.botManager === undefined) {
      throw new Error('dsh-manager: service is not initialized')
    }
    const requested = input?.sessionId?.trim() ?? ''
    const record = requested === ''
      ? await this.botManager.clearBotPin(input.botId)
      : await this.botManager.pinBotSession(input.botId, requested)
    return { bot: await this.enrichBotView(record) }
  }

  @Remote
  async ensureMainSession(): Promise<MainSessionView> {
    if (this.botManager === undefined) {
      throw new Error('dsh-manager: service is not initialized')
    }
    const record = await this.botManager.ensureBot(DEFAULT_BOT_ID)
    return this.botManager.mainViewOf(record) ?? {
      sessionId: record.sessionId,
      cwd: record.cwd,
      createdAt: record.createdAt,
      pinned: record.pinned,
      status: 'offline',
    }
  }

  @Remote
  async listSessions(): Promise<{ readonly sessions: readonly SessionCandidateView[] }> {
    return { sessions: await this.sessionCandidates() }
  }

  @Remote
  async setMainSession(input: { readonly sessionId?: string | null }): Promise<{ readonly main?: MainSessionView }> {
    if (this.botManager === undefined) {
      throw new Error('dsh-manager: service is not initialized')
    }
    const requested = input?.sessionId?.trim() ?? ''
    const record = requested === ''
      ? await this.botManager.clearBotPin(DEFAULT_BOT_ID)
      : await this.botManager.pinBotSession(DEFAULT_BOT_ID, requested)
    const main = this.botManager.mainViewOf(record)
    return main === undefined ? {} : { main }
  }

  private async sessionCandidates(): Promise<readonly SessionCandidateView[]> {
    const persistence = getOptionalService<SessionPersistenceLike>(this.ctx, 'sessionPersistence')
    if (persistence === undefined) return []
    const snapshots = await persistence.list()
    const workspaceBySession = new Map<string, string>()
    for (const workspace of getOptionalService<WorkspaceListLike>(this.ctx, 'workspaceRegistry')?.list?.() ?? []) {
      for (const sessionId of workspace.sessionIds ?? []) workspaceBySession.set(sessionId, workspace.path)
    }
    const projections = getOptionalService<SessionProjectionsLike>(this.ctx, 'sessionProjections')
    const cache = getOptionalService<ProjectionCacheLike>(this.ctx, 'sessionProjectionCache')
    const rows: SessionCandidateView[] = []
    for (const { header } of snapshots) {
      if (header.origin === 'subagent') continue
      const snap = projections?.getProjectionsFromCache?.(header, ['title'])
        ?? cache?.cachedSnapshot?.(header, ['title'])
      const title = snap?.values?.title?.title
      const workspacePath = workspaceBySession.get(header.id)
      const boundBot = this.botManager?.resolveBotBySession(header.id)
      rows.push({
        sessionId: header.id,
        ...(typeof title === 'string' && title !== '' ? { title } : {}),
        cwd: header.cwd ?? '',
        createdAt: header.createdAt,
        ...(workspacePath === undefined ? {} : { workspacePath }),
        ...(boundBot === undefined ? {} : { boundBotId: boundBot.id }),
      })
    }
    rows.sort((left, right) => right.createdAt - left.createdAt)
    return rows.slice(0, 100)
  }

  @Remote
  async listDispatches(input?: { readonly botId?: string }): Promise<{ readonly dispatches: readonly DispatchView[] }> {
    return { dispatches: this.bridge?.listViews(input?.botId === undefined ? {} : { botId: input.botId }) ?? [] }
  }

  @Remote
  async readCoreMemory(input?: { readonly botId?: string }): Promise<CoreMemoryView> {
    if (this.memoryRegistry === undefined) {
      throw new Error('dsh-manager: memory registry is not initialized')
    }
    const targetBotId = input?.botId?.trim() || DEFAULT_BOT_ID
    const bot = this.botManager?.getRecord(targetBotId)
    if (bot === undefined) {
      return this.memoryRegistry.sharedStore().readCoreView()
    }
    const store = this.memoryRegistry.storeForBot(bot)
    if (store === undefined) {
      return {
        path: '(disabled: memoryMode="none")',
        content: '',
        bytes: 0,
        truncated: false,
        topics: [],
        logs: [],
      }
    }
    return store.readCoreView()
  }

  async persistedMainCount(): Promise<number> {
    if (this.botManager === undefined) return 0
    return await this.botManager.persistedBotCount()
  }
}

export default DshManagerSteward
