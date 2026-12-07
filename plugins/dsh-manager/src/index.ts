import { Service, type Context } from '@deepseek-ai/cordis'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import z from '@deepseek-ai/schemastery'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import type {} from '@deepseek-ai/dsh-storage-domain'
import { appendTimelineEvent, compactTimeline, type TimelineStorePort } from './timeline/timeline-core.ts'
import { summarizeActivity } from './timeline/timeline-core.ts'
import { createDomainTimelineStore } from './timeline/storage-store.ts'
import { boardDomain, boardSummaryOf, type BoardColumnId, type BoardSummary, type EvalRecord, type TicketRecord, type TicketView, type TicketWorktreePlan } from './board-domain.ts'
import { boardFilterSchema, closeTicketInputSchema, ticketDependenciesInputSchema, type BoardFilter, type CloseTicketInput, type TicketDependenciesInput } from './board/wire-types.ts'
import { unresolvedDependencies, validateDependencies } from './board/dependency-core.ts'
import { answerAttention, type AttentionStorePort } from './attention/attention-core.ts'
import { createDomainAttentionStore } from './attention/storage-store.ts'
import type { ReviewStorePort } from './review/review-core.ts'
import { createDomainReviewStore } from './review/storage-store.ts'
import { DshManagerConnections } from './connections-service.ts'
import { DshManagerChannel } from './channel-service.ts'
import { DshManagerTeamConfig } from './team-config-service.ts'
import { DshManagerFlow } from './flow-service.ts'
import { DshManagerEffects } from './effects-service.ts'
import { pendingBacklog } from './evals/eval-core.ts'
import { fanInViewOf } from './evals/subscription.ts'
import { createDomainEvalStore, type DomainEvalStore } from './evals/storage-store.ts'
import { DshManagerOwner } from './owner/owner-service.ts'
import { DshManagerIm } from './im-bridge-service.ts'
import { DshManagerMappings } from './mappings-service.ts'
import { DshManagerNotifications } from './notifications-service.ts'
import { DshManagerSettings } from './settings-service.ts'
import { DshManagerSources } from './sources-service.ts'
import { DshManagerSteward, StewardConfig as StewardConfigSchema, type StewardConfig } from './steward-service.ts'
import { DshManagerWatchdog, WatchdogConfig as WatchdogConfigSchema, type WatchdogConfig } from './watchdog-service.ts'
import { createDomainDispatchStore } from './dispatch/storage-store.ts'
import { cleanupTicketWorktreeOnEnd } from './dispatch/worktree-cleanup.ts'
import { sessionDomain } from './session/session-domain.ts'
import { createDomainSessionStore } from './session/session-store.ts'
import type { SessionAttemptStore } from './session/governor.ts'
import type { DispatchStorePort } from './dispatch/dispatch-core.ts'
import type { TicketLinkView } from './dispatch/wire-types.ts'
import { flowChain, flowTimelineOf, renderFlowMarkdown } from './flow/flow-core.ts'
import { ownerRecordOfSync } from './owner/owner-state.ts'
import { applyTicketRevision, type TicketRevisionPatch, type TicketRevisionResult } from './ticket-revision.ts'
import { resolveTicketScratchDir } from './dispatch/scratch-artifacts.ts'

export type { BoardColumn, BoardSummary } from './board-domain.ts'

class TicketRevisionRejected extends Error {
  constructor(readonly result: TicketRevisionResult) {
    super('ticket revision rejected')
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    dshManagerBoard: DshManagerBoard
  }
}

/** Board facet configuration; the markdown mirror lands under the flow mirror directory. */
export interface BoardConfig {
  /** The project directory the flow mirrors write under; defaults to the process cwd. */
  flowsCwd?: string
}

export const BoardConfig: z<BoardConfig> = z.object({
  flowsCwd: z.string(),
})

/** Legacy executor configuration kept optional so existing profile overlays still parse. */
export interface ExecutorConfig {
  provider?: string
  model?: string
  maxConcurrent?: number
  tickMs?: number
  turnTimeoutMs?: number
  cwd?: string
}

export const ExecutorConfigSchema: z<ExecutorConfig> = z.object({
  provider: z.string(),
  model: z.string(),
  maxConcurrent: z.natural(),
  tickMs: z.natural(),
  turnTimeoutMs: z.natural(),
  cwd: z.string(),
})

export interface OwnerConfig {
  provider?: string
  model?: string
}

export const OwnerConfigSchema: z<OwnerConfig> = z.object({
  provider: z.string(),
  model: z.string(),
})

