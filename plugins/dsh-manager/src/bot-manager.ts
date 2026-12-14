import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentHandle, AgentOptions } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import {
  DEFAULT_BOT_KEY,
  MAIN_RECORD_KEY,
  type BotKey,
  type BotRecord,
  type stewardDomain,
} from './domain.ts'
import { agentPresetFields } from './agent-preset.ts'
import { getOptionalService } from './optional-service.ts'
import {
  DEFAULT_BOT_ID,
  type BotModelOverride,
  type BotView,
  type MainSessionView,
  type MemoryMode,
} from './wire-types.ts'

export const MAIN_SESSION_TITLE = 'Steward Main'
export const DEFAULT_BOT_NAME = '默认 Bot'

const BOT_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/

interface DefaultModelServiceLike {
  currentSelection?: () => {
    readonly provider?: string
    readonly model?: string
    readonly reasoningEffort?: ReasoningEffortId
  }
}

interface SessionTitleServiceLike {
  rename?: (session: Session, title: string) => unknown
}

interface WorkspaceLike {
  readonly path?: string
  attachSession?(sessionId: SessionId): Promise<void>
}

interface WorkspaceRegistryLike {
  resolveByPath?(path: string): Promise<WorkspaceLike | undefined>
  create?(path: string, title?: string): Promise<WorkspaceLike>
  list?(): readonly WorkspaceLike[]
}

export function resolveAgentModelOptions(
  ctx: Context,
  override?: {
    readonly provider?: string | undefined
    readonly model?: string | undefined
    readonly reasoningEffort?: string | undefined
  },
): AgentOptions {
  const selection = getOptionalService<DefaultModelServiceLike>(ctx, 'agentDefaultModel')?.currentSelection?.()
  const result: AgentOptions = {}
  const hasExplicitModel = Boolean(override?.provider || override?.model)
  if (selection?.provider) result.provider = selection.provider
  if (selection?.model) result.model = selection.model
  if (
    selection?.reasoningEffort
    && (
      !hasExplicitModel
      || (override?.provider === selection.provider && override?.model === selection.model)
    )
  ) {
    result.reasoningEffort = selection.reasoningEffort
  }
  if (override?.provider) result.provider = override.provider
  if (override?.model) result.model = override.model
  if (override?.reasoningEffort) {
    result.reasoningEffort = override.reasoningEffort as ReasoningEffortId
  }
  return result
}

function applyModelSelectionToAgent(
  ctx: Context,
  agent: Agent | undefined,
  override: BotModelOverride | undefined,
): void {
  if (agent === undefined) return
  const opts = resolveAgentModelOptions(ctx, override)
  if (!opts.provider || !opts.model) return
  const modelSvc = (agent as unknown as {
    model?: {
      current?(): { readonly provider?: string; readonly model?: string; readonly reasoningEffort?: string } | undefined
      select?(selection: { readonly provider: string; readonly model: string; readonly reasoningEffort?: string }): void
    }
  }).model
  if (modelSvc?.select === undefined) return
  const cur = modelSvc.current?.()
  if (
    cur?.provider === opts.provider
    && cur?.model === opts.model
    && cur?.reasoningEffort === opts.reasoningEffort
  ) {
    return
  }
  modelSvc.select({
    provider: opts.provider,
    model: opts.model,
    ...(opts.reasoningEffort === undefined ? {} : { reasoningEffort: opts.reasoningEffort }),
  })
}

export function applySessionTitle(ctx: Context, session: Session | undefined, title: string): void {
  if (session === undefined) return
  const titleSvc = getOptionalService<SessionTitleServiceLike>(ctx, 'sessionTitle')
  try {
    if (titleSvc?.rename !== undefined) {
      titleSvc.rename(session, title)
      return
    }
    (session as unknown as { append(type: string, data: unknown): unknown }).append('session/title', {
      title,
      messageSeqs: [],
      source: { kind: 'user' },
    })
  } catch {
  }
}

function isSessionNotFoundError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  if (error.name === 'SessionPersistenceNotFoundError') return true
  return /\bnot found\b/i.test(error.message)
}

