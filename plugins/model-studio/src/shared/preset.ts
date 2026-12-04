import type { ThinkingFormat } from '../dialect.ts'

export interface PresetModel {
  readonly id: string
  readonly name: string
  /** Context window in tokens, when the snapshot states one. */
  readonly contextWindow?: number
  /** Output cap in tokens, when the snapshot states one. */
  readonly maxTokens?: number
  readonly input?: readonly ('text' | 'image')[]
  /**
   * Declared reasoning levels, always starting with `off`. Omitted when the
   * snapshot documents no reasoning control for the model, which is also what
   * keeps the `developer` role switch out of play.
   */
  readonly reasoningEfforts?: Readonly<Record<string, string | null>>
  /**
   * Capabilities that belong to this model rather than to the gateway.
   * Only the thinking-token budget lives here today: whether a model accepts a
   * budget is documented per model, so writing it on the route would send the
   * field to models that never take one.
   */
  readonly compat?: {
    readonly supportsThinkingTokenBudget?: boolean
  }
}

export interface PresetCompat {
  /** Dialect to declare; omitted when auto-detection is already right. */
  readonly thinkingFormat?: ThinkingFormat
  readonly supportsThinkingTokenBudget?: boolean
  /** System-prompt role switch; written only when the preset declares reasoning. */
  readonly supportsDeveloperRole?: boolean
}

export interface Preset {
  /** Route id and dictionary key in the provider settings document. */
  readonly id: string
  readonly name: string
  readonly api: 'openai-completions'
  readonly baseURL: string
  /** Credential reference the route reads; no secret is ever written by a preset. */
  readonly apiKeyEnv: string
  readonly doc?: string
  readonly compat: PresetCompat
  readonly models: readonly PresetModel[]
}

export interface PresetCatalog {
  readonly source: string
  readonly license: string
  /** Snapshot timestamp, ISO 8601, as reported when the catalogue was generated. */
  readonly snapshot: string
  readonly skipped: { readonly notOpenAiCompatible: number; readonly unusable: number }
  /** Presets in upstream order. */
  readonly presets: readonly Preset[]
}
