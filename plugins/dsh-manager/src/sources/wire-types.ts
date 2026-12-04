import { z as zod } from 'zod'

export const SOURCE_KINDS = ['jira', 'gitlab-mr', 'gitlab-pipeline'] as const
export type SourceKind = (typeof SOURCE_KINDS)[number]

/** The connector families a Thread can carry (`manual` = the user's own input). */
export type ThreadConnector = 'jira' | 'gitlab' | 'manual'

export const ACCEPT_MODES = ['off', 'observe', 'auto'] as const
export type AcceptModeSetting = (typeof ACCEPT_MODES)[number]

export interface SourceView {
  readonly id: string
  readonly connectionId: string
  readonly kind: SourceKind | 'manual'
  readonly enabled: boolean
  readonly acceptMode: AcceptModeSetting
  /** The watch query; Jira instances carry a JQL, GitLab watches use defaults. */
  readonly jql?: string
  /** The watched project paths; the GitLab pipeline watch carries them. */
  readonly projects?: readonly string[]
  readonly pollIntervalMs: number
  readonly lastPollAt?: number
  readonly lastError?: string
}

export interface SourceAddInput {
  readonly connectionId: string
  /** Which Source kind to instantiate; defaults to `jira`. */
  readonly kind?: SourceKind
  /** The accept mode; defaults to `auto`. */
  readonly acceptMode?: AcceptModeSetting
  /** The watch query; defaults to the connector's sensible watch. */
  readonly jql?: string
  /** The watched project paths; the GitLab pipeline watch needs them. */
  readonly projects?: readonly string[]
  /** Poll cadence in millis; clamped to the minimum. */
  readonly pollIntervalMs?: number
}

export interface SourceUpdateInput {
  readonly id: string
  readonly enabled?: boolean
  readonly acceptMode?: AcceptModeSetting
  readonly jql?: string
  readonly pollIntervalMs?: number
}

export interface SourceIdInput {
  readonly id: string
}

export interface ThreadView {
  readonly id: string
  readonly connectionId: string
  readonly connector: ThreadConnector
  readonly externalKey: string
  readonly title: string
  readonly updatedAt: number
  /** Deep link to the external object, taken from the newest trigger. */
  readonly url: string
}

export interface TriggerView {
  readonly id: string
  readonly threadId: string
  readonly externalKey: string
  readonly url: string
  readonly occurredAt?: number
  readonly collectedAt: number
}

export const sourceAddInputSchema = zod.object({
  connectionId: zod.string().min(1),
  kind: zod.enum(SOURCE_KINDS).optional(),
  acceptMode: zod.enum(ACCEPT_MODES).optional(),
  jql: zod.string().min(1).optional(),
  projects: zod.array(zod.string().min(1)).optional(),
  pollIntervalMs: zod.number().int().min(10_000).optional(),
})

export const sourceUpdateInputSchema = zod.object({
  id: zod.string().min(1),
  enabled: zod.boolean().optional(),
  acceptMode: zod.enum(ACCEPT_MODES).optional(),
  jql: zod.string().min(1).optional(),
  pollIntervalMs: zod.number().int().min(10_000).optional(),
})

export const sourceIdInputSchema = zod.object({
  id: zod.string().min(1),
})

export const triggerListInputSchema = zod.object({
  threadId: zod.string().min(1),
})

export interface PollOutcome {
  readonly added: number
  readonly duplicates: number
  readonly error?: string
}

export interface ManualInput {
  readonly title: string
  readonly description: string
  readonly projectId?: string
}

export const manualInputSchema = zod.object({
  title: zod.string().min(1),
  description: zod.string().min(1),
  projectId: zod.string().min(1).optional(),
})
