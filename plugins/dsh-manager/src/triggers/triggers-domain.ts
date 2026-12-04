import { z } from 'zod'
import { domainTable, defineDomain } from '@deepseek-ai/dsh-storage-domain'
import type { Branded } from '@deepseek-ai/dsh-brand'

/** Stable trigger identity (content-derived). */
export type TriggerId = Branded<'TriggerId'>

/** Stable thread identity: one external object's change stream. */
export type ThreadId = Branded<'ThreadId'>

export const triggerRecord = z.object({
  /** Content-derived id; the same change never lands twice. */
  id: z.string(),
  sourceId: z.string(),
  /** The Thread the trigger belongs to (one external object = one Thread). */
  threadId: z.string(),
  /** Connector family the trigger came from (`manual` = the user's own input). */
  connector: z.enum(['jira', 'gitlab', 'manual']),
  externalKey: z.string(),
  fingerprint: z.string(),
  /** Connector-specific payload, opaque to the domain core. */
  payload: z.unknown(),
  url: z.string(),
  /** Epoch millis of the external change, when the connector knows it. */
  occurredAt: z.number().optional(),
  /** Epoch millis when this bundle collected the change. */
  collectedAt: z.number(),
})

export type TriggerRecord = z.infer<typeof triggerRecord>

export const threadRecord = z.object({
  id: z.string(),
  connectionId: z.string(),
  /** Connector family (`manual` = the user's own input). */
  connector: z.enum(['jira', 'gitlab', 'manual']),
  externalKey: z.string(),
  title: z.string(),
  /** Epoch millis of the newest trigger in the thread. */
  updatedAt: z.number(),
})

export type ThreadRecord = z.infer<typeof threadRecord>

/**
 * Durable collected changes and their threads. Trigger ids are derived from
 * content (see `triggerIdOf`), so re-collecting the same change is a no-op
 * and a restart can never duplicate history.
 */
export const triggersDomain = defineDomain({
  name: 'dsh_manager_triggers',
  version: 1,
  tables: {
    triggers: domainTable<TriggerId, TriggerRecord>(triggerRecord),
    threads: domainTable<ThreadId, ThreadRecord>(threadRecord),
  },
})
