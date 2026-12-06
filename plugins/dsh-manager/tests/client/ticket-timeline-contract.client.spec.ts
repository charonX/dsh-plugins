// @vitest-environment jsdom
import { describe, expect, test } from 'vitest'
import type { AttentionView } from '../../src/attention/wire-types.ts'
import type { TicketView } from '../../src/board-domain.ts'
import { TimelineContractError } from '../../src/dispatch/ticket-detail-contract.ts'
import type { DispatchView, TicketDetailView } from '../../src/dispatch/wire-types.ts'
import { timelineOf } from '../../src/client/TicketTimeline.tsx'

const TICKET: TicketView = { id: 'ticket-1', title: 'Ship it', state: 'todo', threadId: 't-1', createdAt: 1, updatedAt: 1 }

const DISPATCH: DispatchView = {
  id: 'dispatch-1',
  ticketId: 'ticket-1',
  state: 'ended',
  outcome: 'ready',
  reports: [{ id: 'report-1', kind: 'progress', message: 'progress note', activity: { category: 'message' }, at: 11 }],
  createdAt: 10,
  updatedAt: 20,
}

const ATTENTION: AttentionView = {
  id: 'attention-1',
  ticketId: 'ticket-1',
  dispatchId: 'dispatch-1',
  kind: 'question',
  question: 'Deploy?',
  status: 'answered',
  answer: 'yes',
  createdAt: 12,
  updatedAt: 13,
}

function detailOf(timeline: unknown, events: unknown): TicketDetailView {
  const detail: Record<string, unknown> = {
    ticket: TICKET,
    dispatches: [DISPATCH],
    deliverables: [],
    changes: [],
    followUps: [],
  }
  if (timeline !== undefined) detail['timeline'] = timeline
  if (events !== undefined) detail['events'] = events
  return detail as unknown as TicketDetailView
}

describe('timelineOf source contract', () => {
  test('a declared ledger with an empty events array is authoritative, never derived', () => {
    const events = timelineOf(detailOf('ledger', []))
    expect(events).toEqual([])
    expect(events.some(event => event.code === 'turn-started')).toBe(false)
    expect(events.some(event => event.id.startsWith('report:'))).toBe(false)
  })

  test('a declared ledger returns its events verbatim', () => {
    const ledger = [
      { id: 'event-1', seq: 0, kind: 'assistant' as const, author: 'executor' as const, at: 5, body: 'from the ledger' },
      { id: 'event-2', seq: 1, kind: 'system' as const, author: 'system' as const, at: 6, code: 'turn-ended:ready', body: '' },
    ]
    const events = timelineOf(detailOf('ledger', ledger))
    expect(events).toEqual(ledger)
    expect(events.map(event => event.id)).toEqual(['event-1', 'event-2'])
  })

  test('an undeclared host keeps the derived fallback and drops no event', () => {
    const events = timelineOf(detailOf(undefined, undefined), [ATTENTION])
    expect(events.some(event => event.code === 'turn-started')).toBe(true)
    expect(events.some(event => event.id === 'report:dispatch-1:report-1' && event.body === 'progress note')).toBe(true)
    expect(events.some(event => event.id === 'attention:attention-1:asked' && event.body === 'Deploy?')).toBe(true)
    expect(events.some(event => event.id === 'attention:attention-1:answered' && event.body === 'yes')).toBe(true)
  })

  test('a declared ledger without an events array violates the contract', () => {
    expect(() => timelineOf(detailOf('ledger', undefined))).toThrow(TimelineContractError)
    expect(() => timelineOf(detailOf('ledger', 'not-an-array'))).toThrow(TimelineContractError)
  })

  test('an undeclared host that sends events violates the contract instead of silently deriving', () => {
    const hostEvents = [{ id: 'host-event', seq: 0, kind: 'assistant', author: 'executor', at: 5, body: 'from the host' }]
    expect(() => timelineOf(detailOf(undefined, hostEvents))).toThrow(TimelineContractError)
  })

  test('an unknown timeline source violates the contract', () => {
    expect(() => timelineOf(detailOf('derived', []))).toThrow(TimelineContractError)
  })
})
