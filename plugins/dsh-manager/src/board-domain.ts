import { z } from 'zod'
import { domainTable, defineDomain } from '@deepseek-ai/dsh-storage-domain'
import type { Branded } from '@deepseek-ai/dsh-brand'
import { attentionRecord, type AttentionRecord } from './attention/attention-core.ts'
import { dispatchRecord, type DispatchRecord } from './dispatch/dispatch-core.ts'
import { reviewRecord, type ReviewRecord } from './review/review-core.ts'
import { ticketTimelineRecord, type TicketTimelineRecord } from './timeline/timeline-core.ts'

export type TicketId = Branded<'TicketId'>

export type EvalId = Branded<'EvalId'>

export const TICKET_STATES = ['todo', 'running', 'attention', 'ended'] as const
export type TicketState = (typeof TICKET_STATES)[number]

export const STRENGTHS = ['explicit', 'inferred'] as const
export type Strength = (typeof STRENGTHS)[number]

export const mandateRecord = z.object({
  strength: z.enum(STRENGTHS),
  scope: z.string(),
  policyVersion: z.string(),
})

export type Mandate = z.infer<typeof mandateRecord>

export const ticketFlow = z.object({
  pipelineId: z.string(),
  /** The pipeline's name at accept time; template renames never rewrite live tickets. */
  pipelineName: z.string(),
  /** This ticket's zero-based stage index in the pipeline. */
  stageIndex: z.number().int().min(0),
  stageCount: z.number().int().min(1),
  skipped: z.array(z.object({
    stageIndex: z.number().int().min(0),
    reason: z.string(),
  })).optional(),
  /** The skip decision awaiting the human's approval, exactly while a skip attention is pending. */
  pendingSkip: z.object({
    stageIndex: z.number().int().min(0),
    reason: z.string(),
  }).optional(),
})

export type TicketFlow = z.infer<typeof ticketFlow>

export const WORKTREE_MODES = ['worktree', 'in-place', 'none'] as const
export type WorktreeMode = (typeof WORKTREE_MODES)[number]

export const ticketWorktreePlan = z.object({
  mode: z.enum(WORKTREE_MODES).default('worktree'),
  repoRoot: z.string().optional(),
  baseBranch: z.string().optional(),
  branch: z.string().optional(),
  mergeTarget: z.string().optional(),
  path: z.string().optional(),
})

export type TicketWorktreePlan = z.infer<typeof ticketWorktreePlan>

export const ticketRecord = z.object({
  id: z.string(),
  title: z.string(),
  threadId: z.string().default(''),
  projectId: z.string().optional(),
  /** Current lifecycle state; never stored as a column. */
  state: z.enum(TICKET_STATES).default('todo'),
  mandate: mandateRecord.optional(),
  flow: ticketFlow.optional(),
  worktree: ticketWorktreePlan.optional(),
  sourceConnectionId: z.string().optional(),
  followUpOf: z.string().optional(),
  externalKey: z.string().optional(),
  url: z.string().optional(),
  handoffSessionId: z.string().optional(),
  ownerSessionId: z.string().optional(),
  playbookId: z.string().optional(),
  workspaceMode: z.enum(WORKTREE_MODES).optional(),
  acceptanceCriteria: z.string().optional(),
  scratchDir: z.string().optional(),
  /** Prerequisite root ticket IDs that must reach `ended` before this ticket dispatches. */
  dependsOn: z.array(z.string()).optional(),
  /** How the ticket ends once review passes: `human` acceptance (default) or `auto`. */
  closePolicy: z.enum(['human', 'auto']).optional(),
  supersededBy: z.string().optional(),
  /** Epoch millis when the ticket was accepted. */
  createdAt: z.number(),
  /** Epoch millis of the last durable mutation. */
  updatedAt: z.number().default(0),
})

export type TicketRecord = z.infer<typeof ticketRecord>

export const evalRecord = z.object({
  id: z.string(),
  threadId: z.string(),
  /** The trigger ids in this batch, in arrival order. */
  triggerIds: z.array(z.string()),
  /**
   * `running` is in flight; `accepted` minted a ticket; `candidate` recorded
   * an acceptance the Policy wants a human to confirm; `rejected` was
   * declined; `failed` was inconclusive and its triggers re-queue;
   * `incomplete` ended without a decision after repeated inconclusive runs or
   * a policy change, and its triggers stay retired.
   */
  status: z.enum(['running', 'accepted', 'candidate', 'rejected', 'failed', 'incomplete']),
  ticketId: z.string().optional(),
  /** Epoch millis the eval started. */
  startedAt: z.number(),
  /** Epoch millis the eval finished, when finished. */
  finishedAt: z.number().optional(),
  policyVersion: z.string().default('1'),
})

