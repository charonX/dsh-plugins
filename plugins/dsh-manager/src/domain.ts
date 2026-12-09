import { z } from 'zod'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import type { Branded } from '@deepseek-ai/dsh-brand'
import { DISPATCH_STATUSES } from './wire-types.ts'

export type MainKey = Branded<'StewardMainKey'>
export type DispatchId = Branded<'StewardDispatchId'>

export const MAIN_RECORD_ID = 'steward-main' as const
export const MAIN_RECORD_KEY = MAIN_RECORD_ID as MainKey

export const mainSessionRecordSchema = z.object({
  id: z.literal('steward-main'),
  sessionId: z.string().min(1),
  cwd: z.string().min(1),
  pinned: z.boolean().default(false),
  createdAt: z.number(),
  updatedAt: z.number(),
})

export type MainSessionRecord = z.infer<typeof mainSessionRecordSchema>

export const dispatchRecordSchema = z.object({
  id: z.string().min(1),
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
  version: 2,
  compatibleVersions: [1],
  tables: {
    main: domainTable<MainKey, MainSessionRecord>(mainSessionRecordSchema),
    dispatches: domainTable<DispatchId, DispatchRecord>(dispatchRecordSchema),
  },
})
