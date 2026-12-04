/** Unit tests for board snapshot loading and failure handling. */
import { describe, expect, test, vi } from 'vitest'
import { createBoardSource } from '../../src/client/board-source.ts'
import type { BoardDependencies } from '../../src/client/board-source.ts'

function dependencies(overrides: Partial<BoardDependencies>): BoardDependencies {
  return {
    read: async () => undefined,
    readTickets: async () => undefined,
    accept: async () => ({ ok: true }),
    requeue: async () => ({ ok: true }),
    submitManual: async () => ({ ok: true }),
    subscribeReset: () => () => {},
    ...overrides,
  }
}

describe('createBoardSource', () => {
  test('publishes an error snapshot and leaves no unhandled rejection when the board read rejects', async () => {
    const source = createBoardSource(dependencies({
      read: async () => { throw new Error('transport down') },
    }))
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => { unhandled.push(reason) }
    process.on('unhandledRejection', onUnhandled)
    try {
      const dispose = source.hooks.board.subscribe(() => {})
      await vi.waitFor(() => { expect(source.hooks.board.getSnapshot().status).toBe('error') })
      await new Promise(resolve => setTimeout(resolve, 20))
      expect(unhandled).toEqual([])
      dispose()
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })
})
