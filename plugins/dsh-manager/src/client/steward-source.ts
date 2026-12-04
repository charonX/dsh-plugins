import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots'
import type { StewardPromptView, StewardStatusView } from '../evals/wire-types.ts'

export interface StewardSnapshot {
  readonly status: 'loading' | 'ready' | 'error'
  readonly steward?: StewardStatusView
}

export interface StewardDependencies {
  readonly status: () => Promise<{ ok: boolean; value?: StewardStatusView; error?: unknown }>
  readonly readPrompt?: (promptId: string) => Promise<{ ok: boolean; value?: { readonly prompt?: StewardPromptView } | undefined }>
  readonly resume?: () => Promise<{ ok: boolean; value?: StewardStatusView }>
  /** Poll cadence in millis; 0 disables. */
  readonly pollMs?: number
}

export interface StewardInjected {
  readonly hooks: { readonly steward: HostObservable<StewardSnapshot> }
  readonly onStewardRetry: () => void
  readonly onStewardPrompt?: (promptId: string) => Promise<StewardPromptView | undefined>
  readonly onStewardResume?: () => void
}

export function createStewardSource(deps: StewardDependencies): StewardInjected {
  let snapshot: StewardSnapshot = { status: 'loading' }
  const listeners = new Set<() => void>()
  let disposers: readonly (() => void)[] = []
  const publish = (next: StewardSnapshot): void => {
    snapshot = next
    for (const listener of listeners) listener()
  }
  const read = async (): Promise<void> => {
    let steward: StewardStatusView | undefined
    try {
      const result = await deps.status()
      steward = result.ok ? result.value : undefined
    } catch {
      steward = undefined
    }
    if (steward === undefined) {
      publish({ status: 'error' })
      return
    }
    publish({ status: 'ready', steward })
  }
  const subscribe = (): void => {
    const handles: (() => void)[] = []
    if (deps.pollMs !== undefined && deps.pollMs > 0) {
      const timer = setInterval(() => { void read() }, deps.pollMs)
      handles.push(() => { clearInterval(timer) })
    }
    disposers = handles
    void read()
  }
  return {
    hooks: {
      steward: {
        getSnapshot: () => snapshot,
        subscribe(listener) {
          listeners.add(listener)
          if (listeners.size === 1) subscribe()
          return () => {
            listeners.delete(listener)
            if (listeners.size !== 0) return
            for (const dispose of disposers) dispose()
            disposers = []
          }
        },
      },
    },
    onStewardRetry: () => { void read() },
    ...(deps.resume === undefined ? {} : {
      onStewardResume: (): void => {
        void deps.resume!()
          .then((result) => {
            if (result.ok && result.value !== undefined) publish({ status: 'ready', steward: result.value })
            else void read()
          })
          .catch(() => { void read() })
      },
    }),
    ...(deps.readPrompt === undefined ? {} : {
      onStewardPrompt: async (promptId: string): Promise<StewardPromptView | undefined> => {
        const result = await deps.readPrompt!(promptId)
        return result.ok ? result.value?.prompt : undefined
      },
    }),
  }
}
