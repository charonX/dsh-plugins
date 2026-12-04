import { z } from 'zod'
import { domainTable, defineDomain } from '@deepseek-ai/dsh-storage-domain'
import type { Branded } from '@deepseek-ai/dsh-brand'

export type DecisionId = Branded<'DecisionId'>

export const decisionRecord = z.object({
  id: z.string(),
  evalId: z.string(),
  threadId: z.string(),
  /**
   * The decision verb: the tool carried `accept` / `stop` / `ignore`; the
   * system itself records `incomplete` for a batch retired without a model
   * decision (repeated inconclusive runs or a policy change).
   */
  action: z.enum(['accept', 'stop', 'ignore', 'incomplete']),
  strength: z.enum(['explicit', 'inferred']).default('inferred'),
  scope: z.string().optional(),
  title: z.string().optional(),
  supersededBy: z.string().optional(),
  policyVersion: z.string(),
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