export interface BundleConfig {
  steward?: StewardConfig
  owner?: OwnerConfig
  executor?: ExecutorConfig
  watchdog?: WatchdogConfig
  /** Optional path override for the hot-reloading `team-config.yaml` SSOT. */
  teamConfigPath?: string
}

export const BundleConfig: z<BundleConfig> = z.object({
  steward: StewardConfigSchema,
  owner: OwnerConfigSchema,
  executor: ExecutorConfigSchema,
  watchdog: WatchdogConfigSchema,
  teamConfigPath: z.string(),
})

export class DshManagerBoard extends TypertRemoteService {
  static inject = ['storageDomain', 'dshManagerSources']

  static Config: z<BoardConfig> = BoardConfig

  private domain?: Domain<typeof boardDomain>

  private sessionDomain?: Domain<typeof sessionDomain>

  private flowsCwd: string

  constructor(ctx: Context, config: BoardConfig) {
    super(ctx, 'dshManagerBoard', { namespace: 'dshManager' })
    this.flowsCwd = config.flowsCwd ?? process.cwd()
  }

  protected async [Service.init](): Promise<void> {
    const domain = await this.ctx.storageDomain.open(boardDomain)
    const sessions = await this.ctx.storageDomain.open(sessionDomain)
    this.domain = domain
    this.sessionDomain = sessions
    this.ctx.effect(() => async () => { await domain.close() }, 'dsh-manager: close board domain')
    this.ctx.effect(() => async () => { await sessions.close() }, 'dsh-manager: close session domain')
    void this.compactTicketTimelines(domain)
  }

  private async compactTicketTimelines(domain: Domain<typeof boardDomain>): Promise<void> {
    try {
      const store = createDomainTimelineStore(domain)
      let removed = 0
      for (const record of store.listTimelines()) {
        if (record.compactedAt !== undefined) continue
        const before = record.events.length
        const updated = await store.updateTimeline(record.ticketId, current => compactTimeline(current).record)
        if (updated !== undefined) removed += before - updated.events.length
      }
      if (removed > 0) {
        this.ctx.logger?.info('dsh-manager: compacted %d duplicated ticket timeline rows', removed)
      }
    } catch (error) {
      this.ctx.logger?.warn('dsh-manager: ticket timeline compaction failed: %s', error instanceof Error ? error.message : String(error))
    }
  }

  evalStore(): DomainEvalStore {
    return createDomainEvalStore(this.domain!)
  }

  /** The attempt/ledger store behind the session governor; the board owns the domain. */
  sessionStore(): SessionAttemptStore {
    return createDomainSessionStore(this.sessionDomain!)
  }

  /** The dispatch store the executor drives; the board owns the domain. */
  dispatchStore(): DispatchStorePort {
    return createDomainDispatchStore(this.domain!, {
      onTimelineError: error => this.ctx.logger?.warn('dsh-manager: dispatch timeline mirror failed: %s', error instanceof Error ? error.message : String(error)),
    })
  }

  /** The attention store the executor drives; the board owns the domain. */
  attentionStore(): AttentionStorePort {
    return createDomainAttentionStore(this.domain!, {
      onTimelineError: error => this.ctx.logger?.warn('dsh-manager: attention timeline mirror failed: %s', error instanceof Error ? error.message : String(error)),
    })
  }

  /** The ticket timeline ledger; history independent of any Executor Session. */
  timelineStore(): TimelineStorePort {
    return createDomainTimelineStore(this.domain!)
  }

  /** The review store the Steward drives; the board owns the domain. */
  reviewStore(): ReviewStorePort {
    return createDomainReviewStore(this.domain!)
  }

  async patchTicket(
    id: string,
    patch: Partial<Pick<TicketRecord, 'ownerSessionId' | 'playbookId' | 'workspaceMode' | 'state' | 'flow'>>,
  ): Promise<TicketRecord | undefined> {
    if (this.domain!.table('tickets').get(id as never) === undefined) return undefined
    let updated: TicketRecord | undefined
    await this.domain!.table('tickets').update(id as never, (record) => {
      if (record.state === 'ended' && patch.state !== undefined && patch.state !== 'ended') {
        const { state: _ignored, ...rest } = patch
        updated = Object.keys(rest).length === 0 ? record : { ...record, ...rest, updatedAt: Date.now() }
        return updated
      }
      updated = { ...record, ...patch, updatedAt: Date.now() }
      return updated
    })
    if (updated === undefined) return undefined
    if (patch.flow !== undefined) await this.touchFlowMirror(id)
    return updated
  }

