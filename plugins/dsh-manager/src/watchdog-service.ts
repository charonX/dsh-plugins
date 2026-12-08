import { Service, type Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { askAttention, settleMatchingPendingAttentions, type AttentionRecord } from './attention/attention-core.ts'
import { hasPendingFinding, ownerWatchdogFindings, watchdogFindings, type OwnerWatchTarget, type WatchdogFinding } from './watchdog/watchdog-core.ts'
import { sessionStormFindings } from './session/session-audit.ts'

export interface WatchdogConfig {
  /** The sweep cadence in milliseconds; defaults to 60s. */
  intervalMs?: number
  /** How long a live session may stay silent before it counts as stalled; defaults to 10 minutes. */
  progressTimeoutMs?: number
  /** How many consecutive failed dispatches raise a finding; defaults to 3. */
  failureThreshold?: number
}

export const WatchdogConfig: z<WatchdogConfig> = z.object({
  intervalMs: z.natural(),
  progressTimeoutMs: z.natural(),
  failureThreshold: z.natural(),
})

const DEFAULT_INTERVAL_MS = 60_000
const DEFAULT_PROGRESS_TIMEOUT_MS = 600_000
const DEFAULT_FAILURE_THRESHOLD = 3

declare module '@deepseek-ai/cordis' {
  interface Context {
    dshManagerWatchdog: DshManagerWatchdog
  }
}

export class DshManagerWatchdog extends Service {
  static inject = ['dshManagerBoard', 'dshManagerConnections']

  static Config: z<WatchdogConfig> = WatchdogConfig

  private config: WatchdogConfig
  private currentSweep: Promise<readonly AttentionRecord[]> | undefined
  private nextSweep: Promise<readonly AttentionRecord[]> | undefined
  private disposed = false

  constructor(ctx: Context, config: WatchdogConfig) {
    super(ctx, 'dshManagerWatchdog')
    this.config = config
  }

  protected [Service.init](): void {
    this.disposed = false
    const intervalMs = this.config.intervalMs ?? DEFAULT_INTERVAL_MS
    this.ctx.effect(() => {
      const timer = setInterval(() => { void this.runOnce().catch(() => {}) }, intervalMs)
      return () => {
        this.disposed = true
        clearInterval(timer)
      }
    }, 'dsh-manager: watchdog sweep interval')
  }

  /**
   * Run one sweep; callers entering mid-sweep coalesce onto a single follow-up
   * pass so mutations preceding `runOnce()` are never silently skipped.
   */
  runOnce(): Promise<readonly AttentionRecord[]> {
    const startSweep = (): Promise<readonly AttentionRecord[]> => {
      const run = (this.disposed ? Promise.resolve([]) : this.runOnceInner())
        .finally(() => {
          if (this.currentSweep === run) this.currentSweep = undefined
        })
      this.currentSweep = run
      return run
    }
    if (this.currentSweep === undefined) return startSweep()
    if (this.nextSweep !== undefined) return this.nextSweep
    const queued = this.currentSweep
      .catch((): readonly AttentionRecord[] => [])
      .then(() => {
        this.nextSweep = undefined
        return startSweep()
      })
    this.nextSweep = queued
    return queued
  }

  private async runOnceInner(): Promise<readonly AttentionRecord[]> {
    const store = this.ctx.dshManagerBoard.attentionStore()
    const dispatchStore = this.ctx.dshManagerBoard.dispatchStore()
    const owner = this.ctx.get('dshManagerOwner')
    const tickets = this.ctx.dshManagerBoard.ticketRecords()
    const ticketById = new Map(tickets.map(ticket => [ticket.id, ticket]))
    const now = Date.now()
    await settleMatchingPendingAttentions(
      store,
      record => {
        if (!record.details?.startsWith('watchdog:stall:')) return false
        const targetId = record.details.slice('watchdog:stall:'.length)
        const ticket = ticketById.get(record.ticketId)
        if (ticket !== undefined && ticket.ownerSessionId === targetId) {
          return ticket.state !== 'running'
        }
        const dispatch = dispatchStore.getDispatch(targetId)
        return dispatch === undefined || dispatch.state === 'ended'
      },
      'session ended',
      now,
    )
    await settleMatchingPendingAttentions(
      store,
      record => {
        if (!record.details?.startsWith('watchdog:stall:')) return false
        const targetId = record.details.slice('watchdog:stall:'.length)
        const ticket = ticketById.get(record.ticketId)
        if (ticket !== undefined && ticket.ownerSessionId === targetId && ticket.state === 'running') {
          const activity = owner?.lastActivityOf(ticket.id) ?? ticket.updatedAt
          return activity > record.createdAt
        }
        const dispatch = dispatchStore.getDispatch(targetId)
        return dispatch !== undefined && dispatch.state !== 'ended' && dispatch.updatedAt > record.createdAt
      },
      'activity resumed',
      now,
    )
    const pending = store.listAttentions()
    const progressTimeoutMs = this.config.progressTimeoutMs ?? DEFAULT_PROGRESS_TIMEOUT_MS
    const failureThreshold = this.config.failureThreshold ?? DEFAULT_FAILURE_THRESHOLD
    const ownerTargets: OwnerWatchTarget[] = tickets
      .filter(ticket => ticket.state === 'running' && ticket.ownerSessionId !== undefined)
      .map(ticket => ({
        ticketId: ticket.id,
        sessionId: ticket.ownerSessionId!,
        lastActivityAt: owner?.lastActivityOf(ticket.id) ?? ticket.updatedAt,
      }))
    const dispatchFindings = watchdogFindings({
      dispatches: dispatchStore.listDispatches(),
      now,
      progressTimeoutMs,
      failureThreshold,
    })
    const ownerFindings = ownerWatchdogFindings({
      owners: ownerTargets,
      now,
      progressTimeoutMs,
    })
    const connectionFindings = await this.connectionFindings()
    const sessionFindings = this.sessionFindings(now)
    const minted: AttentionRecord[] = []
    for (const finding of [...ownerFindings, ...dispatchFindings, ...connectionFindings, ...sessionFindings]) {
      if (hasPendingFinding(pending, finding)) continue
      minted.push(await askAttention(store, {
        ticketId: finding.ticketId ?? '',
        dispatchId: 'watchdog',
        kind: 'question',
        question: finding.question,
        details: finding.details,
      }, now))
    }
    return minted
  }

  private sessionFindings(now: number): readonly WatchdogFinding[] {
    let ledger
    try {
      ledger = this.ctx.dshManagerBoard.sessionStore().listLedger()
    } catch {
      return []
    }
    const storms = sessionStormFindings({
      ledger,
      now,
      windowMs: 60 * 60_000,
      perEntityThreshold: 12,
      perKindThreshold: 120,
    })
    const steward = this.ctx.get('dshManagerSteward')
    for (const storm of storms) {
      steward?.pause(storm.question)
    }
    return storms.map(storm => ({
      key: storm.key,
      question: storm.question,
      details: storm.key,
    }))
  }

  private async connectionFindings(): Promise<readonly WatchdogFinding[]> {
    const { connections } = await this.ctx.dshManagerConnections.connectionList()
    const findings: WatchdogFinding[] = []
    for (const connection of connections) {
      if (!connection.enabled) continue
      const result = await this.ctx.dshManagerConnections.connectionTest(connection.id)
      if (result.ok) continue
      findings.push({
        key: `watchdog:connection:${connection.id}`,
        question: `Connection ${connection.name} (${connection.connector}) is unhealthy: ${result.reason}.`,
        details: `watchdog:connection:${connection.id}`,
      })
    }
    return findings
  }
}

export default DshManagerWatchdog
