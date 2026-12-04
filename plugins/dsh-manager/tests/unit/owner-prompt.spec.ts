import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import type { TicketRecord } from '../../src/board-domain.ts'
import type { FlowDef } from '../../src/flow/flow-ir.ts'
import { buildOwnerSeed, childFinishedNotice, sourceContextPathOf } from '../../src/owner/owner-prompt.ts'
import { ownerSessionIdOf } from '../../src/owner/owner-types.ts'

const ticket = {
  id: 'T-2041',
  title: '中控台 Owner 会话重构',
  mandate: { strength: 'explicit', scope: '只改 dsh-manager 的 owner 路径' },
  acceptanceCriteria: 'owner 会话启动后 seed 含 playbook 正文',
} as unknown as TicketRecord

const flow = {
  id: 'code-dev',
  name: '通用编码',
  when: '编码任务',
  body: '1. 先调研并留证。\n2. 实现后跑 verify。\n3. 独立 review 后 ship。',
} as unknown as FlowDef

describe('owner seed prompt', () => {
  test('carries ticket facts, playbook prose and run rules without step metadata', async () => {
    const scratchDir = await mkdtemp(join(tmpdir(), 'owner-seed-'))
    try {
      const seed = buildOwnerSeed({ ticket, flow, cwd: '/repo/wt', scratchDir })
      expect(seed.truncated).toBe(false)
      expect(seed.text).toContain('中控台 Owner 会话重构')
      expect(seed.text).toContain('只改 dsh-manager 的 owner 路径')
      expect(seed.text).toContain('## Playbook：通用编码')
      expect(seed.text).toContain('实现后跑 verify')
      expect(seed.text).toContain('`ask_user`')
      expect(seed.text).not.toContain('skills:')
      expect(seed.text).not.toContain('步骤列表')
    } finally {
      await rm(scratchDir, { recursive: true, force: true })
    }
  })

  test('lists the playbook catalog when the owner still has to pick one', async () => {
    const scratchDir = await mkdtemp(join(tmpdir(), 'owner-seed-'))
    try {
      const seed = buildOwnerSeed({
        ticket,
        catalog: [{ id: 'code-dev', name: '通用编码', when: '编码任务' }, { id: 'bug-fix', name: '缺陷修复', when: '缺陷复现' }],
        cwd: '/repo/wt',
        scratchDir,
      })
      expect(seed.text).toContain('## 选择 Playbook')
      expect(seed.text).toContain('`select_playbook`')
      expect(seed.text).toContain('`bug-fix`「缺陷修复」：缺陷复现')
      expect(seed.text).not.toContain('## Playbook：通用编码')
      expect(seed.text).not.toContain('先调研并留证')
    } finally {
      await rm(scratchDir, { recursive: true, force: true })
    }
  })

  test('points at the source-context snapshot when it exists and includes the worktree plan', async () => {
    const scratchDir = await mkdtemp(join(tmpdir(), 'owner-seed-'))
    try {
      const path = sourceContextPathOf(scratchDir)
      await writeFile(path, '# Source session context\nhello', 'utf8')
      const seed = buildOwnerSeed({
        ticket,
        flow,
        cwd: '/repo/wt',
        scratchDir,
        worktree: {
          plan: { repoRoot: '/repo', branch: 'feat-owner', baseBranch: 'test' },
          path: '/repo/.dsh-worktrees/T-2041',
        },
      })
      expect(seed.text).toContain('## Worktree')
      expect(seed.text).toContain('feat-owner（基于 test）')
      expect(seed.text).toContain('## 源会话上下文')
      expect(seed.text).toContain(path)
      expect(seed.text).toContain('只读快照')
    } finally {
      await rm(scratchDir, { recursive: true, force: true })
    }
  })

  test('truncates an oversized playbook and marks the cut', async () => {
    const scratchDir = await mkdtemp(join(tmpdir(), 'owner-seed-'))
    try {
      const seed = buildOwnerSeed({ ticket, flow: { ...flow, body: 'x'.repeat(70_000) } as FlowDef, cwd: '/r', scratchDir })
      expect(seed.truncated).toBe(true)
      expect(seed.text).toContain('[owner-seed: truncated at 60000 bytes]')
    } finally {
      await rm(scratchDir, { recursive: true, force: true })
    }
  })

  test('session id and child notice are stable contract strings', () => {
    expect(ownerSessionIdOf('T-2041')).toBe('dsh-manager-owner-T-2041')
    const notice = childFinishedNotice('claude-code · research', 'completed', 'found root cause')
    expect(notice).toContain('claude-code · research')
    expect(notice).toContain('found root cause')
  })

  test('uses dynamic ownerRulesText and workerRulesPath when supplied', async () => {
    const scratchDir = await mkdtemp(join(tmpdir(), 'owner-seed-'))
    try {
      const seed = buildOwnerSeed({
        ticket,
        flow,
        cwd: '/repo/wt',
        scratchDir,
        ownerRulesText: '- 自定义外置 Owner 契约第一条',
        ownerRulesPath: '/ws/skills/do/owner.md',
        workerRulesPath: '/ws/skills/do/worker.md',
      })
      expect(seed.text).toContain('契约来源：`/ws/skills/do/owner.md`')
      expect(seed.text).toContain('自定义外置 Owner 契约第一条')
      expect(seed.text).toContain('/ws/skills/do/worker.md')
      expect(seed.text).not.toContain('节点一律用 `subagent` 执行')
    } finally {
      await rm(scratchDir, { recursive: true, force: true })
    }
  })
})
