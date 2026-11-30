import { describe, expect, it } from 'vitest'
import {
  activeNode,
  appendContext,
  completeNode,
  createJob,
  failNode,
  planComplete,
  planSettled,
  skipNode,
  startNode,
} from '../../src/job/job-plan.ts'

const baseNode = (id: string, title: string) => ({
  id,
  title,
  stepId: id,
  skills: ['implement'],
  optional: false,
  humanVerify: false,
})

function jobOfTwo() {
  return createJob({
    ticketId: 'ticket-1',
    pipelineId: 'code-dev',
    pipelineName: '通用功能开发',
    nodes: [baseNode('n1', '实现'), baseNode('n2', '验证')],
    now: 1_000,
  })
}

describe('job plan', () => {
  it('creates a planned job with defaults and cursor at zero', () => {
    const job = jobOfTwo()
    expect(job.plan).toHaveLength(2)
    expect(job.plan[0]).toMatchObject({ status: 'planned', attempts: 0, dispatchIds: [] })
    expect(job.cursor).toBe(0)
    expect(activeNode(job)?.id).toBe('n1')
    expect(planComplete(job)).toBe(false)
    expect(planSettled(job)).toBe(false)
  })

  it('starts a node, records the attempt, and advances the cursor past done nodes', () => {
    let job = jobOfTwo()
    job = startNode(job, 'n1', 'dispatch-1', 2_000)
    expect(job.plan[0]).toMatchObject({ status: 'running', attempts: 1, dispatchIds: ['dispatch-1'] })
    job = completeNode(job, 'n1', 'done', 3_000)
    expect(job.plan[0]?.status).toBe('done')
    expect(job.cursor).toBe(1)
    expect(activeNode(job)?.id).toBe('n2')
  })

  it('marks a failed node failed and keeps it in focus', () => {
    let job = startNode(jobOfTwo(), 'n1', 'dispatch-1', 2_000)
    job = failNode(job, 'n1', 'boom', 3_000)
    expect(job.plan[0]).toMatchObject({ status: 'failed', summary: 'boom' })
    expect(planSettled(job)).toBe(false)
    expect(planComplete(job)).toBe(false)
  })

  it('skips an optional node and moves on', () => {
    let job = skipNode(jobOfTwo(), 'n1', 'human-declined', 2_000)
    expect(job.plan[0]).toMatchObject({ status: 'skipped', skipReason: 'human-declined' })
    expect(job.cursor).toBe(1)
    expect(planComplete(job)).toBe(false)
  })

  it('treats an all-done/skipped plan as complete', () => {
    let job = jobOfTwo()
    job = completeNode(job, 'n1', undefined, 2_000)
    job = skipNode(job, 'n2', 'not needed', 3_000)
    expect(planComplete(job)).toBe(true)
    expect(job.cursor).toBe(2)
  })

  it('appends shared context without touching node state', () => {
    const job = appendContext(jobOfTwo(), 'human', 'skip the prototype', 2_000)
    expect(job.context).toEqual([{ at: 2_000, kind: 'human', text: 'skip the prototype' }])
    expect(job.plan[0]?.status).toBe('planned')
  })
})
