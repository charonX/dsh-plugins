import { z as zod } from 'zod'

/** The decision verbs, including the system-recorded `incomplete`. */
export const DECISION_ACTIONS = ['accept', 'stop', 'ignore', 'incomplete'] as const

export type DecisionAction = (typeof DECISION_ACTIONS)[number]

export interface EvalTriggerView {
  readonly id: string
  readonly externalKey: string
  readonly url: string
}

export interface DecisionView {
  readonly action: DecisionAction
  /** Where the decision came from: eval turn, direct mint, or follow-up mint. */
  readonly origin?: 'eval' | 'direct' | 'follow'
  readonly ticketId?: string
  /** Prerequisites the intake declared; the applied set lives on `ticket.dependsOn`. */
  readonly dependsOn?: readonly string[]
  readonly droppedDependsOn?: readonly string[]
  readonly strength?: 'explicit' | 'inferred'
  readonly scope?: string
  readonly supersededBy?: string
  readonly rationale: string
  readonly decidedAt: number
}

export const EVAL_STATUSES = ['running', 'accepted', 'candidate', 'rejected', 'failed', 'incomplete'] as const
export type EvalStatus = (typeof EVAL_STATUSES)[number]

export interface EvalRecordView {
  readonly id: string
  readonly threadId: string
  readonly status: EvalStatus
  readonly startedAt: number
  readonly finishedAt?: number
  readonly decision?: DecisionView
  readonly sourceConnectionId?: string
  readonly flow?: { readonly pipelineName: string; readonly stageIndex: number; readonly stageCount: number }
  /** The evaluated trigger batch, in arrival order. */
  readonly triggers: readonly EvalTriggerView[]
}

/** One ticket minted outside an eval turn, as shown on the intake ledger. */
export interface IntakeView {
  readonly id: string
  readonly origin: 'direct' | 'follow'
  readonly ticketId?: string
  readonly title?: string
  readonly scope?: string
  readonly rationale: string
  readonly parentTicketId?: string
  readonly decidedAt: number
}

export interface EvalListInput {
  readonly action?: DecisionAction
  readonly status?: EvalStatus
  readonly connectionId?: string
}

export const evalListInputSchema = zod.object({
  action: zod.enum(DECISION_ACTIONS).optional(),
  status: zod.enum(EVAL_STATUSES).optional(),
  connectionId: zod.string().min(1).optional(),
})

export interface AcceptCandidateInput {
  readonly evalId: string
}

export const acceptCandidateInputSchema = zod.object({
  evalId: zod.string().min(1),
})

export interface CandidateView {
  readonly evalId: string
  readonly threadId: string
  readonly title?: string
  readonly externalKey?: string
  readonly url?: string
  readonly rationale?: string
  readonly strength?: 'explicit' | 'inferred'
}

export const STEWARD_ACTIVITY_KINDS = ['eval-start', 'eval-decision', 'eval-incomplete', 'eval-failed', 'review', 'circuit'] as const
export type StewardActivityKind = (typeof STEWARD_ACTIVITY_KINDS)[number]

export interface StewardActivityView {
  readonly at: number
  readonly kind: StewardActivityKind
  readonly text: string
  /** Identifier of the rendered turn prompt retained in the Steward's 20-entry history ring. */
  readonly promptId?: string
}

export const stewardPromptInputSchema = zod.object({
  promptId: zod.string().min(1),
})

export type StewardPromptInput = zod.infer<typeof stewardPromptInputSchema>

export interface StewardPromptSectionView {
  readonly id: string
  readonly text: string
  readonly source: 'builtin' | 'global' | 'pipeline' | 'stage'
  readonly locked: boolean
}

export interface StewardPromptView {
  readonly promptId: string
  readonly turnId: string
  readonly text: string
  readonly truncated: boolean
  readonly sections: readonly StewardPromptSectionView[]
  readonly templateRevision: number
  readonly renderedAt: number
}

export interface StewardStatusView {
  readonly busy: boolean
  readonly backlog: number
  readonly mode: 'auto' | 'confirm'
  /** Recent activity, newest first; the process keeps the last 50 entries. */
  readonly activity: readonly StewardActivityView[]
  readonly circuit?: StewardCircuitStatusView
  readonly paused?: { readonly reason: string; readonly at: number }
}

export interface StewardCircuitStatusView {
  readonly state: 'closed' | 'open' | 'half-open' | 'halted'
  readonly consecutiveFailures: number
  readonly retryAt?: number
  readonly lastError?: string
}
