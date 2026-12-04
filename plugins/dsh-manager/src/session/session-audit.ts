import type { SessionLedgerRecord } from './session-domain.ts'

export interface SessionStormFinding {
  readonly key: string
  readonly kind: string
  /** The entity that stormed, or `''` for a kind-wide storm. */
  readonly entityId: string
  readonly count: number
  readonly question: string
}

export interface SessionAuditOptions {
  readonly ledger: readonly SessionLedgerRecord[]
  readonly now: number
  readonly windowMs: number
  readonly perEntityThreshold: number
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
