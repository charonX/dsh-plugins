import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { submitKeyOf, type TranslatePrefs } from './shared/api.js'

export interface Logger {
  warn: (message: string) => void
  info?: (message: string) => void
}

/** Durable preference store; reads are synchronous from an in-memory copy. */
export class PrefsStore {
  private current: TranslatePrefs

  constructor(
    private readonly path: string,
    private readonly logger: Logger,
    private readonly defaults: TranslatePrefs,
  ) {
    this.current = this.load()
  }

  /**
   * @returns the current preferences, never mutated in place.
   */
  read(): TranslatePrefs {
    return this.current
  }

  update(patch: Partial<TranslatePrefs>): TranslatePrefs {
    const next = normalize({ ...this.current, ...patch }, this.defaults)
    this.current = next
    try {
      mkdirSync(dirname(this.path), { recursive: true })
      const temporary = `${this.path}.tmp`
      writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
      renameSync(temporary, this.path)
    } catch (error) {
      this.logger.warn(`immersive-translate: cannot write preferences: ${messageOf(error)}`)
    }
    return next
  }

  private load(): TranslatePrefs {
    try {
      const raw: unknown = JSON.parse(readFileSync(this.path, 'utf8'))
      return normalize(raw, this.defaults)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.logger.warn(`immersive-translate: cannot read preferences: ${messageOf(error)}`)
      }
      return this.defaults
    }
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Accept only well-shaped fields, falling back to the deployment defaults.
 * @param value - parsed file content or a merged patch.
 * @param defaults - values used for every absent or invalid field.
 * @returns a complete preference set.
 */
export function normalize(value: unknown, defaults: TranslatePrefs): TranslatePrefs {
  if (typeof value !== 'object' || value === null) return defaults
  const source = value as Record<string, unknown>
  const targetLanguage = nonEmpty(source.targetLanguage) ?? defaults.targetLanguage
  const followDefaultModel = typeof source.followDefaultModel === 'boolean'
    ? source.followDefaultModel
    : defaults.followDefaultModel
  const submitKey = submitKeyOf(source.submitKey) ?? defaults.submitKey
  const provider = nonEmpty(source.provider)
  const model = nonEmpty(source.model)
  const customPrompt = nonEmpty(source.customPrompt)
  return {
    targetLanguage,
    followDefaultModel,
    submitKey,
    ...provider === undefined ? {} : { provider },
    ...model === undefined ? {} : { model },
    ...customPrompt === undefined ? {} : { customPrompt },
  }
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}
