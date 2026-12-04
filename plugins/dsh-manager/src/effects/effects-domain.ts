import { z } from 'zod'
import { domainTable, defineDomain } from '@deepseek-ai/dsh-storage-domain'
import type { Branded } from '@deepseek-ai/dsh-brand'

/** Stable effect identity; doubles as the target-side idempotency key. */
export type EffectId = Branded<'EffectId'>

/** One durable side effect awaiting delivery; the queue owns its transitions. */
export const effectRecord = z.object({
  id: z.string(),
  kind: z.string(),
  payload: z.unknown(),
  /** pending → in-flight → done | pending[backoff] | failed. */
  status: z.enum(['pending', 'in-flight', 'done', 'failed']),
  attempts: z.number().int().nonnegative(),
  /** Epoch millis the record next becomes deliverable; 0 = immediately due. */
  nextAttemptAt: z.number(),
  lastError: z.string().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
})

export type EffectRecord = z.infer<typeof effectRecord>

export const effectsDomain = defineDomain({
  name: 'dsh_manager_effects',
  version: 1,
  tables: {
    effects: domainTable<EffectId, EffectRecord>(effectRecord),
  },
})
