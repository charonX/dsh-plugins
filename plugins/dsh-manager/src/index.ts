import { join, resolve } from 'node:path'
import { Service, type Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import z from '@deepseek-ai/schemastery'
import { stewardDomain } from './domain.ts'
import { MainSessionManager } from './main-session.ts'
import {
  createMemoryTools,
  DEFAULT_MEMORY_BUDGET_BYTES,
  registerStewardMemoryPrompts,
  StewardMemoryStore,
} from './memory.ts'
import { createReportBackTool, createSessionBridgeTools, SessionBridge } from './session-bridge.ts'
import type { CoreMemoryView, DispatchView, MainSessionView, StewardStatusView } from './wire-types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    dshManagerSteward: DshManagerSteward
  }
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
  private mainManager?: MainSessionManager
  private memoryStore?: StewardMemoryStore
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

    const mainManager = new MainSessionManager(this.ctx, domain, this.homeRepoRoot, this.mainSessionId)
    const memoryStore = new StewardMemoryStore(
      this.memoryRoot,
      this.config.memoryBudgetBytes ?? DEFAULT_MEMORY_BUDGET_BYTES,
      this.config.requireCoreMemoryApproval ?? true,
    )
    const bridge = new SessionBridge(this.ctx, domain, mainManager)
    this.mainManager = mainManager
    this.memoryStore = memoryStore
    this.bridge = bridge

    this.ctx.effect(() => () => { mainManager.dispose() }, 'dsh-manager: dispose main manager')
    bridge.installLifecycle()

    const isMainSession = (agent: Agent | undefined): boolean => {
      const mainId = mainManager.getSessionId()
      return agent !== undefined && mainId !== undefined && agent.id === mainId
    }

    registerStewardMemoryPrompts(this.ctx, memoryStore, () => mainManager.getSessionId())

    const homeRepoRoot = this.homeRepoRoot
    this.ctx.inject(['tools'], (toolsCtx) => {
      const mainStatusTool = defineTool({
        name: 'steward_main_status',
        description: 'Inspect Steward Main session id, workspace root, and dispatched session summary.',
        parameters: {},
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              homeRepoRoot: { type: 'string', required: true },
              mainSessionId: { type: 'string' },
              activeDispatches: { type: 'integer', required: true },
            },
          },
          render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
        },
        isConcurrencySafe: () => true,
        execute: async () => {
          const dispatches = bridge.listViews()
          const mainId = mainManager.getSessionId()
          return {
            homeRepoRoot,
            ...(mainId === undefined ? {} : { mainSessionId: mainId }),
            activeDispatches: dispatches.filter(item => item.status === 'running').length,
          }
        },
        presentCall: args => ({ card: 'generic', title: 'steward_main_status', rawInput: args }),
      })
      toolsCtx.effect(() => toolsCtx.tools.register(mainStatusTool), 'dsh-manager: register steward_main_status')
      for (const tool of createMemoryTools(this.ctx, memoryStore, isMainSession)) {
        toolsCtx.effect(() => toolsCtx.tools.register(tool, {
          when: ({ agent }) => isMainSession(agent),
        }), `dsh-manager: register ${tool.name}`)
      }
      for (const tool of createSessionBridgeTools(bridge, isMainSession)) {
        const isMainOnly = tool.name !== 'steward_session_list'
        toolsCtx.effect(() => toolsCtx.tools.register(
          tool,
          isMainOnly ? { when: ({ agent }) => isMainSession(agent) } : {},
        ), `dsh-manager: register ${tool.name}`)
      }
      const reportBackTool = createReportBackTool(bridge)
      toolsCtx.effect(() => toolsCtx.tools.register(reportBackTool, {
        when: ({ agent }) => bridge.isSpawnedSession(agent.id),
      }), 'dsh-manager: register steward_report_back')
    })

    this.ctx.inject(['agents'], () => {
      void mainManager.ensure().catch(() => {})
    })
  }

  @Remote
  async status(): Promise<StewardStatusView> {
    const main = this.mainManager?.view()
    return {
      homeRepoRoot: this.homeRepoRoot,
      ...(main === undefined ? {} : { main }),
      dispatches: this.bridge?.listViews() ?? [],
      memory: this.memoryStore?.readCoreView() ?? {
        path: join(this.memoryRoot, 'MEMORY.md'),
        content: '',
        bytes: 0,
        truncated: false,
        topics: [],
        logs: [],
      },
    }
  }

  @Remote
  async ensureMainSession(): Promise<MainSessionView> {
    if (this.mainManager === undefined) {
      throw new Error('dsh-manager: service is not initialized')
    }
    const record = await this.mainManager.ensure()
    return this.mainManager.view() ?? {
      sessionId: record.sessionId,
      cwd: record.cwd,
      createdAt: record.createdAt,
      status: 'offline',
    }
  }

  @Remote
  async listDispatches(): Promise<{ readonly dispatches: readonly DispatchView[] }> {
    return { dispatches: this.bridge?.listViews() ?? [] }
  }

  @Remote
  async readCoreMemory(): Promise<CoreMemoryView> {
    if (this.memoryStore === undefined) {
      throw new Error('dsh-manager: memory store is not initialized')
    }
    return this.memoryStore.readCoreView()
  }

  async persistedMainCount(): Promise<number> {
    if (this.mainManager === undefined) return 0
    return await this.mainManager.persistedMainCount()
  }
}

export default DshManagerSteward
