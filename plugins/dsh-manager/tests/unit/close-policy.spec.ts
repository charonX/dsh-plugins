import { describe, expect, test } from 'vitest'
import { closePolicyOf, shouldRemoveWorktree } from '../../src/review/close-policy.ts'

describe('close policy', () => {
  test('defaults to human acceptance and only accepts auto explicitly', () => {
    expect(closePolicyOf({})).toBe('human')
    expect(closePolicyOf({ closePolicy: undefined })).toBe('human')
    expect(closePolicyOf({ closePolicy: 'human' })).toBe('human')
    expect(closePolicyOf({ closePolicy: 'auto' })).toBe('auto')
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
