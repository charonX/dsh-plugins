import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistryPlugin, { type Agent, type AssistantStreamFrame } from '@deepseek-ai/dsh-agent'
import AgentLoopPlugin from '@deepseek-ai/dsh-agent-loop'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { AttachmentId, type AttachmentStore, type ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import { brandString } from '@deepseek-ai/dsh-brand'
import LlmPlugin, { createUserMessage, LlmAdapter, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionPlugin from '@deepseek-ai/dsh-session-projection'
import { SessionStore } from '@deepseek-ai/dsh-session-store'
import SubprocessLocalPlugin from '@deepseek-ai/dsh-subprocess-local'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import SystemPromptPlugin from '@deepseek-ai/dsh-system-prompt'
import TokenMeterPlugin from '@deepseek-ai/dsh-token-meter'
import * as NativeToolRegistryPlugin from '@deepseek-ai/dsh-tool-registry-native'
import ToolsPlugin from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ExternalResumeRejectedError, type ExternalAgentAdapter, type ExternalAsyncEvent, type ExternalTurnEvent } from '../src/adapters/base.ts'
import type { ExternalAgentId } from '../src/types.ts'
import { ExternalSessionStore } from '../src/session-store.ts'
import { installExternalTurnDriver } from '../src/turn-driver.ts'

/**
 * Enforces the native V4 session format lifecycle invariants from
 * `session-format-v3-to-v4/src/relationships.ts` (so cold-loading a persisted
 * session log never throws `SessionFormatError`).
 */
function assertV4ToolStepLifecycle(events: readonly SessionEvent[]): void {
  let openTurn: number | null = null
  let openStep: number | null = null
  let nextTurn = 1
  let nextStep = 1
  const tools = new Map<string, { name: unknown; arguments: unknown; started: boolean }>()

  for (const event of events) {
    if (event.type === 'turn/start') {
      expect(openTurn, `turn/start seq=${event.seq} while turn ${openTurn} still open`).toBeNull()
      expect(event.data.turn).toBe(nextTurn)
      openTurn = event.data.turn
      nextStep = 1
      tools.clear()
      continue
    }
    if (event.type === 'turn/end') {
      expect(event.data.turn).toBe(openTurn)
      expect(openStep, `turn/end while step ${openStep} still open`).toBeNull()
      expect([...tools.keys()], 'turn/end leaves unresolved tool calls').toEqual([])
      openTurn = null
      nextTurn += 1
      continue
    }
    if (event.type === 'step/start') {
      expect(event.data.turn).toBe(openTurn)
      expect(openStep, `step/start while step ${openStep} still open`).toBeNull()
      expect(event.data.step).toBe(nextStep)
      openStep = nextStep
      continue
    }
    if (event.type === 'step/end') {
      expect(event.data.turn, `step/end seq=${event.seq} turn mismatch`).toBe(openTurn)
      expect(event.data.step, `step/end seq=${event.seq} step mismatch`).toBe(openStep)
      expect([...tools.keys()], `step/end turn=${event.data.turn} step=${event.data.step} leaves unresolved tool calls`).toEqual([])
      openStep = null
      nextStep += 1
      continue
    }
    if (event.type === 'assistant/message') {
      expect(event.data.turn).toBe(openTurn)
      expect(event.data.step).toBe(openStep)
      for (const block of event.data.message.content) {
        if (block.type !== 'tool-call') continue
        expect(tools.has(block.id), `assistant/message repeats advertised tool call ${block.id}`).toBe(false)
        tools.set(block.id, { name: block.name, arguments: block.arguments, started: false })
      }
      continue
    }
    if (event.type === 'tool/call') {
      expect(event.data.turn).toBe(openTurn)
      expect(event.data.step).toBe(openStep)
      const pending = tools.get(event.data.callId)
      expect(pending, `tool/call ${event.data.callId} has no advertised tool lifecycle`).toBeDefined()
      expect(pending!.started, `tool/call ${event.data.callId} started twice`).toBe(false)
      expect(pending!.name).toBe(event.data.name)
      expect(pending!.arguments).toBe(event.data.arguments)
      pending!.started = true
      continue
    }
    if (event.type === 'tool/result') {
      expect(event.data.turn, `tool/result seq=${event.seq} turn mismatch`).toBe(openTurn)
      expect(event.data.step, `tool/result seq=${event.seq} step mismatch (step already closed?)`).toBe(openStep)
      const callId = event.data.message.source.callId
      expect(event.data.message.toolCallId, `tool/result seq=${event.seq} toolCallId mismatch`).toBe(callId)
      const pending = tools.get(callId)
      expect(pending, `tool/result ${callId} has no advertised tool lifecycle`).toBeDefined()
      if (!pending!.started) {
        expect(event.data.error?.code, `unstarted tool/result ${callId} lacks TOOL_NOT_STARTED repair`).toBe('TOOL_NOT_STARTED')
      }
      tools.delete(callId)
    }
  }
  expect(openTurn).toBeNull()
  expect(openStep).toBeNull()
  expect([...tools.keys()]).toEqual([])
}

describe('external turn driver', () => {
  const cleanups: Array<() => Promise<void> | void> = []

  afterEach(async () => {
    for (const fn of cleanups.splice(0).reverse()) {
      await fn()
    }
  })

  it('intercepts pre-step, emits live frames, projects tool cards, and completes turn without double-running tools', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ext-turn-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))

    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionPlugin)
    await ctx.plugin(LlmPlugin)
    await ctx.plugin(ToolsPlugin)
    await ctx.plugin(NativeToolRegistryPlugin)
    await ctx.plugin(SystemPromptPlugin)
    await ctx.plugin(SubprocessLocalPlugin)
    await ctx.plugin(AgentRegistryPlugin)
    await ctx.plugin(AgentLoopPlugin)

    const store = new ExternalSessionStore(join(dir, 'sessions.json'))
    store.setAgent('sess-ext-1', 'agy')

    const seenToolExecs: string[] = []
    ctx.on('tools/pre-execute', (exec, next) => {
      seenToolExecs.push(exec.name)
      return next()
    }, { global: true })

    const fakeAgy: ExternalAgentAdapter = {
      id: 'agy',
      label: 'Antigravity',
      command: 'agy',
      permissionModes: [],
      probe: async () => ({
        available: true,
        command: 'agy',
        models: [{ id: 'default', name: 'Default' }],
        defaultModel: 'default',
        permissionModes: [],
      }),
      runTurn: async (_subprocess, request) => {
        await request.onEvent({ type: 'session', externalSessionId: 'agy-remote-77' })
        await request.onEvent({ type: 'thinking_delta', delta: 'Inspecting files' })
        await request.onEvent({ type: 'tool_start', callId: 'call-1', name: 'bash', arguments: '{"cmd":"pwd"}' })
        await request.onEvent({ type: 'tool_result', callId: 'call-1', content: dir, isError: false })
        await request.onEvent({ type: 'text_delta', delta: 'Current directory is ' + dir })
        return { externalSessionId: 'agy-remote-77', finalText: 'Current directory is ' + dir }
      },
    }

    const disposeDriver = installExternalTurnDriver({
      ctx,
      adapters: new Map([['agy', fakeAgy]]),
      store,
      getSubprocess: () => ctx.get('subprocess') as SubprocessRuntime | undefined,
      getPermissionPolicy: () => 'allow',
      resolvePresetForSession: () => null,
    })
    cleanups.push(disposeDriver)

    const frames: AssistantStreamFrame[] = []
    ctx.on('agent/assistant-stream', ({ frame }) => {
      frames.push(frame)
    }, { global: true })

    const events: SessionEvent[] = []
    ctx.on('session/event', (_session, event) => {
      events.push(event)
    }, { global: true })

    const errors: unknown[] = []
    ctx.on('agent/error', ({ error }) => {
      errors.push(error)
    }, { global: true })

    const handle = await ctx.agents.create({
      sessionId: brandString<SessionId>('sess-ext-1'),
      meta: { cwd: dir },
      agentOptions: { provider: 'ext-agy', model: 'default' },
    })
    cleanups.push(() => handle.dispose())

    const agent: Agent = handle.agent
    agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'Where am I?' }],
      source: { kind: 'user' },
    }))
    await agent.whenIdle()

    expect(errors).toEqual([])
    expect(seenToolExecs).toEqual([])
    expect(store.get('sess-ext-1')?.externalSessionId).toBe('agy-remote-77')

    const eventTypes = events.map(e => e.type)
    expect(eventTypes).toContain('turn/start')
    expect(eventTypes).toContain('user/message')
    expect(eventTypes).toContain('tool/call')
    expect(eventTypes).toContain('tool/result')
    expect(eventTypes).toContain('assistant/message')
    expect(eventTypes).toContain('turn/end')

    expect(frames.some(f => f.type === 'start')).toBe(true)
    expect(frames.some(f => f.type === 'chunk' && f.chunk.type === 'reasoning-delta')).toBe(true)
    expect(frames.some(f => f.type === 'chunk' && f.chunk.type === 'text-delta')).toBe(true)
    expect(frames.some(f => f.type === 'end' && f.outcome.kind === 'committed')).toBe(true)

    const turnEnd = events.findLast(e => e.type === 'turn/end')
    expect(turnEnd?.type === 'turn/end' ? turnEnd.data.reason.kind : undefined).toBe('completed')
    assertV4ToolStepLifecycle(events)
  })

  it('rejects mismatched external model provider on a locked session and allows switching models within the same agent', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ext-model-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))

    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionPlugin)
    await ctx.plugin(LlmPlugin)
    await ctx.plugin(ToolsPlugin)
    await ctx.plugin(NativeToolRegistryPlugin)
    await ctx.plugin(SystemPromptPlugin)
    await ctx.plugin(SubprocessLocalPlugin)
    await ctx.plugin(AgentRegistryPlugin)
    await ctx.plugin(AgentLoopPlugin)

    const store = new ExternalSessionStore(join(dir, 'sessions.json'))
    store.setAgent('sess-ext-2', 'claude-code')

    const seenModels: Array<string | undefined> = []
    const fakeClaude: ExternalAgentAdapter = {
      id: 'claude-code',
      label: 'Claude Code',
      command: 'claude',
      permissionModes: [],
      probe: async () => ({
        available: true,
        command: 'claude',
        models: [{ id: 'sonnet', name: 'Sonnet' }, { id: 'opus', name: 'Opus' }],
        defaultModel: 'sonnet',
        permissionModes: [],
      }),
      runTurn: async (_subprocess, request) => {
        seenModels.push(request.model)
        await request.onEvent({ type: 'text_delta', delta: `ok:${request.model}` })
        return { finalText: `ok:${request.model}` }
      },
    }

    const disposeDriver = installExternalTurnDriver({
      ctx,
      adapters: new Map([['claude-code', fakeClaude]]),
      store,
      getSubprocess: () => ctx.get('subprocess') as SubprocessRuntime | undefined,
      getPermissionPolicy: () => 'allow',
      resolvePresetForSession: () => null,
    })
    cleanups.push(disposeDriver)

    const errors: unknown[] = []
    ctx.on('agent/error', ({ error }) => {
      errors.push(error)
    }, { global: true })

    const handle = await ctx.agents.create({
      sessionId: brandString<SessionId>('sess-ext-2'),
      meta: { cwd: dir },
      agentOptions: { provider: 'ext-claude-code', model: 'sonnet' },
    })
    cleanups.push(() => handle.dispose())

    // Switch model within the same agent -> allowed and passed through.
    handle.agent.model.select({ provider: 'ext-claude-code', model: 'opus' })
    handle.agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'check opus' }],
      source: { kind: 'user' },
    }))
    await handle.agent.whenIdle()
    expect(seenModels).toEqual(['opus'])
    expect(errors).toEqual([])

    // Switch model to a different agent provider -> rejected loudly.
    handle.agent.model.select({ provider: 'ext-pi', model: 'default' })
    handle.agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'wrong agent model' }],
      source: { kind: 'user' },
    }))
    await handle.agent.whenIdle()
    expect(errors.length).toBe(1)
    expect(String(errors[0])).toContain('locked to "claude-code"')
  })

  it('auto-routes unpresetted task sessions (e.g. dsh-manager) selecting an ext-* model and passes /commands verbatim', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ext-task-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))

    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionPlugin)
    await ctx.plugin(LlmPlugin)
    await ctx.plugin(ToolsPlugin)
    await ctx.plugin(NativeToolRegistryPlugin)
    await ctx.plugin(SystemPromptPlugin)
    await ctx.plugin(SubprocessLocalPlugin)
    await ctx.plugin(AgentRegistryPlugin)
    await ctx.plugin(AgentLoopPlugin)

    const store = new ExternalSessionStore(join(dir, 'sessions.json'))
    const seenPrompts: string[] = []
    const fakeClaude: ExternalAgentAdapter = {
      id: 'claude-code',
      label: 'Claude Code',
      command: 'claude',
      permissionModes: [],
      probe: async () => ({
        available: true,
        command: 'claude',
        models: [{ id: 'default', name: 'Default' }],
        defaultModel: 'default',
        permissionModes: [],
      }),
      runTurn: async (_subprocess, request) => {
        seenPrompts.push(request.prompt)
        await request.onEvent({ type: 'text_delta', delta: 'reviewed' })
        return { finalText: 'reviewed' }
      },
    }

    const disposeDriver = installExternalTurnDriver({
      ctx,
      adapters: new Map([['claude-code', fakeClaude]]),
      store,
      getSubprocess: () => ctx.get('subprocess') as SubprocessRuntime | undefined,
      getPermissionPolicy: () => 'allow',
      resolvePresetForSession: () => null,
    })
    cleanups.push(disposeDriver)

    const errors: unknown[] = []
    ctx.on('agent/error', ({ error }) => { errors.push(error) }, { global: true })

    // No store pre-binding and no agentPreset — mirrors dsh-manager creating a task with an ext-* model.
    const handle = await ctx.agents.create({
      sessionId: brandString<SessionId>('manager-task-1'),
      meta: { cwd: dir },
      agentOptions: { provider: 'ext-claude-code', model: 'default' },
    })
    cleanups.push(() => handle.dispose())

    handle.agent.followup(createUserMessage({
      content: [{ type: 'text', text: '/code-review --fix' }],
      source: { kind: 'user' },
    }))
    await handle.agent.whenIdle()

    expect(errors).toEqual([])
    expect(seenPrompts).toEqual(['/code-review --fix'])
    expect(store.get('manager-task-1')?.agentId).toBe('claude-code')
  })

  it('forwards image bytes to external adapters, feeds native ContextMeter + UsagePill projections, and tracks subagent tasks across concurrent steps', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ext-rich-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))

    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionPlugin)
    await ctx.plugin(LlmPlugin)
    await ctx.plugin(ToolsPlugin)
    await ctx.plugin(NativeToolRegistryPlugin)
    await ctx.plugin(SystemPromptPlugin)
    await ctx.plugin(TokenMeterPlugin)
    await ctx.plugin(SubprocessLocalPlugin)
    await ctx.plugin(AgentRegistryPlugin)
    await ctx.plugin(AgentLoopPlugin)

    const fakeRef: ImageAttachmentRef = {
      attachmentId: AttachmentId('sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'),
      mediaType: 'image/png',
      bytes: 3,
      width: 64,
      height: 64,
      name: 'shot.png',
    }
    const mockAttachments = {
      readImage: async () => ({
        ref: fakeRef,
        data: new Uint8Array([1, 2, 3]),
      }),
      imageHostPath: () => join(dir, 'shot.png'),
      fileHostPath: () => undefined,
    } as unknown as AttachmentStore
    ctx.provide('attachments')
    ctx.set('attachments', mockAttachments)

    const store = new ExternalSessionStore(join(dir, 'sessions.json'))
    store.setAgent('sess-rich-1', 'claude-code')

    let seenImagesCount = 0
    let seenImageBase64 = ''
    let seenTasksDuringRun = 0
    let seenLastToolDuringRun: string | undefined

    const fakeClaude: ExternalAgentAdapter = {
      id: 'claude-code',
      label: 'Claude Code',
      command: 'claude',
      permissionModes: [],
      probe: async () => ({
        available: true,
        command: 'claude',
        models: [{ id: 'default', name: 'Default' }],
        defaultModel: 'default',
        permissionModes: [],
      }),
      runTurn: async (_subprocess, request) => {
        seenImagesCount = request.images?.length ?? 0
        seenImageBase64 = request.images?.[0]?.base64 ?? ''

        await request.onEvent({
          type: 'tool_start',
          callId: 'tu-sub-1',
          name: 'Agent',
          arguments: '{"description":"Inspect auth","subagent_type":"Explore"}',
        })
        await request.onEvent({
          type: 'task_started',
          taskId: 'sub-1',
          toolUseId: 'tu-sub-1',
          description: 'Inspect auth',
          subagentType: 'Explore',
        })
        await request.onEvent({
          type: 'task_progress',
          taskId: 'sub-1',
          toolUseId: 'tu-sub-1',
          lastToolName: 'Grep',
          summary: 'Scanning handlers',
        })
        const activeSnapshot = store.getTasks('sess-rich-1')
        seenTasksDuringRun = activeSnapshot.length
        seenLastToolDuringRun = activeSnapshot[0]?.lastToolName

        // Intermediate text while tool is still open must open a fresh step instead of writing to an ended attempt.
        await request.onEvent({ type: 'text_delta', delta: 'Checking subagent progress...' })
        await request.onEvent({
          type: 'task_completed',
          taskId: 'sub-1',
          toolUseId: 'tu-sub-1',
          status: 'completed',
          summary: 'Inspected 2 files',
        })
        await request.onEvent({
          type: 'tool_result',
          callId: 'tu-sub-1',
          content: 'Inspected 2 files',
          isError: false,
        })
        await request.onEvent({
          type: 'usage',
          inputTokens: 1_200,
          outputTokens: 350,
          cacheReadTokens: 800,
          contextWindow: 200_000,
          isTurnTotal: true,
        })
        await request.onEvent({ type: 'text_delta', delta: 'All good.' })
        return { finalText: 'Checking subagent progress...All good.' }
      },
    }

    const disposeDriver = installExternalTurnDriver({
      ctx,
      adapters: new Map([['claude-code', fakeClaude]]),
      store,
      getSubprocess: () => ctx.get('subprocess') as SubprocessRuntime | undefined,
      getPermissionPolicy: () => 'allow',
      resolvePresetForSession: () => null,
    })
    cleanups.push(disposeDriver)

    const handle = await ctx.agents.create({
      sessionId: brandString<SessionId>('sess-rich-1'),
      meta: { cwd: dir },
      agentOptions: { provider: 'ext-claude-code', model: 'default' },
    })
    cleanups.push(() => handle.dispose())

    const richEvents: SessionEvent[] = []
    ctx.on('session/event', (session, event) => {
      if (session.id === 'sess-rich-1') richEvents.push(event)
    }, { global: true })

    handle.agent.followup(createUserMessage({
      content: [
        { type: 'text', text: 'Check this screenshot' },
        { type: 'image', attachment: fakeRef },
      ],
      source: { kind: 'user' },
    }))
    await handle.agent.whenIdle()
    assertV4ToolStepLifecycle(richEvents)

    expect(seenImagesCount).toBe(1)
    expect(seenImageBase64).toBe(Buffer.from([1, 2, 3]).toString('base64'))
    expect(seenTasksDuringRun).toBe(1)
    expect(seenLastToolDuringRun).toBe('Grep')

    const projections = ctx.sessionProjections.snapshot(handle.agent.session).values
    expect(projections.contextPressure?.contextWindow).toBe(200_000)
    expect(projections.contextPressure?.pressureTokens).toBe(2_000)
    expect(projections.tokenUsage).toEqual({
      uncachedInputTokens: 1_200,
      outputTokens: 350,
      cacheReadTokens: 800,
      cacheWriteTokens: 0,
    })
  })

  it('opens a new step cleanly for sequential tool batches and preserves chronological step ordering', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ext-seq-steps-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))

    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionPlugin)
    await ctx.plugin(LlmPlugin)
    await ctx.plugin(ToolsPlugin)
    await ctx.plugin(NativeToolRegistryPlugin)
    await ctx.plugin(SystemPromptPlugin)
    await ctx.plugin(SubprocessLocalPlugin)
    await ctx.plugin(AgentRegistryPlugin)
    await ctx.plugin(AgentLoopPlugin)

    const store = new ExternalSessionStore(join(dir, 'sessions.json'))
    store.setAgent('sess-seq-1', 'agy')

    const fakeAgy: ExternalAgentAdapter = {
      id: 'agy',
      label: 'Antigravity',
      command: 'agy',
      permissionModes: [],
      probe: async () => ({
        available: true,
        command: 'agy',
        models: [{ id: 'default', name: 'Default' }],
        defaultModel: 'default',
        permissionModes: [],
      }),
      runTurn: async (_subprocess, request) => {
        await request.onEvent({ type: 'text_delta', delta: 'Step 1 plan.' })
        await request.onEvent({ type: 'tool_start', callId: 'call-1', name: 'read', arguments: '{"path":"a.ts"}' })
        await request.onEvent({ type: 'tool_result', callId: 'call-1', content: 'ok-1', isError: false })
        await request.onEvent({ type: 'tool_start', callId: 'call-2', name: 'edit', arguments: '{"path":"a.ts"}' })
        await request.onEvent({ type: 'tool_result', callId: 'call-2', content: 'ok-2', isError: false })
        await request.onEvent({ type: 'text_delta', delta: 'Final answer.' })
        return { finalText: 'Step 1 plan.Final answer.' }
      },
    }

    cleanups.push(installExternalTurnDriver({
      ctx,
      adapters: new Map([['agy', fakeAgy]]),
      store,
      getSubprocess: () => ctx.get('subprocess') as SubprocessRuntime | undefined,
      getPermissionPolicy: () => 'allow',
      resolvePresetForSession: () => null,
    }))

    const events: SessionEvent[] = []
    ctx.on('session/event', (_session, event) => { events.push(event) }, { global: true })

    const handle = await ctx.agents.create({
      sessionId: brandString<SessionId>('sess-seq-1'),
      meta: { cwd: dir },
      agentOptions: { provider: 'ext-agy', model: 'default' },
    })
    cleanups.push(() => handle.dispose())

    handle.agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'Run sequential steps' }],
      source: { kind: 'user' },
    }))
    await handle.agent.whenIdle()

    const assistantMsgs = events.filter((e): e is Extract<SessionEvent, { type: 'assistant/message' }> => e.type === 'assistant/message')
    expect(assistantMsgs.map(m => m.data.step)).toEqual([1, 2, 3])
    expect(assistantMsgs[0]?.data.message.content.map(b => b.type)).toEqual(['text', 'tool-call'])
    expect(assistantMsgs[1]?.data.message.content.map(b => b.type)).toEqual(['tool-call'])
    expect(assistantMsgs[2]?.data.message.content).toEqual([{ type: 'text', text: 'Final answer.' }])

    const toolCalls = events.filter((e): e is Extract<SessionEvent, { type: 'tool/call' }> => e.type === 'tool/call')
    const toolResults = events.filter((e): e is Extract<SessionEvent, { type: 'tool/result' }> => e.type === 'tool/result')
    expect(toolCalls.map(t => t.data.step)).toEqual([1, 2])
    expect(toolResults.map(t => t.data.step)).toEqual([1, 2])
    assertV4ToolStepLifecycle(events)
  })

  it('continues background tasks into a wakeup turn cleanly and closes session pool on agent/disposed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ext-bg-wakeup-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))

    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionPlugin)
    await ctx.plugin(LlmPlugin)
    await ctx.plugin(ToolsPlugin)
    await ctx.plugin(NativeToolRegistryPlugin)
    await ctx.plugin(SystemPromptPlugin)
    await ctx.plugin(SubprocessLocalPlugin)
    await ctx.plugin(AgentRegistryPlugin)
    await ctx.plugin(AgentLoopPlugin)

    const store = new ExternalSessionStore(join(dir, 'sessions.json'))
    store.setAgent('sess-bg-1', 'agy')

    const asyncListeners = new Set<(event: ExternalAsyncEvent) => void>()
    const bufferedWakeup: ExternalTurnEvent[] = []
    const closedSessions: string[] = []

    const fakePersistentAgy: ExternalAgentAdapter = {
      id: 'agy',
      label: 'Antigravity',
      command: 'agy',
      permissionModes: [],
      probe: async () => ({
        available: true,
        command: 'agy',
        models: [{ id: 'default', name: 'Default' }],
        defaultModel: 'default',
        permissionModes: [],
      }),
      subscribeBackground: (_sid, listener) => {
        asyncListeners.add(listener)
        return () => { asyncListeners.delete(listener) }
      },
      runTurn: async (_subprocess, request) => {
        await request.onEvent({ type: 'session', externalSessionId: 'acp-bg-99' })
        await request.onEvent({
          type: 'tool_start',
          callId: 'bg-cmd-1',
          name: 'pnpm test',
          toolName: 'run_command',
          title: 'pnpm test',
          arguments: '{"CommandLine":"pnpm test","WaitMsBeforeAsync":500}',
        })
        await request.onEvent({ type: 'text_delta', delta: 'Running tests in background.' })
        return {
          externalSessionId: 'acp-bg-99',
          finalText: 'Running tests in background.',
          pendingToolCallIds: ['bg-cmd-1'],
        }
      },
      drainWakeupTurn: async (_sid, _signal, onEvent) => {
        for (const evt of bufferedWakeup.splice(0)) {
          await onEvent(evt)
        }
        return {
          externalSessionId: 'acp-bg-99',
          finalText: 'All 24 tests passed!',
        }
      },
      closeSession: async (sid) => {
        closedSessions.push(sid)
      },
    }

    cleanups.push(installExternalTurnDriver({
      ctx,
      adapters: new Map([['agy', fakePersistentAgy]]),
      store,
      getSubprocess: () => ctx.get('subprocess') as SubprocessRuntime | undefined,
      getPermissionPolicy: () => 'allow',
      resolvePresetForSession: () => null,
    }))

    const events: SessionEvent[] = []
    ctx.on('session/event', (_session, event) => { events.push(event) }, { global: true })

    const handle = await ctx.agents.create({
      sessionId: brandString<SessionId>('sess-bg-1'),
      meta: { cwd: dir },
      agentOptions: { provider: 'ext-agy', model: 'default' },
    })

    // Turn 1 starts background run_command and yields cleanly.
    handle.agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'Run tests' }],
      source: { kind: 'user' },
    }))
    await handle.agent.whenIdle()

    expect(store.isBackgroundActive('sess-bg-1')).toBe(true)
    expect(store.getTasks('sess-bg-1')).toEqual([
      expect.objectContaining({ taskId: 'bg-cmd-1', label: 'Command', status: 'running' }),
    ])

    // Background completion + reactive wakeup arrives after Turn 1 ended.
    const completionEvt: ExternalTurnEvent = {
      type: 'tool_result',
      callId: 'bg-cmd-1',
      content: '24 passed',
      isError: false,
    }
    const proseEvt: ExternalTurnEvent = {
      type: 'text_delta',
      delta: 'All 24 tests passed!',
    }
    bufferedWakeup.push(completionEvt, proseEvt)
    for (const l of asyncListeners) l(completionEvt)
    expect(store.getTasks('sess-bg-1')[0]?.status).toBe('completed')

    for (const l of asyncListeners) l({ type: 'wakeup_ready' })
    await handle.agent.whenIdle()

    expect(store.isBackgroundActive('sess-bg-1')).toBe(false)
    expect(store.getTasks('sess-bg-1')).toEqual([])

    const turnStarts = events.filter((e): e is Extract<SessionEvent, { type: 'turn/start' }> => e.type === 'turn/start')
    expect(turnStarts.map(e => e.data.turn)).toEqual([1, 2])

    // Turn 2 must NOT synthesize a fake user chat bubble.
    const userMsgs = events.filter((e): e is Extract<SessionEvent, { type: 'user/message' }> => e.type === 'user/message')
    expect(userMsgs).toHaveLength(1)

    const assistantMsgs = events.filter((e): e is Extract<SessionEvent, { type: 'assistant/message' }> => e.type === 'assistant/message')
    expect(assistantMsgs.some(m => m.data.turn === 2 && m.data.message.content.some(b => b.type === 'text' && b.text === 'All 24 tests passed!'))).toBe(true)

    const toolResults = events.filter((e): e is Extract<SessionEvent, { type: 'tool/result' }> => e.type === 'tool/result')
    expect(toolResults.some(r => r.data.turn === 2 && r.data.message.content.some(b => b.type === 'text' && b.text === '24 passed'))).toBe(true)

    await handle.dispose()
    expect(closedSessions).toEqual([]) // handle.dispose triggers agent/disposed on adapter via index.ts; coordinator unsubscribes here.
    expect(asyncListeners.size).toBe(0)
    assertV4ToolStepLifecycle(events)
  })

  it('maintains valid V4 step/tool lifecycle when text/thinking follows open tool calls, parallel tools overlap, or synthetic tasks settle across steps', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ext-v4-lifecycle-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))

    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionPlugin)
    await ctx.plugin(LlmPlugin)
    await ctx.plugin(ToolsPlugin)
    await ctx.plugin(NativeToolRegistryPlugin)
    await ctx.plugin(SystemPromptPlugin)
    await ctx.plugin(SubprocessLocalPlugin)
    await ctx.plugin(AgentRegistryPlugin)
    await ctx.plugin(AgentLoopPlugin)

    const store = new ExternalSessionStore(join(dir, 'sessions.json'))
    store.setAgent('sess-v4-1', 'agy')

    const fakeAgy: ExternalAgentAdapter = {
      id: 'agy',
      label: 'Antigravity',
      command: 'agy',
      permissionModes: [],
      probe: async () => ({
        available: true,
        command: 'agy',
        models: [{ id: 'default', name: 'Default' }],
        defaultModel: 'default',
        permissionModes: [],
      }),
      runTurn: async (_subprocess, request) => {
        await request.onEvent({ type: 'thinking_delta', delta: 'Inspecting workspace' })
        await request.onEvent({ type: 'tool_start', callId: 'call-par-1', name: 'read_file', arguments: '{"path":"a.ts"}' })
        await request.onEvent({ type: 'tool_start', callId: 'call-par-2', name: 'read_file', arguments: '{"path":"b.ts"}' })
        await request.onEvent({ type: 'text_delta', delta: 'Reading files in parallel...' })
        await request.onEvent({ type: 'tool_result', callId: 'call-par-1', content: 'contents-a', isError: false })
        await request.onEvent({ type: 'tool_result', callId: 'call-par-2', content: 'contents-b', isError: false })

        await request.onEvent({ type: 'text_delta', delta: 'Checking question next' })
        await request.onEvent({ type: 'tool_start', callId: 'call-ask-1', name: 'Run ask_question', arguments: '{}' })
        await request.onEvent({ type: 'tool_start', callId: 'call-ask-1', name: 'Run ask_question', arguments: '{}' })
        await request.onEvent({ type: 'thinking_delta', delta: 'Waiting for answer' })
        await request.onEvent({ type: 'text_delta', delta: 'Please confirm an option.' })
        // Tool result arrives later in the same turn (after narrative step split!)
        await request.onEvent({ type: 'tool_result', callId: 'call-ask-1', content: 'User answered Yes', isError: false })

        await request.onEvent({ type: 'task_started', taskId: 'sub-9', description: 'Run audit' })
        await request.onEvent({ type: 'text_delta', delta: 'Subagent running in parallel.' })
        await request.onEvent({ type: 'task_completed', taskId: 'sub-9', status: 'completed', summary: 'Audit clean' })

        return { finalText: 'Audit clean' }
      },
    }

    cleanups.push(installExternalTurnDriver({
      ctx,
      adapters: new Map([['agy', fakeAgy]]),
      store,
      getSubprocess: () => ctx.get('subprocess') as SubprocessRuntime | undefined,
      getPermissionPolicy: () => 'allow',
      resolvePresetForSession: () => null,
    }))

    const events: SessionEvent[] = []
    ctx.on('session/event', (_session, event) => { events.push(event) }, { global: true })

    const errors: unknown[] = []
    ctx.on('agent/error', ({ error }) => { errors.push(error) }, { global: true })

    const handle = await ctx.agents.create({
      sessionId: brandString<SessionId>('sess-v4-1'),
      meta: { cwd: dir },
      agentOptions: { provider: 'ext-agy', model: 'default' },
    })
    cleanups.push(() => handle.dispose())

    handle.agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'Run complex multi-tool workflow' }],
      source: { kind: 'user' },
    }))
    await handle.agent.whenIdle()

    expect(errors).toEqual([])
    assertV4ToolStepLifecycle(events)
    const toolResults = events.filter((e): e is Extract<SessionEvent, { type: 'tool/result' }> => e.type === 'tool/result')
    expect(toolResults.some(r => r.data.message.content.some(b => b.type === 'text' && b.text === 'User answered Yes'))).toBe(true)
    expect(toolResults.some(r => r.data.message.content.some(b => b.type === 'text' && b.text === 'Audit clean'))).toBe(true)
  })

  it('ignores context injections appended by preset prepended pre-step hooks (e.g. time-context) after an external turn finishes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ext-time-ctx-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))

    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionPlugin)
    await ctx.plugin(LlmPlugin)
    await ctx.plugin(ToolsPlugin)
    await ctx.plugin(NativeToolRegistryPlugin)
    await ctx.plugin(SystemPromptPlugin)
    await ctx.plugin(SubprocessLocalPlugin)
    await ctx.plugin(AgentRegistryPlugin)
    await ctx.plugin(AgentLoopPlugin)

    const store = new ExternalSessionStore(join(dir, 'sessions.json'))
    store.setAgent('sess-ext-preset-1', 'agy')

    const fakeAgy: ExternalAgentAdapter = {
      id: 'agy',
      label: 'Antigravity',
      command: 'agy',
      permissionModes: [],
      probe: async () => ({
        available: true,
        command: 'agy',
        models: [{ id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' }],
        defaultModel: 'gemini-4-hydrogen',
        permissionModes: [],
      }),
      runTurn: async (_subprocess, request) => {
        await request.onEvent({ type: 'text_delta', delta: 'Done via Antigravity.' })
        return { externalSessionId: 'agy-session-1', finalText: 'Done via Antigravity.' }
      },
    }

    const adapters = new Map<ExternalAgentId, ExternalAgentAdapter>([['agy', fakeAgy]])
    store.setModelSelection('sess-ext-preset-1', 'agy', { model: 'gemini-4-hydrogen', reasoningEffort: 'high' })

    cleanups.push(installExternalTurnDriver({
      ctx,
      adapters,
      store,
      getSubprocess: () => ctx.get('subprocess') as SubprocessRuntime | undefined,
      getPermissionPolicy: () => 'allow',
      resolvePresetForSession: () => 'standard',
    }))

    const events: SessionEvent[] = []
    ctx.on('session/event', (_session, event) => { events.push(event) }, { global: true })
    const errors: unknown[] = []
    ctx.on('agent/error', ({ error }) => { errors.push(error) }, { global: true })

    // Simulate a preset plugin like `@deepseek-ai/dsh-time-context` that mounts in
    // `setup()` with `{ prepend: true }` and appends a message after `await next()`.
    const handle = await ctx.agents.create({
      sessionId: brandString<SessionId>('sess-ext-preset-1'),
      meta: { cwd: dir },
      agentOptions: { provider: 'deepseek', model: 'deepseek-chat' },
      setup: (agentCtx) => {
        agentCtx.on('agent/pre-step', async (_payload, next) => {
          const decision = await next()
          if (decision.kind === 'reject') return decision
          return {
            ...decision,
            messages: [
              ...decision.messages,
              createUserMessage({
                content: [{ type: 'text', text: 'Time sampled while preparing turn 1, step 1' }],
                source: { kind: 'user' },
              }),
            ],
          }
        }, { prepend: true })
      },
    })
    cleanups.push(() => handle.dispose())

    handle.agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'Create ticket' }],
      source: { kind: 'user' },
    }))
    await handle.agent.whenIdle()

    expect(errors).toEqual([])
    const turnEnd = events.findLast(e => e.type === 'turn/end')
    expect(turnEnd?.type === 'turn/end' ? turnEnd.data.reason.kind : undefined).toBe('completed')
    const userTexts = events
      .filter((e): e is Extract<SessionEvent, { type: 'user/message' }> => e.type === 'user/message')
      .map(e => e.data.content.map(b => b.type === 'text' ? b.text : '').join(''))
    expect(userTexts).toEqual(['Create ticket'])
    assertV4ToolStepLifecycle(events)
  })

  it('closes unresolved parallel tool calls cleanly with error tool/result before step/end if an external turn throws mid-step', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ext-err-tools-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))

    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionPlugin)
    await ctx.plugin(LlmPlugin)
    await ctx.plugin(ToolsPlugin)
    await ctx.plugin(NativeToolRegistryPlugin)
    await ctx.plugin(SystemPromptPlugin)
    await ctx.plugin(SubprocessLocalPlugin)
    await ctx.plugin(AgentRegistryPlugin)
    await ctx.plugin(AgentLoopPlugin)

    const store = new ExternalSessionStore(join(dir, 'sessions.json'))
    store.setAgent('sess-err-1', 'agy')

    const failingAgy: ExternalAgentAdapter = {
      id: 'agy',
      label: 'Antigravity',
      command: 'agy',
      permissionModes: [],
      probe: async () => ({
        available: true,
        command: 'agy',
        models: [{ id: 'default', name: 'Default' }],
        defaultModel: 'default',
        permissionModes: [],
      }),
      runTurn: async (_subprocess, request) => {
        await request.onEvent({ type: 'tool_start', callId: 'call-fail-1', name: 'bash', arguments: '{"cmd":"a"}' })
        await request.onEvent({ type: 'tool_start', callId: 'call-fail-2', name: 'bash', arguments: '{"cmd":"b"}' })
        throw new Error('ACP transport crashed mid-step')
      },
    }

    cleanups.push(installExternalTurnDriver({
      ctx,
      adapters: new Map([['agy', failingAgy]]),
      store,
      getSubprocess: () => ctx.get('subprocess') as SubprocessRuntime | undefined,
      getPermissionPolicy: () => 'allow',
      resolvePresetForSession: () => null,
    }))

    const events: SessionEvent[] = []
    ctx.on('session/event', (_session, event) => { events.push(event) }, { global: true })
    const errors: unknown[] = []
    ctx.on('agent/error', ({ error }) => { errors.push(error) }, { global: true })

    const handle = await ctx.agents.create({
      sessionId: brandString<SessionId>('sess-err-1'),
      meta: { cwd: dir },
      agentOptions: { provider: 'ext-agy', model: 'default' },
    })
    cleanups.push(() => handle.dispose())

    handle.agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'Trigger failure' }],
      source: { kind: 'user' },
    }))
    await handle.agent.whenIdle()

    expect(errors).toHaveLength(1)
    assertV4ToolStepLifecycle(events)
    const turnEnd = events.findLast(e => e.type === 'turn/end')
    expect(turnEnd?.type === 'turn/end' ? turnEnd.data.reason.kind : undefined).toBe('error')
  })

  it('closes pending tool calls with interrupted errors before step/end when turn abort fires mid-tool', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ext-abort-tools-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))

    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionPlugin)
    await ctx.plugin(LlmPlugin)
    await ctx.plugin(ToolsPlugin)
    await ctx.plugin(NativeToolRegistryPlugin)
    await ctx.plugin(SystemPromptPlugin)
    await ctx.plugin(SubprocessLocalPlugin)
    await ctx.plugin(AgentRegistryPlugin)
    await ctx.plugin(AgentLoopPlugin)

    const store = new ExternalSessionStore(join(dir, 'sessions.json'))
    store.setAgent('sess-abort-1', 'agy')

    let resolveStarted!: () => void
    const startedPromise = new Promise<void>((r) => { resolveStarted = r })

    const abortableAgy: ExternalAgentAdapter = {
      id: 'agy',
      label: 'Antigravity',
      command: 'agy',
      permissionModes: [],
      probe: async () => ({
        available: true,
        command: 'agy',
        models: [{ id: 'default', name: 'Default' }],
        defaultModel: 'default',
        permissionModes: [],
      }),
      runTurn: async (_subprocess, request) => {
        await request.onEvent({ type: 'tool_start', callId: 'call-abort-1', name: 'Run ask_question', arguments: '{}' })
        resolveStarted()
        await new Promise<void>((_, reject) => {
          request.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        })
        return { finalText: '' }
      },
    }

    cleanups.push(installExternalTurnDriver({
      ctx,
      adapters: new Map([['agy', abortableAgy]]),
      store,
      getSubprocess: () => ctx.get('subprocess') as SubprocessRuntime | undefined,
      getPermissionPolicy: () => 'allow',
      resolvePresetForSession: () => null,
    }))

    const events: SessionEvent[] = []
    ctx.on('session/event', (_session, event) => { events.push(event) }, { global: true })

    const handle = await ctx.agents.create({
      sessionId: brandString<SessionId>('sess-abort-1'),
      meta: { cwd: dir },
      agentOptions: { provider: 'ext-agy', model: 'default' },
    })
    cleanups.push(() => handle.dispose())

    handle.agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'Abort me mid tool' }],
      source: { kind: 'user' },
    }))
    await startedPromise
    handle.agent.cancel({ kind: 'user' })
    await handle.agent.whenIdle()

    assertV4ToolStepLifecycle(events)
    const turnEnd = events.findLast(e => e.type === 'turn/end')
    expect(turnEnd?.type === 'turn/end' ? turnEnd.data.reason.kind : undefined).toBe('aborted')
  })

  it('delivers steering submitted during a running external turn as another step in the same turn', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ext-steer-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))

    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionPlugin)
    await ctx.plugin(LlmPlugin)
    await ctx.plugin(ToolsPlugin)
    await ctx.plugin(NativeToolRegistryPlugin)
    await ctx.plugin(SystemPromptPlugin)
    await ctx.plugin(SubprocessLocalPlugin)
    await ctx.plugin(AgentRegistryPlugin)
    await ctx.plugin(AgentLoopPlugin)

    const store = new ExternalSessionStore(join(dir, 'sessions.json'))
    store.setAgent('sess-steer-1', 'agy')

    const firstStarted = Promise.withResolvers<void>()
    const releaseFirst = Promise.withResolvers<void>()
    const prompts: string[] = []
    const fakeAgy: ExternalAgentAdapter = {
      id: 'agy',
      label: 'Antigravity',
      command: 'agy',
      permissionModes: [],
      probe: async () => ({
        available: true,
        command: 'agy',
        models: [{ id: 'default', name: 'Default' }],
        defaultModel: 'default',
        permissionModes: [],
      }),
      runTurn: async (_subprocess, request) => {
        prompts.push(request.prompt)
        if (prompts.length === 1) {
          firstStarted.resolve()
          await releaseFirst.promise
          await request.onEvent({ type: 'text_delta', delta: 'first reply' })
          return { externalSessionId: 'agy-steer-session', finalText: 'first reply' }
        }
        expect(request.externalSessionId).toBe('agy-steer-session')
        await request.onEvent({ type: 'text_delta', delta: `steered:${request.prompt}` })
        return { externalSessionId: 'agy-steer-session', finalText: `steered:${request.prompt}` }
      },
    }

    cleanups.push(installExternalTurnDriver({
      ctx,
      adapters: new Map([['agy', fakeAgy]]),
      store,
      getSubprocess: () => ctx.get('subprocess') as SubprocessRuntime | undefined,
      getPermissionPolicy: () => 'allow',
      resolvePresetForSession: () => null,
    }))

    const errors: unknown[] = []
    ctx.on('agent/error', ({ error }) => { errors.push(error) }, { global: true })
    const events: SessionEvent[] = []
    ctx.on('session/event', (_session, event) => { events.push(event) }, { global: true })

    const handle = await ctx.agents.create({
      sessionId: brandString<SessionId>('sess-steer-1'),
      meta: { cwd: dir },
      agentOptions: { provider: 'ext-agy', model: 'default' },
    })
    cleanups.push(() => handle.dispose())

    const agent = handle.agent
    agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'start work' }],
      source: { kind: 'user' },
    }))
    await firstStarted.promise
    agent.steer(createUserMessage({
      content: [{ type: 'text', text: 'change direction' }],
      source: { kind: 'user' },
    }))
    releaseFirst.resolve()
    await agent.whenIdle()

    expect(errors).toEqual([])
    expect(prompts).toEqual(['start work', 'change direction'])
    expect(agent.inbox.nextStep).toEqual([])
    const userTexts = events
      .filter(event => event.type === 'user/message')
      .map(event => event.type === 'user/message'
        ? event.data.content.filter(block => block.type === 'text').map(block => block.text).join('')
        : '')
    expect(userTexts).toEqual(['start work', 'change direction'])
    const turnEnds = events.filter(event => event.type === 'turn/end')
    expect(turnEnds).toHaveLength(1)
    expect(turnEnds[0]?.type === 'turn/end' ? turnEnds[0].data.reason.kind : undefined).toBe('completed')
    assertV4ToolStepLifecycle(events)
  })

  it('drains follow-up input queued during a running external turn instead of stranding it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ext-queue-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))

    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionPlugin)
    await ctx.plugin(LlmPlugin)
    await ctx.plugin(ToolsPlugin)
    await ctx.plugin(NativeToolRegistryPlugin)
    await ctx.plugin(SystemPromptPlugin)
    await ctx.plugin(SubprocessLocalPlugin)
    await ctx.plugin(AgentRegistryPlugin)
    await ctx.plugin(AgentLoopPlugin)

    const store = new ExternalSessionStore(join(dir, 'sessions.json'))
    store.setAgent('sess-queue-1', 'agy')

    const firstStarted = Promise.withResolvers<void>()
    const releaseFirst = Promise.withResolvers<void>()
    const prompts: string[] = []
    const fakeAgy: ExternalAgentAdapter = {
      id: 'agy',
      label: 'Antigravity',
      command: 'agy',
      permissionModes: [],
      probe: async () => ({
        available: true,
        command: 'agy',
        models: [{ id: 'default', name: 'Default' }],
        defaultModel: 'default',
        permissionModes: [],
      }),
      runTurn: async (_subprocess, request) => {
        prompts.push(request.prompt)
        if (prompts.length === 1) {
          firstStarted.resolve()
          await releaseFirst.promise
        }
        await request.onEvent({ type: 'text_delta', delta: `reply:${request.prompt}` })
        return { externalSessionId: 'agy-queue-session', finalText: `reply:${request.prompt}` }
      },
    }

    cleanups.push(installExternalTurnDriver({
      ctx,
      adapters: new Map([['agy', fakeAgy]]),
      store,
      getSubprocess: () => ctx.get('subprocess') as SubprocessRuntime | undefined,
      getPermissionPolicy: () => 'allow',
      resolvePresetForSession: () => null,
    }))

    const errors: unknown[] = []
    ctx.on('agent/error', ({ error }) => { errors.push(error) }, { global: true })
    const events: SessionEvent[] = []
    ctx.on('session/event', (_session, event) => { events.push(event) }, { global: true })

    const handle = await ctx.agents.create({
      sessionId: brandString<SessionId>('sess-queue-1'),
      meta: { cwd: dir },
      agentOptions: { provider: 'ext-agy', model: 'default' },
    })
    cleanups.push(() => handle.dispose())

    const agent = handle.agent
    agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'start work' }],
      source: { kind: 'user' },
    }))
    await firstStarted.promise
    agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'queued task' }],
      source: { kind: 'user' },
    }))
    agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'queued task 2' }],
      source: { kind: 'user' },
    }))
    releaseFirst.resolve()

    await vi.waitFor(() => {
      expect(prompts).toEqual(['start work', 'queued task', 'queued task 2'])
    })
    await agent.whenIdle()

    expect(errors).toEqual([])
    expect(agent.inbox.nextTurn).toEqual([])
    const turnEnds = events.filter(event => event.type === 'turn/end')
    expect(turnEnds).toHaveLength(3)
    assertV4ToolStepLifecycle(events)
  })

  it('interrupts a running external turn on steering when the adapter cannot steer live', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ext-steer-fallback-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))

    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionPlugin)
    await ctx.plugin(LlmPlugin)
    await ctx.plugin(ToolsPlugin)
    await ctx.plugin(NativeToolRegistryPlugin)
    await ctx.plugin(SystemPromptPlugin)
    await ctx.plugin(SubprocessLocalPlugin)
    await ctx.plugin(AgentRegistryPlugin)
    await ctx.plugin(AgentLoopPlugin)

    const store = new ExternalSessionStore(join(dir, 'sessions.json'))
    store.setAgent('sess-steer-fallback', 'agy')

    const firstStarted = Promise.withResolvers<void>()
    let firstSignal: AbortSignal | undefined
    const prompts: string[] = []
    const fakeAgy: ExternalAgentAdapter = {
      id: 'agy',
      label: 'Antigravity',
      command: 'agy',
      permissionModes: [],
      probe: async () => ({
        available: true,
        command: 'agy',
        models: [{ id: 'default', name: 'Default' }],
        defaultModel: 'default',
        permissionModes: [],
      }),
      runTurn: async (_subprocess, request) => {
        prompts.push(request.prompt)
        if (prompts.length === 1) {
          await request.onEvent({ type: 'session', externalSessionId: 'agy-fallback-session' })
          firstSignal = request.signal
          firstStarted.resolve()
          await new Promise<void>((_resolve, reject) => {
            if (request.signal.aborted) {
              reject(request.signal.reason ?? new Error('aborted'))
              return
            }
            request.signal.addEventListener(
              'abort',
              () => reject(request.signal.reason ?? new Error('aborted')),
              { once: true },
            )
          })
        }
        await request.onEvent({ type: 'text_delta', delta: `reply:${request.prompt}` })
        return { externalSessionId: 'agy-fallback-session', finalText: `reply:${request.prompt}` }
      },
    }

    cleanups.push(installExternalTurnDriver({
      ctx,
      adapters: new Map([['agy', fakeAgy]]),
      store,
      getSubprocess: () => ctx.get('subprocess') as SubprocessRuntime | undefined,
      getPermissionPolicy: () => 'allow',
      resolvePresetForSession: () => null,
    }))

    const errors: unknown[] = []
    ctx.on('agent/error', ({ error }) => { errors.push(error) }, { global: true })
    const events: SessionEvent[] = []
    ctx.on('session/event', (_session, event) => { events.push(event) }, { global: true })

    const handle = await ctx.agents.create({
      sessionId: brandString<SessionId>('sess-steer-fallback'),
      meta: { cwd: dir },
      agentOptions: { provider: 'ext-agy', model: 'default' },
    })
    cleanups.push(() => handle.dispose())

    const agent = handle.agent
    agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'start work' }],
      source: { kind: 'user' },
    }))
    await firstStarted.promise
    agent.steer(createUserMessage({
      content: [{ type: 'text', text: 'change direction' }],
      source: { kind: 'user' },
    }))

    await vi.waitFor(() => {
      expect(prompts).toEqual(['start work', 'change direction'])
    })
    await agent.whenIdle()

    expect(firstSignal?.aborted).toBe(true)
    expect(errors).toEqual([])
    expect(agent.inbox.nextStep).toEqual([])
    const userTexts = events
      .filter(event => event.type === 'user/message')
      .map(event => event.type === 'user/message'
        ? event.data.content.filter(block => block.type === 'text').map(block => block.text).join('')
        : '')
    expect(userTexts).toEqual(['start work', 'change direction'])
    const turnEnds = events.filter(event => event.type === 'turn/end')
    expect(turnEnds).toHaveLength(1)
    expect(turnEnds[0]?.type === 'turn/end' ? turnEnds[0].data.reason.kind : undefined).toBe('completed')
    assertV4ToolStepLifecycle(events)
  })

  it('falls back to abort and resume when a live steer handler rejects the message', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ext-steer-reject-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))

    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionPlugin)
    await ctx.plugin(LlmPlugin)
    await ctx.plugin(ToolsPlugin)
    await ctx.plugin(NativeToolRegistryPlugin)
    await ctx.plugin(SystemPromptPlugin)
    await ctx.plugin(SubprocessLocalPlugin)
    await ctx.plugin(AgentRegistryPlugin)
    await ctx.plugin(AgentLoopPlugin)

    const store = new ExternalSessionStore(join(dir, 'sessions.json'))
    store.setAgent('sess-steer-reject', 'agy')

    const firstStarted = Promise.withResolvers<void>()
    let firstSignal: AbortSignal | undefined
    const prompts: string[] = []
    const fakeAgy: ExternalAgentAdapter = {
      id: 'agy',
      label: 'Antigravity',
      command: 'agy',
      permissionModes: [],
      supportsLiveSteer: true,
      probe: async () => ({
        available: true,
        command: 'agy',
        models: [{ id: 'default', name: 'Default' }],
        defaultModel: 'default',
        permissionModes: [],
      }),
      runTurn: async (_subprocess, request) => {
        prompts.push(request.prompt)
        await request.onEvent({ type: 'session', externalSessionId: 'agy-reject-session' })
        if (prompts.length === 1) {
          request.registerSteer?.(async () => false)
          firstSignal = request.signal
          firstStarted.resolve()
          await new Promise<void>((_resolve, reject) => {
            if (request.signal.aborted) {
              reject(request.signal.reason ?? new Error('aborted'))
              return
            }
            request.signal.addEventListener(
              'abort',
              () => reject(request.signal.reason ?? new Error('aborted')),
              { once: true },
            )
          })
        }
        await request.onEvent({ type: 'text_delta', delta: `reply:${request.prompt}` })
        return { externalSessionId: 'agy-reject-session', finalText: `reply:${request.prompt}` }
      },
    }

    cleanups.push(installExternalTurnDriver({
      ctx,
      adapters: new Map([['agy', fakeAgy]]),
      store,
      getSubprocess: () => ctx.get('subprocess') as SubprocessRuntime | undefined,
      getPermissionPolicy: () => 'allow',
      resolvePresetForSession: () => null,
    }))

    const errors: unknown[] = []
    ctx.on('agent/error', ({ error }) => { errors.push(error) }, { global: true })
    const events: SessionEvent[] = []
    ctx.on('session/event', (_session, event) => { events.push(event) }, { global: true })

    const handle = await ctx.agents.create({
      sessionId: brandString<SessionId>('sess-steer-reject'),
      meta: { cwd: dir },
      agentOptions: { provider: 'ext-agy', model: 'default' },
    })
    cleanups.push(() => handle.dispose())

    const agent = handle.agent
    agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'start work' }],
      source: { kind: 'user' },
    }))
    await firstStarted.promise
    agent.steer(createUserMessage({
      content: [{ type: 'text', text: 'change direction' }],
      source: { kind: 'user' },
    }))

    await vi.waitFor(() => {
      expect(prompts).toEqual(['start work', 'change direction'])
    })
    await agent.whenIdle()

    expect(firstSignal?.aborted).toBe(true)
    expect(errors).toEqual([])
    expect(agent.inbox.nextStep).toEqual([])
    const turnEnds = events.filter(event => event.type === 'turn/end')
    expect(turnEnds).toHaveLength(1)
    assertV4ToolStepLifecycle(events)
  })

  it('forwards steering to an adapter live handler without interrupting the running turn', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ext-steer-live-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))

    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionPlugin)
    await ctx.plugin(LlmPlugin)
    await ctx.plugin(ToolsPlugin)
    await ctx.plugin(NativeToolRegistryPlugin)
    await ctx.plugin(SystemPromptPlugin)
    await ctx.plugin(SubprocessLocalPlugin)
    await ctx.plugin(AgentRegistryPlugin)
    await ctx.plugin(AgentLoopPlugin)

    const store = new ExternalSessionStore(join(dir, 'sessions.json'))
    store.setAgent('sess-steer-live', 'agy')

    const firstStarted = Promise.withResolvers<void>()
    const releaseFirst = Promise.withResolvers<void>()
    let firstSignal: AbortSignal | undefined
    const prompts: string[] = []
    const steeredPrompts: string[] = []
    const fakeAgy: ExternalAgentAdapter = {
      id: 'agy',
      label: 'Antigravity',
      command: 'agy',
      permissionModes: [],
      supportsLiveSteer: true,
      probe: async () => ({
        available: true,
        command: 'agy',
        models: [{ id: 'default', name: 'Default' }],
        defaultModel: 'default',
        permissionModes: [],
      }),
      runTurn: async (_subprocess, request) => {
        prompts.push(request.prompt)
        firstSignal = request.signal
        request.registerSteer?.(async (input) => {
          steeredPrompts.push(input.prompt)
          return true
        })
        await request.onEvent({ type: 'session', externalSessionId: 'agy-live-session' })
        firstStarted.resolve()
        await releaseFirst.promise
        await request.onEvent({ type: 'text_delta', delta: 'live reply' })
        return { externalSessionId: 'agy-live-session', finalText: 'live reply' }
      },
    }

    cleanups.push(installExternalTurnDriver({
      ctx,
      adapters: new Map([['agy', fakeAgy]]),
      store,
      getSubprocess: () => ctx.get('subprocess') as SubprocessRuntime | undefined,
      getPermissionPolicy: () => 'allow',
      resolvePresetForSession: () => null,
    }))

    const errors: unknown[] = []
    ctx.on('agent/error', ({ error }) => { errors.push(error) }, { global: true })
    const events: SessionEvent[] = []
    ctx.on('session/event', (_session, event) => { events.push(event) }, { global: true })

    const handle = await ctx.agents.create({
      sessionId: brandString<SessionId>('sess-steer-live'),
      meta: { cwd: dir },
      agentOptions: { provider: 'ext-agy', model: 'default' },
    })
    cleanups.push(() => handle.dispose())

    const agent = handle.agent
    agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'start work' }],
      source: { kind: 'user' },
    }))
    await firstStarted.promise
    agent.steer(createUserMessage({
      content: [{ type: 'text', text: 'change direction' }],
      source: { kind: 'user' },
    }))

    await vi.waitFor(() => {
      expect(steeredPrompts).toEqual(['change direction'])
    })
    agent.steer(createUserMessage({
      content: [{ type: 'text', text: 'also check tests' }],
      source: { kind: 'user' },
    }))
    await vi.waitFor(() => {
      expect(steeredPrompts).toEqual(['change direction', 'also check tests'])
    })
    expect(firstSignal?.aborted).toBe(false)
    releaseFirst.resolve()
    await agent.whenIdle()

    expect(errors).toEqual([])
    expect(prompts).toEqual(['start work'])
    expect(agent.inbox.nextStep).toEqual([])
    const userTexts = events
      .filter(event => event.type === 'user/message')
      .map(event => event.type === 'user/message'
        ? event.data.content.filter(block => block.type === 'text').map(block => block.text).join('')
        : '')
    expect(userTexts).toEqual(['start work', 'change direction', 'also check tests'])
    const turnEnds = events.filter(event => event.type === 'turn/end')
    expect(turnEnds).toHaveLength(1)
    assertV4ToolStepLifecycle(events)
  })

  it('fails closed when terminalConfirmed is false and isolates pre-tool interim narration from final step', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ext-fail-closed-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))

    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionPlugin)
    await ctx.plugin(LlmPlugin)
    await ctx.plugin(ToolsPlugin)
    await ctx.plugin(NativeToolRegistryPlugin)
    await ctx.plugin(SystemPromptPlugin)
    await ctx.plugin(SubprocessLocalPlugin)
    await ctx.plugin(AgentRegistryPlugin)
    await ctx.plugin(AgentLoopPlugin)

    const store = new ExternalSessionStore(join(dir, 'sessions.json'))
    store.setAgent('sess-fc-1', 'claude-code')
    store.setAgent('sess-nar-1', 'agy')
    store.setAgent('sess-nar-2', 'agy')

    const truncatedClaude: ExternalAgentAdapter = {
      id: 'claude-code',
      label: 'Claude Code',
      command: 'claude',
      permissionModes: [],
      probe: async () => ({
        available: true,
        command: 'claude',
        models: [{ id: 'default', name: 'Default' }],
        defaultModel: 'default',
        permissionModes: [],
      }),
      runTurn: async (_subprocess, request) => {
        await request.onEvent({ type: 'text_delta', delta: 'Partial pre-crash narration' })
        return {
          finalText: 'Partial pre-crash narration',
          terminalConfirmed: false,
          error: 'claude stream ended without terminal result',
        }
      },
    }

    let agyMode: 'empty-after-tool' | 'final-after-tool' = 'empty-after-tool'
    const narrationAgy: ExternalAgentAdapter = {
      id: 'agy',
      label: 'Antigravity',
      command: 'agy',
      permissionModes: [],
      probe: async () => ({
        available: true,
        command: 'agy',
        models: [{ id: 'default', name: 'Default' }],
        defaultModel: 'default',
        permissionModes: [],
      }),
      runTurn: async (_subprocess, request) => {
        await request.onEvent({ type: 'text_delta', delta: 'Let me inspect the files first.' })
        await request.onEvent({ type: 'tool_start', callId: 't-1', name: 'read_file', arguments: '{}' })
        await request.onEvent({ type: 'tool_result', callId: 't-1', content: 'ok', isError: false })
        return agyMode === 'empty-after-tool'
          ? { finalText: '', terminalConfirmed: true }
          : { finalText: 'Delivered final answer', terminalConfirmed: true }
      },
    }

    cleanups.push(installExternalTurnDriver({
      ctx,
      adapters: new Map<ExternalAgentId, ExternalAgentAdapter>([
        ['claude-code', truncatedClaude],
        ['agy', narrationAgy],
      ]),
      store,
      getSubprocess: () => ctx.get('subprocess') as SubprocessRuntime | undefined,
      getPermissionPolicy: () => 'allow',
      resolvePresetForSession: () => null,
    }))

    const eventsBySession = new Map<string, SessionEvent[]>()
    const errors: unknown[] = []
    ctx.on('session/event', (session, event) => {
      const list = eventsBySession.get(session.id) ?? []
      list.push(event)
      eventsBySession.set(session.id, list)
    }, { global: true })
    ctx.on('agent/error', ({ error }) => { errors.push(error) }, { global: true })

    const fcHandle = await ctx.agents.create({
      sessionId: brandString<SessionId>('sess-fc-1'),
      meta: { cwd: dir },
      agentOptions: { provider: 'ext-claude-code', model: 'default' },
    })
    cleanups.push(() => fcHandle.dispose())
    fcHandle.agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'Run task' }],
      source: { kind: 'user' },
    }))
    await fcHandle.agent.whenIdle()
    expect(errors).toHaveLength(1)
    expect(String(errors[0])).toContain('without terminal result')
    const fcEvents = eventsBySession.get('sess-fc-1') ?? []
    assertV4ToolStepLifecycle(fcEvents)
    const fcTurnEnd = fcEvents.findLast(e => e.type === 'turn/end')
    expect(fcTurnEnd?.type === 'turn/end' ? fcTurnEnd.data.reason.kind : undefined).toBe('error')

    agyMode = 'empty-after-tool'
    const nar1Handle = await ctx.agents.create({
      sessionId: brandString<SessionId>('sess-nar-1'),
      meta: { cwd: dir },
      agentOptions: { provider: 'ext-agy', model: 'default' },
    })
    cleanups.push(() => nar1Handle.dispose())
    nar1Handle.agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'Check files' }],
      source: { kind: 'user' },
    }))
    await nar1Handle.agent.whenIdle()
    const nar1Events = eventsBySession.get('sess-nar-1') ?? []
    assertV4ToolStepLifecycle(nar1Events)
    const nar1Msgs = nar1Events.filter((e): e is Extract<SessionEvent, { type: 'assistant/message' }> => e.type === 'assistant/message')
    expect(nar1Msgs).toHaveLength(1)

    agyMode = 'final-after-tool'
    const nar2Handle = await ctx.agents.create({
      sessionId: brandString<SessionId>('sess-nar-2'),
      meta: { cwd: dir },
      agentOptions: { provider: 'ext-agy', model: 'default' },
    })
    cleanups.push(() => nar2Handle.dispose())
    nar2Handle.agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'Check and summarize' }],
      source: { kind: 'user' },
    }))
    await nar2Handle.agent.whenIdle()
    const nar2Events = eventsBySession.get('sess-nar-2') ?? []
    assertV4ToolStepLifecycle(nar2Events)
    const nar2Msgs = nar2Events.filter((e): e is Extract<SessionEvent, { type: 'assistant/message' }> => e.type === 'assistant/message')
    expect(nar2Msgs).toHaveLength(2)
    expect(nar2Msgs[1]?.data.message.content).toEqual([{ type: 'text', text: 'Delivered final answer' }])
  })

  it('self-heals ResumeRejected by clearing externalSessionId and retrying once fresh, while preserving healthy pointers on transient errors', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ext-resume-heal-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))

    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionPlugin)
    await ctx.plugin(LlmPlugin)
    await ctx.plugin(ToolsPlugin)
    await ctx.plugin(NativeToolRegistryPlugin)
    await ctx.plugin(SystemPromptPlugin)
    await ctx.plugin(SubprocessLocalPlugin)
    await ctx.plugin(AgentRegistryPlugin)
    await ctx.plugin(AgentLoopPlugin)

    const store = new ExternalSessionStore(join(dir, 'sessions.json'))
    store.setAgent('sess-heal-1', 'agy', { externalSessionId: 'dead-ext-1' })
    store.setAgent('sess-transient-1', 'agy', { externalSessionId: 'healthy-ext-9' })

    const seenResumeArgs: Array<{ session: string | undefined; extId: string | undefined }> = []
    let mode: 'heal' | 'transient' = 'heal'

    const fakeAgy: ExternalAgentAdapter = {
      id: 'agy',
      label: 'Antigravity',
      command: 'agy',
      permissionModes: [],
      probe: async () => ({
        available: true,
        command: 'agy',
        models: [{ id: 'default', name: 'Default' }],
        defaultModel: 'default',
        permissionModes: [],
      }),
      runTurn: async (_subprocess, request) => {
        seenResumeArgs.push({ session: request.dshSessionId, extId: request.externalSessionId })
        if (mode === 'heal') {
          if (request.externalSessionId === 'dead-ext-1') {
            throw new ExternalResumeRejectedError('Invalid session identifier dead-ext-1')
          }
          await request.onEvent({ type: 'session', externalSessionId: 'fresh-ext-2' })
          await request.onEvent({ type: 'text_delta', delta: 'Recovered cleanly' })
          return { externalSessionId: 'fresh-ext-2', finalText: 'Recovered cleanly', terminalConfirmed: true }
        }
        throw new Error('HTTP 503 Service Unavailable')
      },
    }

    cleanups.push(installExternalTurnDriver({
      ctx,
      adapters: new Map([['agy', fakeAgy]]),
      store,
      getSubprocess: () => ctx.get('subprocess') as SubprocessRuntime | undefined,
      getPermissionPolicy: () => 'allow',
      resolvePresetForSession: () => null,
    }))

    const errors: unknown[] = []
    ctx.on('agent/error', ({ error }) => { errors.push(error) }, { global: true })
    const events: SessionEvent[] = []
    ctx.on('session/event', (s, e) => { if (s.id === 'sess-heal-1') events.push(e) }, { global: true })

    const healHandle = await ctx.agents.create({
      sessionId: brandString<SessionId>('sess-heal-1'),
      meta: { cwd: dir },
      agentOptions: { provider: 'ext-agy', model: 'default' },
    })
    cleanups.push(() => healHandle.dispose())
    healHandle.agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'Continue work' }],
      source: { kind: 'user' },
    }))
    await healHandle.agent.whenIdle()

    expect(errors).toEqual([])
    expect(seenResumeArgs).toEqual([
      { session: 'sess-heal-1', extId: 'dead-ext-1' },
      { session: 'sess-heal-1', extId: undefined },
    ])
    expect(store.get('sess-heal-1')?.externalSessionId).toBe('fresh-ext-2')
    assertV4ToolStepLifecycle(events)

    mode = 'transient'
    seenResumeArgs.length = 0
    const trHandle = await ctx.agents.create({
      sessionId: brandString<SessionId>('sess-transient-1'),
      meta: { cwd: dir },
      agentOptions: { provider: 'ext-agy', model: 'default' },
    })
    cleanups.push(() => trHandle.dispose())
    trHandle.agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'Try again' }],
      source: { kind: 'user' },
    }))
    await trHandle.agent.whenIdle()

    expect(seenResumeArgs).toEqual([{ session: 'sess-transient-1', extId: 'healthy-ext-9' }])
    expect(store.get('sess-transient-1')?.externalSessionId).toBe('healthy-ext-9')
    expect(errors).toHaveLength(1)
    expect(String(errors[0])).toContain('HTTP 503')
  })

  it('reconciles mid-turn promoted non-background tools and clears finished tasks when a turn ends or fails', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ext-settle-tasks-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))

    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionPlugin)
    await ctx.plugin(LlmPlugin)
    await ctx.plugin(ToolsPlugin)
    await ctx.plugin(NativeToolRegistryPlugin)
    await ctx.plugin(SystemPromptPlugin)
    await ctx.plugin(SubprocessLocalPlugin)
    await ctx.plugin(AgentRegistryPlugin)
    await ctx.plugin(AgentLoopPlugin)

    const store = new ExternalSessionStore(join(dir, 'sessions.json'))
    store.setAgent('sess-settle-1', 'agy')
    store.setAgent('sess-settle-err', 'agy')

    let mode: 'mixed-turn' | 'error-turn' | 'turn2-error-after-bg-done' = 'mixed-turn'
    const asyncListeners = new Set<(event: ExternalAsyncEvent) => void>()
    const fakeAgy: ExternalAgentAdapter = {
      id: 'agy',
      label: 'Antigravity',
      command: 'agy',
      permissionModes: [],
      probe: async () => ({
        available: true,
        command: 'agy',
        models: [{ id: 'default', name: 'Default' }],
        defaultModel: 'default',
        permissionModes: [],
      }),
      subscribeBackground: (_sid, listener) => {
        asyncListeners.add(listener)
        return () => { asyncListeners.delete(listener) }
      },
      runTurn: async (_subprocess, request) => {
        if (mode === 'mixed-turn') {
          await request.onEvent({
            type: 'tool_start',
            callId: 'read-1',
            name: 'File skills/do/SKILL.md',
            toolName: 'read_file',
            kind: 'read',
            arguments: '{"Path":"skills/do/SKILL.md"}',
          })
          await request.onEvent({
            type: 'tool_start',
            callId: 'manage-1',
            name: 'Run manage_task',
            toolName: 'manage_task',
            kind: 'other',
            arguments: '{"Action":"status"}',
          })
          await request.onEvent({ type: 'thinking_delta', delta: 'Continuing next step...' })
          await request.onEvent({
            type: 'tool_start',
            callId: 'bg-cmd-keep',
            name: 'pnpm test',
            toolName: 'run_command',
            kind: 'execute',
            arguments: '{"CommandLine":"pnpm test","WaitMsBeforeAsync":500}',
          })
          await request.onEvent({ type: 'text_delta', delta: 'Command continues in background.' })
          return {
            externalSessionId: 'agy-settle-1',
            finalText: 'Command continues in background.',
            pendingToolCallIds: ['bg-cmd-keep'],
            terminalConfirmed: true,
          }
        }
        if (mode === 'turn2-error-after-bg-done') {
          throw new Error('Turn 2 failed before drain')
        }
        await request.onEvent({
          type: 'tool_start',
          callId: 'err-cmd-1',
          name: 'pnpm build',
          toolName: 'run_command',
          kind: 'execute',
          arguments: '{"CommandLine":"pnpm build","WaitMsBeforeAsync":500}',
        })
        await request.onEvent({ type: 'thinking_delta', delta: 'Waiting before crash...' })
        throw new Error('ACP crashed mid-turn')
      },
    }

    cleanups.push(installExternalTurnDriver({
      ctx,
      adapters: new Map([['agy', fakeAgy]]),
      store,
      getSubprocess: () => ctx.get('subprocess') as SubprocessRuntime | undefined,
      getPermissionPolicy: () => 'allow',
      resolvePresetForSession: () => null,
    }))

    const eventsBySession = new Map<string, SessionEvent[]>()
    ctx.on('session/event', (session, event) => {
      const list = eventsBySession.get(session.id) ?? []
      list.push(event)
      eventsBySession.set(session.id, list)
    }, { global: true })
    const errors: unknown[] = []
    ctx.on('agent/error', ({ error }) => { errors.push(error) }, { global: true })

    const handle = await ctx.agents.create({
      sessionId: brandString<SessionId>('sess-settle-1'),
      meta: { cwd: dir },
      agentOptions: { provider: 'ext-agy', model: 'default' },
    })
    cleanups.push(() => handle.dispose())

    handle.agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'Run mixed tools' }],
      source: { kind: 'user' },
    }))
    await handle.agent.whenIdle()

    expect(errors).toEqual([])
    const tasksAfterTurn = store.getTasks('sess-settle-1')
    const runningTasks = tasksAfterTurn.filter(t => t.status === 'running')
    expect(runningTasks.map(t => t.taskId)).toEqual(['bg-cmd-keep'])
    expect(tasksAfterTurn.some(t => t.taskId === 'read-1' && t.status === 'running')).toBe(false)
    expect(tasksAfterTurn.some(t => t.taskId === 'manage-1' && t.status === 'running')).toBe(false)
    assertV4ToolStepLifecycle(eventsBySession.get('sess-settle-1') ?? [])

    // Background task completes between turns, then Turn 2 throws before consuming it: backgroundActive must clear.
    for (const l of asyncListeners) {
      l({ type: 'tool_result', callId: 'bg-cmd-keep', content: 'ok', isError: false })
    }
    expect(store.getTasks('sess-settle-1').find(t => t.taskId === 'bg-cmd-keep')?.status).toBe('completed')
    mode = 'turn2-error-after-bg-done'
    handle.agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'Next turn fails' }],
      source: { kind: 'user' },
    }))
    await handle.agent.whenIdle()
    expect(store.isBackgroundActive('sess-settle-1')).toBe(false)
    expect(store.getTasks('sess-settle-1')).toEqual([])
    expect(errors).toHaveLength(1)

    // Non-aborted turn error must not leave tools promoted mid-turn stuck as running.
    mode = 'error-turn'
    store.setBackgroundActive('sess-settle-err', true)
    const errHandle = await ctx.agents.create({
      sessionId: brandString<SessionId>('sess-settle-err'),
      meta: { cwd: dir },
      agentOptions: { provider: 'ext-agy', model: 'default' },
    })
    cleanups.push(() => errHandle.dispose())

    errHandle.agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'Crash mid-turn' }],
      source: { kind: 'user' },
    }))
    await errHandle.agent.whenIdle()

    expect(errors).toHaveLength(2)
    expect(store.getTasks('sess-settle-err').filter(t => t.status === 'running')).toEqual([])
    assertV4ToolStepLifecycle(eventsBySession.get('sess-settle-err') ?? [])
  })

  it('normalizes file:// links across streamed deltas and fallbackText so DSH Markdown renders clickable file buttons', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ext-file-links-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))

    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionPlugin)
    await ctx.plugin(LlmPlugin)
    await ctx.plugin(ToolsPlugin)
    await ctx.plugin(NativeToolRegistryPlugin)
    await ctx.plugin(SystemPromptPlugin)
    await ctx.plugin(SubprocessLocalPlugin)
    await ctx.plugin(AgentRegistryPlugin)
    await ctx.plugin(AgentLoopPlugin)

    const store = new ExternalSessionStore(join(dir, 'sessions.json'))
    store.setAgent('sess-links-stream', 'agy')
    store.setAgent('sess-links-fallback', 'agy')

    let mode: 'stream' | 'fallback' = 'stream'
    const fakeAgy: ExternalAgentAdapter = {
      id: 'agy',
      label: 'Antigravity',
      command: 'agy',
      permissionModes: [],
      probe: async () => ({
        available: true,
        command: 'agy',
        models: [{ id: 'default', name: 'Default' }],
        defaultModel: 'default',
        permissionModes: [],
      }),
      runTurn: async (_subprocess, request) => {
        if (mode === 'stream') {
          const chunks = [
            'See [align-card.md](fi',
            'le:///Users/zhanglei/home-repos/scratch/align-card.md) and ',
            '[claude.ts](file://localhost/Users/zhanglei/home-repos/src/claude.ts#L683-L684).',
          ]
          for (const delta of chunks) {
            await request.onEvent({ type: 'text_delta', delta })
          }
          return { finalText: chunks.join(''), terminalConfirmed: true }
        }
        return {
          finalText: 'Fallback [notes.md](file:///Users/zhanglei/notes.md:12) and `[keep](file:///Users/zhanglei/raw.md)`',
          terminalConfirmed: true,
        }
      },
    }

    cleanups.push(installExternalTurnDriver({
      ctx,
      adapters: new Map([['agy', fakeAgy]]),
      store,
      getSubprocess: () => ctx.get('subprocess') as SubprocessRuntime | undefined,
      getPermissionPolicy: () => 'allow',
      resolvePresetForSession: () => null,
    }))

    const eventsBySession = new Map<string, SessionEvent[]>()
    ctx.on('session/event', (session, event) => {
      const list = eventsBySession.get(session.id) ?? []
      list.push(event)
      eventsBySession.set(session.id, list)
    }, { global: true })

    const streamFrames: AssistantStreamFrame[] = []
    ctx.on('agent/assistant-stream', ({ agent, frame }) => {
      if (agent.id === 'sess-links-stream') streamFrames.push(frame)
    }, { global: true })

    const h1 = await ctx.agents.create({
      sessionId: brandString<SessionId>('sess-links-stream'),
      meta: { cwd: dir },
      agentOptions: { provider: 'ext-agy', model: 'default' },
    })
    cleanups.push(() => h1.dispose())
    h1.agent.followup(createUserMessage({ content: [{ type: 'text', text: 'stream links' }], source: { kind: 'user' } }))
    await h1.agent.whenIdle()

    const streamEvents = eventsBySession.get('sess-links-stream') ?? []
    assertV4ToolStepLifecycle(streamEvents)
    const assistantMsg = streamEvents.find((e): e is Extract<SessionEvent, { type: 'assistant/message' }> => e.type === 'assistant/message')
    const renderedText = assistantMsg?.data.message.content.filter(b => b.type === 'text').map(b => b.text).join('') ?? ''

    expect(renderedText).toBe(
      'See [align-card.md](/Users/zhanglei/home-repos/scratch/align-card.md) and '
      + '[claude.ts](/Users/zhanglei/home-repos/src/claude.ts#L683-L684).',
    )
    const liveStreamedText = streamFrames
      .filter((f): f is Extract<AssistantStreamFrame, { type: 'chunk' }> & { chunk: { type: 'text-delta'; text: string } } =>
        f.type === 'chunk' && f.chunk.type === 'text-delta')
      .map(f => f.chunk.text)
      .join('')
    expect(liveStreamedText).toBe(renderedText)

    mode = 'fallback'
    const h2 = await ctx.agents.create({
      sessionId: brandString<SessionId>('sess-links-fallback'),
      meta: { cwd: dir },
      agentOptions: { provider: 'ext-agy', model: 'default' },
    })
    cleanups.push(() => h2.dispose())
    h2.agent.followup(createUserMessage({ content: [{ type: 'text', text: 'fallback links' }], source: { kind: 'user' } }))
    await h2.agent.whenIdle()

    const fallbackEvents = eventsBySession.get('sess-links-fallback') ?? []
    assertV4ToolStepLifecycle(fallbackEvents)
    const fallbackMsg = fallbackEvents.find((e): e is Extract<SessionEvent, { type: 'assistant/message' }> => e.type === 'assistant/message')
    const fallbackRendered = fallbackMsg?.data.message.content.filter(b => b.type === 'text').map(b => b.text).join('') ?? ''
    expect(fallbackRendered).toBe(
      'Fallback [notes.md](/Users/zhanglei/notes.md:12) and `[keep](file:///Users/zhanglei/raw.md)`',
    )
  })
})

