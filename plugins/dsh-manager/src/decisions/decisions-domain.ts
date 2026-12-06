import { z } from 'zod'
import { domainTable, defineDomain } from '@deepseek-ai/dsh-storage-domain'
import type { Branded } from '@deepseek-ai/dsh-brand'

export type DecisionId = Branded<'DecisionId'>

export const decisionRecord = z.object({
  id: z.string(),
  /**
   * Where the decision came from: an eval turn (`eval`), a ticket minted
   * directly through a tool/IM message (`direct`), or a follow-up minted by
   * an executor/owner (`follow`). Absent on records written before the
   * intake split; those are eval decisions.
   */
  origin: z.enum(['eval', 'direct', 'follow']).default('eval'),
  /** The eval that produced the decision; absent for direct/follow intake. */
  evalId: z.string().optional(),
  /** The ticket the decision covers; absent while an eval is still the only record. */
  ticketId: z.string().optional(),
  threadId: z.string(),
  /**
   * The decision verb: the tool carried `accept` / `stop` / `ignore`; the
   * system itself records `incomplete` for a batch retired without a model
   * decision (repeated inconclusive runs).
   */
  action: z.enum(['accept', 'stop', 'ignore', 'incomplete']),
  strength: z.enum(['explicit', 'inferred']).default('inferred'),
  scope: z.string().optional(),
  title: z.string().optional(),
  supersededBy: z.string().optional(),
  /**
   * Intake's declared prerequisites (ticket ids). Kept on the decision so a
   * human confirming a candidate can re-apply them after the mint; the final
   * applied set is on `ticket.dependsOn`.
   */
  dependsOn: z.array(z.string()).optional(),
  /** Declared prerequisites that could not be applied (unknown/self ids). */
  droppedDependsOn: z.array(z.string()).optional(),
  /** The parent ticket for a follow-up intake record. */
  parentTicketId: z.string().optional(),
  rationale: z.string(),
  decidedAt: z.number(),
})

export type DecisionRecord = z.infer<typeof decisionRecord>

export const decisionsDomain = defineDomain({
  name: 'dsh_manager_decisions',
  version: 1,
  tables: {
    decisions: domainTable<DecisionId, DecisionRecord>(decisionRecord),
  },
})
