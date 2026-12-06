// @vitest-environment jsdom
import { describe, expect, test } from 'vitest'
import type { TicketView } from '../../src/board-domain.ts'
import type { DispatchView, ReportView, TicketDetailView } from '../../src/dispatch/wire-types.ts'
import { timelineOf } from '../../src/client/TicketTimeline.tsx'
import { eventOfReport } from '../../src/timeline/report-event.ts'

const TICKET: TicketView = {
  id: 'ticket-1',
  title: 'Ship it',
  state: 'todo',
  threadId: 'thread-1',
  createdAt: 1,
  updatedAt: 1,
}

function detailOf(dispatches: readonly DispatchView[]): TicketDetailView {
  return {
    ticket: TICKET,
    dispatches,
    deliverables: [],
    changes: [],
    events: [],
    followUps: [],
  }
}

const REPORTS: readonly ReportView[] = [
  { id: 'r-message', kind: 'progress', message: 'hi', activity: { category: 'message' }, at: 11 },
  { id: 'r-tool', kind: 'progress', message: 'Read a.ts', activity: { category: 'tool', toolName: 'Read' }, at: 12 },
  { id: 'r-command', kind: 'ready', message: 'ran the suite', activity: { category: 'command', target: 'pnpm test' }, at: 13 },
  { id: 'r-file', kind: 'failed', message: 'edited a.ts', activity: { category: 'file', target: 'src/a.ts' }, at: 14 },
  { id: 'r-error', kind: 'progress', message: 'cancelled', activity: { category: 'error', target: 'cancelled' }, at: 15 },
  { id: 'r-plain', kind: 'blocked', message: 'waiting on input', at: 16 },
]

const DISPATCH: DispatchView = {
  id: 'dispatch-1',
  ticketId: 'ticket-1',
  state: 'ended',
  outcome: 'ready',
  reports: REPORTS,
  createdAt: 10,
  updatedAt: 20,
}

const events = timelineOf(detailOf([DISPATCH]))

describe('legacy timelineOf report events', () => {
  for (const report of REPORTS) {
    test(`${report.id} matches the host mapping`, () => {
      const event = events.find(candidate => candidate.id === `report:dispatch-1:${report.id}`)
      if (event === undefined) throw new Error(`no report event for ${report.id}`)
      expect({ kind: event.kind, author: event.author, code: event.code }).toEqual(eventOfReport(report))
    })
  }

  test('a message report keeps the host code report-progress, not report-assistant', () => {
    const event = events.find(candidate => candidate.id === 'report:dispatch-1:r-message')
    if (event === undefined) throw new Error('no report event for r-message')
    expect(event.kind).toBe('assistant')
    expect(event.code).toBe('report-progress')
  })
})