describe('external turn driver recovery paths', () => {
  const cleanups: Array<() => Promise<void> | void> = []

  afterEach(async () => {
    for (const fn of cleanups.splice(0).reverse()) {
      await fn()
    }
  })

  async function setup(): Promise<{ ctx: Context; dir: string; events: SessionEvent[]; errors: unknown[] }> {
    const dir = mkdtempSync(join(tmpdir(), 'ext-recovery-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionPlugin)
    await ctx.plugin(LlmPlugin)
    await ctx.plugin(ToolsPlugin)
    await ctx.plugin(NativeToolRegistryPlugin)
    await ctx.plugin(SystemPromptPlugin)
    await ctx.plugin(SubprocessLocalPlugin)
    await ctx.plugin(AgentRegistryPlugin)
    await ctx.plugin(AgentLoopPlugin)
    const events: SessionEvent[] = []
    ctx.on('session/event', (_session, event) => {
      events.push(event)
    }, { global: true })
    const errors: unknown[] = []
    ctx.on('agent/error', ({ error }) => {
      errors.push(error)
    }, { global: true })
    return { ctx, dir, events, errors }
  }

  function fakeAdapter(runTurn: ExternalAgentAdapter['runTurn']): ExternalAgentAdapter {
    return {
      id: 'agy',
      label: 'Antigravity',
      command: 'agy',
      permissionModes: [],
      probe: async () => ({
        available: true,
        command: 'agy',
        models: [{ id: 'default', name: 'Default' }],
        defaultModel: 'default',
        permissionModes: [],
      }),
      runTurn,
    }
  }

  it('appends the adapter finalText when the turn streamed only reasoning', async () => {
    const { ctx, dir, events, errors } = await setup()
    const store = new ExternalSessionStore(join(dir, 'sessions.json'))
    store.setAgent('sess-reasoning-fallback', 'agy')
    cleanups.push(installExternalTurnDriver({
      ctx,
      adapters: new Map<ExternalAgentId, ExternalAgentAdapter>([
        ['agy', fakeAdapter(async (_subprocess, request) => {
          await request.onEvent({ type: 'thinking_delta', delta: 'Working through the answer.' })
          return { finalText: 'Delivered final answer.', terminalConfirmed: true }
        })],
      ]),
      store,
      getSubprocess: () => ctx.get('subprocess') as SubprocessRuntime | undefined,
      getPermissionPolicy: () => 'allow',
      resolvePresetForSession: () => null,
    }))

    const handle = await ctx.agents.create({
      sessionId: brandString<SessionId>('sess-reasoning-fallback'),
      meta: { cwd: dir },
      agentOptions: { provider: 'ext-agy', model: 'default' },
    })
    cleanups.push(() => handle.dispose())
    handle.agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'Answer after thinking' }],
      source: { kind: 'user' },
    }))
    await handle.agent.whenIdle()

    expect(errors).toEqual([])
    const messages = events.filter((event): event is Extract<SessionEvent, { type: 'assistant/message' }> => event.type === 'assistant/message')
    expect(messages.at(-1)?.data.message.content).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'reasoning' }),
      { type: 'text', text: 'Delivered final answer.' },
    ]))
    assertV4ToolStepLifecycle(events)
  })

  it('reports an error when the CLI finishes with reasoning but no final reply', async () => {
    const { ctx, dir, events, errors } = await setup()
    const store = new ExternalSessionStore(join(dir, 'sessions.json'))
    store.setAgent('sess-reasoning-only', 'agy')
    cleanups.push(installExternalTurnDriver({
      ctx,
      adapters: new Map<ExternalAgentId, ExternalAgentAdapter>([
        ['agy', fakeAdapter(async (_subprocess, request) => {
          await request.onEvent({ type: 'thinking_delta', delta: 'Inspecting the knowledge base' })
          await request.onEvent({ type: 'tool_start', callId: 'read-1', name: 'read_file', arguments: '{}' })
          await request.onEvent({ type: 'tool_result', callId: 'read-1', content: 'file contents', isError: false })
          await request.onEvent({ type: 'thinking_delta', delta: 'Finishing the analysis without a reply' })
          await request.onEvent({ type: 'text_delta', delta: '\n' })
          return { finalText: '\n', terminalConfirmed: true }
        })],
      ]),
      store,
      getSubprocess: () => ctx.get('subprocess') as SubprocessRuntime | undefined,
      getPermissionPolicy: () => 'allow',
      resolvePresetForSession: () => null,
    }))

    const handle = await ctx.agents.create({
      sessionId: brandString<SessionId>('sess-reasoning-only'),
      meta: { cwd: dir },
      agentOptions: { provider: 'ext-agy', model: 'default' },
    })
    cleanups.push(() => handle.dispose())
    handle.agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'Explain the knowledge base' }],
      source: { kind: 'user' },
    }))
    await handle.agent.whenIdle()

    expect(errors).toHaveLength(1)
    expect(String(errors[0])).toContain('without a final reply')
    const turnEnd = events.findLast(event => event.type === 'turn/end')
    expect(turnEnd?.type === 'turn/end' ? turnEnd.data.reason.kind : undefined).toBe('error')
    const messages = events.filter((event): event is Extract<SessionEvent, { type: 'assistant/message' }> => event.type === 'assistant/message')
    expect(messages.at(-1)?.data.message.content.some(
      block => block.type === 'reasoning' && block.text.includes('Finishing the analysis without a reply'),
    )).toBe(true)
    assertV4ToolStepLifecycle(events)
  })

  it('settles the remaining pending tools when a tool/result append throws', async () => {
    const { ctx, dir, events, errors } = await setup()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const store = new ExternalSessionStore(join(dir, 'sessions.json'))
      store.setAgent('sess-recover-1', 'agy')
      cleanups.push(installExternalTurnDriver({
        ctx,
        adapters: new Map<ExternalAgentId, ExternalAgentAdapter>([
          ['agy', fakeAdapter(async (_subprocess, request) => {
            await request.onEvent({ type: 'tool_start', callId: 'a-1', name: 'read_file', arguments: '{}' })
            await request.onEvent({ type: 'tool_start', callId: 'a-2', name: 'read_file', arguments: '{}' })
            throw new Error('adapter crashed mid-tool')
          })],
        ]),
        store,
        getSubprocess: () => ctx.get('subprocess') as SubprocessRuntime | undefined,
        getPermissionPolicy: () => 'allow',
        resolvePresetForSession: () => null,
      }))

      const handle = await ctx.agents.create({
        sessionId: brandString<SessionId>('sess-recover-1'),
        meta: { cwd: dir },
        agentOptions: { provider: 'ext-agy', model: 'default' },
      })
      cleanups.push(() => handle.dispose())

      const session = handle.agent.session
      const originalAppend = session.append.bind(session)
      const attempted: string[] = []
      session.append = ((type: string, data: unknown, ...opts: unknown[]) => {
        if (type === 'tool/result') {
          const callId = (data as { message?: { toolCallId?: string } }).message?.toolCallId
          if (callId !== undefined) attempted.push(callId)
          if (callId === 'a-1') throw new Error('append failed')
        }
        return (originalAppend as (...args: unknown[]) => unknown)(type, data, ...opts)
      }) as unknown as typeof session.append

      handle.agent.followup(createUserMessage({
        content: [{ type: 'text', text: 'Run two tools' }],
        source: { kind: 'user' },
      }))
      await handle.agent.whenIdle()

      expect(errors).toHaveLength(1)
      expect(String(errors[0])).toContain('adapter crashed mid-tool')
      expect(attempted).toEqual(['a-1', 'a-2'])
      expect(events.filter(e => e.type === 'tool/result').map(e => e.data.message.toolCallId)).toEqual(['a-2'])
      expect(warn.mock.calls.some(call => String(call[0]).includes('failed tool/result'))).toBe(true)
    } finally {
      warn.mockRestore()
    }
  })

  it('closes the open step once and still rethrows when step/end append fails', async () => {
    const { ctx, dir, events, errors } = await setup()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const store = new ExternalSessionStore(join(dir, 'sessions.json'))
      store.setAgent('sess-recover-2', 'agy')
      cleanups.push(installExternalTurnDriver({
        ctx,
        adapters: new Map<ExternalAgentId, ExternalAgentAdapter>([
          ['agy', fakeAdapter(async (_subprocess, request) => {
            await request.onEvent({ type: 'tool_start', callId: 'b-1', name: 'read_file', arguments: '{}' })
            throw new Error('adapter crashed after tool start')
          })],
        ]),
        store,
        getSubprocess: () => ctx.get('subprocess') as SubprocessRuntime | undefined,
        getPermissionPolicy: () => 'allow',
        resolvePresetForSession: () => null,
      }))

      const handle = await ctx.agents.create({
        sessionId: brandString<SessionId>('sess-recover-2'),
        meta: { cwd: dir },
        agentOptions: { provider: 'ext-agy', model: 'default' },
      })
      cleanups.push(() => handle.dispose())

      const session = handle.agent.session
      const originalAppend = session.append.bind(session)
      let stepEndAttempts = 0
      session.append = ((type: string, data: unknown, ...opts: unknown[]) => {
        if (type === 'step/end') {
          stepEndAttempts += 1
          throw new Error('step/end append failed')
        }
        return (originalAppend as (...args: unknown[]) => unknown)(type, data, ...opts)
      }) as unknown as typeof session.append

      handle.agent.followup(createUserMessage({
        content: [{ type: 'text', text: 'Crash with an open step' }],
        source: { kind: 'user' },
      }))
      await handle.agent.whenIdle()

      expect(stepEndAttempts).toBe(1)
      expect(errors).toHaveLength(1)
      expect(String(errors[0])).toContain('adapter crashed after tool start')
      expect(events.filter(e => e.type === 'turn/end')).toHaveLength(1)
      expect(warn.mock.calls.some(call => String(call[0]).includes('step/end after error'))).toBe(true)
    } finally {
      warn.mockRestore()
    }
  })

  it('drops pre-tool narration for both synthetic subagent cards and direct tool starts', async () => {
    const { ctx, dir, events, errors } = await setup()
    const store = new ExternalSessionStore(join(dir, 'sessions.json'))
    store.setAgent('sess-recover-3', 'agy')
    cleanups.push(installExternalTurnDriver({
      ctx,
      adapters: new Map<ExternalAgentId, ExternalAgentAdapter>([
        ['agy', fakeAdapter(async (_subprocess, request) => {
          await request.onEvent({ type: 'text_delta', delta: 'Let me look around first.' })
          await request.onEvent({
            type: 'task_started',
            taskId: 'task-1',
            description: 'Explore the repo',
            subagentType: 'Explore',
            isBackgrounded: false,
          })
          await request.onEvent({ type: 'text_delta', delta: 'Final answer.' })
          await request.onEvent({ type: 'task_completed', taskId: 'task-1', status: 'completed', summary: 'done' })
          return { finalText: 'Final answer.', terminalConfirmed: true }
        })],
      ]),
      store,
      getSubprocess: () => ctx.get('subprocess') as SubprocessRuntime | undefined,
      getPermissionPolicy: () => 'allow',
      resolvePresetForSession: () => null,
    }))

    const handle = await ctx.agents.create({
      sessionId: brandString<SessionId>('sess-recover-3'),
      meta: { cwd: dir },
      agentOptions: { provider: 'ext-agy', model: 'default' },
    })
    cleanups.push(() => handle.dispose())

    handle.agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'Inspect and answer' }],
      source: { kind: 'user' },
    }))
    await handle.agent.whenIdle()

    expect(errors).toEqual([])
    assertV4ToolStepLifecycle(events)
    const messages = events.filter((e): e is Extract<SessionEvent, { type: 'assistant/message' }> => e.type === 'assistant/message')
    const finalTexts = (messages.at(-1)?.data.message.content ?? [])
      .filter(block => block.type === 'text')
      .map(block => block.text)
    expect(finalTexts).toEqual(['Final answer.'])
  })

  it('keeps flushing interrupted tool results when one append throws', async () => {
    const { ctx, dir, events } = await setup()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const store = new ExternalSessionStore(join(dir, 'sessions.json'))
      store.setAgent('sess-recover-4', 'agy')
      let resolveStarted!: () => void
      const startedPromise = new Promise<void>((resolve) => { resolveStarted = resolve })
      cleanups.push(installExternalTurnDriver({
        ctx,
        adapters: new Map<ExternalAgentId, ExternalAgentAdapter>([
          ['agy', fakeAdapter(async (_subprocess, request) => {
            await request.onEvent({ type: 'tool_start', callId: 'c-1', name: 'read_file', arguments: '{}' })
            await request.onEvent({ type: 'tool_start', callId: 'c-2', name: 'read_file', arguments: '{}' })
            resolveStarted()
            await new Promise<void>((_resolve, reject) => {
              request.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
            })
            return { finalText: '' }
          })],
        ]),
        store,
        getSubprocess: () => ctx.get('subprocess') as SubprocessRuntime | undefined,
        getPermissionPolicy: () => 'allow',
        resolvePresetForSession: () => null,
      }))

      const handle = await ctx.agents.create({
        sessionId: brandString<SessionId>('sess-recover-4'),
        meta: { cwd: dir },
        agentOptions: { provider: 'ext-agy', model: 'default' },
      })
      cleanups.push(() => handle.dispose())

      const session = handle.agent.session
      const originalAppend = session.append.bind(session)
      const attempted: string[] = []
      session.append = ((type: string, data: unknown, ...opts: unknown[]) => {
        if (type === 'tool/result') {
          const callId = (data as { message?: { toolCallId?: string } }).message?.toolCallId
          if (callId !== undefined) attempted.push(callId)
          if (callId === 'c-1') throw new Error('append failed')
        }
        return (originalAppend as (...args: unknown[]) => unknown)(type, data, ...opts)
      }) as unknown as typeof session.append

      handle.agent.followup(createUserMessage({
        content: [{ type: 'text', text: 'Abort with two open tools' }],
        source: { kind: 'user' },
      }))
      await startedPromise
      handle.agent.cancel({ kind: 'user' })
      await handle.agent.whenIdle()

      expect(attempted).toEqual(['c-1', 'c-2'])
      const results = events.filter(e => e.type === 'tool/result')
      expect(results.map(e => e.data.message.toolCallId)).toEqual(['c-2'])
      expect(results[0]?.type === 'tool/result' ? results[0].data.error?.code : undefined).toBe('interrupted')
      expect(warn.mock.calls.some(call => String(call[0]).includes('interrupted tool/result'))).toBe(true)
    } finally {
      warn.mockRestore()
    }
  })

  it('applies per-schedule agent and model overrides on turn 1, overrides pre-bound defaultAgent, and respects locked multi-turn sessions', async () => {
    const { ctx, dir } = await setup()
    const store = new ExternalSessionStore(join(dir, 'sessions.json'))
    const agyRuns: Array<{ model: string | undefined; effort: string | undefined; prompt: string }> = []
    const claudeRuns: Array<string> = []
    let nativeRuns = 0

    class NativeMockAdapter extends LlmAdapter {
      override providerInfo(provider: string) { return { id: provider, name: 'Native Mock' } }
      override async listModels(provider: string) { return [{ provider, id: 'm1', name: 'M1' }] }
      override async resolveModel(provider: string, model: string) { return { provider, id: model, name: model } }
      override async *stream(_options: GenerateOptions<string>): AsyncIterable<StreamChunk> {
        nativeRuns += 1
        yield { type: 'text-delta', index: 0, text: 'native ok' }
      }
    }
    cleanups.push(ctx.llm.registerAdapter(['native-mock'], new NativeMockAdapter()))

    const overrides = new Map<string, { agentId: 'native' | 'agy' | 'claude-code'; model?: string; reasoningEffort?: string }>([
      ['schedule-agy', { agentId: 'agy', model: 'gemini-4-hydrogen', reasoningEffort: 'high' }],
      ['schedule-native', { agentId: 'native' }],
    ])

    cleanups.push(installExternalTurnDriver({
      ctx,
      adapters: new Map<ExternalAgentId, ExternalAgentAdapter>([
        ['agy', fakeAdapter(async (_subprocess, request) => {
          agyRuns.push({ model: request.model, effort: request.reasoningEffort, prompt: request.prompt })
          await request.onEvent({ type: 'text_delta', delta: 'agy ok' })
          return { finalText: 'agy ok', externalSessionId: 'ext-agy-1' }
        })],
        ['claude-code', fakeAdapter(async (_subprocess, request) => {
          claudeRuns.push(request.prompt)
          await request.onEvent({ type: 'text_delta', delta: 'claude ok' })
          return { finalText: 'claude ok', externalSessionId: 'ext-claude-1' }
        })],
      ]),
      store,
      getSubprocess: () => ctx.get('subprocess') as SubprocessRuntime | undefined,
      getPermissionPolicy: () => 'allow',
      resolvePresetForSession: () => null,
      getScheduleBinding: scheduleId => overrides.get(scheduleId),
    }))

    // 1. Blank session pre-bound by global defaultAgent=claude-code gets overridden by schedule-agy on turn 1
    store.setAgent('sess-sched-agy', 'claude-code')
    const agyHandle = await ctx.agents.create({
      sessionId: brandString<SessionId>('sess-sched-agy'),
      meta: { cwd: dir },
      agentOptions: { provider: 'native-mock', model: 'm1' },
    })
    cleanups.push(() => agyHandle.dispose())
    agyHandle.agent.followup(createUserMessage({
      content: [{
        type: 'text',
        text: '[SCHEDULE REMINDER]\nThis is a scheduled message from the user\nschedule_id_json: "schedule-agy"\noccurrence_at: 2026-12-10T14:00:00.000Z\nreminder_prompt_json: "daily review"',
      }],
      source: { kind: 'schedule' } as never,
    }))
    await agyHandle.agent.whenIdle()

    expect(claudeRuns).toEqual([])
    expect(agyRuns).toHaveLength(1)
    expect(agyRuns[0]?.model).toBe('gemini-4-hydrogen')
    expect(agyRuns[0]?.effort).toBe('high')
    expect(store.get('sess-sched-agy')?.agentId).toBe('agy')

    // 2. Turn 2 on an already-started claude-code session does NOT hijack to agy even if schedule-agy arrives
    store.setAgent('sess-sched-locked', 'claude-code', { externalSessionId: 'ext-claude-locked' })
    const lockedHandle = await ctx.agents.create({
      sessionId: brandString<SessionId>('sess-sched-locked'),
      meta: { cwd: dir },
      agentOptions: { provider: 'native-mock', model: 'm1' },
    })
    cleanups.push(() => lockedHandle.dispose())
    lockedHandle.agent.followup(createUserMessage({
      content: [{
        type: 'text',
        text: '[SCHEDULE REMINDER]\nschedule_id_json: "schedule-agy"\nreminder_prompt_json: "follow up"',
      }],
      source: { kind: 'schedule' } as never,
    }))
    await lockedHandle.agent.whenIdle()
    expect(claudeRuns).toHaveLength(1)
    expect(agyRuns).toHaveLength(1)
    expect(store.get('sess-sched-locked')?.agentId).toBe('claude-code')

    // 3. Blank session pre-bound to claude-code gets overridden back to native when schedule-native is configured
    store.setAgent('sess-sched-native', 'claude-code')
    const nativeHandle = await ctx.agents.create({
      sessionId: brandString<SessionId>('sess-sched-native'),
      meta: { cwd: dir },
      agentOptions: { provider: 'native-mock', model: 'm1' },
    })
    cleanups.push(() => nativeHandle.dispose())
    nativeHandle.agent.followup(createUserMessage({
      content: [{
        type: 'text',
        text: '[SCHEDULE REMINDER]\nschedule_id_json: "schedule-native"\nreminder_prompt_json: "native task"',
      }],
      source: { kind: 'schedule' } as never,
    }))
    await nativeHandle.agent.whenIdle()
    expect(claudeRuns).toHaveLength(1)
    expect(nativeRuns).toBe(1)
    expect(store.get('sess-sched-native')?.agentId).toBe('native')
  })
})
