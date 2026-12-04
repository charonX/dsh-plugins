import { z } from 'zod'
import { domainTable, defineDomain } from '@deepseek-ai/dsh-storage-domain'
import type { Branded } from '@deepseek-ai/dsh-brand'

export type MappingId = Branded<'MappingId'>

/**
 * The external object a mapping addresses, keyed by connector family:
 * a Jira project key (e.g. `PROJ`) or a GitLab repository path
 * (e.g. `group/repo`). One external object maps to at most one project.
 */
export const externalKeySchema = z.object({
  connectionId: z.string(),
  /** Connector-specific external key, opaque to the domain. */
  external: z.string().min(1),
})

/**
 * One persisted mapping row. `projectId` points into the harness project
 * list; a mapping whose project vanished stays stored and surfaces an
 * explicit error on read — never a silent skip.
 */
export const mappingRecord = z.object({
  id: z.string(),
  connectionId: z.string(),
  external: z.string(),
  projectId: z.string(),
  /** Epoch millis when the mapping was created or last edited. */
  updatedAt: z.number(),
})

export type MappingRecord = z.infer<typeof mappingRecord>

/**
 * Durable external-object → DSH-project mappings. Uniqueness of one external
 * object is enforced at the id level: the record id is the composite of the
 * connection id and the external key, so a second mapping for the same pair
 * overwrites instead of duplicating.
 */
export const mappingsDomain = defineDomain({
  name: 'dsh_manager_mappings',
  version: 1,
  tables: {
    mappings: domainTable<MappingId, MappingRecord>(mappingRecord),
  },
})

export function mappingIdOf(connectionId: string, external: string): MappingId {
  return `${connectionId}/${external}` as MappingId
}
