/**
 * How a ticket ends once its work passes the Steward's review.
 *
 * `human` (default) keeps the board's hard rule: a passed review mints an
 * acceptance Attention and only the human's answer ends the ticket. That is the
 * right default for code work nobody verified yet.
 *
 * `auto` suits read-only verification, smoke runs and doc chores: the Steward's
 * pass ends the ticket directly, and a "finished" timeline event records why.
 * The review record still exists, so nothing about the evidence changes.
 */
export type ClosePolicy = 'human' | 'auto'

/** Every close policy, human first. */
export const CLOSE_POLICIES = ['human', 'auto'] as const

/** The effective policy of a ticket (absent means `human`). */
export function closePolicyOf(ticket: { readonly closePolicy?: ClosePolicy | undefined }): ClosePolicy {
  return ticket.closePolicy === 'auto' ? 'auto' : 'human'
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