function assertExistingDirectory(rawPath: string): string {
  const resolved = resolve(rawPath.trim())
  let isDir = false
  try {
    isDir = statSync(resolved).isDirectory()
  } catch {
    isDir = false
  }
  if (!isDir) {
    throw new Error(`Target workspace directory does not exist or is not a directory: ${rawPath}`)
  }
  return resolved
}

function sessionTitleForBot(bot: Pick<BotRecord, 'id' | 'name'>): string {
  return bot.id === DEFAULT_BOT_ID ? MAIN_SESSION_TITLE : `Bot: ${bot.name}`
}

function synthesizeSessionIdForBot(botId: string): SessionId {
  if (botId === DEFAULT_BOT_ID) return brandString<SessionId>(`steward-main-${randomUUID()}`)
  const safePrefix = botId.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 24)
  return brandString<SessionId>(`steward-bot-${safePrefix}-${randomUUID()}`)
}

async function attachSessionToWorkspace(ctx: Context, sessionId: string, cwd: string): Promise<void> {
  const registry = getOptionalService<WorkspaceRegistryLike>(ctx, 'workspaceRegistry')
  if (registry === undefined || sessionId === '') return
  try {
    let workspace = registry.resolveByPath === undefined ? undefined : await registry.resolveByPath(cwd)
    if (workspace === undefined && registry.list !== undefined) {
      workspace = registry.list().find(item => item.path === cwd)
    }
    if (workspace === undefined && registry.create !== undefined) {
      workspace = await registry.create(cwd)
    }
    await workspace?.attachSession?.(brandString<SessionId>(sessionId))
  } catch (error) {
    const logger = (ctx as unknown as { logger?: { warn?: (message: string) => void } }).logger
    logger?.warn?.(`dsh-manager: could not attach bot session ${sessionId} to workspace '${cwd}': ${String(error)}`)
  }
}

export interface CreateBotParams {
  readonly id?: string | undefined
  readonly name: string
  readonly cwd?: string | undefined
  readonly persona?: string | undefined
  readonly enabled?: boolean | undefined
  readonly memoryMode?: MemoryMode | undefined
  readonly enableDispatch?: boolean | undefined
  readonly modelOverride?: BotModelOverride | null | undefined
}

export interface UpdateBotParams {
  readonly botId: string
  readonly name?: string | undefined
  readonly enabled?: boolean | undefined
  readonly persona?: string | undefined
  readonly cwd?: string | undefined
  readonly memoryMode?: MemoryMode | undefined
  readonly enableDispatch?: boolean | undefined
  readonly modelOverride?: BotModelOverride | null | undefined
}

export class BotManager {
  private readonly liveHandles = new Map<string, AgentHandle>()
  private readonly ensuring = new Map<string, Promise<BotRecord>>()
  private readonly changeListeners = new Set<() => void>()
  private mutationQueue = Promise.resolve()
  private migrated = false
  private disposed = false

  constructor(
    private readonly ctx: Context,
    private readonly domain: Domain<typeof stewardDomain>,
    private readonly homeRepoRoot: string,
    private readonly legacyPinnedSessionId?: string,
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

  private async putBot(key: BotKey, record: BotRecord): Promise<void> {
    await this.domain.table('bots').put(key, record)
    this.notifyChanged()
  }

  dispose(): void {
    this.disposed = true
    this.changeListeners.clear()
  }

  private serialize<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.mutationQueue.then(fn, fn)
    this.mutationQueue = run.then(() => undefined, () => undefined)
    return run
  }

  async migrateLegacyIfNeeded(): Promise<void> {
    if (this.migrated) return
    await this.serialize(async () => {
      if (this.migrated) return
      const botsTable = this.domain.table('bots')
      const mainTable = this.domain.table('main')
      const legacy = mainTable.get(MAIN_RECORD_KEY)
      if (botsTable.size === 0 && legacy !== undefined) {
        const migratedBot: BotRecord = {
          id: DEFAULT_BOT_ID,
          name: DEFAULT_BOT_NAME,
          enabled: true,
          persona: '',
          cwd: legacy.cwd,
          customCwd: legacy.pinned,
          sessionId: legacy.sessionId,
          pinned: legacy.pinned,
          memoryMode: 'isolated',
          enableDispatch: true,
          createdAt: legacy.createdAt,
          updatedAt: legacy.updatedAt,
        }
        await this.putBot(DEFAULT_BOT_KEY, migratedBot)
      }
      if (legacy !== undefined) {
        await mainTable.delete(MAIN_RECORD_KEY)
      }
      this.migrated = true
    })
  }

