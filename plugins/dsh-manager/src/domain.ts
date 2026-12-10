import { z } from 'zod'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import type { Branded } from '@deepseek-ai/dsh-brand'
import {
  botModelOverrideSchema,
  DEFAULT_BOT_ID,
  DISPATCH_STATUSES,
  MEMORY_MODES,
} from './wire-types.ts'

export type MainKey = Branded<'StewardMainKey'>
export type BotKey = Branded<'StewardBotKey'>
export type DispatchId = Branded<'StewardDispatchId'>

export const MAIN_RECORD_ID = 'steward-main' as const
export const MAIN_RECORD_KEY = MAIN_RECORD_ID as MainKey
export const DEFAULT_BOT_KEY = DEFAULT_BOT_ID as BotKey

export const mainSessionRecordSchema = z.object({
  id: z.literal('steward-main'),
  sessionId: z.string().min(1),
  cwd: z.string().min(1),
  pinned: z.boolean().default(false),
  createdAt: z.number(),
  updatedAt: z.number(),
})

export type MainSessionRecord = z.infer<typeof mainSessionRecordSchema>

export const botRecordSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  enabled: z.boolean().default(true),
  persona: z.string().default(''),
  cwd: z.string().min(1),
  customCwd: z.boolean().default(false),
  sessionId: z.string().default(''),
  pinned: z.boolean().default(false),
  memoryMode: z.enum(MEMORY_MODES).default('isolated'),
  modelOverride: botModelOverrideSchema.optional(),
  enableDispatch: z.boolean().default(true),
  createdAt: z.number(),
  updatedAt: z.number(),
})

export type BotRecord = z.infer<typeof botRecordSchema>

export const dispatchRecordSchema = z.object({
  id: z.string().min(1),
  botId: z.string().min(1).default(DEFAULT_BOT_ID),
  title: z.string(),
  cwd: z.string().min(1),
  parentSessionId: z.string().min(1),
  promptPreview: z.string(),
  status: z.enum(DISPATCH_STATUSES),
  lastSummary: z.string().optional(),
  managedTurnActive: z.boolean().default(false),
  reportedThisTurn: z.boolean().default(false),
  createdAt: z.number(),
  updatedAt: z.number(),
})

export type DispatchRecord = z.infer<typeof dispatchRecordSchema>

export const stewardDomain = defineDomain({
  name: 'dsh_manager_steward',
  version: 3,
  compatibleVersions: [1, 2],
  tables: {
    bots: domainTable<BotKey, BotRecord>(botRecordSchema),
    main: domainTable<MainKey, MainSessionRecord>(mainSessionRecordSchema),
    dispatches: domainTable<DispatchId, DispatchRecord>(dispatchRecordSchema),
  },
})
