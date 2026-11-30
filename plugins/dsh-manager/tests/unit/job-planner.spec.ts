import { describe, expect, it } from 'vitest'
import { planForTicket } from '../../src/job/planner.ts'
import type { FlowStepDef } from '../../src/flow/flow-ir.ts'

const step = (id: string, name: string, patch: Partial<FlowStepDef> = {}): FlowStepDef => ({
  id,
  name,
  skills: [],
  ...patch,
})

describe('job planner', () => {
  it('turns template steps into nodes and marks the align preflight', () => {
    const { job, preflight } = planForTicket({
      ticketId: 'ticket-1',
      now: 1_000,
      flow: {
        id: 'code-dev',
        name: '通用功能开发',
        steps: [
          step('align', '对齐', { skills: ['align'], readOnly: true }),
          step('implement', '实现', { skills: ['architect'] }),
          step('prototype', '原型验证', { skills: ['prototype'] }),
          step('ship', '合并到 test', { skills: ['ship-pr'] }),
        ],
      },
    })
    expect(preflight.map(entry => entry.id)).toEqual(['align'])
    expect(job.plan.map(node => node.stepId)).toEqual(['implement', 'prototype', 'ship'])
    expect(job.plan.map(node => node.id)).toEqual(['n1', 'n2', 'n3'])
    expect(job.plan[1]).toMatchObject({ optional: true, humanVerify: true })
    expect(job.plan[0]).toMatchObject({ optional: false, humanVerify: false })
    expect(job.context.some(entry => entry.text.includes('preflight'))).toBe(true)
    expect(job.pipelineId).toBe('code-dev')
  })

  it('honours explicit flags over the built-in heuristics', () => {
    const { job } = planForTicket({
      ticketId: 'ticket-2',
      now: 1_000,
      flow: {
        id: 'custom',
        name: '自定义',
        steps: [
          step('gate', '检查点', { optional: true, humanVerify: true }),
          step('align', '对齐', { preflight: true, skills: [] }),
        ],
      },
    })
    expect(job.plan).toHaveLength(1)
    expect(job.plan[0]).toMatchObject({ stepId: 'gate', optional: true, humanVerify: true })
  })

  it('falls back to one generic node without a flow', () => {
    const { job, preflight } = planForTicket({ ticketId: 'ticket-3', now: 1_000 })
    expect(preflight).toEqual([])
    expect(job.plan).toHaveLength(1)
    expect(job.plan[0]).toMatchObject({ title: '执行任务', stepId: '', skills: [] })
  })
})
