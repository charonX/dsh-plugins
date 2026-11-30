/**
 * The session governor: the single gate every automatically created agent
 * session passes through.
 *
 * It exists because a session that "finished" can still have produced nothing:
 * a quota banner, a timed-out turn, or a model that never called the tool the
 * turn existed for. When that turn is retried from a 5 s tick with no budget,
 * one missing artifact becomes thousands of sessions. So the governor enforces
 * three gates before a session is created — concurrency, attempt budget, and
 * hourly rate — and classifies how the turn ended so "no artifact" is a
 * failure, not a silent success.
 */
import { randomUUID } from 'node:crypto'
import type { SessionAttemptRecord, SessionLedgerRecord, SessionTurnOutcome } from './session-domain.ts'

/** Everything a turn can burn before it is refused; all three gates are per process policy. */
export interface SessionGuardPolicy {
  /** Inconclusive/failed turns allowed for one `(kind, entity)` before refusing. */
  readonly maxAttempts: number
  /** Session starts allowed per hour for one kind. */
  readonly perKindPerHour: number
  /** Session starts allowed per hour across every kind. */
  readonly globalPerHour: number
  /** What a rate breach does: stop the steward, or only refuse this turn. */
  readonly onRateBreach: 'pause' | 'refuse'
}

/** Conservative defaults: three tries, then a human; 60/h per kind, 300/h overall. */
export const DEFAULT_SESSION_GUARD_POLICY: SessionGuardPolicy = {
  maxAttempts: 3,
  perKindPerHour: 60,
  globalPerHour: 300,
  onRateBreach: 'pause',
}

/** Why a session was refused before it was created. */
export type SessionRefusalReason = 'concurrent' | 'attempts-exhausted' | 'rate-limited'

/** Refusal detail handed to the attention/audit hook. */
export interface SessionRefusal {
  readonly kind: string
  readonly entityId: string
  readonly reason: SessionRefusalReason
  readonly message: string
}

/** Thrown when the governor refuses to open a session; callers must take a failure branch. */
export class SessionRefused extends Error {
  constructor(
    readonly reason: SessionRefusalReason,
    readonly kind: string,
    readonly entityId: string,
    message: string,
  ) {
    super(message)
    this.name = 'SessionRefused'
  }
}

/** Thrown when a turn ended without the artifact its contract demanded. */
export class SessionInconclusiveError extends Error {
  constructor(
    readonly kind: string,
    readonly entityId: string,
    /** The attempt number this inconclusive turn consumed. */
    readonly attempts: number,
  ) {
    super(`${kind} turn for ${entityId} finished without producing its artifact`)
    this.name = 'SessionInconclusiveError'
  }
}

/** Durable port the governor writes through; implemented over storage-domain. */
export interface SessionAttemptStore {
  getAttempt(key: string): SessionAttemptRecord | undefined
  putAttempt(record: SessionAttemptRecord): Promise<void>
  deleteAttempt(key: string): Promise<void>
  appendLedger(record: SessionLedgerRecord): Promise<void>
  /** Every ledger line, for the watchdog's audit. */
  listLedger(): readonly SessionLedgerRecord[]
}

/** Classify a thrown turn failure into the outcome the governor records. */
export function classifySessionFailure(error: unknown): SessionTurnOutcome {
  const message = error instanceof Error ? error.message : String(error)
  if (/\btimed out\b|timeout/i.test(message)) return 'timeout'
  // The provider telling us the quota/credits are gone is terminal: retrying
  // only burns the remaining allowance faster.
  if (/quota|credits?|prepayment|rate limit|upgrade your subscription|resource[_ -]?exhausted|\b402\b/i.test(message)) {
    return 'provider-exhausted'
  }
  return 'crashed'
}

