/** Action-level approval: which tool calls the executor must not run unapproved. */
import { describe, expect, test } from 'vitest'
import {
  ACTION_CATEGORIES, categorizeTool, requiresApproval,
} from '../../src/approval/approval-policy.ts'

describe('approval policy', () => {
  const EXPECTED_CATEGORIES = [
    'comment', 'push-branch', 'open-mr', 'merge-mr', 'jira-transition',
    'rerun-pipeline', 'delete-data', 'modify-credentials', 'mandate-expansion',
  ] as const

  test('approval covers every external-write category, with no relax path', () => {
    expect([...ACTION_CATEGORIES].sort()).toEqual([...EXPECTED_CATEGORIES].sort())
    for (const category of EXPECTED_CATEGORIES) {
      expect(requiresApproval(category)).toBe(true)
    }
    // The removed, runtime-configurable category no longer exists.
    expect(requiresApproval('policy-change' as never)).toBe(false)
  })

  test('executor external-action tools classify into their categories', () => {
    expect(categorizeTool('post_mr_comment')).toBe('comment')
    expect(categorizeTool('set_jira_status')).toBe('jira-transition')
    expect(categorizeTool('local_merge_branch')).toBe('merge-mr')
    expect(categorizeTool('push_branch')).toBe('push-branch')
    expect(categorizeTool('create_mr_or_pr')).toBe('open-mr')
    expect(categorizeTool('check_branch_rebase')).toBeUndefined()
  })

  test('harness-native tools are not external writes and never hit the approval decision', () => {
    expect(categorizeTool('write')).toBeUndefined()
    expect(categorizeTool('bash')).toBeUndefined()
    expect(categorizeTool('pwsh')).toBeUndefined()
    expect(categorizeTool('present')).toBeUndefined()
    expect(categorizeTool('submit_report')).toBeUndefined()
    expect(categorizeTool('ask_user')).toBeUndefined()
  })
})
