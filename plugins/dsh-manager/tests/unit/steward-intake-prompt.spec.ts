import { describe, expect, test } from 'vitest'
import { buildStewardBatchEvalPrompt, buildStewardEvalPrompt } from '../../src/prompt/prompt-builder.ts'

describe('steward eval prompts stay intake-only', () => {
  test('batch prompt carries sequencing rules but no playbook catalog or routing fields', () => {
    const prompt = buildStewardBatchEvalPrompt({
      items: [
        '1. thread thread-1 (1 pending trigger)',
        '   - trg-1 [comment] MR-1: please fix the login redirect',
      ],
      portfolio: ['Portfolio: 3 tickets'],
      repoContext: [],
    })
    expect(prompt).toContain('dependsOn')
    expect(prompt).toContain('Playbook rule')
    expect(prompt).not.toContain('Available flows')
    expect(prompt).not.toContain('flowId')
    expect(prompt).not.toContain('skipStepIds')
  })

  test('single prompt has no routing instructions either', () => {
    const prompt = buildStewardEvalPrompt({
      threadId: 'thread-1',
      evalId: 'eval-1',
      triggers: ['- trg-1 [comment] MR-1: please fix the login redirect'],
      portfolio: ['Portfolio: 3 tickets'],
    })
    expect(prompt).toContain('record_decision')
    expect(prompt).not.toContain('Available flows')
    expect(prompt).not.toContain('ruleId')
    expect(prompt).not.toContain('worktree')
  })
})