  listRecords(): BotRecord[] {
    return [...this.domain.table('bots').entries()]
      .map(([, record]) => record)
      .sort((a, b) => {
        if (a.id === DEFAULT_BOT_ID && b.id !== DEFAULT_BOT_ID) return -1
        if (b.id === DEFAULT_BOT_ID && a.id !== DEFAULT_BOT_ID) return 1
        return a.createdAt - b.createdAt
      })
  }

  getRecord(botId: string = DEFAULT_BOT_ID): BotRecord | undefined {
    return this.domain.table('bots').get(botId as BotKey)
  }

  resolveBotBySession(sessionId: string | undefined): BotRecord | undefined {
    if (sessionId === undefined || sessionId === '') return undefined
    for (const [, record] of this.domain.table('bots').entries()) {
      if (record.sessionId === sessionId) return record
    }
    return undefined
  }

  isAnyBotSession(sessionId: string | undefined): boolean {
    return this.resolveBotBySession(sessionId) !== undefined
  }

  getSessionId(botId: string = DEFAULT_BOT_ID): string | undefined {
    const id = this.getRecord(botId)?.sessionId
    return id === undefined || id === '' ? undefined : id
  }

  async persistedBotCount(): Promise<number> {
    await this.migrateLegacyIfNeeded()
    return this.domain.table('bots').size
  }

  viewOf(record: BotRecord, memoryPath?: string): BotView {
    const agents = getOptionalService<Context['agents']>(this.ctx, 'agents')
    const live = record.enabled && record.sessionId !== ''
      ? agents?.get(brandString<SessionId>(record.sessionId))
      : undefined
    const status = !record.enabled
      ? 'disabled'
      : (live === undefined ? 'offline' : live.status)
    return {
      id: record.id,
      name: record.name,
      enabled: record.enabled,
      persona: record.persona,
      cwd: record.cwd,
      sessionId: record.sessionId,
      pinned: record.pinned || (record.id === DEFAULT_BOT_ID && this.legacyPinnedSessionId !== undefined),
      status,
      memoryMode: record.memoryMode,
      ...(memoryPath === undefined ? {} : { memoryPath }),
      ...(record.modelOverride === undefined ? {} : { modelOverride: record.modelOverride }),
      enableDispatch: record.enableDispatch,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    }
  }

  mainViewOf(record: BotRecord | undefined): MainSessionView | undefined {
    if (record === undefined || record.sessionId === '') return undefined
    const agents = getOptionalService<Context['agents']>(this.ctx, 'agents')
    const live = record.enabled ? agents?.get(brandString<SessionId>(record.sessionId)) : undefined
    return {
      sessionId: record.sessionId,
      cwd: record.cwd,
      createdAt: record.createdAt,
      pinned: record.pinned || (record.id === DEFAULT_BOT_ID && this.legacyPinnedSessionId !== undefined),
      status: live === undefined ? 'offline' : live.status,
    }
  }

  async ensureBoot(): Promise<void> {
    await this.migrateLegacyIfNeeded()
    await this.ensureDefaultSeeded()
    const enabledBots = this.listRecords().filter(bot => bot.enabled)
    for (const bot of enabledBots) {
      try {
        await this.ensureBot(bot.id)
      } catch (error) {
        if (bot.id === DEFAULT_BOT_ID && this.legacyPinnedSessionId !== undefined) {
          throw error
        }
        const logger = (this.ctx as unknown as { logger?: { warn?: (message: string) => void } }).logger
        logger?.warn?.(`dsh-manager: failed to initialize bot '${bot.id}': ${String(error)}`)
      }
    }
  }

