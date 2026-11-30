/** Unit tests for the one-shot Playbook -> Flow IR compiler & SHA-256 hash cache. */
import { describe, expect, test, vi } from 'vitest'
import { compilePlaybookToFlow } from '../../src/flow/playbook-compiler.ts'

describe('playbook-compiler', () => {
  test('compiles explicit frontmatter steps deterministically and hits hash cache on repeat', async () => {
    const content = [
      '---',
      'name: 知识创作剧本',
      'when: 写读书笔记、主题调研文章',
      'workspaceMode: in-place',
      'steps:',
      '  - id: outline',
      '    name: 资料梳理',
      '    skills: [how]',
      '    readOnly: true',
      '  - id: write',
      '    name: 起草正文',
      '    skills: [knowledge-writing]',
      '  - id: audit',
      '    name: 写作自检',
      '    readOnly: true',
      '    onFail: write',
      '---',
      '# 知识创作剧本',
    ].join('\n')

    const llmSpy = vi.fn()
    const first = await compilePlaybookToFlow({
      kind: 'skill',
      ref: 'knowledge-playbook',
      content,
      compileWithLlm: llmSpy,
      now: 100,
      idFactory: p => `${p}-1`,
    })
    expect(first.cacheHit).toBe(false)
    expect(first.method).toBe('frontmatter')
    expect(first.flow.workspaceMode).toBe('in-place')
    expect(first.flow.steps.map(s => s.id)).toEqual(['outline', 'write', 'audit'])
    expect(first.flow.steps[2]?.onFail).toBe('write')
    expect(llmSpy).not.toHaveBeenCalled()

    // Second compile with identical content hits cache immediately without LLM or re-parsing.
    const second = await compilePlaybookToFlow({
      kind: 'skill',
      ref: 'knowledge-playbook',
      content,
      existingFlow: first.flow,
      compileWithLlm: llmSpy,
    })
    expect(second.cacheHit).toBe(true)
    expect(second.method).toBe('cache')
    expect(second.flow).toBe(first.flow)
    expect(llmSpy).not.toHaveBeenCalled()
  })

  test('extracts ordered markdown steps, matches referenced skills, and wires review onFail', async () => {
    const bugFixPlaybook = [
      '### Bug fix',
      '',
      '1. Reproduce it yourself on the matching surface via `verify`.',
      '2. Root-cause fix: plan minimal fix and write failing-first tests with `tdd`.',
      '3. Independent review: verify read-only on the same surface with `code-review` and `verify`.',
      '4. Opening a PR via `ship-pr`.',
    ].join('\n')

    const res = await compilePlaybookToFlow({
      kind: 'file',
      ref: '/tmp/bug-fix.md',
      content: bugFixPlaybook,
      availableSkillNames: ['verify', 'tdd', 'code-review', 'ship-pr'],
      now: 200,
    })
    expect(res.method).toBe('markdown')
    expect(res.flow.steps).toHaveLength(4)
    expect(res.flow.steps[0]?.skills).toEqual(['verify'])
    expect(res.flow.steps[0]?.readOnly).toBe(true)
    expect(res.flow.steps[1]?.skills).toEqual(['tdd'])
    expect(res.flow.steps[2]?.skills).toEqual(['verify', 'code-review'])
    expect(res.flow.steps[2]?.readOnly).toBe(true)
      expect(res.flow.steps[2]?.onFail).toBe(res.flow.steps[1]?.id)
      expect(res.flow.steps[3]?.skills).toEqual(['ship-pr'])
    })

    test('parses {#id}, parenthesized skills, humanConfirm, and explicit Chinese onFail directives', async () => {
      const content = [
        '---',
        'id: code-dev',
        'name: 通用功能开发',
        'when: 新功能开发',
        'workspaceMode: worktree',
        '---',
        '1. **只读调研** {#research} (`how`, 只读): 先摸底。',
        '2. **方案对齐** {#align} (`align`, 只读, 需人工确认): 对齐方案。',
        '3. **测试驱动实现** {#implement} (`tdd`, 失败重试): 红绿循环。',
        '4. **独立双轴审查** {#review} (`code-review`, 只读, 失败回退: implement): 核查代码。',
      ].join('\n')

      const res = await compilePlaybookToFlow({
        kind: 'file',
        ref: 'skills/playbooks/code-dev.md',
        content,
        flowId: 'code-dev',
        now: 300,
      })
      expect(res.flow.id).toBe('code-dev')
      expect(res.flow.steps.map(s => s.id)).toEqual(['research', 'align', 'implement', 'review'])
      expect(res.flow.steps[0]?.readOnly).toBe(true)
      expect(res.flow.steps[1]?.readOnly).toBe(true)
      expect(res.flow.steps[1]?.humanConfirm).toBe(true)
      expect(res.flow.steps[2]?.onFail).toBe('self')
      expect(res.flow.steps[3]?.onFail).toBe('implement')
    })

  test('preserves user agent and humanConfirm bindings across source hash updates', async () => {
    const v1 = '### Demo\n1. Gather context (`how`)\n2. Write draft\n'
    const first = await compilePlaybookToFlow({
      kind: 'skill',
      ref: 'demo',
      content: v1,
      availableSkillNames: ['how'],
      now: 100,
    })
    const customized = {
      ...first.flow,
      steps: first.flow.steps.map((s, idx) => idx === 1
        ? { ...s, agent: { kind: 'claude-code' as const, model: 'sonnet' }, humanConfirm: true }
        : s),
    }

    const v2 = '### Demo\n1. Gather context (`how`)\n2. Write draft carefully with references\n'
    const updated = await compilePlaybookToFlow({
      kind: 'skill',
      ref: 'demo',
      content: v2,
      availableSkillNames: ['how'],
      existingFlow: customized,
      now: 200,
    })
    expect(updated.cacheHit).toBe(false)
    expect(updated.flow.source?.hash).not.toBe(first.flow.source?.hash)
    expect(updated.flow.steps[1]?.agent).toEqual({ kind: 'claude-code', model: 'sonnet' })
    expect(updated.flow.steps[1]?.humanConfirm).toBe(true)
  })

  test('carries a frontmatter closePolicy and falls back to the existing flow default', async () => {
    const content = [
      '---',
      'name: 代码开发',
      'when: 功能开发',
      'workspaceMode: worktree',
      'closePolicy: auto',
      '---',
      '### 实现',
      '1. Write the code (`tdd`)',
    ].join('\n')
    const first = await compilePlaybookToFlow({ kind: 'file', ref: 'code-dev.md', content, availableSkillNames: ['tdd'] })
    expect(first.flow.closePolicy).toBe('auto')

    const withoutPolicy = content.replace('closePolicy: auto\n', '')
    const recompiled = await compilePlaybookToFlow({
      kind: 'file',
      ref: 'code-dev.md',
      content: withoutPolicy,
      availableSkillNames: ['tdd'],
      existingFlow: first.flow,
    })
    expect(recompiled.flow.closePolicy).toBe('auto')
  })

  test('attaches the e2e skill to a gate step that names it', async () => {
    const content = [
      '### 代码开发',
      '1. **实跑验证与 E2E 取证** {#verify} (`verify`, `e2e`, 失败回退: implement): 在真实表面跑通并留证。',
    ].join('\n')
    const compiled = await compilePlaybookToFlow({
      kind: 'file',
      ref: 'code-dev.md',
      content,
      availableSkillNames: ['verify', 'e2e'],
    })
    expect(compiled.flow.steps[0]?.skills).toEqual(['verify', 'e2e'])
    expect(compiled.flow.steps[0]?.readOnly).toBe(true)
  })

  test('uses one-shot LLM extraction only for unstructured prose playbooks', async () => {
    const prose = 'Read the user notes carefully, synthesize insights, and produce a clean summary.'
    const llmSpy = vi.fn().mockResolvedValue(JSON.stringify({
      name: 'Insight Synthesis',
      when: 'Synthesize raw user notes',
      workspaceMode: 'in-place',
      steps: [
        { id: 'read', name: 'Read notes', skills: ['how'], readOnly: true },
        { id: 'write', name: 'Synthesize summary', skills: [] },
      ],
    }))

    const compiled = await compilePlaybookToFlow({
      kind: 'file',
      ref: 'prose.md',
      content: prose,
      availableSkillNames: ['how'],
      compileWithLlm: llmSpy,
    })
    expect(compiled.method).toBe('llm')
    expect(compiled.flow.steps).toHaveLength(2)
    expect(llmSpy).toHaveBeenCalledTimes(1)
  })
})
