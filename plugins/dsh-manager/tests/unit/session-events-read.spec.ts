import { describe, expect, test, vi } from 'vitest'
import { SessionId, SessionSeq, type SessionEvent } from '@deepseek-ai/dsh-session'
import { readSessionEventsReadOnly, type SessionQueryReadPort } from '../../src/session/session-events-read.ts'

const sourceSession = SessionId('live-fork-source')

function eventLog(count: number): SessionEvent[] {
  return Array.from({ length: count }, (_, index) => ({
    type: 'turn/start' as const,
    seq: SessionSeq(index),
    time: index,
    data: { turn: 1 },
  }))
}

describe('readSessionEventsReadOnly', () => {
  test('returns a cloned event array and disposes the lease exactly once', async () => {
    const observed = eventLog(3)
    const dispose = vi.fn()
    const observeSession = vi.fn(async () => ({ events: observed, [Symbol.dispose]: dispose }))
    const result = await readSessionEventsReadOnly({ observeSession }, sourceSession)
    expect(result).toEqual(observed)
    expect(result).not.toBe(observed)
    expect(dispose).toHaveBeenCalledTimes(1)
    expect(observeSession).toHaveBeenCalledTimes(1)
  })

  test('requests the live log without projections', async () => {
    const observed = eventLog(1)
    const observeSession = vi.fn(async () => ({ events: observed }))
    await readSessionEventsReadOnly({ observeSession }, sourceSession)
    expect(observeSession).toHaveBeenCalledWith(sourceSession, { projectionMode: 'none' })
  })

  test('returns undefined when the host exposes no session query port', async () => {
    await expect(readSessionEventsReadOnly(undefined, sourceSession)).resolves.toBeUndefined()
  })

  test('returns undefined when the port has no observeSession method', async () => {
    const port: SessionQueryReadPort = {}
    await expect(readSessionEventsReadOnly(port, sourceSession)).resolves.toBeUndefined()
  })

  test('returns undefined instead of throwing when the host read rejects', async () => {
    const observeSession = vi.fn(async () => {
      throw new Error('SESSION_QUERY_SESSION_NOT_FOUND')
    })
    await expect(readSessionEventsReadOnly({ observeSession }, sourceSession)).resolves.toBeUndefined()
    expect(observeSession).toHaveBeenCalledTimes(1)
  })

  test('tolerates an observation without a dispose method', async () => {
    const observed = eventLog(2)
    const observeSession = async () => ({ events: observed })
    await expect(readSessionEventsReadOnly({ observeSession }, sourceSession)).resolves.toEqual(observed)
  })
})
