import { describe, expect, test } from 'vitest'
import {
  DEFAULT_SESSION_GUARD_POLICY,
  SessionGovernor,
  SessionInconclusiveError,
  SessionRefused,
  classifySessionFailure,
  type SessionGuardPolicy,
} from '../../src/session/governor.ts'
import type { SessionAttemptRecord, SessionLedgerRecord, SessionTurnOutcome } from '../../src/session/session-domain.ts'
import type { SessionAttemptStore } from '../../src/session/governor.ts'

class MemoryStore implements SessionAttemptStore {
  readonly attempts = new Map<string, SessionAttemptRecord>()
  readonly ledger: SessionLedgerRecord[] = []

  getAttempt(key: string): SessionAttemptRecord | undefined {
    return this.attempts.get(key)
  }

  async putAttempt(record: SessionAttemptRecord): Promise<void> {
    this.attempts.set(record.key, record)
  }

  async deleteAttempt(key: string): Promise<void> {
    this.attempts.delete(key)
  }

  async appendLedger(record: SessionLedgerRecord): Promise<void> {
    this.ledger.push(record)
  }

  listLedger(): readonly SessionLedgerRecord[] {
    return this.ledger
  }
}

function governorWith(
  store: MemoryStore,
  overrides: Partial<SessionGuardPolicy> = {},
  hooks: {
    onRefused?: (refusal: { reason: string; kind: string; entityId: string }) => void
    onBreach?: (refusal: { kind: string; entityId: string }) => void
    onTurnEnd?: (turn: { kind: string; entityId: string; outcome: SessionTurnOutcome }) => void
  } = {},
) {
  const policy: SessionGuardPolicy = { ...DEFAULT_SESSION_GUARD_POLICY, ...overrides }
  return new SessionGovernor({ store, policy: () => policy, clock: () => 1_000, ...hooks })
}

describe('SessionGovernor', () => {
  test('runs a turn that produces and clears its attempt budget', async () => {
    const store = new MemoryStore()
    const governor = governorWith(store)
    const value = await governor.run({ kind: 'steward.review', entityId: 'd1', body: async () => 42, produced: () => true })
    expect(value).toBe(42)
    expect(store.attempts.size).toBe(0)
    expect(store.ledger.map(line => line.id.split(':')[1])).toEqual(['start', 'end'])
    expect(store.ledger[1]?.outcome).toBe('produced')
  })

  test('refuses once the attempt budget is burnt, without creating a session', async () => {
    const store = new MemoryStore()
    const refused: string[] = []
    const governor = governorWith(store, { maxAttempts: 2 }, { onRefused: refusal => refused.push(refusal.reason) })
    const body = async () => { throw new SessionInconclusiveError('steward.review', 'd1', 1) }
    for (let i = 0; i < 2; i += 1) {
      await expect(governor.run({ kind: 'steward.review', entityId: 'd1', body, produced: () => false })).rejects.toBeInstanceOf(Error)
    }
    let created = 0
    await expect(governor.run({ kind: 'steward.review', entityId: 'd1', body: async () => { created += 1 }, produced: () => true }))
      .rejects.toBeInstanceOf(SessionRefused)
    expect(created).toBe(0)
    expect(refused).toEqual(['attempts-exhausted'])
    expect(store.attempts.get('steward.review:d1')?.attempts).toBe(2)
  })

  test('a turn that resolves without its artifact is inconclusive, not success', async () => {
    const store = new MemoryStore()
    const governor = governorWith(store)
    await expect(governor.run({ kind: 'steward.review', entityId: 'd1', body: async () => undefined, produced: () => false }))
      .rejects.toBeInstanceOf(SessionInconclusiveError)
    expect(store.attempts.get('steward.review:d1')).toMatchObject({ attempts: 1, lastOutcome: 'inconclusive' })
    expect(store.ledger.at(-1)?.outcome).toBe('inconclusive')
  })

  test('refuses a concurrent turn for the same entity', async () => {
    const store = new MemoryStore()
    const governor = governorWith(store)
    let release: () => void = () => {}
    const first = governor.run({
      kind: 'steward.route',
      entityId: 't1',
      body: () => new Promise<void>(resolve => { release = resolve }),
      produced: () => true,
    })
    await expect(governor.run({ kind: 'steward.route', entityId: 't1', body: async () => undefined }))
      .rejects.toMatchObject({ reason: 'concurrent' })
    release()
    await first
  })

  test('rate breach pauses the steward when configured to pause', async () => {
    const store = new MemoryStore()
    const breaches: string[] = []
    const governor = governorWith(store, { perKindPerHour: 2 }, { onBreach: breach => breaches.push(breach.entityId) })
    for (let i = 0; i < 2; i += 1) {
      await governor.run({ kind: 'steward.eval', entityId: `e${i}`, body: async () => undefined, produced: () => true })
    }
    await expect(governor.run({ kind: 'steward.eval', entityId: 'e2', body: async () => undefined }))
      .rejects.toMatchObject({ reason: 'rate-limited' })
    expect(breaches).toEqual(['e2'])
    expect(store.ledger.filter(line => line.kind === 'steward.eval')).toHaveLength(4)
  })

  test('rate breach only refuses when configured to refuse', async () => {
    const store = new MemoryStore()
    const breaches: string[] = []
    const governor = governorWith(store, { perKindPerHour: 1, onRateBreach: 'refuse' }, { onBreach: breach => breaches.push(breach.entityId) })
    await governor.run({ kind: 'steward.eval', entityId: 'e1', body: async () => undefined, produced: () => true })
    await expect(governor.run({ kind: 'steward.eval', entityId: 'e2', body: async () => undefined }))
      .rejects.toMatchObject({ reason: 'rate-limited' })
    expect(breaches).toEqual([])
  })

  test('quota exhaustion breaches immediately and keeps the failure in the ledger', async () => {
    const store = new MemoryStore()
    const breaches: string[] = []
    const governor = governorWith(store, {}, { onBreach: breach => breaches.push(breach.kind) })
    await expect(governor.run({
      kind: 'steward.review',
      entityId: 'd1',
      body: async () => { throw new Error('Your prepayment credits are depleted (402)') },
    })).rejects.toThrow(/prepayment credits/)
    expect(breaches).toEqual(['steward.review'])
    expect(store.attempts.get('steward.review:d1')).toMatchObject({ lastOutcome: 'provider-exhausted' })
  })

  test('classifies failures by message', () => {
    expect(classifySessionFailure(new Error('dsh-manager: steward.review turn timed out'))).toBe('timeout')
    expect(classifySessionFailure(new Error('⚠ Individual quota reached'))).toBe('provider-exhausted')
    expect(classifySessionFailure(new Error('boom'))).toBe('crashed')
    expect(classifySessionFailure('string failure')).toBe('crashed')
  })
})