/** One turn the governor admitted. */
export interface SessionTurnRequest<T> {
  /** Turn kind; also the rate-limit bucket. */
  readonly kind: string
  /** Ticket/dispatch/node the turn belongs to. */
  readonly entityId: string
  /** The DSH session the turn creates, when known up front. */
  readonly sessionId?: string
  /** Rendered prompt id, when the caller records prompts. */
  readonly promptId?: string
  /** Whether the turn produced its artifact; checked after the body resolves. */
  readonly produced?: () => boolean
  /** Create the session and run the turn. */
  readonly body: () => Promise<T>
}

/** Hooks the host wires to attentions and to the steward's pause switch. */
export interface SessionGovernorHooks {
  /** Called for every refusal (already counted and logged by the governor). */
  readonly onRefused?: (refusal: SessionRefusal) => void
  /** Called when a breach must stop automatic work (rate breach with `pause`, or quota exhaustion). */
  readonly onBreach?: (refusal: SessionRefusal) => void
  /** Called after every turn ends, for activity feeds. */
  readonly onTurnEnd?: (turn: { readonly kind: string; readonly entityId: string; readonly outcome: SessionTurnOutcome }) => void
}

/** Construction options: store, live policy, clock, and hooks. */
export interface SessionGovernorOptions extends SessionGovernorHooks {
  readonly store: SessionAttemptStore
  /** Resolved per call so a UI settings change applies without a restart. */
  readonly policy: () => SessionGuardPolicy
  readonly clock?: () => number
}

const HOUR_MS = 60 * 60 * 1000
const MAX_DETAIL = 400

/**
 * Admit, run, and settle one automatic session turn.
 *
 * The governor is deliberately not a Cordis service: the steward and the
 * executor each own one, sharing the same durable store, so the audit can read
 * one ledger.
 */
export class SessionGovernor {
  private readonly active = new Set<string>()
  private starts: { readonly at: number; readonly kind: string }[] = []

  constructor(private readonly options: SessionGovernorOptions) {}

  /** Refuse or run one turn; refusals never create a session. */
  async run<T>(request: SessionTurnRequest<T>): Promise<T> {
    const key = `${request.kind}:${request.entityId}`
    const now = this.options.clock?.() ?? Date.now()
    if (this.active.has(key)) {
      this.refuse('concurrent', request, `another ${request.kind} turn is already running for ${request.entityId}`)
    }
    this.gate(request.kind, request.entityId, now)
    this.active.add(key)
    const turnId = randomUUID()
    await this.appendStart(turnId, request, now)
    let outcome: SessionTurnOutcome = 'produced'
    let detail: string | undefined
    try {
      const value = await request.body()
      if (request.produced !== undefined && !request.produced()) {
        throw new SessionInconclusiveError(request.kind, request.entityId, (this.options.store.getAttempt(key)?.attempts ?? 0) + 1)
      }
      await this.settle(key, request, 'produced', undefined, now)
      return value
    } catch (error) {
      outcome = error instanceof SessionInconclusiveError ? 'inconclusive' : classifySessionFailure(error)
      detail = error instanceof Error ? error.message : String(error)
      await this.settle(key, request, outcome, detail, now)
      if (outcome === 'provider-exhausted') {
        // Terminal: the provider is out of allowance, so every further turn is
        // a wasted session. Breach unconditionally, retry budget or not.
        this.options.onBreach?.({
          kind: request.kind,
          entityId: request.entityId,
          reason: 'rate-limited',
          message: detail,
        })
      }
      throw error
    } finally {
      this.active.delete(key)
      await this.appendEnd(turnId, request, outcome, detail, now)
      this.options.onTurnEnd?.({ kind: request.kind, entityId: request.entityId, outcome })
    }
  }

  /**
   * The rate/attempt gate for a session whose lifecycle the caller owns (the
   * Executor creates one deterministic session per dispatch and settles the
   * dispatch itself). Throws `SessionRefused` before anything is created.
   */
  admit(kind: string, entityId: string): void {
    this.gate(kind, entityId, Date.now())
  }

