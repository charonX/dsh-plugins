import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type {
  AigcSettingsView,
  AspectRatio,
  ImageGenProvider,
  MediaStationSettingsPatch,
  MediaStationSettingsView,
} from '../shared/api.js'
import { MediaStationError } from './errors.js'

export interface StoredImageGenSettings {
  enabled: boolean
  provider: ImageGenProvider
  baseUrl: string
  model: string
  apiKeyEnv: string
  apiKey?: string
  defaultAspectRatio: AspectRatio
}

export interface StoredAigcSettings {
  baseUrl: string
  apiKeyEnv: string
  apiKey?: string
}

export interface StoredSettings {
  vaultDir: string
  draftsDir: string
  dbsSkillsDir: string
  extraAssetDirs: string[]
  aigc: StoredAigcSettings
  imageGen: StoredImageGenSettings
}

export interface SettingsDefaults {
  vaultDir?: string
  draftsDir: string
  dbsSkillsDir: string
  extraAssetDirs: string[]
}

const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash-image'
const DEFAULT_GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com'
const DEFAULT_AIGC_BASE_URL = 'https://ai-gateway.edgeone.link'
const DEFAULT_AIGC_API_KEY_ENV = 'MAKERS_MODELS_KEY'
const VALID_RATIOS = new Set<AspectRatio>(['21:9', '1:1', '3:4', '16:9'])

export class SettingsStore {
  private readonly filePath: string
  private readonly defaults: SettingsDefaults
  private current: StoredSettings

  constructor(filePath: string, defaults: SettingsDefaults) {
    this.filePath = filePath
    this.defaults = defaults
    this.current = this.load()
  }

  getRaw(): StoredSettings {
    return {
      ...this.current,
      extraAssetDirs: [...this.current.extraAssetDirs],
      aigc: { ...this.current.aigc },
      imageGen: { ...this.current.imageGen },
    }
  }

  toView(env: NodeJS.ProcessEnv = process.env): MediaStationSettingsView {
    const { imageGen } = this.current
    const envName = imageGen.apiKeyEnv.trim()
    const hasEnvKey = envName !== '' && typeof env[envName] === 'string' && env[envName]!.trim() !== ''
    const aigc = this.toAigcView(env)
    return {
      vaultDir: this.current.vaultDir,
      draftsDir: this.current.draftsDir,
      topicsDir: join(this.current.vaultDir, '30_Outputs', 'topics'),
      dbsSkillsDir: this.current.dbsSkillsDir,
      extraAssetDirs: [...this.current.extraAssetDirs],
      aigc,
      imageGen: {
        enabled: imageGen.enabled,
        provider: imageGen.provider,
        baseUrl: imageGen.baseUrl,
        model: imageGen.model,
        apiKeyEnv: imageGen.apiKeyEnv,
        hasApiKey: Boolean(imageGen.apiKey && imageGen.apiKey.trim() !== ''),
        hasEnvKey,
        defaultAspectRatio: imageGen.defaultAspectRatio,
      },
    }
  }

  private toAigcView(env: NodeJS.ProcessEnv): AigcSettingsView {
    const { aigc } = this.current
    const envName = aigc.apiKeyEnv.trim()
    const hasEnvKey = envName !== '' && typeof env[envName] === 'string' && env[envName]!.trim() !== ''
    return {
      baseUrl: aigc.baseUrl,
      apiKeyEnv: aigc.apiKeyEnv,
      hasApiKey: Boolean(aigc.apiKey && aigc.apiKey.trim() !== ''),
      hasEnvKey,
    }
  }

  resolveImageApiKey(env: NodeJS.ProcessEnv = process.env): string | null {
    const stored = this.current.imageGen.apiKey?.trim()
    if (stored) return stored
    const envName = this.current.imageGen.apiKeyEnv.trim()
    if (envName !== '') {
      const fromEnv = env[envName]?.trim()
      if (fromEnv) return fromEnv
    }
    return null
  }

  resolveAigcApiKey(env: NodeJS.ProcessEnv = process.env): string | null {
    const stored = this.current.aigc.apiKey?.trim()
    if (stored) return stored
    const envName = this.current.aigc.apiKeyEnv.trim()
    if (envName !== '') {
      const fromEnv = env[envName]?.trim()
      if (fromEnv) return fromEnv
    }
    return null
  }

