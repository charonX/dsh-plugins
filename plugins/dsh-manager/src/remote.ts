import { createTypertRemoteInfo } from '@deepseek-ai/dsh-typert-protocol/remote-info'
import type { RemoteResult } from '@deepseek-ai/dsh-api-remotes/client'
import { z } from 'zod'
import {
  botModelOverrideSchema,
  MEMORY_MODES,
  type BotModelOverride,
  type BotView,
  type CoreMemoryView,
  type DispatchView,
  type MainSessionView,
  type MemoryMode,
  type SessionCandidateView,
  type StewardStatusView,
} from './wire-types.ts'

export const setMainSessionInputSchema = z.object({
  sessionId: z.string().nullable().optional(),
})

export const botIdInputSchema = z.object({
  botId: z.string().min(1),
})

export const botScopeInputSchema = z.object({
  botId: z.string().min(1).optional(),
})

export const setBotSessionInputSchema = z.object({
  botId: z.string().min(1),
  sessionId: z.string().nullable().optional(),
})

export const createBotInputSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().min(1),
  cwd: z.string().optional(),
  persona: z.string().optional(),
  enabled: z.boolean().optional(),
  memoryMode: z.enum(MEMORY_MODES).optional(),
  enableDispatch: z.boolean().optional(),
  modelOverride: botModelOverrideSchema.nullable().optional(),
})

export const updateBotInputSchema = z.object({
  botId: z.string().min(1),
  name: z.string().min(1).optional(),
  enabled: z.boolean().optional(),
  persona: z.string().optional(),
  cwd: z.string().optional(),
  memoryMode: z.enum(MEMORY_MODES).optional(),
  enableDispatch: z.boolean().optional(),
  modelOverride: botModelOverrideSchema.nullable().optional(),
})

export interface CreateBotInput {
  readonly id?: string
  readonly name: string
  readonly cwd?: string
  readonly persona?: string
  readonly enabled?: boolean
  readonly memoryMode?: MemoryMode
  readonly enableDispatch?: boolean
  readonly modelOverride?: BotModelOverride | null
}

