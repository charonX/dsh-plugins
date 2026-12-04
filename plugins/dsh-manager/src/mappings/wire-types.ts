import { z as zod } from 'zod'

export interface ProjectRef {
  readonly id: string
  readonly name: string
}

export interface MappingView {
  readonly id: string
  readonly connectionId: string
  readonly external: string
  readonly projectId: string
  readonly updatedAt: number
  /** False when the mapped project no longer exists in the harness list. */
  readonly valid: boolean
}

/** Input of creating or editing one mapping; it overwrites the same pair. */
export interface MappingSetInput {
  readonly connectionId: string
  readonly external: string
  readonly projectId: string
}

export const mappingSetInputSchema = zod.object({
  connectionId: zod.string().min(1),
  external: zod.string().min(1),
  projectId: zod.string().min(1),
})

export interface MappingRemoveInput {
  readonly id: string
}

export const mappingRemoveInputSchema = zod.object({
  id: zod.string().min(1),
})
