import { describe, expect, test } from 'vitest'
import type { ReportActivity, ReportKind, ReportRecord } from '../../src/dispatch/dispatch-core.ts'
import { eventOfReport } from '../../src/timeline/report-event.ts'

/** The host record shape this pure mapping reads: only `kind` and `activity` steer it. */
type ReportInput = Pick<ReportRecord, 'kind' | 'activity'>

function reportOf(kind: ReportKind, activity?: ReportActivity): ReportInput {
  return { kind, ...(activity === undefined ? {} : { activity }) }
}

/** Every activity category plus the absence of one; the event kind depends on nothing else. */
const ACTIVITY_CASES: readonly {
  readonly name: string
  readonly activity: ReportActivity | undefined
  readonly kind: 'assistant' | 'tool' | 'report'
}[] = [
  { name: 'no activity', activity: undefined, kind: 'report' },
  { name: 'message', activity: { category: 'message' }, kind: 'assistant' },
  { name: 'tool', activity: { category: 'tool', toolName: 'Read' }, kind: 'tool' },
  { name: 'command', activity: { category: 'command', target: 'pnpm test' }, kind: 'tool' },
  { name: 'file', activity: { category: 'file', target: 'src/timeline/timeline-core.ts' }, kind: 'tool' },
  { name: 'error', activity: { category: 'error', target: 'cancelled' }, kind: 'report' },
]

/** At least two report kinds per activity: the code must follow the report, never the mapped kind. */
const REPORT_KINDS: readonly ReportKind[] = ['progress', 'ready', 'failed']

describe('eventOfReport', () => {
  for (const activityCase of ACTIVITY_CASES) {
    for (const kind of REPORT_KINDS) {
      test(`${activityCase.name} activity with kind=${kind}`, () => {
        expect(eventOfReport(reportOf(kind, activityCase.activity))).toEqual({
          kind: activityCase.kind,
          author: 'executor',
          code: `report-${kind}`,
        })
      })
    }
  }

  test('a message report codes by report kind, not by the mapped assistant kind', () => {
    expect(eventOfReport(reportOf('progress', { category: 'message' }))).toEqual({
      kind: 'assistant',
      author: 'executor',
      code: 'report-progress',
    })
  })
})