  async updateWorktreePlan(id: string, patch: TicketWorktreePlan): Promise<TicketRecord | undefined> {
    if (this.domain!.table('tickets').get(id as never) === undefined) return undefined
    let updated: TicketRecord | undefined
    await this.domain!.table('tickets').update(id as never, (record) => {
      const merged: TicketWorktreePlan = {
        mode: patch.mode,
        ...((patch.repoRoot ?? record.worktree?.repoRoot) === undefined ? {} : { repoRoot: patch.repoRoot ?? record.worktree?.repoRoot }),
        ...((patch.baseBranch ?? record.worktree?.baseBranch) === undefined ? {} : { baseBranch: patch.baseBranch ?? record.worktree?.baseBranch }),
        ...((patch.branch ?? record.worktree?.branch) === undefined ? {} : { branch: patch.branch ?? record.worktree?.branch }),
        ...((patch.mergeTarget ?? record.worktree?.mergeTarget) === undefined ? {} : { mergeTarget: patch.mergeTarget ?? record.worktree?.mergeTarget }),
        ...((patch.path ?? record.worktree?.path) === undefined ? {} : { path: patch.path ?? record.worktree?.path }),
      }
      updated = { ...record, worktree: merged, updatedAt: Date.now() }
      return updated
    })
    return updated
  }

  /**
   * Rewrite the planning fields of a not-yet-dispatched ticket (title, mandate
   * scope, acceptance gate, scratch dir, worktree plan). History is append-only:
   * the revision lands as one `revised` timeline event naming the fields.
   */
  async reviseTicket(
    id: string,
    patch: TicketRevisionPatch,
    options?: { readonly reason?: string; readonly author?: 'user' | 'steward' },
  ): Promise<TicketRevisionResult> {
    if (this.domain!.table('tickets').get(id as never) === undefined) {
      return { ok: false, reason: `unknown ticket ${id}` }
    }
    const now = Date.now()
    let result: Extract<TicketRevisionResult, { ok: true }> | undefined
    try {
      await this.domain!.table('tickets').update(id as never, (record) => {
        const revision = applyTicketRevision(record, patch, now)
        if (!revision.ok) throw new TicketRevisionRejected(revision)
        result = revision
        return revision.record
      })
    } catch (error) {
      if (error instanceof TicketRevisionRejected) return error.result
      throw error
    }
    if (result === undefined) throw new Error(`ticket ${id} revision produced no record`)
    const reason = options?.reason?.trim()
    await this.appendTicketEvent(
      id,
      now,
      'revised',
      `fields: ${result.changed.join(', ')}${reason === undefined || reason === '' ? '' : ` — ${reason}`}`,
      options?.author ?? 'user',
    )
    await this.touchFlowMirror(id)
    return result
  }

