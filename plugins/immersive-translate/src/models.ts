import type { LlmModelInfo, LlmRuntime } from '@deepseek-ai/dsh-llm'
import type {
  ModelView,
  ProviderGroupView,
  ResolutionView,
  SelectionSource,
  SelectionView,
  TranslatePrefs,
} from './shared/api.js'

export async function listCatalog(llm: LlmRuntime, signal?: AbortSignal): Promise<ProviderGroupView[]> {
  const groups: ProviderGroupView[] = []
  for (const provider of llm.listProviders()) {
    signal?.throwIfAborted()
    let models: LlmModelInfo[]
    try {
      models = await llm.listModels(provider.id)
    } catch {
      continue
    }
    const rows: ModelView[] = []
    for (const model of models) {
      signal?.throwIfAborted()
      rows.push({ id: model.id, name: model.name })
    }
    if (rows.length > 0) groups.push({ id: provider.id, name: provider.name, models: rows })
  }
  return groups
}

export function resolveSelection(
  override: SelectionView | undefined,
  sessionSelection: SelectionView | undefined,
  defaultSelection: SelectionView | undefined,
): ResolutionView {
  const candidates: readonly [SelectionSource, SelectionView | undefined][] = [
    ['override', override],
    ['session', sessionSelection],
    ['default', defaultSelection],
  ]
  for (const [source, selection] of candidates) {
    if (selection !== undefined) return { source, selection }
  }
  return { source: null, selection: null }
}

export function overrideOf(prefs: TranslatePrefs): SelectionView | undefined {
  if (prefs.followDefaultModel) return undefined
  if (prefs.provider === undefined || prefs.model === undefined) return undefined
  return { provider: prefs.provider, model: prefs.model }
}

export function selectionOfProjection(value: unknown): SelectionView | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const state = value as Record<string, unknown>
  for (const key of ['next', 'lastUsed'] as const) {
    const candidate = state[key]
    if (typeof candidate !== 'object' || candidate === null) continue
    const record = candidate as Record<string, unknown>
    if (typeof record.provider === 'string' && typeof record.model === 'string') {
      return { provider: record.provider, model: record.model }
    }
  }
  return undefined
}
