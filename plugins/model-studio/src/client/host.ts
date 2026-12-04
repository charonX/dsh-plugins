import type { Context } from '@deepseek-ai/cordis'
import type { Preset } from '../shared/preset.ts'
import { modelRoutesOf, type ModelRouteView } from './model-view.ts'
import { presetConflict, presetOps, type PathOp } from './ops.ts'
import type { CompatSaveResult, PresetApplyResult } from './results.ts'

export interface NamespaceView {
  readonly ns: string
  readonly value: unknown
  readonly revision: number
}

interface DescribeView {
  readonly writable: boolean
  readonly namespaces: readonly NamespaceView[]
}

interface DescribeFace {
  getSnapshot(): { readonly status: 'idle' | 'loading' | 'ready'; readonly view: DescribeView | undefined }
  subscribe(listener: () => void): () => void
  ensure(): Promise<void>
}

interface DirectoryRow {
  readonly provider: string
  readonly settingsNs: string
  readonly settingsPath?: readonly string[]
}

interface RemoteAnswer<T> {
  readonly ok: boolean
  readonly value?: T
  readonly error?: { readonly message: string }
}

interface ConfigFormLike {
  mutate(ops: readonly PathOp[], expectedRevision?: number): Promise<boolean>
}

interface ConfigFormsLike {
  describe?(): DescribeFace
  get?(ns: string): ConfigFormLike
}

export interface DirectorySnapshot {
  /** Every route id the Models page knows: shipped catalog entries and stored profiles. */
  readonly routeIds: ReadonlySet<string>
  readonly piAiNamespace: string | undefined
  readonly routePrefix: readonly string[]
  readonly writable: boolean
  /**
   * Whether the provider directory answered too, so route-id conflicts are
   * checked against shipped catalog routes as well as stored profiles.
   */
  readonly complete: boolean
}

export interface ModelPageSnapshot {
  readonly available: boolean
  readonly writable: boolean
  /** Revision the next write must be fenced with. */
  readonly revision: number | undefined
  readonly namespace: string | undefined
  readonly routes: readonly ModelRouteView[]
}

export interface CompatSnapshot {
  readonly available: boolean
  readonly writable: boolean
  readonly stored: unknown
  /** Revision the next write must be fenced with. */
  readonly revision: number | undefined
}

export interface HostFace {
  readDirectory(): Promise<DirectorySnapshot>
  applyPreset(preset: Preset): Promise<PresetApplyResult>
  readModels(): Promise<ModelPageSnapshot>
  readCompat(namespace: string, routePath: readonly string[]): Promise<CompatSnapshot>
  writeCompat(namespace: string, ops: readonly PathOp[], revision: number | undefined): Promise<CompatSaveResult>
  watchSettings(listener: () => void): () => void
}

const FALLBACK_NAMESPACE = 'llm-pi-ai'

/** Root path pi-ai profiles live under. */
const ROUTE_PREFIX: readonly string[] = ['providers']

function field(source: unknown, key: string): unknown {
  return typeof source === 'object' && source !== null ? (source as Record<string, unknown>)[key] : undefined
}

/**
 * Read a service through the context's inject-free accessor.
 *
 * Property access (`ctx.someService`) is guarded by the cordis inject rules, so
 * a plugin that keeps its dependency list minimal reads services this way and
 * degrades per surface when one is missing.
 * @param ctx - browser-side plugin context.
 * @param name - service name.
 * @returns the service, or undefined when this composition does not provide it.
 */
function service<T>(ctx: Context, name: string): T | undefined {
  const read = (ctx as unknown as { get?: (name: string) => unknown }).get
  if (typeof read === 'function') {
    try {
      const value = read.call(ctx, name)
      if (value !== undefined) return value as T
    } catch {
    }
  }
  try {
    return (ctx as unknown as Record<string, T | undefined>)[name]
  } catch {
    // Property access without a declared inject throws by design.
    return undefined
  }
}

/**
 * Pick the namespace that owns provider profiles from a describe view.
 * A pi-ai entry is the one whose value carries a `providers` dictionary; no
 * other settings namespace has that shape.
 * @param namespaces - served namespaces.
 * @returns the owning namespace, when one is present and non-empty.
 */
export function providerNamespaceOf(namespaces: readonly NamespaceView[]): string | undefined {
  return namespaces.find((entry) => {
    const providers = field(entry.value, 'providers')
    return typeof providers === 'object' && providers !== null && !Array.isArray(providers)
  })?.ns
}

