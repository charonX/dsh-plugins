/**
 * A small consecutive-failure circuit breaker for the Steward's model turns.
 *
 * A misconfigured provider or an exhausted model quota used to make every tick
 * open a fresh Steward session, fail, and retry forever. The breaker gives that
 * loop a bounded shape:
 *
 * - `closed`: turns may run.
 * - `open`: too many consecutive failures; turns are skipped until `retryAt`.
 * - `half-open`: the cooldown elapsed; exactly one turn is allowed to probe.
 * - `halted`: failures kept coming past `haltAfter`; no automatic retry until a
 *   human resumes the Steward.
 *
 * Time is injected so the policy is unit-testable without timers.
 */

export const STEWARD_CIRCUIT_STATES = ['closed', 'open', 'half-open', 'halted'] as const
export type StewardCircuitState = (typeof STEWARD_CIRCUIT_STATES)[number]

export interface StewardCircuitPolicy {
  /** Consecutive failures that open the breaker. */
  readonly failureThreshold: number
  /** First cooldown in milliseconds; doubles per further consecutive failure. */
  readonly cooldownMs: number
  /** Cooldown ceiling in milliseconds. */
  readonly maxCooldownMs: number
  /** Consecutive failures that halt automatic retries entirely. */
  readonly haltAfter: number
}

export interface StewardCircuitSnapshot {
  readonly state: StewardCircuitState
  readonly consecutiveFailures: number
  /** When the next probe is allowed, for `open`. */
  readonly retryAt?: number
  /** The most recent failure message, capped by the caller. */
  readonly lastError?: string
}

export const DEFAULT_STEWARD_CIRCUIT_POLICY: StewardCircuitPolicy = {
  failureThreshold: 3,
  cooldownMs: 30_000,
  maxCooldownMs: 15 * 60_000,
  haltAfter: 8,
}

/** Clamp caller-supplied policy numbers into a sane order. */
export function normalizeCircuitPolicy(raw: Partial<StewardCircuitPolicy>): StewardCircuitPolicy {
  const failureThreshold = clampInt(raw.failureThreshold, DEFAULT_STEWARD_CIRCUIT_POLICY.failureThreshold, 1, 100)
  const cooldownMs = clampInt(raw.cooldownMs, DEFAULT_STEWARD_CIRCUIT_POLICY.cooldownMs, 1_000, 60 * 60_000)
  const maxCooldownMs = clampInt(raw.maxCooldownMs, DEFAULT_STEWARD_CIRCUIT_POLICY.maxCooldownMs, cooldownMs, 24 * 60 * 60_000)
  const haltAfter = clampInt(raw.haltAfter, DEFAULT_STEWARD_CIRCUIT_POLICY.haltAfter, failureThreshold, 1_000)
  return { failureThreshold, cooldownMs, maxCooldownMs, haltAfter }
}

function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback
  return Math.max(min, Math.min(max, Math.floor(value)))
}

/** The breaker itself; all mutating methods take the current clock. */
export class StewardCircuit {
  private failures = 0
  private openUntil: number | undefined
  private halted = false
  private lastError: string | undefined
  /** A half-open probe is in flight; only one turn may test the water. */
  private probing = false

  constructor(private readonly policy: StewardCircuitPolicy = DEFAULT_STEWARD_CIRCUIT_POLICY) {}

  /** Claim the right to start one turn; half-open admits exactly one probe. */
  beginTurn(now: number): boolean {
    if (!this.canRun(now)) return false
    if (this.failures < this.policy.failureThreshold) return true
    if (this.probing) return false
    this.probing = true
    return true
  }

  /** Whether a Steward turn may start now (display predicate; no claiming). */
  canRun(now: number): boolean {
    if (this.halted) return false
    if (this.failures < this.policy.failureThreshold) return true
    return this.openUntil !== undefined && now >= this.openUntil
  }

  /** Record a completed turn; a success closes the breaker. */
  recordSuccess(): { readonly changed: boolean } {
    const changed = this.failures !== 0 || this.openUntil !== undefined || this.halted
    this.failures = 0
    this.openUntil = undefined
    this.halted = false
    this.lastError = undefined
    this.probing = false
    return { changed }
  }

  /**
   * Record a failed turn. Returns whether the visible state changed, so the
   * caller logs one activity line per transition instead of one per tick.
   */
  recordFailure(now: number, error: string): { readonly changed: boolean; readonly snapshot: StewardCircuitSnapshot } {
    const before = this.snapshot(now).state
    this.probing = false
    this.failures += 1
    this.lastError = error.slice(0, 240)
    if (this.failures >= this.policy.haltAfter) {
      this.halted = true
      this.openUntil = undefined
    } else if (this.failures >= this.policy.failureThreshold) {
      const exponent = Math.min(this.failures - this.policy.failureThreshold, 16)
      const cooldown = Math.min(this.policy.cooldownMs * 2 ** exponent, this.policy.maxCooldownMs)
      this.openUntil = now + cooldown
    }
    const snapshot = this.snapshot(now)
    return { changed: snapshot.state !== before, snapshot }
  }

  /** Clear the breaker after a human asks the Steward to try again. */
  resume(): { readonly changed: boolean } {
    const changed = this.halted || this.failures !== 0 || this.openUntil !== undefined
    this.failures = 0
    this.openUntil = undefined
    this.halted = false
    this.lastError = undefined
    this.probing = false
    return { changed }
  }

  snapshot(now: number): StewardCircuitSnapshot {
    if (this.halted) {
      return {
        state: 'halted',
        consecutiveFailures: this.failures,
        ...(this.lastError === undefined ? {} : { lastError: this.lastError }),
      }
    }
    if (this.failures < this.policy.failureThreshold) {
      return {
        state: 'closed',
        consecutiveFailures: this.failures,
        ...(this.lastError === undefined ? {} : { lastError: this.lastError }),
      }
    }
    if (this.openUntil !== undefined && now < this.openUntil) {
      return {
        state: 'open',
        consecutiveFailures: this.failures,
        retryAt: this.openUntil,
        ...(this.lastError === undefined ? {} : { lastError: this.lastError }),
      }
    }
    return {
      state: 'half-open',
      consecutiveFailures: this.failures,
      ...(this.lastError === undefined ? {} : { lastError: this.lastError }),
    }
  }
}