  update(patch: MediaStationSettingsPatch): StoredSettings {
    const next = this.getRaw()
    if (patch.vaultDir !== undefined) {
      if (typeof patch.vaultDir !== 'string' || patch.vaultDir.trim() === '') {
        throw new MediaStationError(400, 'INVALID_SETTINGS', 'vaultDir must be a non-empty string')
      }
      next.vaultDir = patch.vaultDir.trim()
    }
    if (patch.draftsDir !== undefined) {
      if (typeof patch.draftsDir !== 'string' || patch.draftsDir.trim() === '') {
        throw new MediaStationError(400, 'INVALID_SETTINGS', 'draftsDir must be a non-empty string')
      }
      next.draftsDir = patch.draftsDir.trim()
    }
    if (patch.dbsSkillsDir !== undefined) {
      if (typeof patch.dbsSkillsDir !== 'string' || patch.dbsSkillsDir.trim() === '') {
        throw new MediaStationError(400, 'INVALID_SETTINGS', 'dbsSkillsDir must be a non-empty string')
      }
      next.dbsSkillsDir = patch.dbsSkillsDir.trim()
    }
    if (patch.extraAssetDirs !== undefined) {
      if (!Array.isArray(patch.extraAssetDirs) || patch.extraAssetDirs.some((item) => typeof item !== 'string')) {
        throw new MediaStationError(400, 'INVALID_SETTINGS', 'extraAssetDirs must be an array of strings')
      }
      next.extraAssetDirs = patch.extraAssetDirs
        .map((item) => item.trim())
        .filter((item) => item !== '')
    }
    if (patch.aigc !== undefined) {
      if (typeof patch.aigc !== 'object' || patch.aigc === null || Array.isArray(patch.aigc)) {
        throw new MediaStationError(400, 'INVALID_SETTINGS', 'aigc must be an object')
      }
      const aigc = patch.aigc
      if (aigc.baseUrl !== undefined) {
        if (typeof aigc.baseUrl !== 'string') {
          throw new MediaStationError(400, 'INVALID_SETTINGS', 'aigc.baseUrl must be a string')
        }
        const baseUrl = aigc.baseUrl.trim()
        if (baseUrl === '') {
          throw new MediaStationError(400, 'INVALID_SETTINGS', 'aigc.baseUrl must be a non-empty string')
        }
        let parsed: URL
        try {
          parsed = new URL(baseUrl)
        } catch {
          throw new MediaStationError(400, 'INVALID_SETTINGS', 'aigc.baseUrl must be a valid URL')
        }
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
          throw new MediaStationError(400, 'INVALID_SETTINGS', 'aigc.baseUrl must use http or https')
        }
        if (parsed.search !== '' || parsed.hash !== '') {
          throw new MediaStationError(400, 'INVALID_SETTINGS', 'aigc.baseUrl must not include query or hash')
        }
        next.aigc.baseUrl = baseUrl
      }
      if (aigc.apiKeyEnv !== undefined) {
        if (typeof aigc.apiKeyEnv !== 'string') {
          throw new MediaStationError(400, 'INVALID_SETTINGS', 'aigc.apiKeyEnv must be a string')
        }
        next.aigc.apiKeyEnv = aigc.apiKeyEnv.trim()
      }
      if (aigc.apiKey === null) {
        delete next.aigc.apiKey
      } else if (aigc.apiKey !== undefined) {
        if (typeof aigc.apiKey !== 'string') {
          throw new MediaStationError(400, 'INVALID_SETTINGS', 'aigc.apiKey must be a string or null')
        }
        if (aigc.apiKey.trim() !== '') {
          next.aigc.apiKey = aigc.apiKey.trim()
        }
      }
    }
    if (patch.imageGen !== undefined) {
      if (typeof patch.imageGen !== 'object' || patch.imageGen === null || Array.isArray(patch.imageGen)) {
        throw new MediaStationError(400, 'INVALID_SETTINGS', 'imageGen must be an object')
      }
      const img = patch.imageGen
      if (img.enabled !== undefined) {
        if (typeof img.enabled !== 'boolean') {
          throw new MediaStationError(400, 'INVALID_SETTINGS', 'imageGen.enabled must be a boolean')
        }
        next.imageGen.enabled = img.enabled
      }
      if (img.provider !== undefined) {
        if (img.provider !== 'gemini' && img.provider !== 'openai-compatible') {
          throw new MediaStationError(400, 'INVALID_SETTINGS', 'imageGen.provider must be gemini or openai-compatible')
        }
        next.imageGen.provider = img.provider
      }
      if (img.baseUrl !== undefined) {
        if (typeof img.baseUrl !== 'string') {
          throw new MediaStationError(400, 'INVALID_SETTINGS', 'imageGen.baseUrl must be a string')
        }
        next.imageGen.baseUrl = img.baseUrl.trim()
      }
      if (img.model !== undefined) {
        if (typeof img.model !== 'string' || img.model.trim() === '') {
          throw new MediaStationError(400, 'INVALID_SETTINGS', 'imageGen.model must be a non-empty string')
        }
        next.imageGen.model = img.model.trim()
      }
      if (img.apiKeyEnv !== undefined) {
        if (typeof img.apiKeyEnv !== 'string') {
          throw new MediaStationError(400, 'INVALID_SETTINGS', 'imageGen.apiKeyEnv must be a string')
        }
        next.imageGen.apiKeyEnv = img.apiKeyEnv.trim()
      }
      if (img.apiKey === null) {
        delete next.imageGen.apiKey
      } else if (img.apiKey !== undefined) {
        if (typeof img.apiKey !== 'string') {
          throw new MediaStationError(400, 'INVALID_SETTINGS', 'imageGen.apiKey must be a string or null')
        }
        if (img.apiKey.trim() !== '') {
          next.imageGen.apiKey = img.apiKey.trim()
        }
      }
      if (img.defaultAspectRatio !== undefined) {
        if (!VALID_RATIOS.has(img.defaultAspectRatio)) {
          throw new MediaStationError(400, 'INVALID_SETTINGS', 'Invalid defaultAspectRatio')
        }
        next.imageGen.defaultAspectRatio = img.defaultAspectRatio
      }
    }
    this.current = next
    this.persist()
    return this.getRaw()
  }

  private defaultState(): StoredSettings {
    return {
      vaultDir: this.defaults.vaultDir ?? dirname(this.defaults.draftsDir),
      draftsDir: this.defaults.draftsDir,
      dbsSkillsDir: this.defaults.dbsSkillsDir,
      extraAssetDirs: [...this.defaults.extraAssetDirs],
      aigc: {
        baseUrl: DEFAULT_AIGC_BASE_URL,
        apiKeyEnv: DEFAULT_AIGC_API_KEY_ENV,
      },
      imageGen: {
        enabled: false,
        provider: 'gemini',
        baseUrl: DEFAULT_GEMINI_BASE_URL,
        model: DEFAULT_GEMINI_MODEL,
        apiKeyEnv: 'GEMINI_API_KEY',
        defaultAspectRatio: '21:9',
      },
    }
  }

  private load(): StoredSettings {
    const base = this.defaultState()
    if (!existsSync(this.filePath)) return base
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8')) as Partial<StoredSettings>
      return {
        vaultDir: typeof parsed.vaultDir === 'string' && parsed.vaultDir.trim() !== '' ? parsed.vaultDir : base.vaultDir,
        draftsDir: typeof parsed.draftsDir === 'string' && parsed.draftsDir.trim() !== '' ? parsed.draftsDir : base.draftsDir,
        dbsSkillsDir: typeof parsed.dbsSkillsDir === 'string' && parsed.dbsSkillsDir.trim() !== '' ? parsed.dbsSkillsDir : base.dbsSkillsDir,
        extraAssetDirs: Array.isArray(parsed.extraAssetDirs)
          ? parsed.extraAssetDirs.filter((x): x is string => typeof x === 'string' && x.trim() !== '')
          : base.extraAssetDirs,
        aigc: {
          ...base.aigc,
          ...(parsed.aigc ?? {}),
        },
        imageGen: {
          ...base.imageGen,
          ...(parsed.imageGen ?? {}),
        },
      }
    } catch {
      return base
    }
  }

  private persist(): void {
    mkdirSync(dirname(this.filePath), { recursive: true })
    const uniqueSuffix = `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 7)}`
    const tmpPath = `${this.filePath}.${uniqueSuffix}.tmp`
    writeFileSync(tmpPath, `${JSON.stringify(this.current, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    renameSync(tmpPath, this.filePath)
    try {
      chmodSync(this.filePath, 0o600)
    } catch {
    }
  }
}
