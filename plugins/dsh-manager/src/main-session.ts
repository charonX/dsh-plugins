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

export class MainSessionManager {
  private liveHandle: AgentHandle | undefined
  private ensuring: Promise<MainSessionRecord> | undefined
  private disposed = false

  constructor(
    private readonly ctx: Context,
    private readonly domain: Domain<typeof stewardDomain>,
    private readonly homeRepoRoot: string,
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
    const existing = this.getRecord()
    const agentOptions = resolveAgentModelOptions(this.ctx)
    if (existing !== undefined) {
      const targetId = brandString<SessionId>(existing.sessionId)
      const alreadyLive = agents.get(targetId)
      if (alreadyLive !== undefined) return existing
      try {
        const resumed = await agents.resume({ resumeSessionId: targetId, agentOptions })
        if (this.disposed) {
          await resumed.dispose().catch(() => {})
          throw new Error('dsh-manager: steward service is disposed')
        }
        this.trackHandle(resumed)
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
      createdAt: now,
      updatedAt: now,
    }
    await this.domain.table('main').put(MAIN_RECORD_KEY, record)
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
