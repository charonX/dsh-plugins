import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'
import type { FlowDef } from '../../src/flow/flow-ir.ts'
import { syncWorkspacePlaybooksToFlows } from '../../src/flow/playbook-catalog.ts'

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
})

describe('syncWorkspacePlaybooksToFlows', () => {
  test('refreshes stale/step-only flows and appends new workspace playbooks while keeping enabled flags', async () => {
    const ws = await mkdtemp(join(tmpdir(), 'dsh-sync-playbooks-'))
    tempDirs.push(ws)
    await mkdir(join(ws, 'skills', 'playbooks'), { recursive: true })
    await writeFile(join(ws, 'skills', 'playbooks', 'code-dev.md'), [
      '---',
      'id: code-dev',
      'name: 通用功能开发',
      'when: 新功能与改动',
      '---',
      '# 通用功能开发',
      '先调研再实现。',
    ].join('\n'), 'utf8')
    await writeFile(join(ws, 'skills', 'playbooks', 'investigation.md'), [
      '---',
      'id: investigation',
      'name: 只读调研排查',
      'when: 只读排查与原理分析',
      'requiresVerdict: false',
      '---',
      '# 只读调研排查',
      '只读定位，不修改代码。',
    ].join('\n'), 'utf8')

    const existing: FlowDef[] = [
      {
        id: 'code-dev',
        name: '通用功能开发',
        enabled: false,
        when: 'old',
        body: '',
        steps: [{ id: 's1', name: 'Old Step', skills: [] }],
        workspaceMode: 'worktree',
        source: { kind: 'file', ref: 'skills/playbooks/code-dev.md', hash: 'stale-hash', compiledAt: 1 },
        createdAt: 10,
        updatedAt: 10,
      },
      {
        id: 'manual-custom',
        name: 'Custom Flow',
        enabled: true,
        when: 'manual',
        body: 'manual body',
        steps: [],
        workspaceMode: 'in-place',
        createdAt: 20,
        updatedAt: 20,
      },
    ]

    const result = await syncWorkspacePlaybooksToFlows(existing, { cwd: ws, includeAllWorkspace: true, now: 1000 })
    expect(result.changed).toBe(true)
    expect(result.updated).toBe(1)
    expect(result.added).toBe(1)

    const codeDev = result.flows.find(f => f.id === 'code-dev')!
    expect(codeDev.enabled).toBe(false)
    expect(codeDev.createdAt).toBe(10)
    expect(codeDev.steps).toEqual([])
    expect(codeDev.body).toContain('先调研再实现。')

    const manual = result.flows.find(f => f.id === 'manual-custom')!
    expect(manual.body).toBe('manual body')

    const investigation = result.flows.find(f => f.id === 'investigation')!
    expect(investigation.requiresVerdict).toBe(false)
    expect(investigation.source?.ref).toBe('skills/playbooks/investigation.md')
  })

  test('respects intentionally empty flows unless forceMissing is set', async () => {
    const ws = await mkdtemp(join(tmpdir(), 'dsh-sync-empty-'))
    tempDirs.push(ws)
    await mkdir(join(ws, 'skills', 'playbooks'), { recursive: true })
    await writeFile(join(ws, 'skills', 'playbooks', 'investigation.md'), [
      '---',
      'id: investigation',
      'name: 只读调研',
      'when: 只读排查',
      '---',
      '只读定位。',
    ].join('\n'), 'utf8')

    const autoPass = await syncWorkspacePlaybooksToFlows([], { cwd: ws, includeAllWorkspace: true, now: 1000 })
    expect(autoPass.changed).toBe(false)
    expect(autoPass.flows).toEqual([])

    const forced = await syncWorkspacePlaybooksToFlows([], { cwd: ws, includeAllWorkspace: true, forceMissing: true, now: 1000 })
    expect(forced.changed).toBe(true)
    expect(forced.added).toBe(1)
    expect(forced.flows[0]?.id).toBe('investigation')
  })
})
