/**
 * Durable store for job plans. One record per ticket; writes are wholesale
 * because a plan transition always rewrites the small plan object.
 */
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import type { JobRecord } from './job-domain.ts'
import type { jobDomain } from './job-domain.ts'

/** The steward/executor-facing port over job plans. */
export interface JobStorePort {
  /** Read one job by ticket id. */
  getJob(ticketId: string): JobRecord | undefined
  /** Write one job record. */
  putJob(record: JobRecord): Promise<void>
  /** Every stored job, unordered. */
  listJobs(): JobRecord[]
}

/**
 * Build the job store over one open job domain.
 * @param domain - the open job domain.
 * @returns the job store port.
 */
export function createDomainJobStore(domain: Domain<typeof jobDomain>): JobStorePort {
  const jobs = domain.table('jobs')
  return {
    getJob(ticketId) { return jobs.get(ticketId as never) as JobRecord | undefined },
    async putJob(record) { await jobs.put(record.ticketId as never, record as JobRecord) },
    listJobs() { return [...jobs.entries()].map(([, record]) => record as JobRecord) },
  }
}
