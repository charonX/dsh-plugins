import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { MediaStationError } from './errors.js'

export interface AiSessionBinding {
  readonly sessionId: string
  readonly createdAt: string
}

interface StoredSessions {
  version: number
  articles: Record<string, AiSessionBinding>
  scopes?: Record<string, AiSessionBinding>
}

function isBinding(value: unknown): value is AiSessionBinding {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  return typeof record.sessionId === 'string' && record.sessionId.trim() !== ''
    && typeof record.createdAt === 'string'
}

function normalizeSessionId(value: string): string {
  const trimmed = value.trim()
  if (trimmed === '') {
    throw new MediaStationError(400, 'INVALID_SESSION_ID', 'sessionId must be a non-empty string')
  }
  return trimmed
}

export class SessionBindingStore {
  private readonly filePath: string
  private readonly now: () => Date
  private bySlug = new Map<string, AiSessionBinding>()
  private bySession = new Map<string, string>()
  private byScope = new Map<string, AiSessionBinding>()
  private scopeBySession = new Map<string, string>()

  constructor(filePath: string, now: () => Date = () => new Date()) {
    this.filePath = filePath
    this.now = now
    this.load()
  }

  get(slug: string): AiSessionBinding | null {
    return this.bySlug.get(slug) ?? null
  }

  slugForSession(sessionId: string): string | null {
    return this.bySession.get(sessionId) ?? null
  }

  bind(slug: string, sessionId: string): AiSessionBinding {
    const normalized = normalizeSessionId(sessionId)
    const existingSlug = this.bySession.get(normalized)
    if (existingSlug !== undefined && existingSlug !== slug) {
      throw new MediaStationError(409, 'SESSION_ALREADY_BOUND', `Session is already bound to article "${existingSlug}"`)
    }
    const existingScope = this.scopeBySession.get(normalized)
    if (existingScope !== undefined) {
      throw new MediaStationError(409, 'SESSION_ALREADY_BOUND', `Session is already bound to scope "${existingScope}"`)
    }
    const previous = this.bySlug.get(slug)
    if (previous !== undefined && previous.sessionId !== normalized) {
      this.bySession.delete(previous.sessionId)
    }
    const binding: AiSessionBinding = { sessionId: normalized, createdAt: this.now().toISOString() }
    this.bySlug.set(slug, binding)
    this.bySession.set(normalized, slug)
    this.persist()
    return binding
  }

  unbind(slug: string): boolean {
    const previous = this.bySlug.get(slug)
    if (previous === undefined) return false
    this.bySlug.delete(slug)
    this.bySession.delete(previous.sessionId)
    this.persist()
    return true
  }

  getScope(scope: string): AiSessionBinding | null {
    return this.byScope.get(scope) ?? null
  }

  bindScope(scope: string, sessionId: string): AiSessionBinding {
    const normalized = normalizeSessionId(sessionId)
    const existingSlug = this.bySession.get(normalized)
    if (existingSlug !== undefined) {
      throw new MediaStationError(409, 'SESSION_ALREADY_BOUND', `Session is already bound to article "${existingSlug}"`)
    }
    const existingScope = this.scopeBySession.get(normalized)
    if (existingScope !== undefined && existingScope !== scope) {
      throw new MediaStationError(409, 'SESSION_ALREADY_BOUND', `Session is already bound to scope "${existingScope}"`)
    }
    const previous = this.byScope.get(scope)
    if (previous !== undefined && previous.sessionId !== normalized) {
      this.scopeBySession.delete(previous.sessionId)
    }
    const binding: AiSessionBinding = { sessionId: normalized, createdAt: this.now().toISOString() }
    this.byScope.set(scope, binding)
    this.scopeBySession.set(normalized, scope)
    this.persist()
    return binding
  }

  unbindScope(scope: string): boolean {
    const previous = this.byScope.get(scope)
    if (previous === undefined) return false
    this.byScope.delete(scope)
    this.scopeBySession.delete(previous.sessionId)
    this.persist()
    return true
  }

  private load(): void {
    if (!existsSync(this.filePath)) return
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8')) as { articles?: unknown; scopes?: unknown }
      if (typeof parsed !== 'object' || parsed === null) {
        return
      }
      if (typeof parsed.articles === 'object' && parsed.articles !== null) {
        for (const [slug, raw] of Object.entries(parsed.articles as Record<string, unknown>)) {
          if (!isBinding(raw)) continue
          const binding: AiSessionBinding = { sessionId: raw.sessionId.trim(), createdAt: raw.createdAt }
          if (binding.sessionId === '' || this.bySlug.has(slug) || this.bySession.has(binding.sessionId)) continue
          this.bySlug.set(slug, binding)
          this.bySession.set(binding.sessionId, slug)
        }
      }
      if (typeof parsed.scopes === 'object' && parsed.scopes !== null) {
        for (const [scope, raw] of Object.entries(parsed.scopes as Record<string, unknown>)) {
          if (!isBinding(raw)) continue
          const binding: AiSessionBinding = { sessionId: raw.sessionId.trim(), createdAt: raw.createdAt }
          if (
            binding.sessionId === ''
            || this.byScope.has(scope)
            || this.bySession.has(binding.sessionId)
            || this.scopeBySession.has(binding.sessionId)
          ) continue
          this.byScope.set(scope, binding)
          this.scopeBySession.set(binding.sessionId, scope)
        }
      }
    } catch {
      this.bySlug = new Map()
      this.bySession = new Map()
      this.byScope = new Map()
      this.scopeBySession = new Map()
    }
  }

  private persist(): void {
    mkdirSync(dirname(this.filePath), { recursive: true })
    const payload: StoredSessions = {
      version: 1,
      articles: Object.fromEntries(this.bySlug),
      ...(this.byScope.size > 0 ? { scopes: Object.fromEntries(this.byScope) } : {}),
    }
    const suffix = `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 7)}`
    const tmpPath = `${this.filePath}.${suffix}.tmp`
    writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    renameSync(tmpPath, this.filePath)
  }
}
