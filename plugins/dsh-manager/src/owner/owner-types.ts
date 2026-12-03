/**
 * Durable owner-session state for one ticket.
 *
 * The board reads this file for status; the owner session never writes it —
 * the runtime owns every transition, so a crash cannot leave a ticket that
 * claims work it did not do.
 */
export const OWNER_PHASES = [
  'idle',
  'running',
  'awaiting_children',
  'awaiting_human',
  'interrupted',
  'closed',
] as const

export type OwnerPhase = (typeof OWNER_PHASES)[number]

export interface OwnerRecord {
  readonly ticketId: string
  readonly sessionId: string
  readonly flowId: string
  phase: OwnerPhase
  /** Last subagent node that started, for the board's "current step" line. */
  currentStep?: string
  /** Epoch millis when the current owner turn was handed the ticket. */
  startedAt: number
  updatedAt: number
  /** Number of owner turns driven so far, used for recovery hints. */
  turnCount: number
  /** Last terminal error, cleared on a successful turn. */
  lastError?: string
}

export interface OwnerStateFile {
  readonly version: 1
  owners: OwnerRecord[]
}

/** File name inside the ticket scratch directory. */
export const OWNER_STATE_FILE = 'owner-state.json'

/** Stable session id for one ticket's owner session. */
export function ownerSessionIdOf(ticketId: string): string {
  return `dsh-manager-owner-${ticketId}`
}

/** Human-readable session title shown in the sidebar. */
export function ownerSessionTitleOf(ticketId: string, title: string): string {
  const trimmed = title.trim().replace(/\s+/g, ' ').slice(0, 60)
  return trimmed === '' ? `Owner ${ticketId}` : `Owner ${ticketId} · ${trimmed}`
}
