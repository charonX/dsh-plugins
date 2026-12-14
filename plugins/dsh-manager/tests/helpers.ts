import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createLiveSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import { SessionStore } from '@deepseek-ai/dsh-session-store'
import { Storage } from '@deepseek-ai/dsh-storage'
import * as StorageDomainPlugin from '@deepseek-ai/dsh-storage-domain'
import * as StorageJsonPlugin from '@deepseek-ai/dsh-storage-json'
import * as NativeToolRegistryPlugin from '@deepseek-ai/dsh-tool-registry-native'
import ToolsPlugin, { type ToolsService } from '@deepseek-ai/dsh-tools'

export interface TestToolHandle {
  execute(args: unknown, exec: { readonly agent?: Agent; readonly callId?: string; readonly signal: AbortSignal }): Promise<unknown>
}

export function getTestTool(ctx: Context, name: string, scope?: Agent): TestToolHandle | undefined {
  const tools = ctx.get('tools') as ToolsService | undefined
  return tools?.get(name, scope) as TestToolHandle | undefined
}

export interface FakeAgentDriver {
  readonly agent: Agent
  readonly id: SessionId
  status: 'idle' | 'running'
  readonly followups: string[]
  readonly steers: string[]
  readonly injects: string[]
  readonly modelSelections: Array<{ readonly provider: string; readonly model: string; readonly reasoningEffort?: string }>
  cancelled: number
  emitStatus(status: 'idle' | 'running', assistantReply?: string): void
}

export interface HarnessFixture {
  readonly ctx: Context
  readonly homeRepoRoot: string
  readonly storageDir: string
  readonly drivers: Map<string, FakeAgentDriver>
  readonly createdSessions: string[]
  readonly createdAgentOptions: Map<string, Record<string, unknown>>
  readonly resumedSessions: string[]
  readonly deliveredImTexts: Array<{ sessionId: string; text: string }>
  readonly deliveredImSends: Array<{ botId: string; target: unknown; text: string; options?: unknown }>
  bindImConversation(
    sessionId: string,
    binding: {
      readonly channel: string
      readonly botId: string
      readonly conversationKey: string
      readonly chatType?: string
      readonly senderId?: string
      readonly senderName?: string
    } | null,
  ): void
  readonly workspaces: Map<string, { readonly path: string; attachSession(sessionId: string): Promise<void> }>
  readonly workspaceAttachments: Array<{ workspacePath: string; sessionId: string }>
  readonly createdWorkspaces: string[]
  approvalOutcome: 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'
  readonly approvalRequests: Array<{ toolName: string; reason?: string }>
  dispose(): Promise<void>
}