  private async touchFlowMirror(id: string): Promise<void> {
    try {
      const records: TicketRecord[] = [...this.domain!.table('tickets').entries()].map(([, record]) => record)
      const chain = flowChain(records, id)
      if (chain === undefined) return
      const readyReports = new Map<string, string>()
      for (const dispatch of this.domain!.table('dispatches').entries()) {
        const [, record] = dispatch
        const ready = [...record.reports].reverse().find(report => report.kind === 'ready')
        if (ready !== undefined) readyReports.set(record.ticketId, ready.message)
      }
      const view = flowTimelineOf(
        chain,
        ticket => {
          const readyReport = readyReports.get(ticket.id)
          return {
            ...(readyReport === undefined ? {} : { readyReport }),
          }
        },
        pipelineId => this.resolveLivePipeline(pipelineId),
      )
      const dir = join(this.flowsCwd, '.dsh-manager', 'flows')
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, `${view.rootTicketId}.md`), renderFlowMarkdown(view), 'utf8')
    } catch (error) {
      this.ctx.logger?.warn('the flow mirror write failed: %s', error instanceof Error ? error.message : String(error))
    }
  }

  flowsRoot(): string {
    return this.flowsCwd
  }

  async reopenStageTicket(
    id: string,
    options?: { readonly reason?: string, readonly author?: 'steward' | 'user' },
  ): Promise<TicketRecord | undefined> {
    const current = this.domain!.table('tickets').get(id as never)
    if (current === undefined) return undefined
    if (current.state !== 'ended') return current
    const now = Date.now()
    let updated: TicketRecord | undefined
    await this.domain!.table('tickets').update(id as never, (record) => {
      if (record.state !== 'ended') return record
      updated = { ...record, state: 'todo', updatedAt: now }
      return updated
    })
    if (updated === undefined) return undefined
    await this.appendTicketEvent(id, now, 'reopened', options?.reason ?? '', options?.author ?? 'steward')
    await this.touchFlowMirror(id)
    await this.ctx.get('dshManagerOwner')?.resetReopenedPhase?.(updated)
    return updated
  }

  private async appendTicketEvent(id: string, at: number, code: string, body: string, author: 'user' | 'steward' | 'system'): Promise<void> {
    try {
      await appendTimelineEvent(this.timelineStore(), { ticketId: id, kind: 'system', author, at, code, body })
    } catch (error) {
      this.ctx.logger?.warn('dsh-manager: ticket timeline append failed: %s', error instanceof Error ? error.message : String(error))
    }
  }

  async finishTicket(id: string, now: number, options?: { readonly reason?: string }): Promise<TicketRecord | undefined> {
    const record = this.domain!.table('tickets').get(id as never)
    if (record === undefined) return undefined
    const all = this.ticketRecords()
    const chain = record.flow === undefined ? undefined : flowChain(all, id)
    const targetRecords = chain === undefined
      ? [record]
      : chain.stages.length > 0 ? [...chain.stages] : [record]
    if (!targetRecords.some(entry => entry.id === id)) targetRecords.push(record)

    let mutatedTarget: TicketRecord | undefined
    let anyEnded = false
    for (const entry of targetRecords) {
      if (entry.state === 'ended') {
        if (entry.id === id) mutatedTarget = entry
        continue
      }
      let updated: TicketRecord | undefined
      await this.domain!.table('tickets').update(entry.id as never, (record) => {
        if (record.state === 'ended') return record
        updated = { ...record, state: 'ended', updatedAt: now }
        return updated
      })
      if (updated === undefined) {
        if (entry.id === id) mutatedTarget = this.domain!.table('tickets').get(entry.id as never)
        continue
      }
      anyEnded = true
      if (entry.id === id) mutatedTarget = updated
    }
    if (!anyEnded) return undefined
    for (const entry of targetRecords) {
      for (const [, attention] of this.domain!.table('attentions').entries()) {
        if (attention.ticketId !== entry.id || attention.status !== 'pending') continue
        await answerAttention(this.attentionStore(), attention.id, '工单已关闭，自动关闭该待办', now)
      }
    }
    await this.touchFlowMirror(id)
    const reason = options?.reason?.trim()
    await this.appendTicketEvent(id, now, 'finished', reason ?? '', 'system')
    await this.ctx.get('dshManagerNotifications')?.notify({
      id: `progress-ended-${id}-${now}`,
      kind: 'progress',
      attentionId: '',
      ticketId: id,
      title: reason && reason !== ''
        ? `工单已关闭: ${(mutatedTarget ?? record).title} (${reason})`
        : `工单已结束: ${(mutatedTarget ?? record).title}`,
      at: now,
    })
    const owner = this.ctx.get('dshManagerOwner')
    if (owner !== undefined) {
      await owner.abortTicket(id, reason ?? 'finished', { skipAwaitDriving: true })
    }
    const cleanup = owner !== undefined
      ? await owner.cleanupWorktreeOnEnd(id)
      : await cleanupTicketWorktreeOnEnd({
          subprocess: this.ctx.get('subprocess') as never,
          ticket: this.ticketRecord(id),
          activeRun: false,
        })
    if (cleanup.keptBecause !== undefined) {
      await this.appendTicketEvent(id, now, 'system', `worktree kept: ${cleanup.keptBecause}`, 'system')
    }
    const steward = this.ctx.get('dshManagerSteward') as
      | { ownsTicket?(id: string): boolean; dispatchUnblockedTickets?(): Promise<void> }
      | undefined
    void steward?.dispatchUnblockedTickets?.()
    if (owner !== undefined) {
      const allTickets = this.ticketRecords()
      const pendingAttentionIds = this.pendingAttentionTicketIds()
      for (const candidate of allTickets) {
        if (candidate.state !== 'todo' || candidate.ownerSessionId !== undefined || candidate.flow?.pendingSkip !== undefined) continue
        if (candidate.dependsOn === undefined || !candidate.dependsOn.includes(id)) continue
        if (pendingAttentionIds.has(candidate.id) || steward?.ownsTicket?.(candidate.id) === true) continue
        if (unresolvedDependencies(allTickets, candidate).length > 0) continue
        void owner.startTicket(candidate.id).catch(() => {})
      }
    }
    return mutatedTarget ?? record
  }

  @Remote
  async closeTicket(rawInput: CloseTicketInput): Promise<{ readonly ticket: TicketView }> {
    const input = closeTicketInputSchema.parse(rawInput)
    const record = this.domain!.table('tickets').get(input.ticketId as never)
    if (record === undefined) {
      throw new RemoteError('dshManager/ticket-not-found', `ticket ${input.ticketId} does not exist`, { id: input.ticketId })
    }
    const now = Date.now()
    if (record.state !== 'ended') {
      const chain = record.flow === undefined ? undefined : flowChain(this.ticketRecords(), record.id)
      const stageIds = chain === undefined
        ? [record.id]
        : [...new Set([record.id, ...chain.stages.map(stage => stage.id)])]
      const owner = this.ctx.get('dshManagerOwner')
      const closeAnswer = input.reason?.trim() ? `rejected: ${input.reason.trim()}` : 'rejected: closed by user'
      for (const stageId of stageIds) {
        for (const att of this.attentionStore().listAttentions()) {
          if (att.ticketId !== stageId || att.status !== 'pending') continue
          await answerAttention(this.attentionStore(), att.id, closeAnswer, now)
        }
        await owner?.abortTicket(stageId, input.reason)
      }
      await this.finishTicket(record.id, now, input.reason === undefined ? undefined : { reason: input.reason })
    }
    return { ticket: this.ticketView(record.id)! }
  }

  @Remote
  async setTicketDependencies(rawInput: TicketDependenciesInput): Promise<{ readonly ticket: TicketView }> {
    const input = ticketDependenciesInputSchema.parse(rawInput)
    const record = this.domain!.table('tickets').get(input.ticketId as never)
    if (record === undefined) {
      throw new RemoteError('dshManager/ticket-not-found', `ticket ${input.ticketId} does not exist`, { id: input.ticketId })
    }
    const all = this.ticketRecords()
    let validated: string[]
    try {
      validated = validateDependencies(all, record.id, input.dependsOn)
    } catch (error) {
      throw new RemoteError(
        'dshManager/ticket-blocked',
        error instanceof Error ? error.message : String(error),
        { id: record.id },
      )
    }
    const next = await this.domain!.table('tickets').update(record.id as never, (current) => {
      const copy: TicketRecord = { ...current, updatedAt: Date.now() }
      if (validated.length > 0) copy.dependsOn = validated
      else delete copy.dependsOn
      return copy
    })
    const steward = this.ctx.get('dshManagerSteward') as
      | { ownsTicket?(id: string): boolean; dispatchUnblockedTickets?(): Promise<void> }
      | undefined
    const owner = this.ctx.get('dshManagerOwner')
    if (
      validated.length === 0
      && (record.dependsOn?.length ?? 0) > 0
      && next.state === 'todo'
      && next.flow?.pendingSkip === undefined
    ) {
      if (steward?.ownsTicket?.(record.id) === true) {
        void steward.dispatchUnblockedTickets?.()
      } else if (owner !== undefined) {
        void owner.startTicket(record.id).catch(() => {})
      }
    }
    return { ticket: this.ticketView(record.id)! }
  }

  async markSuperseded(ticketId: string, supersededBy: string): Promise<TicketRecord | undefined> {
    if (this.domain!.table('tickets').get(ticketId as never) === undefined) return undefined
    let updated: TicketRecord | undefined
    await this.domain!.table('tickets').update(ticketId as never, (record) => {
      updated = { ...record, supersededBy, updatedAt: Date.now() }
      return updated
    })
    return updated
  }

  /**
   * Mint one follow-up ticket off a parent: it inherits the parent's
   * Mandate with the proposed scope (the inheritance gate is the caller's —
   * a widened scope waits for the human's approval first), carries the
   * parent's Thread and source, and records what it follows up.
   */
  async mintFollowUp(input: { readonly parentId: string; readonly title: string; readonly scope: string }, now: number): Promise<TicketRecord | undefined> {
    const parent = this.domain!.table('tickets').get(input.parentId as never)
    if (parent === undefined || parent.mandate === undefined) return undefined
    const record: TicketRecord = {
      id: `ticket-follow-${crypto.randomUUID()}`,
      title: input.title,
      threadId: parent.threadId,
      ...(parent.projectId === undefined ? {} : { projectId: parent.projectId }),
      state: 'todo',
      mandate: { strength: parent.mandate.strength, scope: input.scope },
      followUpOf: parent.id,
      ...(parent.sourceConnectionId === undefined ? {} : { sourceConnectionId: parent.sourceConnectionId }),
      ...(parent.handoffSessionId === undefined ? {} : { handoffSessionId: parent.handoffSessionId }),
      ...(parent.acceptanceCriteria === undefined ? {} : { acceptanceCriteria: parent.acceptanceCriteria }),
      ...(parent.scratchDir === undefined ? {} : { scratchDir: parent.scratchDir }),
      ...(parent.worktree === undefined ? {} : { worktree: parent.worktree }),
      createdAt: now,
      updatedAt: now,
    }
    await this.domain!.table('tickets').put(record.id as never, record)
    return record
  }

  async mintDirectTicket(
    input: {
      readonly id?: string
      readonly title: string
      readonly scope: string
      readonly acceptanceCriteria?: string
      readonly projectId?: string
      readonly handoffSessionId?: string
      readonly scratchDir?: string
      readonly dependsOn?: readonly string[]
      readonly closePolicy?: 'human' | 'auto'
    },
    now: number,
  ): Promise<TicketRecord> {
    const id = input.id ?? `ticket-direct-${crypto.randomUUID()}`
    const validatedDeps = input.dependsOn !== undefined && input.dependsOn.length > 0
      ? validateDependencies(this.ticketRecords(), id, input.dependsOn)
      : []
    const record: TicketRecord = {
      id,
      title: input.title,
      threadId: '',
      ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
      state: 'todo',
      mandate: { strength: 'explicit', scope: input.scope },
      ...(input.handoffSessionId === undefined ? {} : { handoffSessionId: input.handoffSessionId }),
      ...(input.acceptanceCriteria === undefined ? {} : { acceptanceCriteria: input.acceptanceCriteria }),
      ...(input.scratchDir === undefined ? {} : { scratchDir: input.scratchDir }),
      ...(validatedDeps.length === 0 ? {} : { dependsOn: validatedDeps }),
      ...(input.closePolicy === undefined ? {} : { closePolicy: input.closePolicy }),
      createdAt: now,
      updatedAt: now,
    }
    await this.domain!.table('tickets').put(record.id as never, record)
    return record
  }

  ticketLinks(id: string): { parent?: TicketLinkView; children: readonly TicketLinkView[] } {
    const tickets: TicketRecord[] = [...this.domain!.table('tickets').entries()].map(([, record]) => record)
    const linkOf = (record: TicketRecord): TicketLinkView => ({ id: record.id, title: record.title, state: record.state })
    const record = tickets.find(entry => entry.id === id)
    const parent = record?.followUpOf !== undefined
      ? tickets.find(entry => entry.id === record.followUpOf)
      : undefined
    const children = tickets
      .filter(entry => entry.followUpOf === id)
      .sort((left, right) => left.createdAt - right.createdAt)
      .map(linkOf)
    return {
      ...(parent === undefined ? {} : { parent: linkOf(parent) }),
      children,
    }
  }

  pendingAttentionTicketIds(): ReadonlySet<string> {
    return new Set([...this.domain!.table('attentions').entries()]
      .map(([, record]) => record)
      .filter(record => record.status === 'pending')
      .map(record => record.ticketId))
  }

  private projectedState(
    record: TicketRecord,
    pendingAttentionIds: ReadonlySet<string>,
  ): TicketRecord['state'] {
    if (record.state !== 'ended' && pendingAttentionIds.has(record.id)) return 'attention'
    return record.state
  }

  ticketRecord(id: string): TicketRecord | undefined {
    return this.domain!.table('tickets').get(id as never)
  }

  ticketRecords(): readonly TicketRecord[] {
    return [...this.domain!.table('tickets').entries()].map(([, record]) => record)
  }

  @Remote
  async summary(rawInput?: BoardFilter): Promise<BoardSummary> {
    const filter = boardFilterSchema.parse(rawInput ?? {})
    const all: TicketRecord[] = [...this.domain!.table('tickets').entries()].map(([, value]) => value)
    const facts = this.ctx.dshManagerSources.listTriggerFacts()
    const evals: EvalRecord[] = [...this.domain!.table('evals').entries()].map(([, value]) => value)
    const pending = pendingBacklog(facts, evals, all).length
    const candidates = evals.filter(evalRecord => evalRecord.status === 'candidate').length
    const resolvedThreads = new Set<string>([
      ...all.map(ticket => ticket.threadId),
      ...evals
        .filter(evalRecord => evalRecord.status === 'accepted' || evalRecord.status === 'candidate' || evalRecord.status === 'rejected')
        .map(evalRecord => evalRecord.threadId),
    ])
    const pool = evals.filter(evalRecord =>
      (evalRecord.status === 'failed' || evalRecord.status === 'incomplete')
      && !resolvedThreads.has(evalRecord.threadId),
    ).length
    const pendingAttentionIds = this.pendingAttentionTicketIds()
    return boardSummaryOf(this.filterTickets(all, filter).map(record => {
      const nextState = this.projectedState(record, pendingAttentionIds)
      return nextState === record.state ? record : { ...record, state: nextState }
    }), pending + candidates, pool)
  }

  /** List ticket cards with their fanned-in context, filtered, newest accepted first. */
  @Remote
  async ticketList(rawInput?: BoardFilter): Promise<{ readonly tickets: readonly TicketView[] }> {
    const filter = boardFilterSchema.parse(rawInput ?? {})
    const evals: EvalRecord[] = [...this.domain!.table('evals').entries()].map(([, value]) => value)
    const batchByTicket = new Map<string, readonly string[]>()
    for (const evalRecord of evals) {
      if (evalRecord.status === 'accepted' && evalRecord.ticketId !== undefined) {
        batchByTicket.set(evalRecord.ticketId, evalRecord.triggerIds)
      }
    }
    const records = this.filterTickets(
      [...this.domain!.table('tickets').entries()].map(([, record]) => record), filter)
    const pendingAttentionIds = this.pendingAttentionTicketIds()
    const tickets = [...records]
      .sort((left, right) => right.createdAt - left.createdAt)
      .map(record => this.projectTicket(record, batchByTicket.get(record.id) ?? [], pendingAttentionIds, records))
    return { tickets }
  }

  ticketView(id: string): TicketView | undefined {
    const record = this.domain!.table('tickets').get(id as never)
    if (record === undefined) return undefined
    const evals: EvalRecord[] = [...this.domain!.table('evals').entries()].map(([, value]) => value)
    const batch = evals.find(evalRecord => evalRecord.status === 'accepted' && evalRecord.ticketId === id)?.triggerIds ?? []
    return this.projectTicket(record, batch, this.pendingAttentionTicketIds(), this.ticketRecords())
  }

  private resolveLivePipeline(pipelineId: string): { readonly name: string; readonly stageCount: number } | undefined {
    const svc = this.ctx.get('dshManagerFlow')
    if (svc === undefined) return undefined
    try {
      const flow = svc.require(pipelineId)
      return { name: flow.name, stageCount: flow.steps.length }
    } catch {
      return undefined
    }
  }

  private projectTicket(
    record: TicketRecord,
    batch: readonly string[],
    pendingAttentionIds: ReadonlySet<string> = new Set(),
    allRecords: readonly TicketRecord[] = this.ticketRecords(),
  ): TicketView {
    const fanIn = fanInViewOf(record, batch, this.ctx.dshManagerSources.threadTriggers(record.threadId))
    const waitingOn = unresolvedDependencies(allRecords, record)
    const lastActivity = this.lastActivityOf(record.id)
    const live = record.flow === undefined ? undefined : this.resolveLivePipeline(record.flow.pipelineId)
    const flow = record.flow === undefined ? undefined : {
      ...record.flow,
      ...(live === undefined ? {} : { pipelineName: live.name }),
      ...(live === undefined ? {} : {
        stageCount: Math.max(live.stageCount, record.flow.stageIndex + 1),
      }),
    }
    const workspaceRegistry = (this.ctx as unknown as {
      get?: (name: string) => { get?: (id: string) => { title?: string; path?: string } | undefined } | undefined
    }).get?.('workspaceRegistry')
    const workspace = record.projectId === undefined
      ? undefined
      : workspaceRegistry?.get?.(record.projectId)
    const projectName = workspace?.title
    const resolvedScratchDir = record.ownerSessionId === undefined
      ? record.scratchDir
      : resolveTicketScratchDir(record, { basePath: workspace?.path ?? this.flowsCwd })
    const ownerState = record.ownerSessionId === undefined || resolvedScratchDir === undefined
      ? undefined
      : ownerRecordOfSync(resolvedScratchDir, record.id)
    const sourceConnectionName = record.sourceConnectionId === undefined
      ? undefined
      : this.ctx.get('dshManagerConnections')?.connectionName(record.sourceConnectionId)
    return {
      id: record.id,
      title: record.title,
      state: this.projectedState(record, pendingAttentionIds),
      threadId: record.threadId,
      ...(record.projectId === undefined ? {} : { projectId: record.projectId }),
      ...(projectName === undefined || projectName === '' ? {} : { projectName }),
      ...(record.sourceConnectionId === undefined ? {} : { sourceConnectionId: record.sourceConnectionId }),
      ...(sourceConnectionName === undefined || sourceConnectionName === '' ? {} : { sourceConnectionName }),
      ...(record.externalKey === undefined ? {} : { externalKey: record.externalKey }),
      ...(record.url === undefined ? {} : { url: record.url }),
      ...(record.mandate === undefined ? {} : { mandate: record.mandate }),
      ...(flow === undefined ? {} : { flow }),
      ...(record.worktree === undefined ? {} : { worktree: record.worktree }),
      ...(record.scratchDir === undefined ? {} : { scratchDir: record.scratchDir }),
      ...(record.ownerSessionId === undefined ? {} : { ownerSessionId: record.ownerSessionId }),
      ...(ownerState === undefined ? {} : { ownerPhase: ownerState.phase }),
      ...(ownerState?.currentStep === undefined ? {} : { ownerCurrentStep: ownerState.currentStep }),
      ...(record.dependsOn === undefined || record.dependsOn.length === 0 ? {} : { dependsOn: record.dependsOn }),
      ...(waitingOn.length === 0 ? {} : { waitingOn }),
      ...(record.supersededBy === undefined ? {} : { supersededBy: record.supersededBy }),
      ...(fanIn.length > 0 ? { fanIn } : {}),
      ...(lastActivity === undefined ? {} : { lastActivity }),
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    }
  }

  private lastActivityOf(ticketId: string): TicketView['lastActivity'] {
    const timeline = this.timelineStore().getTimeline(ticketId as never)
    if (timeline === undefined) return undefined
    return summarizeActivity(timeline.events)
  }

  private filterTickets(tickets: readonly TicketRecord[], filter: BoardFilter): readonly TicketRecord[] {
    const needle = filter.search?.trim().toLowerCase()
    if (filter.connectionId === undefined && filter.projectId === undefined
      && filter.kind === undefined && needle === undefined) return tickets
    const threadKinds = new Map(
      this.ctx.dshManagerSources.listThreadFacts().map(fact => [fact.id, fact.kind]))
    return tickets.filter(record => {
      if (filter.connectionId !== undefined && record.sourceConnectionId !== filter.connectionId) return false
      if (filter.projectId !== undefined && record.projectId !== filter.projectId) return false
      if (filter.kind !== undefined && threadKinds.get(record.threadId) !== filter.kind) return false
      if (needle !== undefined
        && !record.title.toLowerCase().includes(needle)
        && !(record.externalKey ?? '').toLowerCase().includes(needle)) return false
      return true
    })
  }
}

