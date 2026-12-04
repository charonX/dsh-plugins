import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots'
import type { ConnectionView } from '../connections/wire-types.ts'
import type { DecisionAction, EvalListInput, EvalRecordView, IntakeView } from '../evals/wire-types.ts'

export interface EvalsSnapshot {
  readonly status: 'loading' | 'ready' | 'error'
  /** The eval records matching the filters, newest first. */
  readonly evals?: readonly EvalRecordView[]
  /** Tickets minted outside an eval turn (direct mints, follow-ups). */
  readonly intakes?: readonly IntakeView[]
  readonly connections?: readonly ConnectionView[]
  readonly action?: DecisionAction
  readonly connectionId?: string
}

export interface EvalsRemote {
  intakeList: () => Promise<{ ok: boolean; value?: { readonly intakes: readonly IntakeView[] }; error?: unknown }>
  evalList: (input: EvalListInput) => Promise<{ ok: boolean; value?: { readonly evals: readonly EvalRecordView[] }; error?: unknown }>
  connectionList: () => Promise<{ ok: boolean; value?: { readonly connections: readonly ConnectionView[] }; error?: unknown }>
}

export interface EvalsInjected {
  readonly hooks: { readonly evals: HostObservable<EvalsSnapshot> }
  /** Change one filter (pass `undefined` to clear it) and re-read. */
  readonly onEvalFilter: (input: EvalListInput) => void
  readonly onEvalsRetry: () => void
}

export function createEvalsSource(deps: {
  list: EvalsRemote['evalList']
  intakes: EvalsRemote['intakeList']
  connections: EvalsRemote['connectionList']
  subscribeReset: (listener: () => void) => () => void
  pollMs?: number
}): EvalsInjected {
  let snapshot: EvalsSnapshot = { status: 'loading' }
  const listeners = new Set<() => void>()
  let disposers: readonly (() => void)[] = []
  let epoch = 0
  let action: DecisionAction | undefined
  let connectionId: string | undefined
  const publish = (next: EvalsSnapshot): void => {
    snapshot = next
    for (const listener of listeners) listener()
  }
  const read = async (current: number): Promise<void> => {
    let evals: readonly EvalRecordView[] | undefined
    let connections: readonly ConnectionView[] | undefined
    let intakes: readonly IntakeView[] | undefined
    try {
      const [listResult, connectionResult, intakeResult] = await Promise.all([
        deps.list({ ...(action === undefined ? {} : { action }), ...(connectionId === undefined ? {} : { connectionId }) }),
        deps.connections(),
        deps.intakes(),
      ])
      evals = listResult.ok ? listResult.value?.evals : undefined
      connections = connectionResult.ok ? connectionResult.value?.connections : undefined
      intakes = intakeResult.ok ? intakeResult.value?.intakes : undefined
    } catch {
    }
    if (current !== epoch) return
    if (evals === undefined || connections === undefined) {
      publish({
        status: 'error',
        ...(snapshot.evals === undefined ? {} : { evals: snapshot.evals }),
        ...(snapshot.connections === undefined ? {} : { connections: snapshot.connections }),
        ...(snapshot.intakes === undefined ? {} : { intakes: snapshot.intakes }),
        ...(action === undefined ? {} : { action }),
        ...(connectionId === undefined ? {} : { connectionId }),
      })
      return
    }
    publish({
      status: 'ready',
      evals,
      connections,
      ...(intakes === undefined ? {} : { intakes }),
      ...(action === undefined ? {} : { action }),
      ...(connectionId === undefined ? {} : { connectionId }),
    })
  }
  const refresh = (): Promise<void> => read(++epoch)
  const invalidate = (): void => { void refresh() }
  return {
    hooks: {
      evals: {
        getSnapshot: () => snapshot,
        subscribe(listener) {
          listeners.add(listener)
          if (listeners.size === 1) {
            const handles: (() => void)[] = [deps.subscribeReset(invalidate)]
            if (deps.pollMs !== undefined && deps.pollMs > 0) {
              const timer = setInterval(invalidate, deps.pollMs)
              handles.push(() => { clearInterval(timer) })
            }
            disposers = handles
            invalidate()
          }
          return () => {
            listeners.delete(listener)
            if (listeners.size !== 0) return
            for (const dispose of disposers) dispose()
            disposers = []
            epoch++
          }
        },
      },
    },
    onEvalFilter(input) {
      action = input.action
      connectionId = input.connectionId
      invalidate()
    },
    onEvalsRetry: () => { void refresh() },
  }
}
