import { z } from 'zod'

export const DISPATCH_STATUSES = ['running', 'idle', 'ended'] as const
export type DispatchStatus = (typeof DISPATCH_STATUSES)[number]

export const MEMORY_MODES = ['isolated', 'shared', 'none'] as const
export type MemoryMode = (typeof MEMORY_MODES)[number]

export const BOT_STATUSES = ['running', 'idle', 'offline', 'disabled'] as const
export type BotStatus = (typeof BOT_STATUSES)[number]

export const DEFAULT_BOT_ID = 'default'

export const botModelOverrideSchema = z.object({
  provider: z.string().min(1),
  model: z.string().min(1),
  reasoningEffort: z.string().min(1).optional(),
})

export type BotModelOverride = z.infer<typeof botModelOverrideSchema>

export const imBindingViewSchema = z.object({
  channel: z.string(),
  botId: z.string(),
  conversationKey: z.string(),
  chatType: z.string().nullable().optional(),
  senderId: z.string().nullable().optional(),
  senderName: z.string().nullable().optional(),
})

export type ImBindingView = z.infer<typeof imBindingViewSchema>

export const mainSessionViewSchema = z.object({
  sessionId: z.string(),
  cwd: z.string(),
  createdAt: z.number(),
  pinned: z.boolean(),
  status: z.enum(['running', 'idle', 'offline']),
})

export type MainSessionView = z.infer<typeof mainSessionViewSchema>

export const botViewSchema = z.object({
  id: z.string(),
  name: z.string(),
  enabled: z.boolean(),
  persona: z.string(),
  cwd: z.string(),
  sessionId: z.string(),
  pinned: z.boolean(),
  status: z.enum(BOT_STATUSES),
  memoryMode: z.enum(MEMORY_MODES),
  memoryPath: z.string().optional(),
  modelOverride: botModelOverrideSchema.optional(),
  enableDispatch: z.boolean(),
  imBinding: imBindingViewSchema.optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
})

export type BotView = z.infer<typeof botViewSchema>

export const dispatchViewSchema = z.object({
  sessionId: z.string(),
  botId: z.string(),
  title: z.string(),
  cwd: z.string(),
  parentSessionId: z.string(),
  promptPreview: z.string(),
  status: z.enum(DISPATCH_STATUSES),
  lastSummary: z.string().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
})

export type DispatchView = z.infer<typeof dispatchViewSchema>

export const coreMemoryViewSchema = z.object({
  path: z.string(),
  content: z.string(),
  bytes: z.number(),
  truncated: z.boolean(),
  topics: z.array(z.string()),
  logs: z.array(z.string()),
})

export type CoreMemoryView = z.infer<typeof coreMemoryViewSchema>

export const sessionCandidateViewSchema = z.object({
  sessionId: z.string(),
  title: z.string().optional(),
  cwd: z.string(),
  createdAt: z.number(),
  workspacePath: z.string().optional(),
  boundBotId: z.string().optional(),
})

export type SessionCandidateView = z.infer<typeof sessionCandidateViewSchema>

export const stewardStatusViewSchema = z.object({
  homeRepoRoot: z.string(),
  bots: z.array(botViewSchema),
  main: mainSessionViewSchema.optional(),
  dispatches: z.array(dispatchViewSchema),
  memory: coreMemoryViewSchema,
})

export type StewardStatusView = z.infer<typeof stewardStatusViewSchema>
