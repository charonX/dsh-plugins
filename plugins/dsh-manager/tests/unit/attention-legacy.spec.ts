import { describe, expect, test } from 'vitest'

import { attentionRecord } from '../../src/attention/attention-core.ts'

describe('legacy attention records stay readable', () => {
  test('a policy-kind attention with a policy-change action parses', () => {
    const parsed = attentionRecord.parse({
      id: 'att-legacy',
      ticketId: 'T-1',
      dispatchId: 'steward',
      kind: 'policy',
      question: 'policy change proposed: add-preference',
      action: { category: 'policy-change', tool: 'propose_policy', payload: { statement: 'prefer concise' } },
      status: 'pending',
      createdAt: 1,
    })
    expect(parsed.kind).toBe('policy')
    expect(parsed.action?.category).toBe('policy-change')
  })

  test('current attention kinds and categories still parse', () => {
    const parsed = attentionRecord.parse({
      id: 'att-current',
      ticketId: 'T-1',
      dispatchId: 'dispatch-1',
      kind: 'approval',
      question: 'approve merge?',
      action: { category: 'merge-mr', tool: 'local_merge_branch', payload: {} },
      createdAt: 1,
    })
    expect(parsed.kind).toBe('approval')
    expect(parsed.action?.category).toBe('merge-mr')
  })
})
