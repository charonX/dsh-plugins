import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots'
import type { SessionGuardView, UiSettingsView } from '../settings/wire-types.ts'

export interface UiSettingsSnapshot {
  readonly status: 'loading' | 'ready' | 'error'
  readonly settings?: UiSettingsView
}

export interface UiSettingsDependencies {
  readonly read: () => Promise<{ ok: boolean; value?: { readonly settings: UiSettingsView }; error?: unknown }>
  readonly save: (input: { title?: string; evalBatchSize?: number; sessionGuard?: SessionGuardView }) => Promise<{ ok: boolean; value?: { readonly settings: UiSettingsView }; error?: unknown }>
  readonly onTitleApplied: (title: string | undefined) => void
}

export interface UiSettingsInjected {
  readonly hooks: { readonly uiSettings: HostObservable<UiSettingsSnapshot> }
  readonly onTitleSave: (title: string) => Promise<boolean>
  readonly onEvalBatchSizeSave: (evalBatchSize: number) => Promise<boolean>
  readonly onSessionGuardSave: (guard: SessionGuardView) => Promise<boolean>
  readonly onUiSettingsRetry: () => void
}

export function createUiSettingsSource(deps: UiSettingsDependencies): UiSettingsInjected {
  let snapshot: UiSettingsSnapshot = { status: 'loading' }
  const listeners = new Set<() => void>()
  const publish = (next: UiSettingsSnapshot): void => {
    snapshot = next
    for (const listener of listeners) listener()
  }
  const read = async (): Promise<void> => {
    let settings: UiSettingsView | undefined
    try {
      const result = await deps.read()
      settings = result.ok ? result.value?.settings : undefined
    } catch {
      settings = undefined
    }
    if (settings === undefined) {
      publish({ status: 'error' })
      return
    }
    deps.onTitleApplied(settings.title)
    publish({ status: 'ready', settings })
  }
  return {
    hooks: {
      uiSettings: {
        getSnapshot: () => snapshot,
        subscribe(listener) {
          listeners.add(listener)
          if (listeners.size === 1) void read()
          return () => {
            listeners.delete(listener)
          }
        },
      },
    },
    async onTitleSave(title) {
      const trimmed = title.trim()
      try {
        const result = await deps.save(trimmed === '' ? { title: '' } : { title: trimmed })
        if (!result.ok) return false
        const applied = result.value?.settings.title
        deps.onTitleApplied(applied)
        publish({ status: 'ready', settings: result.value?.settings ?? {} })
        return true
      } catch {
        return false
      }
    },
    async onEvalBatchSizeSave(evalBatchSize) {
      if (!Number.isInteger(evalBatchSize) || evalBatchSize < 1 || evalBatchSize > 50) return false
      try {
        const result = await deps.save({ evalBatchSize })
        if (!result.ok) return false
        publish({ status: 'ready', settings: result.value?.settings ?? {} })
        return true
      } catch {
        return false
      }
    },
    async onSessionGuardSave(guard) {
      const inRange = (value: number, min: number, max: number): boolean => Number.isInteger(value) && value >= min && value <= max
      if (!inRange(guard.maxAttempts, 1, 10)
        || !inRange(guard.perKindPerHour, 5, 600)
        || !inRange(guard.globalPerHour, 20, 3000)
        || (guard.onRateBreach !== 'pause' && guard.onRateBreach !== 'refuse')) {
        return false
      }
      try {
        const result = await deps.save({ sessionGuard: guard })
        if (!result.ok) return false
        publish({ status: 'ready', settings: result.value?.settings ?? {} })
        return true
      } catch {
        return false
      }
    },
    onUiSettingsRetry: () => { void read() },
  }
}
