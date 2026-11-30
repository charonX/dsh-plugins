import { describe, expect, test } from 'vitest'
import { closePolicyOf, effectiveClosePolicy, mergeApproval, shouldRemoveWorktree } from '../../src/review/close-policy.ts'

describe('close policy', () => {
  test('defaults to human acceptance and only accepts auto explicitly', () => {
    expect(closePolicyOf({})).toBe('human')
    expect(closePolicyOf({ closePolicy: undefined })).toBe('human')
    expect(closePolicyOf({ closePolicy: 'human' })).toBe('human')
    expect(closePolicyOf({ closePolicy: 'auto' })).toBe('auto')
  })

  test('a flow-level auto policy applies unless the ticket overrides it', () => {
    expect(effectiveClosePolicy(undefined, { closePolicy: 'auto' })).toBe('auto')
    expect(effectiveClosePolicy({}, { closePolicy: 'auto' })).toBe('auto')
    expect(effectiveClosePolicy({ closePolicy: 'human' }, { closePolicy: 'auto' })).toBe('human')
    expect(effectiveClosePolicy({ closePolicy: 'auto' }, { closePolicy: 'human' })).toBe('auto')
    expect(effectiveClosePolicy(undefined, undefined)).toBe('human')
    expect(effectiveClosePolicy({}, {})).toBe('human')
  })
})

describe('merge approvals', () => {
  const merge = (over: Record<string, unknown> = {}) => ({
    ticketId: 'ticket-1',
    action: { category: 'merge-mr', payload: { targetBranch: 'test' } },
    status: 'answered',
    answer: 'approved',
    createdAt: 10,
    ...over,
  })

  test('reports approval and rejection, and the branch the approval named', () => {
    const approved = mergeApproval([merge()], 'ticket-1')
    expect(approved?.decision).toBe('approved')
    expect(approved?.attention.action?.payload).toEqual({ targetBranch: 'test' })

    const rejected = mergeApproval([merge({ answer: 'rejected: not yet' })], 'ticket-1')
    expect(rejected?.decision).toBe('rejected')
    expect(rejected?.attention.answer).toBe('rejected: not yet')
  })

  test('no decision is not consent: pending, other categories, and other tickets are ignored', () => {
    expect(mergeApproval([merge({ status: 'pending', answer: undefined })], 'ticket-1')).toBeUndefined()
    expect(mergeApproval([merge({ action: { category: 'push-branch' } })], 'ticket-1')).toBeUndefined()
    expect(mergeApproval([merge({ answer: 'rejected' })], 'ticket-2')).toBeUndefined()
    expect(mergeApproval([], 'ticket-1')).toBeUndefined()
  })

  test('only the latest merge decision counts', () => {
    const stale = merge({ answer: 'rejected', createdAt: 10 })
    const later = merge({ answer: 'approved', createdAt: 20 })
    expect(mergeApproval([later, stale], 'ticket-1')?.decision).toBe('approved')
    expect(mergeApproval([stale, merge({ answer: 'rejected: again', createdAt: 30 })], 'ticket-1')?.attention.answer)
      .toBe('rejected: again')
  })
})

describe('worktree cleanup decision', () => {
  const clean = { exists: true, dirty: false, unmergedCommits: 0, activeDispatch: false }

  test('removes a clean worktree whose branch already landed', () => {
    expect(shouldRemoveWorktree(clean)).toEqual({ remove: true })
  })

  test('keeps uncommitted work, unmerged commits, running dispatches, and missing dirs', () => {
    expect(shouldRemoveWorktree({ ...clean, dirty: true }).keptBecause).toContain('uncommitted')
    expect(shouldRemoveWorktree({ ...clean, unmergedCommits: 2 }).keptBecause).toContain('2 commit')
    expect(shouldRemoveWorktree({ ...clean, activeDispatch: true }).keptBecause).toContain('dispatch')
    expect(shouldRemoveWorktree({ ...clean, exists: false }).remove).toBe(false)
  })
})
