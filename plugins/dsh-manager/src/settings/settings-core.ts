/**
 * The UI settings core: small face-level preferences the shell renders —
 * currently the panel's display name, which the client overlays onto its
 * locale dictionary. One mutable record, id `ui`; absent fields mean default.
 */
import { z } from 'zod'

/** The UI-editable session-governor settings (attempts + rate + breach action). */
export const sessionGuardSettings = z.object({
  /** Failed or inconclusive turns allowed per (kind, entity) before refusing. */
  maxAttempts: z.number().int().min(1).max(10),
  /** Session starts allowed per hour for one turn kind. */
  perKindPerHour: z.number().int().min(5).max(600),
  /** Session starts allowed per hour across every kind. */
  globalPerHour: z.number().int().min(20).max(3000),
  /** What a rate breach does: stop the steward, or only refuse this turn. */
  onRateBreach: z.enum(['pause', 'refuse']),
})

export type SessionGuardSettings = z.infer<typeof sessionGuardSettings>

/** The durable UI-settings record. */
export const uiSettingsRecord = z.object({
  id: z.literal('ui'),
  /** The custom panel display name; absent means the localized default. */
  title: z.string().trim().min(1).max(40).optional(),
  /** Maximum backlog threads evaluated together per Steward batch pass. */
  evalBatchSize: z.number().int().min(1).max(50).optional(),
  /** Gates every automatically created session: attempts, rate, and breach action. */
  sessionGuard: sessionGuardSettings.optional(),
  updatedAt: z.number(),
})

export type UiSettingsRecord = z.infer<typeof uiSettingsRecord>

/** The default record before any save. */
export function defaultUiSettings(now: number): UiSettingsRecord {
  return uiSettingsRecord.parse({ id: 'ui', updatedAt: now })
}
