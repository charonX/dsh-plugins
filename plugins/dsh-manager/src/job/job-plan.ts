/**
 * Pure job-plan transitions. No storage or clock access: callers pass `now`,
 * so every transition is deterministic and unit-testable.
 */
import {
  jobRecord,
  type JobContextRecord,
  type JobNodeRecord,
  type JobRecord,
} from './job-domain.ts'

/** The node currently in focus: the running one, else the first planned one. */
export function activeNode(job: JobRecord): JobNodeRecord | undefined {
  return job.plan.find(node => node.status === 'running')
    ?? job.plan.find(node => node.status === 'planned')
}

/** A failed node that still holds the plan: it waits for a human decision. */
export function failedNode(job: JobRecord): JobNodeRecord | undefined {
  return job.plan.find(node => node.status === 'failed')
}

/** True when the plan has no node left to run or retry by itself. */
export function planSettled(job: JobRecord): boolean {
  return job.plan.every(node => node.status === 'done' || node.status === 'skipped' || node.status === 'failed')
}

/** True when every node is resolved successfully (done or skipped). */
export function planComplete(job: JobRecord): boolean {
  return job.plan.every(node => node.status === 'done' || node.status === 'skipped')
}

/** Build a fresh job from already-ordered plan nodes. */
export function createJob(input: {
  readonly ticketId: string
  readonly pipelineId?: string
  readonly pipelineName?: string
  readonly planPath?: string
  readonly nodes: readonly Omit<JobNodeRecord, 'status' | 'dispatchIds' | 'attempts'>[]
  readonly now: number
}, context: readonly JobContextRecord[] = []): JobRecord {
  return jobRecord.parse({
    ticketId: input.ticketId,
    ...(input.pipelineId === undefined ? {} : { pipelineId: input.pipelineId }),
    ...(input.pipelineName === undefined ? {} : { pipelineName: input.pipelineName }),
    ...(input.planPath === undefined ? {} : { planPath: input.planPath }),
    plan: input.nodes.map(node => ({
      ...node,
      status: 'planned',
      dispatchIds: [],
      attempts: 0,
    })),
    cursor: 0,
    context: [...context],
    createdAt: input.now,
    updatedAt: input.now,
  })
}

/** Insert a new planned node after `afterNodeId` (or append when omitted). */
export function insertPlanNode(
  job: JobRecord,
  node: Omit<JobNodeRecord, 'status' | 'dispatchIds' | 'attempts'>,
  now: number,
  afterNodeId?: string,
): JobRecord {
  const created: JobNodeRecord = {
    ...node,
    status: 'planned',
    dispatchIds: [],
    attempts: 0,
  }
  const idx = afterNodeId === undefined ? -1 : job.plan.findIndex(entry => entry.id === afterNodeId)
  const plan = idx === -1
    ? [...job.plan, created]
    : [...job.plan.slice(0, idx + 1), created, ...job.plan.slice(idx + 1)]
  return { ...job, plan, cursor: cursorOf(plan, job.cursor), updatedAt: now }
}

/** Replace one node, keeping the rest of the plan untouched. */
export function updateNode(
  job: JobRecord,
  nodeId: string,
  patch: Partial<JobNodeRecord>,
  now: number,
): JobRecord {
  const plan = job.plan.map(node => node.id === nodeId ? { ...node, ...patch } : node)
  return { ...job, plan, cursor: cursorOf(plan, job.cursor), updatedAt: now }
}

/** Mark the node running and record the dispatch attempt. */
export function startNode(job: JobRecord, nodeId: string, dispatchId: string, now: number): JobRecord {
  const node = job.plan.find(candidate => candidate.id === nodeId)
  if (node === undefined) return job
  return updateNode(job, nodeId, {
    status: 'running',
    attempts: node.attempts + 1,
    dispatchIds: [...node.dispatchIds, dispatchId],
    startedAt: now,
  }, now)
}

/** Mark the node done with the executor's summary. */
export function completeNode(job: JobRecord, nodeId: string, summary: string | undefined, now: number): JobRecord {
  return updateNode(job, nodeId, {
    status: 'done',
    ...(summary === undefined ? {} : { summary }),
    endedAt: now,
  }, now)
}

/** Mark the node failed; the scheduler decides whether to retry. */
export function failNode(job: JobRecord, nodeId: string, summary: string | undefined, now: number): JobRecord {
  return updateNode(job, nodeId, {
    status: 'failed',
    ...(summary === undefined ? {} : { summary }),
    endedAt: now,
  }, now)
}

/** Mark the node skipped, with the human/planner reason. */
export function skipNode(job: JobRecord, nodeId: string, reason: string, now: number): JobRecord {
  return updateNode(job, nodeId, { status: 'skipped', skipReason: reason, endedAt: now }, now)
}

/** Append one shared-context entry. */
export function appendContext(job: JobRecord, kind: JobContextRecord['kind'], text: string, now: number): JobRecord {
  return { ...job, context: [...job.context, { at: now, kind, text }], updatedAt: now }
}

/**
 * Keep the cursor on the first unresolved node so the client can render
 * "current step" without recomputing plan semantics.
 */
function cursorOf(plan: readonly JobNodeRecord[], fallback: number): number {
  const index = plan.findIndex(node => node.status !== 'done' && node.status !== 'skipped')
  return index === -1 ? plan.length : index
}
