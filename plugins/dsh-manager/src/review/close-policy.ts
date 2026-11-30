/**
 * How a ticket ends once its work passes the Steward's review.
 *
 * `human` is the fallback when neither the ticket nor its flow declares a
 * policy: a passed review mints an acceptance Attention and only the human's
 * answer ends the ticket.
 *
 * `auto` ends the ticket on the Steward's pass and records a "finished"
 * timeline event. Code flows declare it because the merge approval — a human
 * decision to land the branch on `test` — already gates the risky step, so a
 * second acceptance adds a click without adding a check. The review record
 * still exists, so nothing about the evidence changes.
 */
export type ClosePolicy = 'human' | 'auto'

/** Every close policy, human first. */
export const CLOSE_POLICIES = ['human', 'auto'] as const

/** The effective policy of a ticket (absent means `human`). */
export function closePolicyOf(ticket: { readonly closePolicy?: ClosePolicy | undefined }): ClosePolicy {
  return ticket.closePolicy === 'auto' ? 'auto' : 'human'
}

/**
 * The policy that governs a flow-driven ticket: the ticket's own override
 * first, then the flow's declared default, then `human`.
 */
export function effectiveClosePolicy(
  ticket: { readonly closePolicy?: ClosePolicy | undefined } | undefined,
  flow: { readonly closePolicy?: ClosePolicy | undefined } | undefined,
): ClosePolicy {
  if (ticket?.closePolicy !== undefined) return ticket.closePolicy
  if (flow?.closePolicy !== undefined) return flow.closePolicy
  return 'human'
}

/** What the latest human decision on a ticket's merge approval was. */
export type MergeApprovalDecision = 'approved' | 'rejected'

/** The latest answered merge approval and what it decided. */
export interface MergeApproval<T> {
  readonly decision: MergeApprovalDecision
  readonly attention: T
}

/**
 * The ticket's latest `merge-mr` approval answer. `undefined` means no human
 * has decided yet, so an `auto` policy has no landing gate to stand on and
 * must fall back to acceptance instead of closing on its own.
 */
export function mergeApproval<T extends {
  readonly ticketId: string
  readonly action?: { readonly category: string; readonly payload?: unknown } | undefined
  readonly status: string
  readonly answer?: string | undefined
  readonly createdAt: number
}>(attentions: readonly T[], ticketId: string): MergeApproval<T> | undefined {
  const latest = attentions
    .filter(record => record.ticketId === ticketId
      && record.action?.category === 'merge-mr'
      && record.status === 'answered')
    .sort((left, right) => right.createdAt - left.createdAt)[0]
  if (latest === undefined) return undefined
  return {
    decision: (latest.answer ?? '').startsWith('approved') ? 'approved' : 'rejected',
    attention: latest,
  }
}

/**
 * Whether the ticket's per-ticket worktree may be removed when the ticket ends.
 *
 * `removeTicketWorktree` runs `git worktree remove --force`, so an unconditional
 * call would delete uncommitted work. Remove only when the tree is clean and
 * every commit on the branch already landed somewhere the user can see.
 */
export function shouldRemoveWorktree(input: {
  readonly exists: boolean
  readonly dirty: boolean
  readonly unmergedCommits: number
  readonly activeDispatch: boolean
}): { readonly remove: boolean; readonly keptBecause?: string } {
  if (!input.exists) return { remove: false, keptBecause: 'worktree directory already gone' }
  if (input.activeDispatch) return { remove: false, keptBecause: 'a dispatch is still active' }
  if (input.dirty) return { remove: false, keptBecause: 'uncommitted changes in the worktree' }
  if (input.unmergedCommits > 0) {
    return { remove: false, keptBecause: `${input.unmergedCommits} commit(s) not merged into the target branch` }
  }
  return { remove: true }
}