export async function createStewardTestHarness(): Promise<HarnessFixture> {
  const rootDir = mkdtempSync(join(tmpdir(), 'steward-test-'))
  const homeRepoRoot = join(rootDir, 'home-repos')
  const storageDir = join(rootDir, 'storage')
  mkdirSync(homeRepoRoot, { recursive: true })
  mkdirSync(storageDir, { recursive: true })

  const ctx = new Context()
  const sections = new Map<string, { readonly order: number; readonly text: string | ((c: { agent?: Agent }) => string) }>()
  const contexts = new Map<string, { readonly order: number; readonly text: string | ((c: { agent?: Agent }) => string) }>()

  ctx.provide('systemPrompt' as never, {
    section(def: { readonly name: string; readonly order: number; readonly text: string | ((c: { agent?: Agent }) => string) }) {
      sections.set(def.name, def)
      return () => sections.delete(def.name)
    },
    context(def: { readonly name: string; readonly order: number; readonly text: string | ((c: { agent?: Agent }) => string) }) {
      contexts.set(def.name, def)
      return () => contexts.delete(def.name)
    },
    tools() {
      return () => {}
    },
    async assemble(assembleCtx: { readonly agent?: Agent }) {
      const resolveItem = (entry: { readonly order: number; readonly text: string | ((c: { agent?: Agent }) => string) }) =>
        typeof entry.text === 'function' ? entry.text(assembleCtx) : entry.text
      return {
        sections: [...sections.values()].sort((a, b) => a.order - b.order).map(s => ({ text: resolveItem(s) })),
        contexts: [...contexts.values()].sort((a, b) => a.order - b.order).map(c => ({ text: resolveItem(c) })),
      }
    },
  } as never)

  await ctx.plugin(Storage)
  await ctx.plugin(StorageJsonPlugin, { root: storageDir })
  await ctx.plugin(StorageDomainPlugin, { backend: 'json' })
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionStore)
  await ctx.plugin(ToolsPlugin)
  await ctx.plugin(NativeToolRegistryPlugin)

  const drivers = new Map<string, FakeAgentDriver>()
  const persistedSessions = new Map<string, Session>()
  const createdSessions: string[] = []
  const createdAgentOptions = new Map<string, Record<string, unknown>>()
  const resumedSessions: string[] = []
  const deliveredImTexts: Array<{ sessionId: string; text: string }> = []
  const deliveredImSends: Array<{ botId: string; target: unknown; text: string; options?: unknown }> = []
  const imBindings = new Map<string, {
    readonly channel: string
    readonly botId: string
    readonly conversationKey: string
    readonly chatType?: string
    readonly senderId?: string
    readonly senderName?: string
  }>()
  const approvalRequests: Array<{ toolName: string; reason?: string }> = []
  const workspaceAttachments: Array<{ workspacePath: string; sessionId: string }> = []
  const createdWorkspaces: string[] = []
  const workspaces = new Map<string, { readonly path: string; attachSession(sessionId: string): Promise<void> }>()
  let approvalOutcome: HarnessFixture['approvalOutcome'] = 'allowed-once'

  const createDriver = async (sessionId: SessionId, cwd: string): Promise<FakeAgentDriver> => {
    const session = ctx.sessions.get(sessionId) ?? await createLiveSession(ctx, { id: sessionId, meta: { cwd } })
    persistedSessions.set(sessionId, session)
    const driver: FakeAgentDriver = {
      id: sessionId,
      status: 'idle',
      followups: [],
      steers: [],
      injects: [],
      modelSelections: [],
      cancelled: 0,
      agent: undefined as unknown as Agent,
      emitStatus(status, assistantReply) {
        driver.status = status
        if (assistantReply !== undefined) {
          session.append('assistant/message', {
            turn: 1,
            step: 1,
            message: {
              id: `msg-${Date.now()}-${Math.random()}` as never,
              role: 'assistant',
              content: [{ type: 'text', text: assistantReply }],
              source: { kind: 'model', provider: 'mock', model: 'mock' },
            },
            stream: [],
          }, { surfaceOp: 'append' })
        }
        ctx.emit('agent/status', { agent: driver.agent, status } as never)
      },
    }
    const agent = {
      id: sessionId,
      session,
      options: {},
      ctx,
      get status() {
        return driver.status
      },
      model: {
        current() {
          return driver.modelSelections[driver.modelSelections.length - 1]
        },
        select(selection: { readonly provider: string; readonly model: string; readonly reasoningEffort?: string }) {
          driver.modelSelections.push({ ...selection })
        },
      },
      followup(message: { readonly content: readonly { readonly text?: string }[] }) {
        const text = message.content.map(block => block.text ?? '').join('')
        driver.followups.push(text)
        session.append('user/message', {
          id: `u-${Date.now()}-${Math.random()}` as never,
          role: 'user',
          content: message.content as never,
          source: { kind: 'user' },
        }, { surfaceOp: 'append' })
        driver.emitStatus('running')
      },
      steer(message: { readonly content: readonly { readonly text?: string }[] }) {
        const text = message.content.map(block => block.text ?? '').join('')
        driver.steers.push(text)
        session.append('user/message', {
          id: `s-${Date.now()}-${Math.random()}` as never,
          role: 'user',
          content: message.content as never,
          source: { kind: 'user' },
        }, { surfaceOp: 'append' })
      },
      inject(message: { readonly content: readonly { readonly text?: string }[] }) {
        const text = message.content.map(block => block.text ?? '').join('')
        driver.injects.push(text)
      },
      cancel() {
        driver.cancelled += 1
        driver.emitStatus('idle')
      },
    } as unknown as Agent
    ;(driver as { agent: Agent }).agent = agent
    drivers.set(sessionId, driver)
    await ctx.serial('agent/created' as never, { agent: driver.agent, source: 'new' } as never)
    return driver
  }

  ctx.provide('agents' as never, {
    get: (id: SessionId) => drivers.get(id)?.agent,
    list: () => [...drivers.values()].map(item => item.agent),
    async create(options: { readonly sessionId: SessionId; readonly meta?: { readonly cwd?: string } }) {
      createdSessions.push(options.sessionId)
      createdAgentOptions.set(options.sessionId, options as unknown as Record<string, unknown>)
      const driver = await createDriver(options.sessionId, options.meta?.cwd ?? homeRepoRoot)
      return {
        agent: driver.agent,
        async dispose() {
          drivers.delete(options.sessionId)
        },
      }
    },
    async resume(options: { readonly resumeSessionId: SessionId }) {
      if (!createdSessions.includes(options.resumeSessionId)) {
        const error = new Error(`session "${options.resumeSessionId}" not found`)
        error.name = 'SessionPersistenceNotFoundError'
        throw error
      }
      resumedSessions.push(options.resumeSessionId)
      const existing = drivers.get(options.resumeSessionId)
      const storedCwd = (ctx.sessions.get(options.resumeSessionId)?.header as { cwd?: string } | undefined)?.cwd
      const driver = existing ?? await createDriver(options.resumeSessionId, storedCwd ?? homeRepoRoot)
      return {
        agent: driver.agent,
        async dispose() {
          drivers.delete(options.resumeSessionId)
        },
      }
    },
  } as never)

  const workspaceAt = (path: string): {
    readonly path: string
    readonly sessionIds: readonly string[]
    attachSession(sessionId: string): Promise<void>
  } => ({
    path,
    get sessionIds() {
      return workspaceAttachments.filter(item => item.workspacePath === path).map(item => item.sessionId)
    },
    async attachSession(sessionId: string) {
      if (workspaceAttachments.some(item => item.workspacePath === path && item.sessionId === sessionId)) return
      const header = ctx.sessions.get(sessionId as never)?.header as { cwd?: string } | undefined
      if (header?.cwd === undefined || resolve(header.cwd) !== resolve(path)) {
        throw new Error(`cannot attach session '${sessionId}' to workspace '${path}': its cwd resolves to '${String(header?.cwd)}'`)
      }
      workspaceAttachments.push({ workspacePath: path, sessionId })
    },
  })

  ctx.provide('workspaceRegistry' as never, {
    async resolveByPath(path: string) {
      return workspaces.get(path)
    },
    async create(path: string) {
      if (!workspaces.has(path)) createdWorkspaces.push(path)
      const workspace = workspaceAt(path)
      workspaces.set(path, workspace)
      return workspace
    },
    list() {
      return [...workspaces.values()]
    },
  } as never)

  ctx.provide('sessionPersistence' as never, {
    async list() {
      return [...persistedSessions.values()].map(s => ({ header: s.header }))
    },
  } as never)

  ctx.provide('dshIm' as never, {
    async describeConversation(sessionId: string) {
      return imBindings.get(sessionId) ?? null
    },
    async send(botId: string, target: unknown, text: string, options?: unknown) {
      deliveredImSends.push({ botId, target, text, ...(options === undefined ? {} : { options }) })
      return { sent: true }
    },
    async deliverSessionText(sessionId: string, text: string) {
      deliveredImTexts.push({ sessionId, text })
      return { sent: true }
    },
  } as never)

  ctx.provide('approval' as never, {
    async request(req: { toolName: string; reason?: string }) {
      approvalRequests.push({
        toolName: req.toolName,
        ...(req.reason === undefined ? {} : { reason: req.reason }),
      })
      return fixture.approvalOutcome
    },
  } as never)

  const fixture: HarnessFixture = {
    ctx,
    homeRepoRoot,
    storageDir,
    drivers,
    createdSessions,
    createdAgentOptions,
    resumedSessions,
    deliveredImTexts,
    deliveredImSends,
    bindImConversation(sessionId, binding) {
      if (binding === null) {
        imBindings.delete(sessionId)
      } else {
        imBindings.set(sessionId, binding)
      }
    },
    workspaces,
    workspaceAttachments,
    createdWorkspaces,
    get approvalOutcome() {
      return approvalOutcome
    },
    set approvalOutcome(next) {
      approvalOutcome = next
    },
    approvalRequests,
    async dispose() {
      await ctx.fiber.dispose()
      rmSync(rootDir, { recursive: true, force: true })
    },
  }
  void brandString
  return fixture
}
