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
})
