import { z as zod } from 'zod'
import { DISPATCH_OUTCOMES, DISPATCH_STATES, REPORT_KINDS, type DispatchOutcome, type DispatchPromptRecord, type DispatchState, type ReportActivity, type ReportActivityCategory, type ReportKind } from './dispatch-core.ts'
import type { AgentKind } from '../flow/flow-ir.ts'
import type { TicketView } from '../board-domain.ts'
import type { TimelineEvent } from '../timeline/timeline-core.ts'

export interface ReportView {
  readonly id: string
  readonly kind: ReportKind
  readonly message: string
  readonly activity?: ReportActivity
  readonly at: number
}

export interface DispatchMessageView {
  readonly id: string
  readonly role: 'assistant' | 'tool' | 'report'
  readonly text: string
  readonly toolName?: string
  readonly category?: ReportActivityCategory
  readonly at: number
}

export type DispatchPromptView = DispatchPromptRecord

export interface DispatchView {
  readonly id: string
  readonly ticketId: string
  readonly state: DispatchState
  /** Set exactly when the state is `ended`. */
  readonly outcome?: DispatchOutcome
  readonly sessionId?: string
  readonly sessionTitle?: string
  readonly agentKind?: AgentKind
  readonly externalSessionId?: string
  readonly prompt?: DispatchPromptView
  readonly reports: readonly ReportView[]
  readonly messages?: readonly DispatchMessageView[]
  readonly createdAt: number
  readonly updatedAt: number
}

/**
 * One deliverable reference: the "Session id + conversation turn" the spec
 * names — the file lives in the referenced session log, no copy is stored.
 */
export interface DeliverableRef {
  readonly sessionId: string
  readonly turn: number
  readonly index: number
  readonly path: string
  readonly description?: string
}

/**
 * One workspace-changes reference: the harness diff view resolves it by
 * Session id and event seq — no diff copy is stored here.
 */
export interface ChangesRef {
  readonly sessionId: string
  readonly seq: number
  readonly turn: number
  readonly files: number
}

export interface TicketLinkView {
  readonly id: string
  readonly title: string
  readonly state: TicketView['state']
}

export interface JobNodeView {
  readonly id: string
  readonly title: string
  readonly stepId: string
  readonly optional: boolean
  readonly humanVerify: boolean
  readonly status: 'planned' | 'running' | 'done' | 'skipped' | 'failed'
  readonly attempts: number
  readonly dispatchCount: number
  readonly skipReason?: string | undefined
  readonly summary?: string | undefined
}

export interface TicketDetailView {
  readonly ticket: TicketView
  readonly dispatches: readonly DispatchView[]
  readonly deliverables: readonly DeliverableRef[]
  readonly changes: readonly ChangesRef[]
  /**
   * `'ledger'` when this response comes from a host that writes the ticket
   * timeline ledger: `events` is then the authoritative timeline (an empty
   * array included) and the client must not derive one. Absent when the
   * response is not produced by a ledger-writing host (a legacy payload or
   * test double, not a version window); such a response sends no `events`,
   * and an empty array is tolerated as absent, so the client derives the
   * timeline from dispatches and attentions.
   */
  readonly timeline?: 'ledger'
  /**
   * The ledger events: authoritative and possibly empty when `timeline` is
   * `'ledger'`; absent (or an empty array, tolerated as absent) otherwise.
   */
  readonly events?: readonly TimelineEvent[]
  readonly followUpOf?: TicketLinkView
  readonly followUps: readonly TicketLinkView[]
}

export const dispatchTicketInputSchema = zod.object({
  ticketId: zod.string().min(1),
})

export type DispatchTicketInput = zod.infer<typeof dispatchTicketInputSchema>

export type ContinueTicketMode = 'delivered' | 'queued' | 'started' | 'resumed' | 'new-session'

export interface ContinueTicketResult {
  readonly ok: boolean
  readonly mode: ContinueTicketMode
  readonly dispatchId?: string
}

export const continueTicketInputSchema = zod.object({
  ticketId: zod.string().min(1),
  text: zod.string().min(1),
  newSession: zod.boolean().optional(),
})

export type ContinueTicketInput = zod.infer<typeof continueTicketInputSchema>

export const dispatchListInputSchema = zod.object({
  ticketId: zod.string().min(1).optional(),
})

export type DispatchListInput = zod.infer<typeof dispatchListInputSchema>

export const ticketDetailInputSchema = zod.object({
  ticketId: zod.string().min(1),
})

export type TicketDetailInput = zod.infer<typeof ticketDetailInputSchema>

export interface DiffHunkView {
  readonly oldStart: number
  readonly oldLines: number
  readonly newStart: number
  readonly newLines: number
  /** Hunk body in order, each line prefixed with `+`, `-`, or a space. */
  readonly lines: readonly string[]
}

export type FileDiffView =
  | {
    readonly kind: 'text'
    readonly path: string
    readonly display: string
    readonly before: boolean
    readonly after: boolean
    readonly hunks: readonly DiffHunkView[]
    readonly coarse: boolean
  }
  | { readonly kind: 'binary'; readonly path: string; readonly display: string }
  | { readonly kind: 'oversized'; readonly path: string; readonly display: string }

export const ticketChangeDiffInputSchema = zod.object({
  sessionId: zod.string().min(1),
  seq: zod.number().int(),
  index: zod.number().int().min(0),
})

export type TicketChangeDiffInput = zod.infer<typeof ticketChangeDiffInputSchema>

export const dispatchCancelInputSchema = zod.object({
  dispatchId: zod.string().min(1),
})

export type DispatchCancelInput = zod.infer<typeof dispatchCancelInputSchema>

export interface WorktreeInspectionView {
  readonly exists: boolean
  readonly path: string
  readonly branch: string
  readonly dirtyFiles: readonly string[]
  readonly stat: string
  readonly diff: string
  readonly truncated: boolean
}
