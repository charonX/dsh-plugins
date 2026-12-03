/**
 * Flow manifest: the playbook identity a ticket is routed by.
 *
 * The manifest is a router artifact only — id/name/when plus the playbook body.
 * Execution, step order, failure handling and skill loading are interpretation
 * work owned by the ticket owner session, never by this repository.
 */
import { z } from 'zod'

/** One discovered skill manifest across workspace roots and host providers. */
export interface DiscoveredSkill {
  readonly name: string
  readonly description: string
  readonly path: string
  readonly source?: 'workspace' | 'host'
}

/** Provenance of a manifest compiled from a Playbook file. */
export const flowSourceRefSchema = z.object({
  kind: z.enum(['skill', 'file']),
  ref: z.string().trim().min(1).max(512),
  hash: z.string().trim().min(1).max(128),
  compiledAt: z.number().int().min(0).default(0),
})

export type FlowSourceRef = z.infer<typeof flowSourceRefSchema>

/**
 * One playbook manifest.
 *
 * `body` is the playbook prose handed to the owner session as its run book;
 * it is deliberately opaque to the board.
 */
export const flowDefSchema = z.object({
  id: z.string().trim().min(1).max(80),
  name: z.string().trim().min(1).max(60),
  enabled: z.boolean().default(true),
  when: z.string().trim().min(1).max(2000),
  body: z.string().max(200_000).default(''),
  source: flowSourceRefSchema.optional(),
  createdAt: z.number().default(0),
  updatedAt: z.number().default(0),
})

export type FlowDef = z.infer<typeof flowDefSchema>

/** Validate cross-flow invariants (unique ids). */
export function validateFlows(flows: readonly FlowDef[]): readonly FlowDef[] {
  const flowIds = new Set<string>()
  for (const flow of flows) {
    if (flowIds.has(flow.id)) {
      throw new Error(`duplicate flow id "${flow.id}"`)
    }
    flowIds.add(flow.id)
  }
  return flows
}

export const flowIdSchema = z.object({
  flowId: z.string().trim().min(1),
})
export type FlowIdInput = z.infer<typeof flowIdSchema>

export const flowInputSchema = z.object({
  name: z.string().trim().min(1).max(60),
  enabled: z.boolean().optional(),
  when: z.string().trim().min(1).max(2000),
  body: z.string().max(200_000).default(''),
})
export type FlowInput = z.infer<typeof flowInputSchema>

export const flowUpdateInputSchema = z.object({
  flowId: z.string().trim().min(1),
  name: z.string().trim().min(1).max(60).optional(),
  enabled: z.boolean().optional(),
  when: z.string().trim().min(1).max(2000).optional(),
  body: z.string().max(200_000).optional(),
})
export type FlowUpdateInput = z.infer<typeof flowUpdateInputSchema>

/** Workflow Playbook identifier (e.g. `code-dev`, `bug-fix`, or any workspace `*.md`). */
export type PresetId = string

/** Discovered Playbook metadata exported to client & steward without filesystem paths leaking into client code. */
export interface DiscoveredPlaybook {
  readonly id: string
  readonly name: string
  readonly when: string
  readonly source: 'workspace' | 'builtin'
  readonly ref: string
  readonly path: string
  readonly hash: string
}

export const flowPresetApplyInputSchema = z.object({
  presetId: z.string().trim().min(1).max(80),
})
export type FlowPresetApplyInput = z.infer<typeof flowPresetApplyInputSchema>

export const flowImportPlaybookInputSchema = z.object({
  kind: z.enum(['skill', 'file', 'markdown']),
  ref: z.string().trim().min(1).max(512),
  content: z.string().max(100_000).optional(),
  cwd: z.string().trim().min(1).optional(),
})
export type FlowImportPlaybookInput = z.infer<typeof flowImportPlaybookInputSchema>

export const flowSyncPlaybookInputSchema = z.object({
  flowId: z.string().trim().min(1),
  cwd: z.string().trim().min(1).optional(),
})
export type FlowSyncPlaybookInput = z.infer<typeof flowSyncPlaybookInputSchema>
