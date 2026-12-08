import { existsSync } from 'node:fs'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import type { TicketRecord } from '../board-domain.ts'
import { shouldRemoveWorktree } from '../review/close-policy.ts'
import { removeTicketWorktree, runGit, worktreePathFor } from './worktree.ts'

export async function cleanupTicketWorktreeOnEnd(input: {
  readonly subprocess: SubprocessRuntime | undefined
  readonly ticket: TicketRecord | undefined
  readonly activeRun: boolean
}): Promise<{ readonly removed: boolean; readonly keptBecause?: string }> {
  const { subprocess, ticket, activeRun } = input
  const plan = ticket?.worktree
  if (ticket === undefined || plan === undefined || plan.mode !== 'worktree') return { removed: false }
  const repoRoot = plan.repoRoot
  if (repoRoot === undefined) return { removed: false, keptBecause: 'the worktree plan names no repository root' }
  const worktreePath = plan.path ?? worktreePathFor(repoRoot, ticket.id, plan.branch === undefined ? undefined : { branch: plan.branch })
  const exists = existsSync(worktreePath)
  let dirty = true
  let unmergedCommits = 1
  if (exists && subprocess !== undefined) {
    const git = await subprocess.resolveExecutable('git')
    const status = await runGit(subprocess, git, ['status', '--porcelain'], worktreePath)
    dirty = status.exitCode !== 0 || status.stdout.trim() !== ''
    const base = plan.mergeTarget ?? plan.baseBranch
    if (!dirty && base !== undefined && plan.branch !== undefined) {
      const count = await runGit(subprocess, git, ['rev-list', '--count', `${base}..${plan.branch}`], repoRoot)
      unmergedCommits = count.exitCode === 0 ? Number.parseInt(count.stdout.trim(), 10) || 0 : 1
    }
  }
  const decision = shouldRemoveWorktree({ exists, dirty, unmergedCommits, activeDispatch: activeRun })
  if (!decision.remove) {
    return { removed: false, ...(decision.keptBecause === undefined ? {} : { keptBecause: decision.keptBecause }) }
  }
  const result = await removeTicketWorktree(subprocess!, repoRoot, ticket.id, {
    ...(plan.branch === undefined ? {} : { branch: plan.branch }),
    path: worktreePath,
  })
  return { removed: result.removed }
}
