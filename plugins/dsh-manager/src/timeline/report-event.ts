/**
 * The one report → timeline-event mapping. Both the host ledger writer
 * (`timeline-core.ts`) and the client's pre-ledger fallback
 * (`client/TicketTimeline.tsx`) call this, so a report renders exactly as it
 * was recorded; this module imports types only, keeping it out of the client
 * bundle's runtime graph.
 */
import type { ReportRecord } from '../dispatch/dispatch-core.ts'
import type { TimelineEvent } from './timeline-core.ts'

/**
 * Map a dispatch report onto the timeline fields the report itself decides.
 * @param report - only the report kind and activity steer the mapping.
 * @returns the event kind, its author, and the stable `report-<kind>` code.
 */
export function eventOfReport(report: Pick<ReportRecord, 'kind' | 'activity'>): Pick<TimelineEvent, 'kind' | 'author' | 'code'> {
  const category = report.activity?.category
  const kind: TimelineEvent['kind'] = category === 'message'
    ? 'assistant'
    : category === 'tool' || category === 'command' || category === 'file'
      ? 'tool'
      : 'report'
  return { kind, author: 'executor', code: `report-${report.kind}` }
}
