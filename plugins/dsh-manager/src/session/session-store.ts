import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import type { SessionAttemptRecord, SessionLedgerRecord } from './session-domain.ts'
import type { sessionDomain } from './session-domain.ts'
import type { SessionAttemptStore } from './governor.ts'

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