  private async ensureDefaultSeeded(): Promise<BotRecord> {
    await this.migrateLegacyIfNeeded()
    return await this.serialize(async () => {
      const existing = this.getRecord(DEFAULT_BOT_ID)
      if (existing !== undefined) return existing
      const now = Date.now()
      const seed: BotRecord = {
        id: DEFAULT_BOT_ID,
        name: DEFAULT_BOT_NAME,
        enabled: true,
        persona: '',
        cwd: this.homeRepoRoot,
        customCwd: false,
        sessionId: '',
        pinned: false,
        memoryMode: 'isolated',
        enableDispatch: true,
        createdAt: now,
        updatedAt: now,
      }
      if (this.domain.table('bots').size === 0) {
        await this.putBot(DEFAULT_BOT_KEY, seed)
        return seed
      }
      return this.listRecords()[0] ?? seed
    })
  }

  async ensureBot(botId: string = DEFAULT_BOT_ID): Promise<BotRecord> {
    await this.migrateLegacyIfNeeded()
    if (botId === DEFAULT_BOT_ID && this.getRecord(DEFAULT_BOT_ID) === undefined && this.domain.table('bots').size === 0) {
      await this.ensureDefaultSeeded()
    }
    const inflight = this.ensuring.get(botId)
    if (inflight !== undefined) return await inflight
    const pending = this.ensureBotInner(botId).finally(() => {
      if (this.ensuring.get(botId) === pending) this.ensuring.delete(botId)
    })
    this.ensuring.set(botId, pending)
    return await pending
  }

  async ensureLiveAgent(botId: string = DEFAULT_BOT_ID): Promise<Agent> {
    const record = await this.ensureBot(botId)
    const agents = getOptionalService<Context['agents']>(this.ctx, 'agents')
    if (agents === undefined) {
      throw new Error('dsh-manager: agents service is unavailable')
    }
    const live = agents.get(brandString<SessionId>(record.sessionId))
    if (live === undefined) {
      throw new Error(`dsh-manager: bot '${record.id}' session ${record.sessionId} is not live`)
    }
    return live
  }

