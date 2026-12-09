import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Logger } from './prefs.js'
import type {
  AuditSummary,
  RequestAuditItem,
  RequestAuditRecord,
  RequestCacheStatus,
} from './shared/api.js'

export type {
  AuditSummary,
  RequestAuditItem,
  RequestAuditRecord,
  RequestCacheStatus,
} from './shared/api.js'

const MAX_AUDIT_RECORDS = 500

export class AuditStore {
  private records: RequestAuditRecord[] = []

  constructor(
    private readonly path: string,
    private readonly logger: Logger,
  ) {
    this.load()
  }

  private load(): void {
    try {
      if (existsSync(this.path)) {
        const raw = readFileSync(this.path, 'utf8')
        const parsed = JSON.parse(raw) as unknown
        if (Array.isArray(parsed)) {
          this.records = parsed.filter(isValidAuditRecord)
          if (this.records.length > MAX_AUDIT_RECORDS) {
            this.records = this.records.slice(0, MAX_AUDIT_RECORDS)
          }
        }
      }
    } catch (error) {
      this.logger.warn(`immersive-translate: cannot load audit logs: ${messageOf(error)}`)
    }
  }

  addRecord(record: RequestAuditRecord): void {
    this.records.unshift(record)
    if (this.records.length > MAX_AUDIT_RECORDS) {
      this.records = this.records.slice(0, MAX_AUDIT_RECORDS)
    }
    this.save()
  }

  list(limit = 50, offset = 0): {
    records: RequestAuditRecord[]
    total: number
    summary: AuditSummary
  } {
    const total = this.records.length
    const start = Math.max(0, offset)
    const end = Math.min(total, start + Math.max(1, limit))
    const paginated = this.records.slice(start, end)
    const summary = this.computeSummary()
    return { records: paginated, total, summary }
  }

  computeSummary(): AuditSummary {
    let totalItems = 0
    let totalCachedItems = 0
    let totalModelItems = 0
    let totalDurationMs = 0
    let totalAiDurationMs = 0

    for (const r of this.records) {
      totalItems += r.totalItems
      totalCachedItems += r.cachedItems
      totalModelItems += r.modelItems
      totalDurationMs += r.durationMs
      totalAiDurationMs += r.aiDurationMs
    }

    const overallHitRate = totalItems === 0 ? 0 : Math.round((totalCachedItems / totalItems) * 100) / 100
    const avgMsPerModelItem = totalModelItems === 0 ? 300 : Math.round(totalAiDurationMs / totalModelItems)
    const estimatedSavedMs = totalCachedItems * avgMsPerModelItem

    return {
      totalRequests: this.records.length,
      totalItems,
      totalCachedItems,
      totalModelItems,
      overallHitRate,
      totalDurationMs,
      totalAiDurationMs,
      estimatedSavedMs,
    }
  }

  clear(): void {
    this.records = []
    this.save()
  }

  private save(): boolean {
    try {
      mkdirSync(dirname(this.path), { recursive: true })
      const temporary = `${this.path}.tmp`
      writeFileSync(temporary, JSON.stringify(this.records, null, 2), 'utf8')
      renameSync(temporary, this.path)
      return true
    } catch (error) {
      this.logger.warn(`immersive-translate: cannot persist audit logs: ${messageOf(error)}`)
      return false
    }
  }

  size(): number {
    return this.records.length
  }
}

function isValidAuditRecord(v: unknown): v is RequestAuditRecord {
  if (typeof v !== 'object' || v === null) return false
  const r = v as Partial<RequestAuditRecord>
  return (
    typeof r.id === 'string' &&
    typeof r.timestamp === 'number' &&
    typeof r.targetLanguage === 'string' &&
    typeof r.totalItems === 'number' &&
    typeof r.cachedItems === 'number' &&
    typeof r.modelItems === 'number' &&
    Array.isArray(r.items)
  )
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
