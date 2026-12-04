import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import type { boardDomain } from '../board-domain.ts'
import type { ReviewRecord, ReviewStorePort } from './review-core.ts'

export function createDomainReviewStore(domain: Domain<typeof boardDomain>): ReviewStorePort {
  const table = domain.table('reviews')
  return {
    getReview(id) {
      return table.get(id as never) as ReviewRecord | undefined
    },
    async putReview(record) {
      await table.put(record.id as never, record)
    },
    listReviews() {
      return [...table.entries()].map(([, record]) => record as ReviewRecord)
    },
  }
}