  private async ensureBotInner(botId: string): Promise<BotRecord> {
    if (this.disposed) {
      throw new Error('dsh-manager: steward service is disposed')
    }
    const existing = this.getRecord(botId)
    if (existing === undefined) {
      throw new Error(`dsh-manager: unknown bot '${botId}'`)
    }
    if (!existing.enabled) {
      throw new Error(`dsh-manager: bot '${botId}' is disabled`)
    }
    const agents = getOptionalService<Context['agents']>(this.ctx, 'agents')
    if (agents === undefined) {
      throw new Error('dsh-manager: agents service is unavailable')
    }
    const agentOptions = resolveAgentModelOptions(this.ctx, existing.modelOverride)
    const preset = agentPresetFields(this.ctx)

    if (botId === DEFAULT_BOT_ID && this.legacyPinnedSessionId !== undefined) {
      const pinned = await this.ensurePinned(agents, existing, this.legacyPinnedSessionId, agentOptions)
      if (pinned === undefined) {
        throw new Error(`dsh-manager: configured mainSessionId '${this.legacyPinnedSessionId}' does not exist in session persistence`)
      }
      await attachSessionToWorkspace(this.ctx, pinned.sessionId, pinned.cwd)
      return pinned
    }

    if (existing.pinned && existing.sessionId !== '') {
      const pinned = await this.ensurePinned(agents, existing, existing.sessionId, agentOptions)
      if (pinned !== undefined) {
        await attachSessionToWorkspace(this.ctx, pinned.sessionId, pinned.cwd)
        return pinned
      }
    }

    if (
      botId === DEFAULT_BOT_ID
      && !existing.customCwd
      && !existing.pinned
      && existing.cwd !== this.homeRepoRoot
    ) {
      const reanchored = await this.reanchorAtCwd(agents, existing, this.homeRepoRoot, agentOptions)
      await attachSessionToWorkspace(this.ctx, reanchored.sessionId, reanchored.cwd)
      return reanchored
    }

    if (existing.sessionId !== '') {
      const targetId = brandString<SessionId>(existing.sessionId)
      const alreadyLive = agents.get(targetId)
      if (alreadyLive !== undefined) {
        if (existing.modelOverride !== undefined) {
          applyModelSelectionToAgent(this.ctx, alreadyLive, existing.modelOverride)
        }
        await attachSessionToWorkspace(this.ctx, existing.sessionId, existing.cwd)
        return existing
      }
      try {
        const resumed = await agents.resume({
          resumeSessionId: targetId,
          agentOptions,
          ...(preset.setup === undefined ? {} : { setup: preset.setup }),
        })
        const latest = this.getRecord(existing.id)
        if (this.disposed || latest === undefined || !latest.enabled) {
          await resumed.dispose().catch(() => {})
          throw new Error(this.disposed
            ? 'dsh-manager: steward service is disposed'
            : `dsh-manager: bot '${existing.id}' is unavailable after resume`)
        }
        if (latest.modelOverride !== undefined) {
          applyModelSelectionToAgent(this.ctx, resumed.agent, latest.modelOverride)
        }
        this.trackHandle(existing.id, resumed)
        await attachSessionToWorkspace(this.ctx, existing.sessionId, existing.cwd)
        return latest
      } catch (error) {
        if (!isSessionNotFoundError(error)) throw error
      }
      const recreated = await agents.create({
        sessionId: targetId,
        agentOptions,
        meta: { cwd: existing.cwd, ...preset.meta },
        ...(preset.setup === undefined ? {} : { setup: preset.setup }),
      })
      const latestAfterCreate = this.getRecord(existing.id)
      if (this.disposed || latestAfterCreate === undefined || !latestAfterCreate.enabled) {
        await recreated.dispose().catch(() => {})
        throw new Error(this.disposed
          ? 'dsh-manager: steward service is disposed'
          : `dsh-manager: bot '${existing.id}' is unavailable after create`)
      }
      applySessionTitle(this.ctx, recreated.agent.session, sessionTitleForBot(latestAfterCreate))
      this.trackHandle(existing.id, recreated)
      await attachSessionToWorkspace(this.ctx, existing.sessionId, existing.cwd)
      return latestAfterCreate
    }

    const sessionId = synthesizeSessionIdForBot(existing.id)
    const created = await agents.create({
      sessionId,
      agentOptions,
      meta: { cwd: existing.cwd, ...preset.meta },
      ...(preset.setup === undefined ? {} : { setup: preset.setup }),
    })
    if (this.disposed) {
      await created.dispose().catch(() => {})
      throw new Error('dsh-manager: steward service is disposed')
    }
    const updated = await this.serialize(async () => {
      const latest = this.getRecord(existing.id)
      if (latest === undefined || !latest.enabled) return undefined
      const next: BotRecord = {
        ...latest,
        sessionId,
        pinned: false,
        updatedAt: Date.now(),
      }
      await this.putBot(existing.id as BotKey, next)
      return next
    })
    if (updated === undefined) {
      await created.dispose().catch(() => {})
      throw new Error(`dsh-manager: bot '${existing.id}' was deleted or disabled during initialization`)
    }
    applySessionTitle(this.ctx, created.agent.session, sessionTitleForBot(updated))
    this.trackHandle(existing.id, created)
    await attachSessionToWorkspace(this.ctx, updated.sessionId, updated.cwd)
    return updated
  }

  private assertSessionNotBoundElsewhere(botId: string, sessionId: string): void {
    for (const [, other] of this.domain.table('bots').entries()) {
      if (other.id !== botId && other.sessionId === sessionId) {
        throw new Error(`dsh-manager: session '${sessionId}' is already bound to bot '${other.name}' (${other.id})`)
      }
    }
  }

