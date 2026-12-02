import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { createJob, insertPlanNode, appendContext } from '../../src/job/job-plan.ts'
import { createDomainJobStore } from '../../src/job/job-store.ts'
import { renderJobPlanMarkdown, resolveJobPlanPath, saveJobAndSyncPlan } from '../../src/job/plan-markdown.ts'
import { planForTicket } from '../../src/job/planner.ts'
import type { JobRecord } from '../../src/job/job-domain.ts'

const tempDirs: string[] = []

afterAll(async () => {
  for (const dir of tempDirs) {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
})

describe('plan-markdown and flexible job planning', () => {
  it('resolves plan.md inside scratchDir first, falling back to repoRoot/.dsh-manager/jobs', () => {
    expect(resolveJobPlanPath({
      ticketId: 't-1',
      scratchDir: '/tmp/scratch/tasks/slug',
      repoRoot: '/tmp/repos/dsh',
    })).toBe('/tmp/scratch/tasks/slug/plan.md')

    expect(resolveJobPlanPath({
      ticketId: 't-2',
      repoRoot: '/tmp/repos/dsh',
    })).toBe('/tmp/repos/dsh/.dsh-manager/jobs/t-2.md')
  })

  it('syncs JobRecord to jobStore and writes plan.md atomically', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-plan-md-'))
    tempDirs.push(dir)
    const scratchDir = join(dir, 'scratch', 'tasks', 'demo')

    const jobs = new Map<string, JobRecord>()
    const fakeStore = {
      getJob: (id: string) => jobs.get(id),
      putJob: async (record: JobRecord) => { jobs.set(record.ticketId, record) },
      listJobs: () => [...jobs.values()],
    } as ReturnType<typeof createDomainJobStore>

    let job = createJob({
      ticketId: 'ticket-sync-1',
      pipelineId: 'code-dev',
      pipelineName: '通用功能开发',
      nodes: [
        { id: 'n1', title: '架构与实现', stepId: 'implement', skills: ['architect', 'tdd'], goal: 'implement AC', optional: false, humanVerify: false },
        { id: 'n2', title: '实跑验证', stepId: 'verify', skills: ['verify'], readOnly: true, optional: false, humanVerify: false },
      ],
      now: 1_000,
    })
    job = insertPlanNode(job, {
      id: 'n3',
      title: '独立审查',
      stepId: 'review',
      skills: ['code-review'],
      readOnly: true,
      optional: false,
      humanVerify: false,
    }, 2_000, 'n2')
    job = appendContext(job, 'decision', 'skipped research/align because align-card.md exists', 3_000)

    const saved = await saveJobAndSyncPlan(fakeStore, job, {
      ticket: {
        id: 'ticket-sync-1',
        title: 'Demo feature',
        state: 'todo',
        scratchDir,
        worktree: { mode: 'worktree', repoRoot: '/tmp/repo', baseBranch: 'main', branch: 'feat-demo', mergeTarget: 'test' },
      },
    })

    expect(saved.planPath).toBe(join(scratchDir, 'plan.md'))
    expect(fakeStore.getJob('ticket-sync-1')?.plan).toHaveLength(3)
    const md = await readFile(saved.planPath!, 'utf8')
    expect(md).toContain('# Job Plan: Demo feature')
    expect(md).toContain('`n1`')
    expect(md).toContain('`n3`')
    expect(md).toContain('skipped research/align because align-card.md exists')
    expect(renderJobPlanMarkdown(saved)).toContain('实跑验证')
  })

  it('supports skipping specific template step IDs while preserving goal and readOnly', () => {
    const { job } = planForTicket({
      ticketId: 'ticket-skip-1',
      skipStepIds: ['research'],
      now: 1_000,
      flow: {
        id: 'code-dev',
        name: '通用功能开发',
        steps: [
          { id: 'research', name: '只读调研', skills: ['how'], readOnly: true },
          { id: 'align', name: '对齐', skills: ['align'], preflight: true },
          { id: 'implement', name: '实现', skills: ['architect', 'tdd'], goal: 'write tests first' },
          { id: 'verify', name: '验证', skills: ['verify'], readOnly: true, goal: 'run e2e' },
        ],
      },
    })

    expect(job.plan.map(n => n.stepId)).toEqual(['implement', 'verify'])
    expect(job.plan[0]).toMatchObject({ goal: 'write tests first' })
    expect(job.plan[1]).toMatchObject({ readOnly: true, goal: 'run e2e' })
  })
})
