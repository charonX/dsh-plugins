import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentHandle, AgentOptions } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import { MAIN_RECORD_ID, MAIN_RECORD_KEY, type MainSessionRecord, type stewardDomain } from './domain.ts'
import { getOptionalService } from './optional-service.ts'
import type { MainSessionView } from './wire-types.ts'

export const MAIN_SESSION_TITLE = 'Steward Main'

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
  override?: { readonly provider?: string | undefined; readonly model?: string | undefined },
): AgentOptions {
  const selection = getOptionalService<DefaultModelServiceLike>(ctx, 'agentDefaultModel')?.currentSelection?.()
  const result: AgentOptions = {}
  if (selection?.provider) result.provider = selection.provider
  if (selection?.model) result.model = selection.model
  if (selection?.reasoningEffort) result.reasoningEffort = selection.reasoningEffort
  if (override?.provider) result.provider = override.provider
  if (override?.model) result.model = override.model
  return result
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

/**
 * Best-effort: make the main Session a member of the Workspace whose directory
 * is its cwd, so workspace-scoped consumers (IM session binding, sidebar
 * grouping) can see it. A Session created through `agents.create` is never
 * attached on its own, and `attachSession` rejects a cwd that differs from the
 * Workspace path, so an unregistered cwd first gets a Workspace of its own.
 */
async function attachSessionToWorkspace(ctx: Context, sessionId: string, cwd: string): Promise<void> {
  const registry = getOptionalService<WorkspaceRegistryLike>(ctx, 'workspaceRegistry')
  if (registry === undefined) return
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
    logger?.warn?.(`dsh-manager: could not attach main session ${sessionId} to workspace '${cwd}': ${String(error)}`)
  }
}

export class MainSessionManager {
  private liveHandle: AgentHandle | undefined
  private ensuring: Promise<MainSessionRecord> | undefined
  private disposed = false

  constructor(
    private readonly ctx: Context,
    private readonly domain: Domain<typeof stewardDomain>,
    private readonly homeRepoRoot: string,
    private readonly pinnedSessionId?: string,
  ) {}

  dispose(): void {
    this.disposed = true
  }

  getRecord(): MainSessionRecord | undefined {
    return this.domain.table('main').get(MAIN_RECORD_KEY)
  }

  getSessionId(): string | undefined {
    return this.getRecord()?.sessionId
  }

  async persistedMainCount(): Promise<number> {
    return this.domain.table('main').size
  }

  view(): MainSessionView | undefined {
    const record = this.getRecord()
    if (record === undefined) return undefined
    const agents = getOptionalService<Context['agents']>(this.ctx, 'agents')
    const live = agents?.get(brandString<SessionId>(record.sessionId))
    return {
      sessionId: record.sessionId,
      cwd: record.cwd,
      createdAt: record.createdAt,
      pinned: record.pinned || this.pinnedSessionId !== undefined,
      status: live === undefined ? 'offline' : live.status,
    }
  }

  async ensure(): Promise<MainSessionRecord> {
    if (this.ensuring !== undefined) return await this.ensuring
    const pending = this.ensureInner().finally(() => {
      if (this.ensuring === pending) this.ensuring = undefined
    })
    this.ensuring = pending
    return await pending
  }

  async ensureLiveAgent(): Promise<Agent> {
    const record = await this.ensure()
    const agents = getOptionalService<Context['agents']>(this.ctx, 'agents')
    if (agents === undefined) {
      throw new Error('dsh-manager: agents service is unavailable')
    }
    const live = agents.get(brandString<SessionId>(record.sessionId))
    if (live === undefined) {
      throw new Error(`dsh-manager: main session ${record.sessionId} is not live`)
    }
    return live
  }