  private async ensurePinned(
    agents: Context['agents'],
    existing: BotRecord,
    pinnedId: string,
    agentOptions: AgentOptions,
  ): Promise<BotRecord | undefined> {
    const preset = agentPresetFields(this.ctx)
    this.assertSessionNotBoundElsewhere(existing.id, pinnedId)
    const targetId = brandString<SessionId>(pinnedId)
    const live = agents.get(targetId)
    let resumedHandle: AgentHandle | undefined
    let cwd = live?.session.header.cwd
    if (live === undefined) {
      try {
        resumedHandle = await agents.resume({
          resumeSessionId: targetId,
          agentOptions,
          ...(preset.setup === undefined ? {} : { setup: preset.setup }),
        })
        if (this.disposed) {
          await resumedHandle.dispose().catch(() => {})
          throw new Error('dsh-manager: steward service is disposed')
        }
        cwd = resumedHandle.agent.session.header.cwd
      } catch (error) {
        if (!isSessionNotFoundError(error)) throw error
        const logger = (this.ctx as unknown as { logger?: { warn?: (message: string) => void } }).logger
        logger?.warn?.(`dsh-manager: pinned session '${pinnedId}' for bot '${existing.id}' is not in session persistence`)
        return undefined
      }
    }
    const disposePendingResume = async () => {
      if (resumedHandle !== undefined) {
        await resumedHandle.dispose().catch(() => {})
      }
    }
    if (existing.sessionId !== pinnedId && cwd === undefined) {
      await disposePendingResume()
      const logger = (this.ctx as unknown as { logger?: { warn?: (message: string) => void } }).logger
      logger?.warn?.(`dsh-manager: pinned session '${pinnedId}' has no stored cwd to anchor against`)
      return undefined
    }

    let committed: BotRecord | undefined
    try {
      committed = await this.serialize(async () => {
        const latest = this.getRecord(existing.id)
        if (latest === undefined) {
          throw new Error(`dsh-manager: unknown bot '${existing.id}'`)
        }
        this.assertSessionNotBoundElsewhere(existing.id, pinnedId)
        if (latest.sessionId === pinnedId && latest.pinned && (cwd === undefined || cwd === latest.cwd)) {
          return latest
        }
        const next: BotRecord = {
          ...latest,
          sessionId: pinnedId,
          ...(cwd === undefined ? {} : { cwd }),
          pinned: true,
          updatedAt: Date.now(),
        }
        await this.putBot(existing.id as BotKey, next)
        return next
      })
    } catch (error) {
      await disposePendingResume()
      throw error
    }

    if (existing.sessionId !== '' && existing.sessionId !== pinnedId) {
      await this.disposeTrackedHandle(existing.id, existing.sessionId)
    }
    if (committed.modelOverride !== undefined) {
      applyModelSelectionToAgent(this.ctx, resumedHandle?.agent ?? live, committed.modelOverride)
    }
    if (resumedHandle !== undefined) {
      this.trackHandle(existing.id, resumedHandle)
    }
    return committed
  }

  private async reanchorAtCwd(
    agents: Context['agents'],
    existing: BotRecord,
    nextCwd: string,
    agentOptions: AgentOptions,
  ): Promise<BotRecord> {
    const preset = agentPresetFields(this.ctx)
    await this.disposeTrackedHandle(existing.id, existing.sessionId)
    const sessionId = synthesizeSessionIdForBot(existing.id)
    const created = await agents.create({
      sessionId,
      agentOptions,
      meta: { cwd: nextCwd, ...preset.meta },
      ...(preset.setup === undefined ? {} : { setup: preset.setup }),
    })
    if (this.disposed) {
      await created.dispose().catch(() => {})
      throw new Error('dsh-manager: steward service is disposed')
    }
    const updated = await this.serialize(async () => {
      const latest = this.getRecord(existing.id)
      if (latest === undefined || !latest.enabled) return undefined
      const next: BotRecord = {
        ...latest,
        sessionId,
        cwd: nextCwd,
        pinned: false,
        updatedAt: Date.now(),
      }
      await this.putBot(existing.id as BotKey, next)
      return next
    })
    if (updated === undefined) {
      await created.dispose().catch(() => {})
      throw new Error(`dsh-manager: bot '${existing.id}' was deleted or disabled during re-anchor`)
    }
    applySessionTitle(this.ctx, created.agent.session, sessionTitleForBot(updated))
    this.trackHandle(existing.id, created)
    return updated
  }

