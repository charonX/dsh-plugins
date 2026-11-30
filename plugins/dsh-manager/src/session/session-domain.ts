/**
 * Durable bookkeeping behind the session governor: how many attempts one
 * `(kind, entity)` has burnt, and one append-only ledger line per turn start
 * and end. Kept in its own domain so the board schema can version separately.
 */
import { z } from 'zod'
import { domainTable, defineDomain } from '@deepseek-ai/dsh-storage-domain'

/** How one automatically created session turn ended. */
export const sessionTurnOutcome = z.enum(['produced', 'inconclusive', 'timeout', 'provider-exhausted', 'crashed'])

export type SessionTurnOutcome = z.infer<typeof sessionTurnOutcome>

/** Attempt budget record identity: `${kind}:${entityId}`. */
export type SessionAttemptKey = string

/** One (kind, entity) attempt counter; `attempts` resets only when a turn produces. */
export const sessionAttemptRecord = z.object({
  /** `${kind}:${entityId}`. */
  key: z.string(),
  /** Turn kind, e.g. `steward.review` or `dispatch.exec`. */
  kind: z.string(),
  /** The ticket/dispatch/node the turn belongs to. */
  entityId: z.string(),
  /** Failed or inconclusive turns since the last produced turn. */
  attempts: z.number().int().min(0).default(0),
  /** Why the latest turn did not produce. */
  lastOutcome: sessionTurnOutcome.optional(),
  /** Human-readable reason of the latest failure, truncated. */
  lastError: z.string().optional(),
  /** Epoch millis of the latest update. */
  updatedAt: z.number(),
})

export type SessionAttemptRecord = z.infer<typeof sessionAttemptRecord>

/** Ledger line identity: `${turnId}:start` / `${turnId}:end`. */
export type SessionLedgerId = string

/** One append-only ledger line: a turn started, or a turn ended with its outcome. */
export const sessionLedgerRecord = z.object({
  /** Stable line id. */
  id: z.string(),
  /** Turn kind. */
  kind: z.string(),
  /** The entity the turn ran for. */
  entityId: z.string(),
  /** The DSH session the turn created. */
  sessionId: z.string().optional(),
  /** The rendered prompt id, when the caller records prompts. */
  promptId: z.string().optional(),
  /** When the turn started. */
  startedAt: z.number(),
  /** When the turn ended; absent on a start line. */
  endedAt: z.number().optional(),
  /** How the turn ended; absent on a start line. */
  outcome: sessionTurnOutcome.optional(),
  /** Failure reason, truncated. */
  detail: z.string().optional(),
})

export type SessionLedgerRecord = z.infer<typeof sessionLedgerRecord>

/** Durable session-governor bookkeeping. */
export const sessionDomain = defineDomain({
  name: 'dsh_manager_session',
  version: 1,
  tables: {
    attempts: domainTable<SessionAttemptKey, SessionAttemptRecord>(sessionAttemptRecord),
    ledger: domainTable<SessionLedgerId, SessionLedgerRecord>(sessionLedgerRecord),
  },
})
