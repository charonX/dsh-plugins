import { z as zod } from 'zod'

export interface SessionGuardView {
  /** Failed or inconclusive turns allowed per (kind, entity) before refusing. */
  readonly maxAttempts: number
  readonly perKindPerHour: number
  readonly globalPerHour: number
  /** What a rate breach does: `pause` stops the steward, `refuse` only refuses the turn. */
  readonly onRateBreach: 'pause' | 'refuse'
}

export interface UiSettingsView {
  /** The custom panel display name; absent means the localized default. */
  readonly title?: string
  /** Configured Steward batch size for eval + route triage (defaults to 10). */
  readonly evalBatchSize?: number
  /** Configured session-governor gates; absent means the built-in defaults. */
  readonly sessionGuard?: SessionGuardView
}

export const uiSettingsUpdateInputSchema = zod.object({
  /** The custom display name; empty clears it back to the localized default. */
  title: zod.string().trim().max(40).optional(),
  /** Maximum backlog threads evaluated together in one Steward triage batch. */
  evalBatchSize: zod.number().int().min(1).max(50).optional(),
  /** Session-governor gates; every field must be present when saving. */
  sessionGuard: zod.object({
    maxAttempts: zod.number().int().min(1).max(10),
    perKindPerHour: zod.number().int().min(5).max(600),
    globalPerHour: zod.number().int().min(20).max(3000),
    onRateBreach: zod.enum(['pause', 'refuse']),
  }).optional(),
})

export type UiSettingsUpdateInput = zod.infer<typeof uiSettingsUpdateInputSchema>