  async pinBotSession(botId: string, sessionId: string): Promise<BotRecord> {
    await this.migrateLegacyIfNeeded()
    if (botId === DEFAULT_BOT_ID && this.getRecord(DEFAULT_BOT_ID) === undefined) {
      await this.ensureDefaultSeeded()
    }
    const existing = this.getRecord(botId)
    if (existing === undefined) {
      throw new Error(`dsh-manager: unknown bot '${botId}'`)
    }
    const agents = getOptionalService<Context['agents']>(this.ctx, 'agents')
    if (agents === undefined) {
      throw new Error('dsh-manager: agents service is unavailable')
    }
    const pinnedId = sessionId.trim()
    if (pinnedId === '') {
      throw new Error('dsh-manager: a session id is required to pin a bot session')
    }
    this.assertSessionNotBoundElsewhere(botId, pinnedId)
    const agentOptions = resolveAgentModelOptions(this.ctx, existing.modelOverride)
    const record = await this.ensurePinned(agents, existing, pinnedId, agentOptions)
    if (record === undefined) {
      throw new Error(`dsh-manager: session '${pinnedId}' does not exist in session persistence`)
    }
    await attachSessionToWorkspace(this.ctx, record.sessionId, record.cwd)
    return record
  }

  async clearBotPin(botId: string): Promise<BotRecord> {
    await this.migrateLegacyIfNeeded()
    const existing = this.getRecord(botId)
    if (existing === undefined) {
      throw new Error(`dsh-manager: unknown bot '${botId}'`)
    }
    await this.disposeTrackedHandle(botId, existing.sessionId)
    await this.serialize(async () => {
      const latest = this.getRecord(botId) ?? existing
      await this.putBot(botId as BotKey, {
        ...latest,
        sessionId: '',
        pinned: false,
        ...(botId === DEFAULT_BOT_ID ? { cwd: this.homeRepoRoot, customCwd: false } : {}),
        updatedAt: Date.now(),
      })
    })
    const latest = this.getRecord(botId)!
    if (!latest.enabled) return latest
    return await this.ensureBot(botId)
  }

  async createBot(params: CreateBotParams): Promise<BotRecord> {
    await this.migrateLegacyIfNeeded()
    const name = params.name.trim()
    if (name === '') {
      throw new Error('dsh-manager: bot name is required')
    }
    const cwd = params.cwd?.trim() ? assertExistingDirectory(params.cwd) : this.homeRepoRoot
    const created = await this.serialize(async () => {
      const id = this.allocateBotId(params.id, name)
      const now = Date.now()
      const record: BotRecord = {
        id,
        name,
        enabled: params.enabled ?? true,
        persona: params.persona?.trim() ?? '',
        cwd,
        customCwd: cwd !== this.homeRepoRoot,
        sessionId: '',
        pinned: false,
        memoryMode: params.memoryMode ?? 'isolated',
        ...(params.modelOverride ? { modelOverride: params.modelOverride } : {}),
        enableDispatch: params.enableDispatch ?? true,
        createdAt: now,
        updatedAt: now,
      }
      await this.putBot(id as BotKey, record)
      return record
    })
    if (created.enabled && getOptionalService<Context['agents']>(this.ctx, 'agents') !== undefined) {
      return await this.ensureBot(created.id)
    }
    return created
  }