export function createHostFace(ctx: Context): HostFace {
  const forms = (): ConfigFormsLike | undefined => service<ConfigFormsLike>(ctx, 'configForms')

  const describe = (): DescribeFace | undefined => forms()?.describe?.()

  const formFor = (namespace: string): ConfigFormLike | undefined => forms()?.get?.(namespace)

  const view = async (): Promise<DescribeView | undefined> => {
    const face = describe()
    if (face === undefined) return undefined
    const held = face.getSnapshot()
    if (held.view !== undefined) return held.view
    try {
      await face.ensure()
    } catch {
      return undefined
    }
    return face.getSnapshot().view
  }

  const namespaceViewOf = (held: DescribeView | undefined, namespace: string | undefined): NamespaceView | undefined =>
    namespace === undefined ? undefined : held?.namespaces.find(entry => entry.ns === namespace)

  /**
   * Route ids and the provider namespace.
   *
   * Never rejects: the directory is the Remote's provider topology, and reading
   * it can fail (namespace not mounted, transport down). A failure only means
   * the preset conflict check cannot see shipped catalog routes, which the
   * caller surfaces instead of blanking the page.
   */
  const readDirectory = async (): Promise<DirectorySnapshot> => {
    const routeIds = new Set<string>()
    let piAiNamespace: string | undefined
    let writable = false
    try {
      const held = await view()
      writable = held?.writable === true
      piAiNamespace = providerNamespaceOf(held?.namespaces ?? [])
      const stored = field(namespaceViewOf(held, piAiNamespace)?.value, 'providers')
      if (typeof stored === 'object' && stored !== null) {
        for (const id of Object.keys(stored)) routeIds.add(id)
      }
    } catch (failure) {
      console.warn('model-studio: settings mirror read failed', failure)
    }
    let complete = false
    try {
      // Read the namespace service by its service key: a dotted property walk
      // (`ctx.remote.llm`) is guarded by the inject rules and can throw.
      const llm = service<{ listConfigurableProviders?: () => Promise<RemoteAnswer<DirectoryRow[]>> }>(ctx, 'remote.llm')
      const answer = await llm?.listConfigurableProviders?.()
      if (answer?.ok === true) {
        const rows = answer.value ?? []
        for (const row of rows) routeIds.add(row.provider)
        piAiNamespace ??= rows.find(row => (row.settingsPath ?? [])[0] === ROUTE_PREFIX[0])?.settingsNs
        complete = true
      }
    } catch (failure) {
      console.warn('model-studio: provider directory read failed', failure)
    }
    return { routeIds, piAiNamespace, routePrefix: ROUTE_PREFIX, writable, complete }
  }

  const applyPreset = async (preset: Preset): Promise<PresetApplyResult> => {
    const directory = await readDirectory()
    if (presetConflict(preset, directory.routeIds) !== undefined) return { kind: 'exists' }
    const namespace = directory.piAiNamespace
    if (namespace === undefined) return { kind: 'refused', message: 'no provider namespace is served' }
    const form = formFor(namespace)
    if (form === undefined) return { kind: 'refused', message: 'the settings form is unavailable' }
    if (!directory.writable) return { kind: 'readonly' }
    const written = await form.mutate(presetOps(preset, [...directory.routePrefix, preset.id]), undefined)
    return written ? { kind: 'written' } : { kind: 'refused', message: 'the settings write was refused' }
  }

  const readModels = async (): Promise<ModelPageSnapshot> => {
    const held = await view()
    const namespace = providerNamespaceOf(held?.namespaces ?? [])
    const entry = namespaceViewOf(held, namespace)
    return {
      available: entry !== undefined,
      writable: held?.writable === true,
      revision: entry?.revision,
      namespace,
      routes: modelRoutesOf(entry?.value, ROUTE_PREFIX),
    }
  }

  const readCompat = async (namespace: string, routePath: readonly string[]): Promise<CompatSnapshot> => {
    const held = await view()
    const entry = namespaceViewOf(held, namespace)
    if (entry === undefined) return { available: false, writable: false, stored: undefined, revision: undefined }
    let node: unknown = entry.value
    for (const segment of [...routePath, 'compat']) node = field(node, segment)
    return {
      available: true,
      writable: held?.writable === true,
      stored: node,
      revision: entry.revision,
    }
  }

  const writeCompat = async (
    namespace: string,
    ops: readonly PathOp[],
    revision: number | undefined,
  ): Promise<CompatSaveResult> => {
    const form = formFor(namespace)
    if (form === undefined) return { kind: 'refused', message: 'the settings form is unavailable' }
    const written = await form.mutate(ops, revision)
    return written ? { kind: 'saved' } : { kind: 'refused', message: 'the settings write was refused' }
  }

  const watchSettings = (listener: () => void): (() => void) => describe()?.subscribe(listener) ?? (() => {})

  return { readDirectory, applyPreset, readModels, readCompat, writeCompat, watchSettings }
}
