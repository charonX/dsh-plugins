import { createTypertRemoteInfo } from '@deepseek-ai/dsh-typert-protocol/remote-info'
import type { RemoteResult } from '@deepseek-ai/dsh-api-remotes/client'
import { z } from 'zod'
import type {
  CoreMemoryView,
  DispatchView,
  MainSessionView,
  StewardStatusView,
} from './wire-types.ts'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertRemoteNamespaceDshManager {
    status: () => Promise<RemoteResult<StewardStatusView>>
    ensureMainSession: () => Promise<RemoteResult<MainSessionView>>
    listDispatches: () => Promise<RemoteResult<{ readonly dispatches: readonly DispatchView[] }>>
    readCoreMemory: () => Promise<RemoteResult<CoreMemoryView>>
  }

  interface TypertRemoteNamespaceMap {
    dshManager: TypertRemoteNamespaceDshManager
  }
}

export const TYPERT_REMOTE = createTypertRemoteInfo(
  {
    package: '@charonx/dsh-manager',
    methods: {
      'dshManager/status': {
        service: 'dshManagerSteward',
        invocation: { kind: 'direct' },
        parameters: [],
        result: {
          mode: 'strict',
          typeSymbol: 'StewardStatusView',
          create: () => z.any(),
          decode: value => value as StewardStatusView,
        },
      },
      'dshManager/ensureMainSession': {
        service: 'dshManagerSteward',
        invocation: { kind: 'direct' },
        parameters: [],
        result: {
          mode: 'strict',
          typeSymbol: 'MainSessionView',
          create: () => z.any(),
          decode: value => value as MainSessionView,
        },
      },
      'dshManager/listDispatches': {
        service: 'dshManagerSteward',
        invocation: { kind: 'direct' },
        parameters: [],
        result: {
          mode: 'strict',
          typeSymbol: 'DispatchListResult',
          create: () => z.any(),
          decode: value => value as { readonly dispatches: readonly DispatchView[] },
        },
      },
      'dshManager/readCoreMemory': {
        service: 'dshManagerSteward',
        invocation: { kind: 'direct' },
        parameters: [],
        result: {
          mode: 'strict',
          typeSymbol: 'CoreMemoryView',
          create: () => z.any(),
          decode: value => value as CoreMemoryView,
        },
      },
    },
  },
  z,
)

export default TYPERT_REMOTE