  async updateBot(params: UpdateBotParams): Promise<BotRecord> {
    await this.migrateLegacyIfNeeded()
    const existing = this.getRecord(params.botId)
    if (existing === undefined) {
      throw new Error(`dsh-manager: unknown bot '${params.botId}'`)
    }
    if (params.name !== undefined && params.name.trim() === '') {
      throw new Error('dsh-manager: bot name cannot be empty')
    }
    const nextCwd = params.cwd !== undefined ? assertExistingDirectory(params.cwd) : existing.cwd
    const cwdChanged = nextCwd !== existing.cwd
    const nextEnabled = params.enabled ?? existing.enabled

    if ((cwdChanged || !nextEnabled) && existing.sessionId !== '') {
      await this.disposeTrackedHandle(existing.id, existing.sessionId)
    }

    const updated = await this.serialize(async () => {
      const latest = this.getRecord(params.botId)
      if (latest === undefined) {
        throw new Error(`dsh-manager: unknown bot '${params.botId}'`)
      }
      const modelOverride = params.modelOverride === undefined
        ? latest.modelOverride
        : (params.modelOverride === null ? undefined : params.modelOverride)
      const next: BotRecord = {
        id: latest.id,
        name: params.name === undefined ? latest.name : params.name.trim(),
        enabled: nextEnabled,
        persona: params.persona === undefined ? latest.persona : params.persona,
        cwd: nextCwd,
        customCwd: params.cwd !== undefined ? (nextCwd !== this.homeRepoRoot) : latest.customCwd,
        sessionId: cwdChanged ? '' : latest.sessionId,
        pinned: cwdChanged ? false : latest.pinned,
        memoryMode: params.memoryMode ?? latest.memoryMode,
        ...(modelOverride === undefined ? {} : { modelOverride }),
        enableDispatch: params.enableDispatch ?? latest.enableDispatch,
        createdAt: latest.createdAt,
        updatedAt: Date.now(),
      }
      await this.putBot(latest.id as BotKey, next)
      return next
    })

    const agents = getOptionalService<Context['agents']>(this.ctx, 'agents')
    if (updated.enabled && (cwdChanged || (!existing.enabled && nextEnabled)) && agents !== undefined) {
      return await this.ensureBot(updated.id)
    }
    if (updated.enabled && params.modelOverride !== undefined && updated.sessionId !== '' && agents !== undefined) {
      const live = agents.get(brandString<SessionId>(updated.sessionId))
      applyModelSelectionToAgent(this.ctx, live, updated.modelOverride)
    }
    return updated
  }

  async deleteBot(botId: string): Promise<boolean> {
    await this.migrateLegacyIfNeeded()
    if (botId === DEFAULT_BOT_ID) {
      throw new Error(`dsh-manager: default bot '${DEFAULT_BOT_ID}' cannot be deleted; disable it instead`)
    }
    const existing = this.getRecord(botId)
    if (existing === undefined) return false
    await this.disposeTrackedHandle(botId, existing.sessionId)
    await this.serialize(async () => {
      await this.domain.table('bots').delete(botId as BotKey)
      this.notifyChanged()
    })
    return true
  }

  private allocateBotId(explicitId: string | undefined, name: string): string {
    const botsTable = this.domain.table('bots')
    if (explicitId !== undefined && explicitId.trim() !== '') {
      const candidate = explicitId.trim().toLowerCase()
      if (!BOT_ID_RE.test(candidate)) {
        throw new Error(`dsh-manager: invalid bot id '${explicitId}' (expected lowercase letters, digits, '-' or '_')`)
      }
      if (botsTable.get(candidate as BotKey) !== undefined) {
        throw new Error(`dsh-manager: bot id '${candidate}' already exists`)
      }
      return candidate
    }
    const ascii = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24)
    const prefix = ascii === '' ? 'bot' : ascii
    if (prefix !== DEFAULT_BOT_ID && BOT_ID_RE.test(prefix) && botsTable.get(prefix as BotKey) === undefined) {
      return prefix
    }
    const fallback = `${prefix}-${randomUUID().slice(0, 8)}`
    return fallback
  }

  private async disposeTrackedHandle(botId: string, sessionId: string): Promise<void> {
    const handle = this.liveHandles.get(botId)
    if (handle !== undefined && (sessionId === '' || handle.agent.id === sessionId)) {
      this.liveHandles.delete(botId)
      await handle.dispose().catch(() => {})
    }
  }

  private trackHandle(botId: string, handle: AgentHandle): void {
    this.liveHandles.set(botId, handle)
    this.ctx.effect(() => async () => {
      if (this.liveHandles.get(botId) === handle) {
        this.liveHandles.delete(botId)
      }
      await handle.dispose().catch(() => {})
    }, `dsh-manager: dispose bot session ${botId}/${handle.agent.id}`)
  }
}
