import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterAll, describe, expect, test } from 'vitest'
import type { TicketRecord } from '../../src/board-domain.ts'
import type { FlowDef } from '../../src/flow/flow-ir.ts'
import { checkOwnerVerdictGate, resolveOwnerContracts } from '../../src/owner/owner-contracts.ts'
import { DshManagerOwner } from '../../src/owner/owner-service.ts'

const tempDirs: string[] = []

afterAll(async () => {
  await Promise.all(tempDirs.map(dir => rm(dir, { recursive: true, force: true }).catch(() => {})))
})

describe('owner contracts & finish verdict gate', () => {
  test('prefers workspace skills/do/{owner,worker}.md and falls back to builtin contracts', async () => {
    const root = await mkdtemp(join(tmpdir(), 'owner-contracts-'))
    tempDirs.push(root)
    const nested = join(root, 'repos', 'dsh', '.dsh-worktrees', 'wt-1')
    await mkdir(nested, { recursive: true })

    // Without workspace override -> falls back to bundled builtin contracts.
    const builtin = await resolveOwnerContracts(nested)
    expect(builtin.ownerSource).toBe('builtin')
    expect(builtin.workerSource).toBe('builtin')
    expect(builtin.ownerText).toContain('Owner 运行契约')
    expect(builtin.workerPath).toContain('worker.md')

    // With workspace skills/do/{owner,worker}.md -> workspace wins immediately without rebuild.
    const doDir = join(root, 'skills', 'do')
    await mkdir(doDir, { recursive: true })
    await writeFile(join(doDir, 'owner.md'), '# Workspace Owner\nLIVE_MARKER_V1\n', 'utf8')
    await writeFile(join(doDir, 'worker.md'), '# Workspace Worker\n', 'utf8')

    const overridden = await resolveOwnerContracts(nested)
    expect(overridden.ownerSource).toBe('workspace')
    expect(overridden.workerSource).toBe('workspace')
    expect(overridden.ownerPath).toBe(join(doDir, 'owner.md'))
    expect(overridden.workerPath).toBe(join(doDir, 'worker.md'))
    expect(overridden.ownerText).toContain('LIVE_MARKER_V1')
  })

  test('checkOwnerVerdictGate blocks missing/FAIL verdicts and passes PASS/PASS+NOTES or requiresVerdict=false', async () => {
    const scratch = await mkdtemp(join(tmpdir(), 'owner-verdict-'))
    tempDirs.push(scratch)

    const missing = await checkOwnerVerdictGate({ scratchDir: scratch })
    expect(missing.ok).toBe(false)
    expect(missing.reason).toContain('verdict.md')

    await writeFile(join(scratch, 'verdict.md'), 'VERDICT: FAIL\nbroken e2e\n', 'utf8')
    const failed = await checkOwnerVerdictGate({ scratchDir: scratch })
    expect(failed.ok).toBe(false)

    await writeFile(join(scratch, 'verdict.md'), 'VERDICT: PASS+NOTES\nverified\n', 'utf8')
    const passed = await checkOwnerVerdictGate({ scratchDir: scratch })
    expect(passed.ok).toBe(true)

    const emptyScratch = await mkdtemp(join(tmpdir(), 'owner-verdict-exempt-'))
    tempDirs.push(emptyScratch)
    const exempt = await checkOwnerVerdictGate({ scratchDir: emptyScratch, requiresVerdict: false })
    expect(exempt.ok).toBe(true)
  })

  test('DshManagerOwner.finishTicketFromOwner rejects missing verdict on code flows and allows once VERDICT: PASS exists', async () => {
    const scratch = await mkdtemp(join(tmpdir(), 'owner-finish-'))
    tempDirs.push(scratch)

    const ticket: TicketRecord = {
      id: 'T-9001',
      title: '测试 finish gate',
      state: 'running',
      playbookId: 'code-dev',
      scratchDir: scratch,
      createdAt: 1,
      updatedAt: 1,
    } as unknown as TicketRecord

    const patched: string[] = []
    const attentions: unknown[] = []
    const flowById: Record<string, FlowDef> = {
      'code-dev': { id: 'code-dev', name: '通用功能开发', enabled: true, when: 'code', body: '...', steps: [], workspaceMode: 'auto', createdAt: 1, updatedAt: 1 },
      'investigation': { id: 'investigation', name: '只读调研', enabled: true, when: 'read', body: '...', requiresVerdict: false, steps: [], workspaceMode: 'auto', createdAt: 1, updatedAt: 1 },
    }

    const ctx = new Context()
    ctx.provide('dshManagerBoard' as never, {
      ticketRecord: (id: string) => (id === ticket.id ? ticket : undefined),
      ticketRecords: () => [ticket],
      patchTicket: async (_id: string, patch: { state?: string }) => {
        if (patch.state !== undefined) patched.push(patch.state)
        return ticket
      },
      attentionStore: () => ({
        listAttentions: () => [],
        createAttention: async (att: unknown) => { attentions.push(att); return att },
        putAttention: async (att: unknown) => { attentions.push(att); return att },
      }),
    } as never)
    ctx.provide('dshManagerFlow' as never, {
      require: (id: string) => {
        const hit = flowById[id]
        if (hit === undefined) throw new Error(`missing ${id}`)
        return hit
      },
    } as never)

    const owner = new DshManagerOwner(ctx)

    // 1. Missing verdict.md -> blocked, no attention, no closed phase.
    const blocked = await owner.finishTicketFromOwner(ticket.id, 'done')
    expect(blocked.closed).toBe(false)
    expect(blocked.blockedReason).toContain('verdict.md')
    expect(patched).toEqual([])
    expect(attentions).toEqual([])

    // 2. Write VERDICT: PASS -> proceeds to awaiting acceptance.
    await writeFile(join(scratch, 'verdict.md'), 'VERDICT: PASS\nall green\n', 'utf8')
    const allowed = await owner.finishTicketFromOwner(ticket.id, 'done with proof')
    expect(allowed.closed).toBe(false)
    expect(allowed.blockedReason).toBeUndefined()
    expect(patched).toEqual(['attention'])
    const ownerStateRaw = await readFile(join(scratch, 'owner-state.json'), 'utf8')
    expect(ownerStateRaw).toContain('"phase": "closed"')
  })
})
