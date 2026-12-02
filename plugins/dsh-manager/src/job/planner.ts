/**
 * Turns a flow template into a job plan. This is the steward's only planning
 * step: it snapshots the template's steps into nodes; it does not execute the
 * flow itself, and later template edits never rewrite a live plan.
 */
import type { FlowDef, FlowStepDef } from '../flow/flow-ir.ts'
import type { JobRecord } from './job-domain.ts'
import { appendContext, createJob } from './job-plan.ts'

/** Result of planning one ticket onto a template (or the single-step fallback). */
export interface PlanResult {
  readonly job: JobRecord
  /** Steps used only as preflight knowledge; never dispatched as nodes. */
  readonly preflight: readonly FlowStepDef[]
}

/** Whether a step is a preflight placeholder (align) rather than a node. */
export function isPreflightStep(step: FlowStepDef): boolean {
  if (step.preflight === true) return true
  return step.skills.includes('align') || /^(align|对齐|需求对齐)$/i.test(step.id)
}

/** Whether a step may be skipped after asking the human once. */
export function isOptionalStep(step: FlowStepDef): boolean {
  if (step.optional === true) return true
  return /^(prototype|原型|原型验证)$/i.test(step.id)
}

/** Whether a done step waits for a human verdict before the plan moves on. */
export function needsHumanVerify(step: FlowStepDef): boolean {
  if (step.humanVerify === true) return true
  return isOptionalStep(step)
}

const SINGLE_STEP_TITLE = '执行任务'

/**
 * Build the plan for one ticket.
 * @param input - ticket identity, the chosen flow (when any), and the clock.
 * @returns the job to persist plus the preflight steps it absorbed.
 */
export function planForTicket(input: {
  readonly ticketId: string
  readonly flow?: Pick<FlowDef, 'id' | 'name' | 'steps'>
  readonly skipStepIds?: readonly string[]
  readonly now: number
}): PlanResult {
  if (input.flow === undefined) {
    return {
      job: createJob({
        ticketId: input.ticketId,
        nodes: [{
          id: 'n1',
          title: SINGLE_STEP_TITLE,
          stepId: '',
          skills: [],
          optional: false,
          humanVerify: false,
        }],
        now: input.now,
      }),
      preflight: [],
    }
  }
  const skippedIds = new Set((input.skipStepIds ?? []).map(id => id.trim()).filter(Boolean))
  const preflight = input.flow.steps.filter(isPreflightStep)
  const nodes = input.flow.steps
    .filter(step => !isPreflightStep(step) && !skippedIds.has(step.id))
    .map((step, index) => ({
      id: `n${index + 1}`,
      title: step.name,
      stepId: step.id,
      skills: [...step.skills],
      ...(step.goal === undefined ? {} : { goal: step.goal }),
      ...(step.readOnly === undefined ? {} : { readOnly: step.readOnly }),
      ...(step.agent === undefined ? {} : { agent: step.agent }),
      optional: isOptionalStep(step),
      humanVerify: needsHumanVerify(step),
    }))
  let job = createJob({
    ticketId: input.ticketId,
    pipelineId: input.flow.id,
    pipelineName: input.flow.name,
    nodes,
    now: input.now,
  })
  for (const step of preflight) {
    job = appendContext(job, 'note', `preflight: "${step.name}" runs before dispatch; no node is created for it`, input.now)
  }
  if (skippedIds.size > 0) {
    job = appendContext(job, 'skip', `skipped template steps: ${[...skippedIds].join(', ')}`, input.now)
  }
  if (preflight.length > 0) {
    job = appendContext(job, 'note', 'preflight expectation: the align card must exist in the ticket scratch directory', input.now)
  }
  return { job, preflight }
}
