import type {
  AgentTargetView,
  ApiErrorBody,
  InstallRequestBody,
  JobView,
  LibrarySnapshot,
  ImportResponse,
  LinkReport,
  LinkRequestBody,
  ProjectLinkView,
  ScanResponse,
  WorkspaceOptionView,
  SkillPatch,
  SourcePatch,
  UpdateCheck,
} from '../shared/api.ts'
import { DEFAULT_ROUTE_PREFIX } from '../shared/api.ts'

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
  const relative = `${DEFAULT_ROUTE_PREFIX.replace(/^\/+/u, '')}${path}`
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

export async function loadLibrary(): Promise<LibrarySnapshot> {
  return await request<LibrarySnapshot>('/api/library')
}

/**
 * Start an install job.
 * @param body - source type, identifier, and optional overwrite flag.
 * @returns the job id to poll.
 */
export async function installSource(body: InstallRequestBody): Promise<string> {
  const accepted = await request<{ jobId: string }>('/api/sources/install', {
    method: 'POST',
    body: JSON.stringify(body),
  })
  return accepted.jobId
}

/**
 * Start an update job.
 * @param slug - source slug.
 * @returns the job id to poll.
 */
export async function updateSource(slug: string): Promise<string> {
  const accepted = await request<{ jobId: string }>(`/api/sources/${encodeURIComponent(slug)}/update`, { method: 'POST' })
  return accepted.jobId
}

export async function removeSource(slug: string): Promise<LibrarySnapshot> {
  return await request<LibrarySnapshot>(`/api/sources/${encodeURIComponent(slug)}`, { method: 'DELETE' })
}

export async function patchSource(slug: string, patch: SourcePatch): Promise<LibrarySnapshot> {
  return await request<LibrarySnapshot>(`/api/sources/${encodeURIComponent(slug)}`, {
    method: 'PUT',
    body: JSON.stringify(patch),
  })
}

export async function patchSkill(slug: string, skillName: string, patch: SkillPatch): Promise<void> {
  await request<unknown>(`/api/sources/${encodeURIComponent(slug)}/skills/${encodeURIComponent(skillName)}`, {
    method: 'PUT',
    body: JSON.stringify(patch),
  })
}

/**
 * Poll one job until it settles.
 * @param jobId - job id.
 * @param onLog - receives the accumulated command output on every poll.
 * @throws {ApiFailure} carrying the job error code when the job fails.
 */
export async function waitForJob(jobId: string, onLog?: (log: string | null) => void): Promise<void> {
  for (;;) {
    const job = await request<JobView>(`/api/jobs/${encodeURIComponent(jobId)}`)
    onLog?.(job.log)
    if (job.status === 'success') return
    if (job.status === 'error') {
      throw new ApiFailure(500, job.error?.code ?? 'SKILL_JOB_FAILED', job.error?.message ?? 'Skill job failed')
    }
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
}

export async function loadAgents(): Promise<readonly AgentTargetView[]> {
  const body = await request<{ agents: readonly AgentTargetView[] }>('/api/agents')
  return body.agents
}

export async function loadLinks(): Promise<readonly ProjectLinkView[]> {
  const body = await request<{ projects: readonly ProjectLinkView[] }>('/api/links')
  return body.projects
}

export async function linkSource(body: LinkRequestBody): Promise<LinkReport> {
  return await request<LinkReport>('/api/links', { method: 'POST', body: JSON.stringify(body) })
}

export async function unlinkSource(body: LinkRequestBody): Promise<LinkReport> {
  return await request<LinkReport>('/api/links', { method: 'DELETE', body: JSON.stringify(body) })
}

export async function resyncProject(project: string): Promise<LinkReport> {
  return await request<LinkReport>('/api/links/resync', { method: 'POST', body: JSON.stringify({ project }) })
}

/**
 * Fetch and record an update check for one git source.
 * @param slug - source slug.
 * @returns the observation; a comparison failure is carried on `error`.
 */
export async function checkSource(slug: string): Promise<UpdateCheck> {
  const body = await request<{ check: UpdateCheck }>(`/api/sources/${encodeURIComponent(slug)}/check`, { method: 'POST' })
  return body.check
}

export async function loadWorkspaces(): Promise<readonly WorkspaceOptionView[]> {
  const body = await request<{ projects: readonly WorkspaceOptionView[] }>('/api/projects')
  return body.projects
}

export async function setLinkEnabled(body: LinkRequestBody & { readonly enabled: boolean }): Promise<LinkReport> {
  return await request<LinkReport>('/api/links', { method: 'PUT', body: JSON.stringify(body) })
}

export async function loadScan(): Promise<ScanResponse> {
  return await request<ScanResponse>('/api/scan')
}

/**
 * Copy the selected global skills into the library.
 * @param paths - absolute SKILL.md paths from the scan response.
 * @param overwrite - replace a conflicting copy previously imported here.
 * @returns one outcome per requested path.
 */
export async function importSkills(paths: readonly string[], overwrite: boolean): Promise<ImportResponse> {
  return await request<ImportResponse>('/api/import', {
    method: 'POST',
    body: JSON.stringify({ paths, ...(overwrite ? { overwrite: true } : {}) }),
  })
}