  /**
   * The shared admission checks: attempt budget, then the sliding hourly rate
   * window. A passed gate has already counted its start.
   */
  private gate(kind: string, entityId: string, now: number): void {
    const policy = this.options.policy()
    const request = { kind, entityId }
    const attempts = this.options.store.getAttempt(`${kind}:${entityId}`)?.attempts ?? 0
    if (attempts >= policy.maxAttempts) {
      this.refuse('attempts-exhausted', request, `${kind} for ${entityId} already burnt ${attempts}/${policy.maxAttempts} attempts; waiting for a human`)
    }
    this.prune(now)
    const kindStarts = this.starts.filter(start => start.kind === kind).length
    if (kindStarts >= policy.perKindPerHour || this.starts.length >= policy.globalPerHour) {
      const refusal = this.refusal('rate-limited', request, `${kindStarts}/${policy.perKindPerHour} ${kind} sessions in the last hour; refusing to create another`)
      if (policy.onRateBreach === 'pause') this.options.onBreach?.(refusal)
      throw new SessionRefused(refusal.reason, refusal.kind, refusal.entityId, refusal.message)
    }
    this.starts.push({ at: now, kind })
  }

  /** Live admission state, for the audit and tests. */
  snapshot(now: number = Date.now()): { readonly active: readonly string[]; readonly startsLastHour: number } {
    this.prune(now)
    return { active: [...this.active], startsLastHour: this.starts.length }
  }

  private refusal(reason: SessionRefusalReason, request: { readonly kind: string; readonly entityId: string }, message: string): SessionRefusal {
    return { kind: request.kind, entityId: request.entityId, reason, message }
  }

  private refuse(reason: SessionRefusalReason, request: { readonly kind: string; readonly entityId: string }, message: string): never {
    const refusal = this.refusal(reason, request, message)
    this.options.onRefused?.(refusal)
    throw new SessionRefused(reason, request.kind, request.entityId, message)
  }

  private prune(now: number): void {
    const horizon = now - HOUR_MS
    this.starts = this.starts.filter(start => start.at > horizon)
  }

  private async settle(
    key: string,
    request: SessionTurnRequest<unknown>,
    outcome: SessionTurnOutcome,
    detail: string | undefined,
    now: number,
  ): Promise<void> {
    if (outcome === 'produced') {
      await this.options.store.deleteAttempt(key)
      return
    }
    const prior = this.options.store.getAttempt(key)
    const record: SessionAttemptRecord = {
      key,
      kind: request.kind,
      entityId: request.entityId,
      attempts: (prior?.attempts ?? 0) + 1,
      lastOutcome: outcome,
      ...(detail === undefined ? {} : { lastError: detail.slice(0, MAX_DETAIL) }),
      updatedAt: now,
    }
    await this.options.store.putAttempt(record)
  }

  private async appendStart(turnId: string, request: SessionTurnRequest<unknown>, now: number): Promise<void> {
    await this.options.store.appendLedger({
      id: `${turnId}:start`,
      kind: request.kind,
      entityId: request.entityId,
      ...(request.sessionId === undefined ? {} : { sessionId: request.sessionId }),
      ...(request.promptId === undefined ? {} : { promptId: request.promptId }),
      startedAt: now,
    })
  }

  private async appendEnd(
    turnId: string,
    request: SessionTurnRequest<unknown>,
    outcome: SessionTurnOutcome,
    detail: string | undefined,
    startedAt: number,
  ): Promise<void> {
    const endedAt = this.options.clock?.() ?? Date.now()
    await this.options.store.appendLedger({
      id: `${turnId}:end`,
      kind: request.kind,
      entityId: request.entityId,
      ...(request.sessionId === undefined ? {} : { sessionId: request.sessionId }),
      ...(request.promptId === undefined ? {} : { promptId: request.promptId }),
      startedAt,
      endedAt,
      outcome,
      ...(detail === undefined ? {} : { detail: detail.slice(0, MAX_DETAIL) }),
    })
  }
}
