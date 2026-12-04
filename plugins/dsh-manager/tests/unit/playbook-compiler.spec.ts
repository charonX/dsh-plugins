/** Unit tests for the Playbook manifest compiler: frontmatter facts + prose body + hash cache. */
import { describe, expect, test } from 'vitest'
import { compilePlaybookToFlow } from '../../src/flow/playbook-compiler.ts'

const frontmatter = [
  '---',
  'id: code-dev',
  'name: Code development',
  'when: implement, fix, refactor code',
  '---',
  '# Code development',
  '',
  '## 步骤',
  '',
  '1. Research the target repository.',
  '2. Implement the change with `tdd`.',
  '3. Verify on the real surface with `verify`.',
  '4. Independent review with `code-review`.',
  '5. Ship via `ship-pr`.',
].join('\n')

describe('playbook-compiler', () => {
  test('keeps frontmatter facts and the prose body, and caches by content hash', async () => {
    const first = await compilePlaybookToFlow({ kind: 'skill', ref: 'code-dev', content: frontmatter, now: 100 })
    expect(first.cacheHit).toBe(false)
    expect(first.method).toBe('frontmatter')
    expect(first.flow.id).toBe('code-dev')
    expect(first.flow.name).toBe('Code development')
    expect(first.flow.when).toBe('implement, fix, refactor code')
    expect(first.flow.body).toContain('## 步骤')
    expect(first.flow.body).toContain('Implement the change with `tdd`.')
    expect(first.flow.body.startsWith('---')).toBe(false)

    const second = await compilePlaybookToFlow({
      kind: 'skill',
      ref: 'code-dev',
      content: frontmatter,
      existingFlow: first.flow,
    })
    expect(second.cacheHit).toBe(true)
    expect(second.method).toBe('cache')
    expect(second.flow).toBe(first.flow)
  })

  test('derives the manifest from a plain markdown heading when frontmatter is absent', async () => {
    const res = await compilePlaybookToFlow({
      kind: 'file',
      ref: '/tmp/bug-fix.md',
      content: '### Bug fix\n\n1. Reproduce it.\n2. Fix it.\n',
      now: 200,
    })
    expect(res.method).toBe('markdown')
    expect(res.flow.name).toBe('Bug fix')
    expect(res.flow.when).toBe('Bug fix 相关任务')
    expect(res.flow.body).toContain('Reproduce it')
    expect(res.flow.id).toBe('bug-fix')
  })

  test('recompiles when the playbook content changes', async () => {
    const first = await compilePlaybookToFlow({ kind: 'skill', ref: 'p', content: frontmatter, now: 1 })
    const changed = await compilePlaybookToFlow({
      kind: 'skill',
      ref: 'p',
      content: `${frontmatter}\n6. Extra step.`,
      existingFlow: first.flow,
    })
    expect(changed.cacheHit).toBe(false)
    expect(changed.flow.body).toContain('Extra step.')
  })

  test('preserves requiresVerdict: false from frontmatter for non-code playbooks', async () => {
    const res = await compilePlaybookToFlow({
      kind: 'file',
      ref: 'investigation.md',
      content: '---\nid: investigation\nname: Read-only investigation\nwhen: read-only\nrequiresVerdict: false\n---\n# Investigation\n',
      now: 300,
    })
    expect(res.flow.requiresVerdict).toBe(false)
  })
})
