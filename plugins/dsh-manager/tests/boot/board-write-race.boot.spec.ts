import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, expect, test } from 'vitest'
import type {} from '../../src/index.ts'
import { bootTestProfile } from './boot-test-profile.ts'

const overlayPath = resolve(import.meta.dirname, '../../cordis.patch.yml')
let ctx: Awaited<ReturnType<typeof bootTestProfile>> | undefined
let home: string

test(
  'concurrent worktree and state patches keep both fields',
  async () => {
    home = await mkdtemp(join(tmpdir(), 'dsh-manager-race-'))
    ctx = await bootTestProfile({ binName: 'dsh-manager-test', profile: 'web', overlayPaths: [overlayPath], home })
    const board = ctx.dshManagerBoard
    const ticket = await board.mintDirectTicket({ title: 'race worktree', scope: 'race state' }, Date.now())
    await Promise.all([
      board.updateWorktreePlan(ticket.id, { mode: 'worktree', repoRoot: '/tmp/repo', baseBranch: 'main', branch: 'feat-race', mergeTarget: 'test' }),
      board.patchTicket(ticket.id, { state: 'running' }),
    ])
    const after = board.ticketRecord(ticket.id)
    expect(after?.state).toBe('running')
    expect(after?.worktree).toMatchObject({ repoRoot: '/tmp/repo', branch: 'feat-race' })
  },
  240_000,
)

test(
  'concurrent dependency and finish writes keep both fields',
  async () => {
    const board = ctx!.dshManagerBoard
    const prerequisite = await board.mintDirectTicket({ title: 'race prerequisite', scope: 'race dependency' }, Date.now())
    const ticket = await board.mintDirectTicket({ title: 'race dependent', scope: 'race finish' }, Date.now())
    await Promise.all([
      board.setTicketDependencies({ ticketId: ticket.id, dependsOn: [prerequisite.id] }),
      board.finishTicket(ticket.id, Date.now()),
    ])
    const after = board.ticketRecord(ticket.id)
    expect(after?.state).toBe('ended')
    expect(after?.dependsOn).toContain(prerequisite.id)
  },
  240_000,
)

afterAll(async () => {
  await ctx?.fiber.dispose()
  ctx = undefined
  if (home !== undefined) await rm(home, { recursive: true, force: true })
})
