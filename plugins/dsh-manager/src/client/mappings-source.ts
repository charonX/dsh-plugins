import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots'
import type { MappingSetInput, MappingView, ProjectRef } from '../mappings/wire-types.ts'
import type { ConnectionView } from '../connections/wire-types.ts'

export interface MappingsSnapshot {
  readonly status: 'loading' | 'ready' | 'error'
  readonly mappings?: readonly MappingView[]
  readonly projects?: readonly ProjectRef[]
  readonly connections?: readonly ConnectionView[]
  readonly busy?: boolean
}

export interface MappingsRemote {
  projectList: () => Promise<{ ok: boolean; value?: { readonly projects: readonly ProjectRef[] }; error?: unknown }>
  mappingList: () => Promise<{ ok: boolean; value?: { readonly mappings: readonly MappingView[] }; error?: unknown }>
  mappingSet: (input: MappingSetInput) => Promise<{ ok: boolean; value?: MappingView; error?: unknown }>
  mappingRemove: (input: { id: string }) => Promise<{ ok: boolean; error?: unknown }>
  connectionList: () => Promise<{ ok: boolean; value?: { readonly connections: readonly ConnectionView[] }; error?: unknown }>
}

export type MappingSetResult =
  | { readonly ok: true; readonly mapping: MappingView }
  | { readonly ok: false; readonly error: string }

export type MappingRemoveResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: string }

export interface MappingsInjected {
  readonly hooks: { readonly mappings: HostObservable<MappingsSnapshot> }
  /** Create or overwrite one mapping; a failure is returned to the caller. */
  readonly onSet: (input: MappingSetInput) => Promise<MappingSetResult>
  readonly onMappingRemove: (id: string) => Promise<MappingRemoveResult>
  readonly onMappingsRetry: () => void
}

function errorText(error: unknown): string {
  if (error !== null && typeof error === 'object') {
    const record = error as { code?: unknown; message?: unknown }
    if (typeof record.code === 'string') return record.code
    if (typeof record.message === 'string') return record.message
  }
  return 'unknown'
}

export function createMappingsSource(deps: {
  projects: MappingsRemote['projectList']
  mappings: MappingsRemote['mappingList']
  connections: MappingsRemote['connectionList']
  set: MappingsRemote['mappingSet']
  remove: MappingsRemote['mappingRemove']
  subscribeReset: (listener: () => void) => () => void
}): MappingsInjected {
  let snapshot: MappingsSnapshot = { status: 'loading' }
  const listeners = new Set<() => void>()
  let disposers: readonly (() => void)[] = []
  const publish = (next: MappingsSnapshot): void => {
    snapshot = next
    for (const listener of listeners) listener()
  }
  const read = async (): Promise<void> => {
    let mappings: readonly MappingView[] | undefined
    let projects: readonly ProjectRef[] | undefined
    let connections: readonly ConnectionView[] | undefined
    try {
      const [mappingResult, projectResult, connectionResult] = await Promise.all([
        deps.mappings(), deps.projects(), deps.connections(),
      ])
      mappings = mappingResult.ok ? mappingResult.value?.mappings : undefined
      projects = projectResult.ok ? projectResult.value?.projects : undefined
      connections = connectionResult.ok ? connectionResult.value?.connections : undefined
    } catch {
    }
    if (mappings === undefined || projects === undefined || connections === undefined) {
      publish({
        status: 'error',
        ...(snapshot.mappings === undefined ? {} : { mappings: snapshot.mappings }),
        ...(snapshot.projects === undefined ? {} : { projects: snapshot.projects }),
        ...(snapshot.connections === undefined ? {} : { connections: snapshot.connections }),
      })
      return
    }
    publish({ status: 'ready', mappings, projects, connections, ...(snapshot.busy === undefined ? {} : { busy: snapshot.busy }) })
  }
  const invalidate = (): void => { void read() }
  return {
    hooks: {
      mappings: {
        getSnapshot: () => snapshot,
        subscribe(listener) {
          listeners.add(listener)
          if (listeners.size === 1) {
            disposers = [deps.subscribeReset(invalidate)]
            invalidate()
          }
          return () => {
            listeners.delete(listener)
            if (listeners.size !== 0) return
            for (const dispose of disposers) dispose()
            disposers = []
          }
        },
      },
    },
    async onSet(input) {
      publish({ ...snapshot, busy: true })
      try {
        const result = await deps.set(input)
        if (!result.ok || result.value === undefined) {
          return { ok: false, error: errorText(result.error) }
        }
        await read()
        return { ok: true, mapping: result.value }
      } catch (error) {
        return { ok: false, error: errorText(error) }
      } finally {
        publish({ ...snapshot, busy: false })
      }
    },
    async onMappingRemove(id) {
      publish({ ...snapshot, busy: true })
      try {
        const result = await deps.remove({ id })
        if (!result.ok) return { ok: false, error: errorText(result.error) }
        await read()
        return { ok: true }
      } catch (error) {
        return { ok: false, error: errorText(error) }
      } finally {
        publish({ ...snapshot, busy: false })
      }
    },
    onMappingsRetry: invalidate,
  }
}
