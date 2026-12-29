import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SettingsStore } from '../src/host/settings.js'

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('SettingsStore', () => {
  it('persists image generation settings and redacts apiKey in views', () => {
    const dir = mkdtempSync(join(tmpdir(), 'media-station-settings-'))
    tempDirs.push(dir)
    const file = join(dir, 'settings.json')

    const store = new SettingsStore(file, {
      draftsDir: '/tmp/drafts',
      dbsSkillsDir: '/tmp/dbs',
      extraAssetDirs: [],
    })

    store.update({
      imageGen: {
        enabled: true,
        provider: 'gemini',
        model: 'gemini-2.5-flash-image',
        apiKey: 'secret-test-key-123',
        defaultAspectRatio: '3:4',
      },
    })

    const view = store.toView({})
    expect(view.imageGen.enabled).toBe(true)
    expect(view.imageGen.hasApiKey).toBe(true)
    expect(JSON.stringify(view)).not.toContain('secret-test-key-123')
    expect(store.resolveImageApiKey({})).toBe('secret-test-key-123')

    const reloaded = new SettingsStore(file, {
      draftsDir: '/tmp/drafts',
      dbsSkillsDir: '/tmp/dbs',
      extraAssetDirs: [],
    })
    expect(reloaded.resolveImageApiKey({})).toBe('secret-test-key-123')
    expect(reloaded.getRaw().imageGen.defaultAspectRatio).toBe('3:4')

    reloaded.update({ imageGen: { apiKey: null } })
    expect(reloaded.resolveImageApiKey({ GEMINI_API_KEY: 'env-key-456' })).toBe('env-key-456')
  })

  it('persists AIGC gateway settings, redacts the API key, and falls back to the named environment variable', () => {
    const dir = mkdtempSync(join(tmpdir(), 'media-station-settings-aigc-'))
    tempDirs.push(dir)
    const file = join(dir, 'settings.json')
    const store = new SettingsStore(file, {
      draftsDir: '/tmp/drafts',
      dbsSkillsDir: '/tmp/dbs',
      extraAssetDirs: [],
    })

    expect(store.toView({}).aigc).toMatchObject({
      baseUrl: 'https://ai-gateway.edgeone.link',
      apiKeyEnv: 'MAKERS_MODELS_KEY',
      hasApiKey: false,
      hasEnvKey: false,
    })

    store.update({
      aigc: {
        baseUrl: 'https://gateway.example',
        apiKeyEnv: 'CUSTOM_MAKERS_KEY',
        apiKey: 'secret-aigc-key-123',
      },
    })

    const view = store.toView({})
    expect(view.aigc).toMatchObject({
      baseUrl: 'https://gateway.example',
      apiKeyEnv: 'CUSTOM_MAKERS_KEY',
      hasApiKey: true,
      hasEnvKey: false,
    })
    expect(JSON.stringify(view)).not.toContain('secret-aigc-key-123')
    expect(store.resolveAigcApiKey({})).toBe('secret-aigc-key-123')

    const reloaded = new SettingsStore(file, {
      draftsDir: '/tmp/drafts',
      dbsSkillsDir: '/tmp/dbs',
      extraAssetDirs: [],
    })
    expect(reloaded.resolveAigcApiKey({})).toBe('secret-aigc-key-123')
    expect(reloaded.toView({ CUSTOM_MAKERS_KEY: 'env-key-456' }).aigc.hasEnvKey).toBe(true)

    reloaded.update({ aigc: { apiKey: null } })
    expect(reloaded.resolveAigcApiKey({ CUSTOM_MAKERS_KEY: 'env-key-456' })).toBe('env-key-456')
    expect(reloaded.toView({ CUSTOM_MAKERS_KEY: 'env-key-456' }).aigc.hasApiKey).toBe(false)
  })
})