export interface UpdateBotInput {
  readonly botId: string
  readonly name?: string
  readonly enabled?: boolean
  readonly persona?: string
  readonly cwd?: string
  readonly memoryMode?: MemoryMode
  readonly enableDispatch?: boolean
  readonly modelOverride?: BotModelOverride | null
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertRemoteNamespaceDshManager {
    status: () => Promise<RemoteResult<StewardStatusView>>
    listBots: () => Promise<RemoteResult<{ readonly bots: readonly BotView[] }>>
    createBot: (input: CreateBotInput) => Promise<RemoteResult<BotView>>
    updateBot: (input: UpdateBotInput) => Promise<RemoteResult<BotView>>
    deleteBot: (input: { readonly botId: string }) => Promise<RemoteResult<{ readonly deleted: boolean; readonly botId: string }>>
    ensureBotSession: (input: { readonly botId: string }) => Promise<RemoteResult<BotView>>
    setBotSession: (input: { readonly botId: string; readonly sessionId?: string | null }) => Promise<RemoteResult<{ readonly bot?: BotView }>>
    ensureMainSession: () => Promise<RemoteResult<MainSessionView>>
    listDispatches: (input?: { readonly botId?: string }) => Promise<RemoteResult<{ readonly dispatches: readonly DispatchView[] }>>
    listSessions: () => Promise<RemoteResult<{ readonly sessions: readonly SessionCandidateView[] }>>
    setMainSession: (
      input: { readonly sessionId?: string | null },
    ) => Promise<RemoteResult<{ readonly main?: MainSessionView }>>
    readCoreMemory: (input?: { readonly botId?: string }) => Promise<RemoteResult<CoreMemoryView>>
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
      'dshManager/listBots': {
        service: 'dshManagerSteward',
        invocation: { kind: 'direct' },
        parameters: [],
        result: {
          mode: 'strict',
          typeSymbol: 'BotListResult',
          create: () => z.any(),
          decode: value => value as { readonly bots: readonly BotView[] },
        },
      },
      'dshManager/createBot': {
        service: 'dshManagerSteward',
        invocation: { kind: 'direct' },
        parameters: [{
          name: 'input',
          source: 'json',
          codec: {
            mode: 'strict',
            typeSymbol: 'CreateBotInput',
            create: () => createBotInputSchema,
          },
          strictCodec: {
            mode: 'strict',
            typeSymbol: 'CreateBotInput',
            create: () => createBotInputSchema,
          },
        }],
        result: {
          mode: 'strict',
          typeSymbol: 'BotView',
          create: () => z.any(),
          decode: value => value as BotView,
        },
      },
      'dshManager/updateBot': {
        service: 'dshManagerSteward',
        invocation: { kind: 'direct' },
        parameters: [{
          name: 'input',
          source: 'json',
          codec: {
            mode: 'strict',
            typeSymbol: 'UpdateBotInput',
            create: () => updateBotInputSchema,
          },
          strictCodec: {
            mode: 'strict',
            typeSymbol: 'UpdateBotInput',
            create: () => updateBotInputSchema,
          },
        }],
        result: {
          mode: 'strict',
          typeSymbol: 'BotView',
          create: () => z.any(),
          decode: value => value as BotView,
        },
      },
      'dshManager/deleteBot': {
        service: 'dshManagerSteward',
        invocation: { kind: 'direct' },
        parameters: [{
          name: 'input',
          source: 'json',
          codec: {
            mode: 'strict',
            typeSymbol: 'DeleteBotInput',
            create: () => botIdInputSchema,
          },
          strictCodec: {
            mode: 'strict',
            typeSymbol: 'DeleteBotInput',
            create: () => botIdInputSchema,
          },
        }],
        result: {
          mode: 'strict',
          typeSymbol: 'DeleteBotResult',
          create: () => z.any(),
          decode: value => value as { readonly deleted: boolean; readonly botId: string },
        },
      },
      'dshManager/ensureBotSession': {
        service: 'dshManagerSteward',
        invocation: { kind: 'direct' },
        parameters: [{
          name: 'input',
          source: 'json',
          codec: {
            mode: 'strict',
            typeSymbol: 'EnsureBotSessionInput',
            create: () => botIdInputSchema,
          },
          strictCodec: {
            mode: 'strict',
            typeSymbol: 'EnsureBotSessionInput',
            create: () => botIdInputSchema,
          },
        }],
        result: {
          mode: 'strict',
          typeSymbol: 'BotView',
          create: () => z.any(),
          decode: value => value as BotView,
        },
      },
      'dshManager/setBotSession': {
        service: 'dshManagerSteward',
        invocation: { kind: 'direct' },
        parameters: [{
          name: 'input',
          source: 'json',
          codec: {
            mode: 'strict',
            typeSymbol: 'SetBotSessionInput',
            create: () => setBotSessionInputSchema,
          },
          strictCodec: {
            mode: 'strict',
            typeSymbol: 'SetBotSessionInput',
            create: () => setBotSessionInputSchema,
          },
        }],
        result: {
          mode: 'strict',
          typeSymbol: 'SetBotSessionResult',
          create: () => z.any(),
          decode: value => value as { readonly bot?: BotView },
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
        parameters: [{
          name: 'input',
          source: 'json',
          codec: {
            mode: 'strict',
            typeSymbol: 'BotScopeInput',
            create: () => botScopeInputSchema.optional(),
          },
          strictCodec: {
            mode: 'strict',
            typeSymbol: 'BotScopeInput',
            create: () => botScopeInputSchema.optional(),
          },
        }],
        result: {
          mode: 'strict',
          typeSymbol: 'DispatchListResult',
          create: () => z.any(),
          decode: value => value as { readonly dispatches: readonly DispatchView[] },
        },
      },
      'dshManager/listSessions': {
        service: 'dshManagerSteward',
        invocation: { kind: 'direct' },
        parameters: [],
        result: {
          mode: 'strict',
          typeSymbol: 'SessionCandidateListResult',
          create: () => z.any(),
          decode: value => value as { readonly sessions: readonly SessionCandidateView[] },
        },
      },
      'dshManager/setMainSession': {
        service: 'dshManagerSteward',
        invocation: { kind: 'direct' },
        parameters: [{
          name: 'input',
          source: 'json',
          codec: {
            mode: 'strict',
            typeSymbol: 'SetMainSessionInput',
            create: () => setMainSessionInputSchema,
          },
          strictCodec: {
            mode: 'strict',
            typeSymbol: 'SetMainSessionInput',
            create: () => setMainSessionInputSchema,
          },
        }],
        result: {
          mode: 'strict',
          typeSymbol: 'MainSessionSettingResult',
          create: () => z.any(),
          decode: value => value as { readonly main?: MainSessionView },
        },
      },
      'dshManager/readCoreMemory': {
        service: 'dshManagerSteward',
        invocation: { kind: 'direct' },
        parameters: [{
          name: 'input',
          source: 'json',
          codec: {
            mode: 'strict',
            typeSymbol: 'BotScopeInput',
            create: () => botScopeInputSchema.optional(),
          },
          strictCodec: {
            mode: 'strict',
            typeSymbol: 'BotScopeInput',
            create: () => botScopeInputSchema.optional(),
          },
        }],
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
