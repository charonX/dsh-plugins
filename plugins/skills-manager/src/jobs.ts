import { randomUUID } from 'node:crypto'
import { SkillManagerError } from './errors.js'
import type { JobError, JobStatus, JobView } from './shared/api.js'

/** Mutable job record shared with the running task. */
export interface JobRecord {
  readonly id: string
  status: JobStatus
  error: JobError | null
  log: string | null
}

const MAX_LOG_CHARS = 256 * 1024

export class JobRegistry {
  private readonly jobs = new Map<string, JobRecord>()

  create(): JobRecord {
    const job: JobRecord = {
      id: `skill-job-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`,
      status: 'pending',
      error: null,
      log: null,
    }
    this.jobs.set(job.id, job)
    return job
  }

  view(jobId: string): JobView | undefined {
    const job = this.jobs.get(jobId)
    if (job === undefined) return undefined
    return { id: job.id, status: job.status, error: job.error, log: job.log }
  }

  append(job: JobRecord, chunk: string): void {
    const next = (job.log ?? '') + chunk
    job.log = next.length > MAX_LOG_CHARS ? next.slice(next.length - MAX_LOG_CHARS) : next
  }

  start(job: JobRecord, task: () => Promise<void>): { jobId: string } {
    job.status = 'running'
    void task().then(
      () => {
        job.status = 'success'
        job.error = null
      },
      (error: unknown) => {
        job.status = 'error'
        job.error = toJobError(error)
      },
    )
    return { jobId: job.id }
  }
}

function toJobError(error: unknown): JobError {
  if (error instanceof SkillManagerError) return { code: error.code, message: error.message }
  if (error instanceof Error) return { code: 'SKILL_JOB_FAILED', message: error.message }
  return { code: 'SKILL_JOB_FAILED', message: String(error) }
}