export class DshManagerBundle extends Service {
  static inject = ['storageDomain']

  static Config: z<BundleConfig> = BundleConfig

  private config: BundleConfig

  constructor(ctx: Context, config: BundleConfig) {
    super(ctx, 'dshManagerBundle')
    this.config = config
  }

  protected async [Service.init](): Promise<void> {
    await this.ctx.plugin(DshManagerEffects)
    await this.ctx.plugin(DshManagerConnections)
    await this.ctx.plugin(DshManagerMappings)
    await this.ctx.plugin(DshManagerSources)
    await this.ctx.plugin(DshManagerNotifications)
    await this.ctx.plugin(DshManagerChannel)
    await this.ctx.plugin(DshManagerSettings)
    const playbookCwd = this.config.executor?.cwd
    await this.ctx.plugin(
      DshManagerTeamConfig,
      this.config.teamConfigPath === undefined && playbookCwd === undefined
        ? undefined
        : {
            ...(this.config.teamConfigPath === undefined ? {} : { filePath: this.config.teamConfigPath }),
            ...(playbookCwd === undefined ? {} : { playbookCwd }),
          },
    )
    await this.ctx.plugin(
      DshManagerFlow,
      playbookCwd === undefined ? undefined : { playbookCwd },
    )
    await this.ctx.plugin(DshManagerBoard, this.config.executor?.cwd === undefined ? undefined : { flowsCwd: this.config.executor.cwd })
    const ownerConfig = {
      ...(this.config.executor?.provider === undefined ? {} : { provider: this.config.executor.provider }),
      ...(this.config.executor?.model === undefined ? {} : { model: this.config.executor.model }),
      ...(this.config.owner ?? {}),
    }
    await this.ctx.plugin(DshManagerOwner, Object.keys(ownerConfig).length === 0 ? undefined : ownerConfig)
    await this.ctx.plugin(DshManagerSteward, this.config.steward)
    await this.ctx.plugin(DshManagerWatchdog, this.config.watchdog)
    await this.ctx.plugin(DshManagerIm)
  }
}

export default DshManagerBundle
