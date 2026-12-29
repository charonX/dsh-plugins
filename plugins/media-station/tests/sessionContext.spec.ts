import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveAgentSessionCwd, resolveDefaultPaths } from '../src/index.js'

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe('host session context', () => {
  it('reads cwd from the live agent session header', () => {
    const root = '/tmp/media-station-home'
    const ctx = {
      get: (key: string) => key === 'agents'
        ? { get: (id: string) => id === 'sess-live' ? { session: { header: { cwd: root } } } : undefined }
        : undefined,
    } as never
    expect(resolveAgentSessionCwd(ctx, 'sess-live')).toBe(root)
    expect(resolveAgentSessionCwd(ctx, 'sess-missing')).toBeNull()
  })

  it('derives the media-station default paths from a typed workspace registry', () => {
    const homeRoot = mkdtempSync(join(tmpdir(), 'media-station-home-'))
    tempDirs.push(homeRoot)
    mkdirSync(join(homeRoot, 'repos', 'knowledge'), { recursive: true })
    const ctx = {
      get: (key: string) => key === 'workspaceRegistry'
        ? { list: () => [{ path: homeRoot }] }
        : undefined,
    } as never
    const paths = resolveDefaultPaths(ctx, {}, join(homeRoot, '.dsh'))
    expect(paths.vaultDir).toBe(join(homeRoot, 'repos', 'knowledge'))
    expect(paths.draftsDir).toBe(join(homeRoot, 'repos', 'knowledge', '30_Outputs', 'drafts'))
  })

  it('ignores workspace entries without string paths and resolves homeRoot from configured directories', async () => {
    const homeRoot = mkdtempSync(join(tmpdir(), 'media-station-v3-'))
    tempDirs.push(homeRoot)
    const vaultDir = join(homeRoot, 'repos', 'knowledge')
    const draftsDir = join(vaultDir, '30_Outputs', 'drafts')
    mkdirSync(draftsDir, { recursive: true })
    let registeredHandler: ((req: unknown, res: unknown) => Promise<void>) | undefined
    const disposers: Array<() => void> = []
    const ctx = {
      get: (key: string) => key === 'workspaceRegistry'
        ? {
            list: () => [
              { id: 'ws-v3', title: 'home-repos', defaultEnvironmentId: 'env-1', sessionIds: [] },
              { id: 'ws-empty', path: '   ' },
            ],
          }
        : undefined,
      inject: () => {},
      effect: (factory: () => void | (() => void)) => {
        const dispose = factory()
        if (typeof dispose === 'function') disposers.push(dispose)
      },
      logger: { warn: () => {}, info: () => {} },
      webServer: {
        register: (entry: { handler: (req: unknown, res: unknown) => Promise<void> }) => {
          registeredHandler = entry.handler
          return () => {}
        },
      },
    } as never
    const { apply, DEFAULT_ROUTE_PREFIX } = await import('../src/index.js')
    const { EventEmitter } = await import('node:events')
    const { Readable } = await import('node:stream')
    const originalCwd = process.cwd()
    const outsideDir = mkdtempSync(join(tmpdir(), 'media-station-outside-'))
    tempDirs.push(outsideDir)
    process.chdir(outsideDir)
    try {
      apply(ctx, {
        statePath: join(homeRoot, '.dsh', 'media-station', 'settings.json'),
        vaultDir,
        draftsDir,
        dbsSkillsDir: join(homeRoot, 'skills', 'dbs', 'subskills'),
      })
      const req = Object.assign(Readable.from([]), {
        method: 'GET',
        url: `${DEFAULT_ROUTE_PREFIX}/api/analytics/session`,
        headers: { host: '127.0.0.1:3000' },
      })
      let statusCode = 0
      let rawBody = ''
      const emitter = new EventEmitter()
      const res = Object.assign(emitter, {
        headersSent: false,
        writableEnded: false,
        writeHead(code: number) {
          statusCode = code
          this.headersSent = true
        },
        end(chunk?: string) {
          if (chunk) rawBody += String(chunk)
          this.writableEnded = true
          emitter.emit('close')
        },
      })
      await registeredHandler!(req, res)
      expect(statusCode).toBe(200)
      const body = JSON.parse(rawBody) as { cwd: string; scope: string }
      expect(body.scope).toBe('analytics')
      expect(body.cwd).toBe(homeRoot)
    } finally {
      for (const dispose of disposers.reverse()) dispose()
      process.chdir(originalCwd)
    }
  })
})
