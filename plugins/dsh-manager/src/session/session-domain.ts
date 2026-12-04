import { z } from 'zod'
import { domainTable, defineDomain } from '@deepseek-ai/dsh-storage-domain'

export const sessionTurnOutcome = z.enum(['produced', 'inconclusive', 'timeout', 'provider-exhausted', 'crashed'])

export type SessionTurnOutcome = z.infer<typeof sessionTurnOutcome>

/** Attempt budget record identity: `${kind}:${entityId}`. */
export type SessionAttemptKey = string

/** One (kind, entity) attempt counter; `attempts` resets only when a turn produces. */
export const sessionAttemptRecord = z.object({
  key: z.string(),
  kind: z.string(),
  entityId: z.string(),
  /** Failed or inconclusive turns since the last produced turn. */
  attempts: z.number().int().min(0).default(0),
  lastOutcome: sessionTurnOutcome.optional(),
  lastError: z.string().optional(),
  /** Epoch millis of the latest update. */
  updatedAt: z.number(),
})

export type SessionAttemptRecord = z.infer<typeof sessionAttemptRecord>

/** Ledger line identity: `${turnId}:start` / `${turnId}:end`. */
export type SessionLedgerId = string

/** One append-only ledger line: a turn started, or a turn ended with its outcome. */
export const sessionLedgerRecord = z.object({
  id: z.string(),
  kind: z.string(),
  entityId: z.string(),
  sessionId: z.string().optional(),
  promptId: z.string().optional(),
  startedAt: z.number(),
  /** When the turn ended; absent on a start line. */
  endedAt: z.number().optional(),
  /** How the turn ended; absent on a start line. */
  outcome: sessionTurnOutcome.optional(),
  detail: z.string().optional(),
})

export type SessionLedgerRecord = z.infer<typeof sessionLedgerRecord>

export const sessionDomain = defineDomain({
  name: 'dsh_manager_session',
  version: 1,
  tables: {
    attempts: domainTable<SessionAttemptKey, SessionAttemptRecord>(sessionAttemptRecord),
    ledger: domainTable<SessionLedgerId, SessionLedgerRecord>(sessionLedgerRecord),
  },
})