  private async ensureInner(): Promise<MainSessionRecord> {
    if (this.disposed) {
      throw new Error('dsh-manager: steward service is disposed')
    }
    const agents = getOptionalService<Context['agents']>(this.ctx, 'agents')
    if (agents === undefined) {
      throw new Error('dsh-manager: agents service is unavailable')
    }
    const agentOptions = resolveAgentModelOptions(this.ctx)
    const existing = this.getRecord()
    if (this.pinnedSessionId !== undefined) {
      const pinned = await this.ensurePinned(agents, existing, this.pinnedSessionId, agentOptions)
      if (pinned === undefined) {
        throw new Error(`dsh-manager: configured mainSessionId '${this.pinnedSessionId}' does not exist in session persistence`)
      }
      await attachSessionToWorkspace(this.ctx, pinned.sessionId, pinned.cwd)
      return pinned
    }
    if (existing !== undefined && existing.pinned) {
      const pinned = await this.ensurePinned(agents, existing, existing.sessionId, agentOptions)
      if (pinned !== undefined) {
        await attachSessionToWorkspace(this.ctx, pinned.sessionId, pinned.cwd)
        return pinned
      }
    }
    if (existing !== undefined && existing.cwd !== this.homeRepoRoot) {
      const reanchored = await this.reanchor(agents, existing, agentOptions)
      await attachSessionToWorkspace(this.ctx, reanchored.sessionId, reanchored.cwd)
      return reanchored
    }
    if (existing !== undefined) {
      const targetId = brandString<SessionId>(existing.sessionId)
      const alreadyLive = agents.get(targetId)
      if (alreadyLive !== undefined) {
        await attachSessionToWorkspace(this.ctx, existing.sessionId, existing.cwd)
        return existing
      }
      try {
        const resumed = await agents.resume({ resumeSessionId: targetId, agentOptions })
        if (this.disposed) {
          await resumed.dispose().catch(() => {})
          throw new Error('dsh-manager: steward service is disposed')
        }
        this.trackHandle(resumed)
        await attachSessionToWorkspace(this.ctx, existing.sessionId, existing.cwd)
        return existing
      } catch (error) {
        if (!isSessionNotFoundError(error)) throw error
      }
      const recreated = await agents.create({
        sessionId: targetId,
        agentOptions,
        meta: { cwd: existing.cwd },
      })
      if (this.disposed) {
        await recreated.dispose().catch(() => {})
        throw new Error('dsh-manager: steward service is disposed')
      }
      applySessionTitle(this.ctx, recreated.agent.session, MAIN_SESSION_TITLE)
      this.trackHandle(recreated)
      await attachSessionToWorkspace(this.ctx, existing.sessionId, existing.cwd)
      return existing
    }

    const sessionId = brandString<SessionId>(`steward-main-${randomUUID()}`)
    const created = await agents.create({
      sessionId,
      agentOptions,
      meta: { cwd: this.homeRepoRoot },
    })
    if (this.disposed) {
      await created.dispose().catch(() => {})
      throw new Error('dsh-manager: steward service is disposed')
    }
    applySessionTitle(this.ctx, created.agent.session, MAIN_SESSION_TITLE)
    this.trackHandle(created)
    const now = Date.now()
    const record: MainSessionRecord = {
      id: MAIN_RECORD_ID,
      sessionId,
      cwd: this.homeRepoRoot,
      pinned: false,
      createdAt: now,
      updatedAt: now,
    }
    await this.domain.table('main').put(MAIN_RECORD_KEY, record)
    await attachSessionToWorkspace(this.ctx, sessionId, record.cwd)
    return record
  }

  /**
   * Anchor the main Session to a Session named by `mainSessionId` instead of a
   * synthesized one. The Session's own stored cwd decides its workspace, so the
   * Steward can live in any project; `homeRepoRoot` only keeps backing the
   * default memory directory. A pinned Session that is already live is not
   * tracked, so plugin reloads never close a conversation the user is in.
   */
  private async ensurePinned(
    agents: Context['agents'],
    existing: MainSessionRecord | undefined,
    pinnedId: string,
    agentOptions: AgentOptions,
  ): Promise<MainSessionRecord | undefined> {
    const targetId = brandString<SessionId>(pinnedId)
    const live = agents.get(targetId)
    let cwd = live?.session.header.cwd
    if (live === undefined) {
      try {
        const resumed = await agents.resume({ resumeSessionId: targetId, agentOptions })
        if (this.disposed) {
          await resumed.dispose().catch(() => {})
          throw new Error('dsh-manager: steward service is disposed')
        }
        this.trackHandle(resumed)
        cwd = resumed.agent.session.header.cwd
      } catch (error) {
        if (!isSessionNotFoundError(error)) throw error
        const logger = (this.ctx as unknown as { logger?: { warn?: (message: string) => void } }).logger
        logger?.warn?.(`dsh-manager: pinned main session '${pinnedId}' is not in session persistence`)
        return undefined
      }
    }
    if (existing !== undefined && existing.sessionId === pinnedId) {
      if (existing.pinned && (cwd === undefined || cwd === existing.cwd)) return existing
      const patched: MainSessionRecord = {
        ...existing,
        pinned: true,
        ...(cwd === undefined ? {} : { cwd }),
        updatedAt: Date.now(),
      }
      await this.domain.table('main').put(MAIN_RECORD_KEY, patched)
      return patched
    }
    if (cwd === undefined) {
      const logger = (this.ctx as unknown as { logger?: { warn?: (message: string) => void } }).logger
      logger?.warn?.(`dsh-manager: pinned main session '${pinnedId}' has no stored cwd to anchor against`)
      return undefined
    }
    const now = Date.now()
    const record: MainSessionRecord = {
      id: MAIN_RECORD_ID,
      sessionId: pinnedId,
      cwd,
      pinned: true,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    }
    await this.domain.table('main').put(MAIN_RECORD_KEY, record)
    const logger = (this.ctx as unknown as { logger?: { info?: (message: string) => void } }).logger
    logger?.info?.(
      existing === undefined
        ? `dsh-manager: anchored Steward Main to session '${pinnedId}' at '${cwd}'`
        : `dsh-manager: switched Steward Main from '${existing.sessionId}' to session '${pinnedId}' at '${cwd}'`,
    )
    return record
  }

