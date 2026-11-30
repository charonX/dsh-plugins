/**
 * The watchdog's session audit: reads the governor's durable ledger and asks a
 * human when one entity or one turn kind is creating sessions faster than any
 * legitimate work schedule. It is the backstop that survives a restart — the
 * governor's rate window is process-local, the ledger is not.
 */
import type { SessionLedgerRecord } from './session-domain.ts'

/** One session storm the audit found. */
export interface SessionStormFinding {
  /** Dedupe key; carried verbatim as the attention details. */
  readonly key: string
  /** Turn kind that stormed. */
  readonly kind: string
  /** The entity that stormed, or `''` for a kind-wide storm. */
  readonly entityId: string
  /** Session starts inside the window. */
  readonly count: number
  /** The question a human sees on the board. */
  readonly question: string
}

/** Audit thresholds over one sliding window. */
export interface SessionAuditOptions {
  readonly ledger: readonly SessionLedgerRecord[]
  readonly now: number
  /** How far back a start still counts. */
  readonly windowMs: number
  /** Starts of one `(kind, entity)` inside the window that count as a storm. */
  readonly perEntityThreshold: number
  /** Starts of one kind inside the window that count as a storm. */
  readonly perKindThreshold: number
}

/**
 * Find entities or kinds whose session starts inside the window exceed the
 * thresholds. One finding per entity is enough; a storming kind reports a
 * single kind-wide finding instead of thousands of per-entity ones.
 * @param options - the ledger plus the window and thresholds.
 * @returns the storms, entity storms first, then kind-wide storms.
 */
export function sessionStormFindings(options: SessionAuditOptions): readonly SessionStormFinding[] {
  const horizon = options.now - options.windowMs
  // Only start lines are counted: an end line carries the same startedAt.
  const starts = options.ledger.filter(line => line.endedAt === undefined && line.startedAt > horizon)
  const perEntity = new Map<string, number>()
  const perKind = new Map<string, number>()
  for (const line of starts) {
    perEntity.set(`${line.kind}:${line.entityId}`, (perEntity.get(`${line.kind}:${line.entityId}`) ?? 0) + 1)
    perKind.set(line.kind, (perKind.get(line.kind) ?? 0) + 1)
  }
  const findings: SessionStormFinding[] = []
  for (const [key, count] of perEntity) {
    if (count < options.perEntityThreshold) continue
    const [kind, entityId] = splitKey(key)
    findings.push({
      key: `watchdog:sessions:${key}`,
      kind,
      entityId,
      count,
      question: `${kind} has started ${count} sessions in the last hour for ${entityId}; the session governor is retrying work that produces nothing`,
    })
  }
  for (const [kind, count] of perKind) {
    if (count < options.perKindThreshold) continue
    // A kind storm already covered by an entity storm is not repeated.
    if (findings.some(finding => finding.kind === kind)) continue
    findings.push({
      key: `watchdog:sessions:kind:${kind}`,
      kind,
      entityId: '',
      count,
      question: `${kind} has started ${count} sessions in the last hour; automatic work is burning the model allowance`,
    })
  }
  return findings
}

/** Split `kind:entityId` back into its parts; entity ids may contain `:`. */
function splitKey(key: string): readonly [string, string] {
  const at = key.indexOf(':')
  return [key.slice(0, at), key.slice(at + 1)]
}
