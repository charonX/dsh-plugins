import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots'
import type { MappingSetInput, MappingView, ProjectRef } from '../mappings/wire-types.ts'
import type { ConnectionView } from '../connections/wire-types.ts'

export interface MappingsSnapshot {
  readonly status: 'loading' | 'ready' | 'error'
  readonly mappings?: readonly MappingView[]
  readonly projects?: readonly ProjectRef[]
  readonly connections?: readonly ConnectionView[]
  readonly lastError?: string
  readonly busy?: boolean
}

export interface MappingsRemote {
  projectList: () => Promise<{ ok: boolean; value?: { readonly projects: readonly ProjectRef[] }; error?: unknown }>
  mappingList: () => Promise<{ ok: boolean; value?: { readonly mappings: readonly MappingView[] }; error?: unknown }>
  mappingSet: (input: MappingSetInput) => Promise<{ ok: boolean; value?: MappingView; error?: unknown }>
  mappingRemove: (input: { id: string }) => Promise<{ ok: boolean; error?: unknown }>
  connectionList: () => Promise<{ ok: boolean; value?: { readonly connections: readonly ConnectionView[] }; error?: unknown }>
}

export interface MappingsInjected {
  readonly hooks: { readonly mappings: HostObservable<MappingsSnapshot> }
  /** Create or overwrite one mapping; rejects into lastError on failure. */
  readonly onSet: (input: MappingSetInput) => Promise<MappingView | undefined>
  readonly onMappingRemove: (id: string) => Promise<void>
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
      const { lastError: _cleared, ...rest } = snapshot
      publish({ ...rest, busy: true })
      try {
        const result = await deps.set(input)
        if (!result.ok) {
          publish({ ...snapshot, busy: false, lastError: errorText(result.error) })
          return undefined
        }
        await read()
        return result.value
      } catch (error) {
        publish({ ...snapshot, busy: false, lastError: errorText(error) })
        return undefined
      } finally {
        publish({ ...snapshot, busy: false })
      }
    },
    async onMappingRemove(id) {
      publish({ ...snapshot, busy: true })
      try {
        await deps.remove({ id })
        await read()
      } catch {
      } finally {
        publish({ ...snapshot, busy: false })
      }
    },
    onMappingsRetry: invalidate,
  }
}
