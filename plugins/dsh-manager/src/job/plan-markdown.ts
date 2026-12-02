/**
 * Canonical Markdown state-machine projection (`plan.md`) for Steward jobs.
 *
 * Every mutation through `saveJobAndSyncPlan` persists the structured `JobRecord`
 * in `jobStore` and atomically rewrites the corresponding Markdown plan document
 * (`scratchDir/plan.md` when mapped, otherwise `<repoRoot>/.dsh-manager/jobs/<ticketId>.md`)
 * so both the Steward Agent and human operators read the exact live state.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { TicketRecord } from '../board-domain.ts'
import type { JobRecord } from './job-domain.ts'
import type { JobStorePort } from './job-store.ts'

export type TicketPlanSummary = Pick<TicketRecord, 'id' | 'title' | 'state' | 'worktree' | 'scratchDir' | 'acceptanceCriteria'>

/** Resolve the canonical `plan.md` path for a ticket's job state machine. */
export function resolveJobPlanPath(input: {
  readonly ticketId: string
  readonly scratchDir?: string | undefined
  readonly repoRoot?: string | undefined
  readonly fallbackRoot?: string | undefined
}): string | undefined {
  const scratch = input.scratchDir?.trim()
  if (scratch !== undefined && scratch !== '') return join(scratch, 'plan.md')
  const repo = input.repoRoot?.trim()
  if (repo !== undefined && repo !== '') return join(repo, '.dsh-manager', 'jobs', `${input.ticketId}.md`)
  const fallback = input.fallbackRoot?.trim()
  if (fallback !== undefined && fallback !== '') return join(fallback, '.dsh-manager', 'jobs', `${input.ticketId}.md`)
  return undefined
}

function formatWorktreeLine(ticket: TicketPlanSummary | undefined): string {
  const wt = ticket?.worktree
  if (wt === undefined) return 'unset'
  const parts = [
    `mode=${wt.mode}`,
    wt.repoRoot === undefined ? undefined : `repoRoot=${wt.repoRoot}`,
    wt.baseBranch === undefined ? undefined : `baseBranch=${wt.baseBranch}`,
    wt.branch === undefined ? undefined : `branch=${wt.branch}`,
    wt.mergeTarget === undefined ? undefined : `mergeTarget=${wt.mergeTarget}`,
    wt.path === undefined ? undefined : `path=${wt.path}`,
  ].filter((part): part is string => part !== undefined)
  return parts.join(', ')
}

/** Render one `JobRecord` into the human/Steward-readable `plan.md` document. */
export function renderJobPlanMarkdown(job: JobRecord, ticket?: TicketPlanSummary): string {
  const title = ticket?.title ?? job.ticketId
  const lines: string[] = [
    `# Job Plan: ${title}`,
    '',
    `- Ticket: \`${job.ticketId}\``,
    `- Ticket State: \`${ticket?.state ?? 'unknown'}\``,
    `- Reference Flow: ${job.pipelineName ?? 'custom'} (\`${job.pipelineId ?? 'none'}\`)`,
    `- Worktree: ${formatWorktreeLine(ticket)}`,
    `- Cursor: ${job.cursor}/${job.plan.length}`,
    `- Updated: ${new Date(job.updatedAt || job.createdAt).toISOString()}`,
    '',
    '## Nodes',
    '',
    '| # | ID | Status | Title | Step | Skills | ReadOnly | Attempts | Note |',
    '|---|---|---|---|---|---|---|---|---|',
  ]

  job.plan.forEach((node, index) => {
    const note = (node.skipReason ?? node.summary ?? '-').replace(/[\r\n|]+/g, ' ').slice(0, 140)
    const skills = node.skills.length > 0 ? node.skills.join(', ') : '-'
    const ro = node.readOnly === true ? 'yes' : 'no'
    lines.push(`| ${index + 1} | \`${node.id}\` | \`${node.status}\` | ${node.title.replace(/\|/g, '/')} | \`${node.stepId || '-'}\` | ${skills} | ${ro} | ${node.attempts} | ${note} |`)
  })

  lines.push('', '### Node Details', '')
  for (const node of job.plan) {
    lines.push(`- **${node.id}** [\`${node.status}\`] ${node.title}`)
    if (node.goal !== undefined && node.goal !== '') lines.push(`  - Goal: ${node.goal.replace(/\r?\n/g, ' ')}`)
    if (node.optional) lines.push('  - Optional: yes (ask human before running)')
    if (node.humanVerify) lines.push('  - HumanVerify: yes (ask human to accept result)')
    if (node.skipReason !== undefined) lines.push(`  - SkipReason: ${node.skipReason}`)
    if (node.summary !== undefined) lines.push(`  - Summary: ${node.summary.replace(/\r?\n/g, ' ')}`)
  }

  lines.push('', '## Context & Transitions', '')
  if (job.context.length === 0) {
    lines.push('- (none)')
  } else {
    for (const entry of job.context) {
      lines.push(`- [${new Date(entry.at).toISOString()}] \`${entry.kind}\`: ${entry.text.replace(/\r?\n/g, ' ')}`)
    }
  }
  lines.push('')
  return lines.join('\n')
}

/** Read an existing `plan.md` file best-effort. */
export async function readJobPlanMarkdown(planPath: string | undefined): Promise<string | undefined> {
  if (planPath === undefined || planPath.trim() === '') return undefined
  return await readFile(planPath, 'utf8').catch(() => undefined)
}

/**
 * Persist `job` into `jobStore` and atomically rewrite its canonical `plan.md`.
 * Returns the stored `JobRecord` with `planPath` attached when resolvable.
 */
export async function saveJobAndSyncPlan(
  store: JobStorePort,
  job: JobRecord,
  options?: {
    readonly ticket?: TicketPlanSummary | undefined
    readonly planPath?: string | undefined
    readonly fallbackRoot?: string | undefined
    readonly onWarn?: ((message: string) => void) | undefined
  },
): Promise<JobRecord> {
  const planPath = options?.planPath
    ?? job.planPath
    ?? resolveJobPlanPath({
      ticketId: job.ticketId,
      scratchDir: options?.ticket?.scratchDir,
      repoRoot: options?.ticket?.worktree?.repoRoot,
      fallbackRoot: options?.fallbackRoot,
    })
  const nextJob: JobRecord = planPath === undefined || planPath === job.planPath
    ? job
    : { ...job, planPath }
  await store.putJob(nextJob)
  if (planPath !== undefined) {
    const dir = dirname(planPath)
    const tempPath = join(dir, `.plan-${randomUUID()}.tmp`)
    try {
      await mkdir(dir, { recursive: true })
      await writeFile(tempPath, renderJobPlanMarkdown(nextJob, options?.ticket), 'utf8')
      await rename(tempPath, planPath)
    } catch (error) {
      await unlink(tempPath).catch(() => {})
      options?.onWarn?.(`failed to sync job plan markdown ${planPath}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return nextJob
}
