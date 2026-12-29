import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { MediaStationError } from '../host/errors.js'
import {
  parseStylePack,
  toStyleSummary,
  type StylePack,
  type StyleSummary,
} from '../shared/styles.js'

const SAFE_STYLE_ID_RE = /^[a-z0-9][a-z0-9-]{1,48}$/

function assertSafeStyleId(id: string): string {
  const trimmed = id.trim()
  if (!SAFE_STYLE_ID_RE.test(trimmed)) {
    throw new MediaStationError(400, 'INVALID_STYLE_ID', `Invalid style id "${id}"`)
  }
  return trimmed
}

function assertRealInside(root: string, target: string): string {
  const resolvedRoot = resolve(root)
  const resolvedTarget = resolve(target)
  if (resolvedTarget !== resolvedRoot && !resolvedTarget.startsWith(`${resolvedRoot}${sep}`)) {
    throw new MediaStationError(403, 'PATH_OUTSIDE_ROOT', 'Path escapes style directory')
  }
  const realRoot = realpathSync(resolvedRoot)
  const realTarget = realpathSync(resolvedTarget)
  if (realTarget !== realRoot && !realTarget.startsWith(`${realRoot}${sep}`)) {
    throw new MediaStationError(403, 'PATH_OUTSIDE_ROOT', 'Path escapes style directory via symlink')
  }
  return realTarget
}

export class StyleStore {
  private readonly getVaultDir: () => string
  private readonly routePrefix: string

  constructor(getVaultDir: () => string, routePrefix: string) {
    this.getVaultDir = getVaultDir
    this.routePrefix = routePrefix.replace(/\/+$/, '')
  }

  getStylesDir(): string {
    return resolve(this.getVaultDir(), '99_System', 'Styles')
  }

  listStylePacks(): StylePack[] {
    const dir = this.getStylesDir()
    if (!existsSync(dir)) return []
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch (err) {
      console.warn('[media-station] failed to read Styles directory:', err)
      return []
    }
    const packs: StylePack[] = []
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      if (!SAFE_STYLE_ID_RE.test(entry.name)) continue
      const styleJsonPath = join(dir, entry.name, 'style.json')
      if (!existsSync(styleJsonPath)) continue
      try {
        assertRealInside(dir, styleJsonPath)
        const parsed = JSON.parse(readFileSync(styleJsonPath, 'utf8')) as unknown
        const res = parseStylePack(parsed)
        if (res.ok && res.value.id === entry.name) {
          packs.push(res.value)
        }
      } catch (err) {
        console.warn(`[media-station] skipped invalid style "${entry.name}":`, err)
      }
    }
    return packs.sort((a, b) => a.id.localeCompare(b.id))
  }

  listStyles(): StyleSummary[] {
    return this.listStylePacks().map((pack) => toStyleSummary(pack, this.routePrefix))
  }

  getStylePack(styleId: string): StylePack {
    const safeId = assertSafeStyleId(styleId)
    const dir = this.getStylesDir()
    const styleDir = join(dir, safeId)
    const jsonPath = join(styleDir, 'style.json')
    if (!existsSync(jsonPath) || !statSync(jsonPath).isFile()) {
      throw new MediaStationError(404, 'STYLE_NOT_FOUND', `Style "${safeId}" not found`)
    }
    assertRealInside(dir, jsonPath)
    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(jsonPath, 'utf8')) as unknown
    } catch {
      throw new MediaStationError(500, 'INVALID_STYLE_JSON', `Style "${safeId}" has invalid JSON`)
    }
    const res = parseStylePack(parsed)
    if (!res.ok) {
      throw new MediaStationError(500, 'INVALID_STYLE_SCHEMA', `Style "${safeId}" failed schema validation`)
    }
    if (res.value.id !== safeId) {
      throw new MediaStationError(500, 'INVALID_STYLE_ID', `Style directory "${safeId}" does not match style.id "${res.value.id}"`)
    }
    return res.value
  }

  getStyleDirectory(styleId: string): string {
    const pack = this.getStylePack(styleId)
    const dir = this.getStylesDir()
    return assertRealInside(dir, join(dir, pack.id))
  }

  resolvePreviewPath(styleId: string, target: 'wechat' | 'cards'): string {
    const pack = this.getStylePack(styleId)
    const styleDir = join(this.getStylesDir(), pack.id)
    const relFile = target === 'wechat'
      ? pack.targets.wechat?.previewFile
      : pack.targets.cards?.previewFile
    if (!relFile) {
      throw new MediaStationError(404, 'PREVIEW_NOT_FOUND', `Style "${pack.id}" has no ${target} target`)
    }
    const fullPath = join(styleDir, relFile)
    if (!existsSync(fullPath) || !statSync(fullPath).isFile()) {
      throw new MediaStationError(404, 'PREVIEW_NOT_FOUND', `Preview file not found for "${pack.id}/${target}"`)
    }
    return assertRealInside(styleDir, fullPath)
  }
}
