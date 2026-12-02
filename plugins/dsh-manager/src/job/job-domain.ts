import { z } from 'zod'
import { domainTable, defineDomain } from '@deepseek-ai/dsh-storage-domain'
import { flowAgentBindingSchema } from '../flow/flow-ir.ts'

/** Stable job identity: one job per ticket, keyed by the ticket id. */
export type JobTicketId = string

/** Lifecycle of one planned node. `failed` waits for a human decision. */
export const JOB_NODE_STATUSES = ['planned', 'running', 'done', 'skipped', 'failed'] as const
export type JobNodeStatus = (typeof JOB_NODE_STATUSES)[number]

/**
 * One node of a job plan. A node is executed as one Executor dispatch; it is
 * never a ticket of its own. The plan snapshots the chosen flow template, so
 * later template edits do not rewrite work already planned.
 */
export const jobNodeRecord = z.object({
  /** Stable node id inside the plan (e.g. `n1`). */
  id: z.string(),
  /** Human-readable node title, snapshotted from the flow step. */
  title: z.string(),
  /** The flow step this node was planned from. */
  stepId: z.string(),
  /** Skills mounted for this node, snapshotted from the flow step or customized by Steward. */
  skills: z.array(z.string()).default([]),
  /** Node goal / criteria authored by the Steward or inherited from the flow step. */
  goal: z.string().optional(),
  /** Soft prompt constraint asking the executor not to mutate tracked repo files. */
  readOnly: z.boolean().optional(),
  /** Optional per-node executor backend override. */
  agent: flowAgentBindingSchema.optional(),
  /** Whether a human is asked before running this node. */
  optional: z.boolean().default(false),
  /** Whether a human must accept the node's result before the plan moves on. */
  humanVerify: z.boolean().default(false),
  /** Current node status. */
  status: z.enum(JOB_NODE_STATUSES).default('planned'),
  /** Dispatches that attempted this node, oldest first. */
  dispatchIds: z.array(z.string()).default([]),
  /** How many times the node has been dispatched. */
  attempts: z.number().int().min(0).default(0),
  /** Why a human (or the planner) skipped this node. */
  skipReason: z.string().optional(),
  /** Latest outcome note reported by the executor. */
  summary: z.string().optional(),
  /** Epoch millis the node started running. */
  startedAt: z.number().optional(),
  /** Epoch millis the node reached a terminal status. */
  endedAt: z.number().optional(),
})

export type JobNodeRecord = z.infer<typeof jobNodeRecord>

/** Kinds of shared, cross-node context the steward keeps on the job. */
export const JOB_CONTEXT_KINDS = ['note', 'decision', 'skip', 'outcome', 'human'] as const

/** One shared context entry, appended chronologically. */
export const jobContextRecord = z.object({
  at: z.number(),
  kind: z.enum(JOB_CONTEXT_KINDS),
  text: z.string(),
})

export type JobContextRecord = z.infer<typeof jobContextRecord>

/** The durable plan and shared state of one job (one per ticket). */
export const jobRecord = z.object({
  /** The ticket this job belongs to. */
  ticketId: z.string(),
  /** The flow template the plan was built from, when any. */
  pipelineId: z.string().optional(),
  /** The pipeline name at planning time. */
  pipelineName: z.string().optional(),
  /** Canonical Markdown plan document path synced with this job state. */
  planPath: z.string().optional(),
  /** Ordered plan nodes. */
  plan: z.array(jobNodeRecord),
  /** Index of the node currently in focus, for display. */
  cursor: z.number().int().min(0).default(0),
  /** Cross-node context and human decisions. */
  context: z.array(jobContextRecord).default([]),
  /** Epoch millis the job was planned. */
  createdAt: z.number(),
  /** Epoch millis of the last durable mutation. */
  updatedAt: z.number().default(0),
})

export type JobRecord = z.infer<typeof jobRecord>

/**
 * Durable job plans, separate from the board domain so the board schema keeps
 * its own versioning cadence. One record per ticket.
 */
export const jobDomain = defineDomain({
  name: 'dsh_manager_job',
  version: 1,
  tables: {
    jobs: domainTable<JobTicketId, JobRecord>(jobRecord),
  },
})
