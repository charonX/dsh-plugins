/**
 * The governor's durable port over storage-domain: attempt counters and the
 * append-only ledger. Kept separate from the governor so the policy stays
 * testable without storage.
 */
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import type { SessionAttemptRecord, SessionLedgerRecord } from './session-domain.ts'
import type { sessionDomain } from './session-domain.ts'
import type { SessionAttemptStore } from './governor.ts'

/**
 * Build the session store over one open session domain.
 * @param domain - the open `dsh_manager_session` domain.
 * @returns the store the governor writes through.
 */
export function createDomainSessionStore(domain: Domain<typeof sessionDomain>): SessionAttemptStore {
  const attempts = domain.table('attempts')
  const ledger = domain.table('ledger')
  return {
    getAttempt(key) {
      return attempts.get(key as never) as SessionAttemptRecord | undefined
    },
    async putAttempt(record) {
      await attempts.put(record.key as never, record)
    },
    async deleteAttempt(key) {
      await attempts.delete(key as never)
    },
    async appendLedger(record) {
      await ledger.put(record.id as never, record)
    },
    listLedger() {
      return [...ledger.entries()].map(([, record]) => record as SessionLedgerRecord)
    },
  }
}