export type EvalRecord = z.infer<typeof evalRecord>

/**
 * Durable board state. Ticket records carry lifecycle state; board columns
 * are never stored — every column derives from ticket state. Evals record
 * the batching and decisions that produced tickets; dispatches record the
 * Executor Sessions working tickets; timelines record the business history
 * of a ticket independently of any Session.
 *
 * Version 2 adds the `timelines` table. Version 1 records keep their schemas
 * unchanged, so the older format stays readable and is admitted explicitly.
 */
export const boardDomain = defineDomain({
  name: 'dsh_manager_board',
  version: 2,
  compatibleVersions: [1],
  tables: {
    tickets: domainTable<TicketId, TicketRecord>(ticketRecord),
    evals: domainTable<EvalId, EvalRecord>(evalRecord),
    dispatches: domainTable<Branded<'DispatchId'>, DispatchRecord>(dispatchRecord),
    attentions: domainTable<Branded<'AttentionId'>, AttentionRecord>(attentionRecord),
    reviews: domainTable<Branded<'ReviewId'>, ReviewRecord>(reviewRecord),
    timelines: domainTable<TicketId, TicketTimelineRecord>(ticketTimelineRecord),
  },
})

/** Stable board column id; the client owns the localized title for each. */
export type BoardColumnId = 'inbox' | 'pool' | 'todo' | 'running' | 'attention' | 'ended'

export interface BoardColumn {
  readonly id: BoardColumnId
  readonly count: number
}

export interface BoardSummary {
  /** Fixed column order with one count each. */
  readonly columns: readonly BoardColumn[]
}

export interface TicketView {
  readonly id: string
  readonly title: string
  readonly state: (typeof TICKET_STATES)[number]
  readonly threadId: string
  readonly projectId?: string
  readonly projectName?: string
  readonly sourceConnectionId?: string
  readonly sourceConnectionName?: string
  readonly externalKey?: string
  readonly url?: string
  readonly mandate?: { readonly strength: 'explicit' | 'inferred'; readonly scope: string; readonly policyVersion: string }
  readonly flow?: TicketFlow
  readonly worktree?: TicketWorktreePlan
  readonly scratchDir?: string
  readonly ownerSessionId?: string
  readonly ownerPhase?: 'idle' | 'running' | 'awaiting_children' | 'awaiting_human' | 'interrupted' | 'closed'
  readonly ownerCurrentStep?: string
  readonly dependsOn?: readonly string[]
  readonly waitingOn?: readonly { readonly id: string; readonly title: string; readonly state: TicketState }[]
  readonly supersededBy?: string
  /** The thread triggers fanned in after acceptance, newest first (live tickets only). */
  readonly fanIn?: readonly {
    readonly id: string
    readonly externalKey: string
    readonly url: string
    readonly occurredAt?: number
    readonly collectedAt: number
  }[]
  readonly lastActivity?: {
    readonly at: number
    readonly kind: 'instruction' | 'assistant' | 'tool' | 'report' | 'attention' | 'artifact' | 'system'
    readonly author: 'user' | 'executor' | 'steward' | 'system'
    readonly text?: string
  }
  readonly createdAt: number
  readonly updatedAt: number
}

/**
 * Project the stored tickets onto the board columns.
 * @param tickets - every stored ticket record.
 * @param inbox - count of pending (not yet evaluated) threads, derived from the trigger side.
 * @param pool - count of failed/incomplete evals waiting in the rework pool.
 * @returns the fixed column order with one count each.
 */
export function boardSummaryOf(tickets: readonly TicketRecord[], inbox = 0, pool = 0): BoardSummary {
  const counts: Record<TicketState, number> = { todo: 0, running: 0, attention: 0, ended: 0 }
  for (const ticket of tickets) counts[ticket.state] += 1
  return {
    columns: [
      { id: 'inbox', count: inbox },
      { id: 'pool', count: pool },
      { id: 'todo', count: counts.todo },
      { id: 'running', count: counts.running },
      { id: 'attention', count: counts.attention },
      { id: 'ended', count: counts.ended },
    ],
  }
}