  /**
   * Pin the main Session to one existing Session (UI entry point). Rejects when
   * the Session is unknown instead of minting a fresh one under the same id.
   */
  async pinTo(sessionId: string): Promise<MainSessionRecord> {
    const agents = getOptionalService<Context['agents']>(this.ctx, 'agents')
    if (agents === undefined) {
      throw new Error('dsh-manager: agents service is unavailable')
    }
    const pinnedId = sessionId.trim()
    if (pinnedId === '') {
      throw new Error('dsh-manager: a session id is required to pin the main session')
    }
    const record = await this.ensurePinned(
      agents,
      this.getRecord(),
      pinnedId,
      resolveAgentModelOptions(this.ctx),
    )
    if (record === undefined) {
      throw new Error(`dsh-manager: session '${pinnedId}' does not exist in session persistence`)
    }
    await attachSessionToWorkspace(this.ctx, record.sessionId, record.cwd)
    return record
  }

  /**
   * Drop the pin and fall back to the synthesized anchor at `homeRepoRoot`.
   * A pinned Session that already lives in `homeRepoRoot` simply stays main.
   */
  async clearPin(): Promise<MainSessionRecord> {
    const record = this.getRecord()
    if (record !== undefined && record.pinned) {
      await this.domain.table('main').put(MAIN_RECORD_KEY, {
        ...record,
        pinned: false,
        updatedAt: Date.now(),
      })
    }
    return await this.ensure()
  }

  /**
   * Re-anchor the single main Session when the configured workspace root moves.
   * The previous Session is left in persistence (still openable), only the
   * anchor record and therefore the main Session identity change.
   */
  private async reanchor(
    agents: Context['agents'],
    existing: MainSessionRecord,
    agentOptions: AgentOptions,
  ): Promise<MainSessionRecord> {
    const tracked = this.liveHandle
    if (tracked !== undefined && tracked.agent.id === existing.sessionId) {
      this.liveHandle = undefined
      await tracked.dispose().catch(() => {})
    }
    const sessionId = brandString<SessionId>(`steward-main-${randomUUID()}`)
    const created = await agents.create({
      sessionId,
      agentOptions,
      meta: { cwd: this.homeRepoRoot },
    })
    if (this.disposed) {
      await created.dispose().catch(() => {})
      throw new Error('dsh-manager: steward service is disposed')
    }
    applySessionTitle(this.ctx, created.agent.session, MAIN_SESSION_TITLE)
    this.trackHandle(created)
    const now = Date.now()
    const record: MainSessionRecord = {
      id: MAIN_RECORD_ID,
      sessionId,
      cwd: this.homeRepoRoot,
      pinned: false,
      createdAt: now,
      updatedAt: now,
    }
    await this.domain.table('main').put(MAIN_RECORD_KEY, record)
    const logger = (this.ctx as unknown as { logger?: { info?: (message: string) => void } }).logger
    logger?.info?.(
      `dsh-manager: re-anchored Steward Main from '${existing.cwd}' (${existing.sessionId}) `
      + `to '${record.cwd}' (${record.sessionId})`,
    )
    return record
  }

  private trackHandle(handle: AgentHandle): void {
    this.liveHandle = handle
    this.ctx.effect(() => async () => {
      if (this.liveHandle === handle) this.liveHandle = undefined
      await handle.dispose().catch(() => {})
    }, `dsh-manager: dispose main session ${handle.agent.id}`)
  }
}
