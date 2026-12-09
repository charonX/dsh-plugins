import { z } from 'zod'

export const DISPATCH_STATUSES = ['running', 'idle', 'ended'] as const
export type DispatchStatus = (typeof DISPATCH_STATUSES)[number]

export const mainSessionViewSchema = z.object({
  sessionId: z.string(),
  cwd: z.string(),
  createdAt: z.number(),
  pinned: z.boolean(),
  status: z.enum(['running', 'idle', 'offline']),
})

export type MainSessionView = z.infer<typeof mainSessionViewSchema>

export const dispatchViewSchema = z.object({
  sessionId: z.string(),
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
})

export type SessionCandidateView = z.infer<typeof sessionCandidateViewSchema>

export const stewardStatusViewSchema = z.object({
  homeRepoRoot: z.string(),
  main: mainSessionViewSchema.optional(),
  dispatches: z.array(dispatchViewSchema),
  memory: coreMemoryViewSchema,
})

export type StewardStatusView = z.infer<typeof stewardStatusViewSchema>
