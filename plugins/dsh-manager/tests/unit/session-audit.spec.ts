import { describe, expect, test } from 'vitest'
import { sessionStormFindings } from '../../src/session/session-audit.ts'
import type { SessionLedgerRecord } from '../../src/session/session-domain.ts'

const HOUR = 60 * 60 * 1000
const now = 10 * HOUR

function start(kind: string, entityId: string, startedAt: number): SessionLedgerRecord {
  return { id: `${kind}:${entityId}:${startedAt}:start`, kind, entityId, startedAt }
}

function end(kind: string, entityId: string, startedAt: number): SessionLedgerRecord {
  return { id: `${kind}:${entityId}:${startedAt}:end`, kind, entityId, startedAt, endedAt: startedAt + 1, outcome: 'produced' }
}

const options = { windowMs: HOUR, perEntityThreshold: 12, perKindThreshold: 120 }

describe('session storm audit', () => {
  test('finds one entity repeating inside the window', () => {
    const ledger = Array.from({ length: 14 }, (_, index) => start('steward.review', 'dispatch-1', now - 1_000 * index))
    const findings = sessionStormFindings({ ...options, ledger, now })
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({ kind: 'steward.review', entityId: 'dispatch-1', count: 14 })
    expect(findings[0]!.key).toBe('watchdog:sessions:steward.review:dispatch-1')
  })

  test('counts only start lines, ignoring the matching end lines', () => {
    const ledger = Array.from({ length: 14 }, (_, index) => {
      const at = now - 1_000 * index
      return [start('steward.route', 't1', at), end('steward.route', 't1', at)]
    }).flat()
    const findings = sessionStormFindings({ ...options, ledger, now })
    expect(findings).toHaveLength(1)
    expect(findings[0]!.count).toBe(14)
  })

  test('ignores starts outside the window', () => {
    const ledger = Array.from({ length: 14 }, (_, index) => start('steward.review', 'd1', now - HOUR - 1_000 * index))
    expect(sessionStormFindings({ ...options, ledger, now })).toEqual([])
  })

  test('reports a kind-wide storm once instead of thousands of entity storms', () => {
    const ledger = Array.from({ length: 130 }, (_, index) => start('steward.eval', `t${index}`, now - 1_000 * index))
    const findings = sessionStormFindings({ ...options, ledger, now })
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({ kind: 'steward.eval', entityId: '', count: 130 })
    expect(findings[0]!.key).toBe('watchdog:sessions:kind:steward.eval')
  })

  test('an entity storm suppresses the redundant kind-wide finding', () => {
    const ledger = [
      ...Array.from({ length: 12 }, (_, index) => start('steward.review', 'd1', now - 1_000 * index)),
      ...Array.from({ length: 120 }, (_, index) => start('steward.review', `d${index + 2}`, now - 2_000 * index)),
    ]
    const findings = sessionStormFindings({ ...options, ledger, now })
    expect(findings.some(finding => finding.entityId === '')).toBe(false)
  })
})
