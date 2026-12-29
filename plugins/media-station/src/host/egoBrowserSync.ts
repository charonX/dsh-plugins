import { spawn } from 'node:child_process'
import type {
  AnalyticsSyncPlatformStateView,
  AnalyticsSyncStatus,
  AnalyticsSyncSummary,
} from '../shared/api.js'
import type { AnalyticsStore } from './analyticsStore.js'
import { MediaStationError } from './errors.js'

export type EgoBrowserRunner = (script: string, timeoutMs: number, signal?: AbortSignal) => Promise<string>

export function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

export function formatLocalDate(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

export function formatLocalDateTime(ms: number): string {
  const d = new Date(ms)
  return `${formatLocalDate(ms)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

export function parseMarkedJsonOutput<T extends { status: string }>(
  stdout: string,
  startMarker: string,
  endMarker: string,
): T {
  const startIdx = stdout.lastIndexOf(startMarker)
  const endIdx = stdout.indexOf(endMarker, startIdx === -1 ? 0 : startIdx + startMarker.length)
  if (startIdx === -1 || endIdx === -1) {
    throw new MediaStationError(502, 'SYNC_RUNNER_NO_RESULT', 'ego-browser did not emit a valid sync result block')
  }
  const rawJson = stdout.slice(startIdx + startMarker.length, endIdx).trim()
  try {
    const parsed = JSON.parse(rawJson) as T
    if (!parsed || typeof parsed !== 'object' || typeof parsed.status !== 'string') {
      throw new Error('Missing status')
    }
    return parsed
  } catch (err) {
    throw new MediaStationError(
      502,
      'SYNC_PARSE_ERROR',
      `Failed to parse ego-browser sync JSON: ${err instanceof Error ? err.message : String(err)}`,
    )
  }
}

export function runEgoBrowserNodejs(
  script: string,
  timeoutMs: number,
  signal?: AbortSignal,
  resultMarker?: string,
): Promise<string> {
  return new Promise((resolvePromise, rejectPromise) => {
    if (signal?.aborted) {
      rejectPromise(new MediaStationError(499, 'SYNC_ABORTED', 'Sync aborted during shutdown'))
      return
    }
    const child = spawn('ego-browser', ['nodejs'], {
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    let killTimer: ReturnType<typeof setTimeout> | null = null

    const cleanup = () => {
      clearTimeout(timer)
      if (killTimer !== null) {
        clearTimeout(killTimer)
        killTimer = null
      }
      signal?.removeEventListener('abort', onAbort)
    }

    const terminateChild = () => {
      child.kill('SIGTERM')
      killTimer = setTimeout(() => {
        try { child.kill('SIGKILL') } catch {}
      }, 2_000)
      killTimer.unref?.()
    }

    const onAbort = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      terminateChild()
      rejectPromise(new MediaStationError(499, 'SYNC_ABORTED', 'Sync aborted during shutdown'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      signal?.removeEventListener('abort', onAbort)
      terminateChild()
      rejectPromise(new MediaStationError(504, 'SYNC_TIMEOUT', `ego-browser sync timed out after ${timeoutMs}ms`))
    }, timeoutMs)

    child.stdin.on('error', () => {})
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8') })
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
    child.on('error', (err) => {
      if (settled) return
      settled = true
      cleanup()
      rejectPromise(new MediaStationError(502, 'SYNC_EXEC_ERROR', `Failed to spawn ego-browser: ${err.message}`))
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      cleanup()
      const combined = `${stdout}\n${stderr}`
      if (code !== 0 && (!resultMarker || !combined.includes(resultMarker))) {
        rejectPromise(new MediaStationError(
          502,
          'SYNC_EXIT_ERROR',
          stderr.trim().slice(-600) || `ego-browser exited with code ${String(code)}`,
        ))
        return
      }
      resolvePromise(combined)
    })

    child.stdin.write(script)
    child.stdin.end()
  })
}

export interface AutoSyncTickRunner {
  readonly name: string
  readonly runAutoSyncTickIfDue: (today?: string) => Promise<boolean>
}

export async function runSequentialAutoSyncTicks(
  runners: readonly AutoSyncTickRunner[],
  options?: { today?: string; onError?: (name: string, error: unknown) => void },
): Promise<Record<string, boolean>> {
  const results: Record<string, boolean> = {}
  for (const runner of runners) {
    try {
      results[runner.name] = await runner.runAutoSyncTickIfDue(options?.today)
    } catch (error) {
      results[runner.name] = false
      options?.onError?.(runner.name, error)
    }
  }
  return results
}

export function readSyncPlatformState(
  analytics: AnalyticsStore,
  keyPrefix: string,
  syncInFlight: boolean,
): AnalyticsSyncPlatformStateView {
  const rawStatus = analytics.getSyncMeta(`${keyPrefix}syncStatus`) as AnalyticsSyncStatus | null
  const status: AnalyticsSyncStatus = syncInFlight
    ? 'running'
    : (rawStatus === 'auth_expired' || rawStatus === 'error' ? rawStatus : 'idle')
  const summaryRaw = analytics.getSyncMeta(`${keyPrefix}lastSyncSummary`)
  let lastSummary: AnalyticsSyncSummary | null = null
  if (summaryRaw) {
    try {
      lastSummary = JSON.parse(summaryRaw) as AnalyticsSyncSummary
    } catch {
    }
  }
  return {
    status,
    lastSyncedAt: analytics.getSyncMeta(`${keyPrefix}lastSyncedAt`),
    lastErrorCode: analytics.getSyncMeta(`${keyPrefix}lastErrorCode`),
    lastErrorMessage: analytics.getSyncMeta(`${keyPrefix}lastErrorMessage`),
    lastSummary,
  }
}
