import type {
  ApiErrorBody,
  AuditListResponse,
  CacheListResponse,
  EngineState,
  TranslatePrefs,
  TranslateRequestBody,
  TranslateResponseBody,
} from '../shared/api.ts'
import { ROUTE_PREFIX } from '../shared/api.ts'

export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'ApiFailure'
  }
}

export function apiPath(path: string): string {
  const relative = `${ROUTE_PREFIX.replace(/^\/+/u, '')}${path}`
  if (typeof document === 'undefined') return `/${relative}`
  return new URL(relative, document.baseURI).pathname
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(apiPath(path), {
    ...init,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'content-type': 'application/json', ...init?.headers },
  })
  const text = await response.text()
  const body: unknown = text === '' ? undefined : safeJson(text)
  if (!response.ok) {
    const failure = body as ApiErrorBody | undefined
    throw new ApiFailure(
      response.status,
      failure?.error?.code ?? 'REQUEST_FAILED',
      failure?.error?.message ?? `Request failed with status ${String(response.status)}`,
    )
  }
  return body as T
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

export function readState(signal?: AbortSignal): Promise<EngineState> {
  return request<EngineState>('/api/state', { signal })
}

export async function savePrefs(patch: Partial<TranslatePrefs>): Promise<TranslatePrefs> {
  const answer = await request<{ prefs: TranslatePrefs }>('/api/prefs', {
    method: 'POST',
    body: JSON.stringify(patch),
  })
  return answer.prefs
}

export function translate(body: TranslateRequestBody, signal?: AbortSignal): Promise<TranslateResponseBody> {
  return request<TranslateResponseBody>('/api/translate', {
    method: 'POST',
    body: JSON.stringify(body),
    signal,
  })
}

export function readAudit(options?: { limit?: number; offset?: number }, signal?: AbortSignal): Promise<AuditListResponse> {
  const params = new URLSearchParams()
  if (options?.limit !== undefined) params.set('limit', String(options.limit))
  if (options?.offset !== undefined) params.set('offset', String(options.offset))
  const qs = params.toString()
  return request<AuditListResponse>(`/api/audit${qs !== '' ? `?${qs}` : ''}`, { signal })
}

export async function clearAudit(signal?: AbortSignal): Promise<void> {
  await request<{ cleared: boolean }>('/api/audit', { method: 'DELETE', signal })
}

export function readCache(filter?: {
  targetLanguage?: string
  search?: string
  limit?: number
  offset?: number
}, signal?: AbortSignal): Promise<CacheListResponse> {
  const params = new URLSearchParams()
  if (filter?.targetLanguage) params.set('targetLanguage', filter.targetLanguage)
  if (filter?.search) params.set('search', filter.search)
  if (filter?.limit !== undefined) params.set('limit', String(filter.limit))
  if (filter?.offset !== undefined) params.set('offset', String(filter.offset))
  const qs = params.toString()
  return request<CacheListResponse>(`/api/cache${qs !== '' ? `?${qs}` : ''}`, { signal })
}

export async function deleteCacheItem(key: string, signal?: AbortSignal): Promise<boolean> {
  const answer = await request<{ deleted: boolean }>('/api/cache/delete', {
    method: 'POST',
    body: JSON.stringify({ key }),
    signal,
  })
  return answer.deleted
}

export async function clearCache(targetLanguage?: string, signal?: AbortSignal): Promise<number> {
  const answer = await request<{ clearedCount: number }>('/api/cache/clear', {
    method: 'POST',
    body: JSON.stringify({ targetLanguage }),
    signal,
  })
  return answer.clearedCount
}
