import type { TimelineEvent } from '../timeline/timeline-core.ts'
import type { TicketDetailView } from './wire-types.ts'

/** A ticket-detail response that contradicts its own timeline declaration. */
export class TimelineContractError extends Error {
  constructor(message: string) {
    super(`ticket detail timeline contract: ${message}`)
    this.name = 'TimelineContractError'
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/**
 * A ticket-detail view whose `timeline`/`events` pair passed the runtime
 * check: a declared ledger always carries its (possibly empty) `events`
 * array, and an undeclared view carries no events (an empty array being
 * tolerated as absent).
 */
export type ValidatedTicketDetail =
  | (TicketDetailView & { readonly timeline: 'ledger'; readonly events: readonly TimelineEvent[] })
  | (TicketDetailView & { readonly timeline?: undefined })

/**
 * Enforce the `TicketDetailView.timeline`/`events` invariant at the wire
 * boundary. `timeline` declares whether the response was produced by a host
 * that writes the ticket ledger (a legacy payload or test double leaves it
 * absent; this is not a version window). A declared ledger must carry an
 * events array, empty included. An undeclared response sends no events, and
 * an empty array is tolerated as absent. Any other combination is a contract
 * violation rather than a silently derived timeline.
 * @param value - result reconstructed by the Remote carrier.
 * @returns the same value, narrowed to the validated view.
 */
export function assertTicketDetailTimeline(value: unknown): ValidatedTicketDetail {
  if (!isRecord(value)) throw new TimelineContractError('expected a ticket detail object')
  const source = value['timeline']
  if (source !== undefined && source !== 'ledger') {
    throw new TimelineContractError(`unknown timeline source ${String(source)}`)
  }
  const events = value['events']
  if (source === 'ledger') {
    if (!Array.isArray(events)) throw new TimelineContractError('ledger declared without an events array')
  } else if (events !== undefined) {
    if (!Array.isArray(events)) throw new TimelineContractError('events present without a ledger declaration')
    if (events.length > 0) throw new TimelineContractError('events present without a ledger declaration')
  }
  return value as unknown as ValidatedTicketDetail
}
