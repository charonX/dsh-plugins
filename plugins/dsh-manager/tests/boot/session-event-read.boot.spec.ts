import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, test, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { LlmAdapter, ToolCallId, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { SessionId, type SessionEvent } from '@deepseek-ai/dsh-session'
import type {} from '../../src/index.ts'
import { enqueueDispatch } from '../../src/dispatch/dispatch-core.ts'
import type { SessionQueryReadPort } from '../../src/session/session-events-read.ts'
import { bootTestProfile } from './boot-test-profile.ts'

const bootHome = await mkdtemp(join(tmpdir(), 'dsh-session-read-boot-'))
const bootCwd = await mkdtemp(join(tmpdir(), 'dsh-session-read-cwd-'))

async function writeOverlay(home: string): Promise<string> {
  const overlayPath = join(home, 'session-read.patch.yml')
  await writeFile(overlayPath, [
    '- insert:',
    '    - id: dsh-manager',
    '      name: "@charonx/dsh-manager"',
    '      config:',
    '        steward:',
    '          provider: mock',
    '          model: steward-test',
    '          tickMs: 250',
    '        executor:',
    '          provider: mock',
    '          model: executor-test',
    '          maxConcurrent: 2',
    '          tickMs: 200',
    '          turnTimeoutMs: 30000',
    `          cwd: ${JSON.stringify(bootCwd)}`,
    '',
  ].join('\n'))
  return overlayPath
}

function textResponse(text: string): StreamChunk[] {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'usage', usage: { inputTokens: 10, outputTokens: text.length } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

function toolCallsResponse(calls: { name: string; args: unknown }[]): StreamChunk[] {
  return [
    ...calls.flatMap((call, index) => {
      const callId = ToolCallId(`call-${index + 1}`)
      const argumentsJson = JSON.stringify(call.args)
      return [
        { type: 'block-start', index, blockType: 'tool-call' } as StreamChunk,
        { type: 'tool-call-delta', index, id: callId, name: call.name, argumentsDelta: argumentsJson } as StreamChunk,
        { type: 'block-end', index, block: { type: 'tool-call', id: callId, name: call.name, arguments: argumentsJson } } as StreamChunk,
      ]
    }),
    { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ]
}

class SessionReadAdapter extends LlmAdapter {
  override resolveModel(provider: string, model: string) {
    return Promise.resolve({ provider, id: model, name: model })
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const last = options.messages.at(-1)
    if (last === undefined) {
      for (const chunk of textResponse('done')) yield chunk
      return
    }
    const tail = JSON.stringify(options.messages.slice(-2))
    if (JSON.stringify(last).includes('Generate the session title')) {
      for (const chunk of textResponse('Title')) yield chunk
      return
    }
    if (last.role !== 'user') {
      for (const chunk of textResponse('done')) yield chunk
      return
    }
    if (tail.includes('Review the finished work on ticket')) {
      const dispatchId = tail.match(/\(dispatch (dispatch-[^)]+)\)/)?.[1] ?? ''
      for (const chunk of toolCallsResponse([{
        name: 'record_review',
        args: { dispatchId, verdict: 'pass', feedback: 'Review complete and all tests passed.' },
      }])) yield chunk
      return
    }
    if (tail.includes('工单 ticket-')) {
      for (const chunk of toolCallsResponse([{
        name: 'submit_report',
        args: { kind: 'ready', message: '收口完成：会话读取链路与回归测试均已通过。' },
      }])) yield chunk
      return
    }
    for (const chunk of textResponse('done')) yield chunk
  }
}

async function waitUntilService(ctx: Context, name: string, timeoutMs = 30_000): Promise<void> {
  const reflect = (ctx as unknown as { reflect: { get(name: string, strict?: boolean): unknown } }).reflect
  const deadline = Date.now() + timeoutMs
  while (reflect.get(name, true) === undefined) {
    if (Date.now() > deadline) throw new Error(`service ${name} timeout`)
    await new Promise(resolve => { setTimeout(resolve, 100) })
  }
}

async function snapshotSession(
  port: SessionQueryReadPort | undefined,
  sessionId: SessionId,
): Promise<readonly SessionEvent[]> {
  if (port?.observeSession === undefined) throw new Error('the host sessionQuery service is not available')
  const observation = await port.observeSession(sessionId, { projectionMode: 'none' })
  try {
    return [...observation.events]
  } finally {
    observation[Symbol.dispose]?.()
  }
}

afterAll(async () => {
  for (const dir of [bootHome, bootCwd]) {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
})

test('forks a live source session read through the host session query', async () => {
  const overlayPath = await writeOverlay(bootHome)
  const adapter = new SessionReadAdapter()
  const ctx = await bootTestProfile({
    binName: 'dsh-manager-boot-test', profile: 'web', overlayPaths: [overlayPath], home: bootHome,
  })
  try {
    await waitUntilService(ctx, 'dshManagerBoard')
    await waitUntilService(ctx, 'dshManagerExecutor')
    await waitUntilService(ctx, 'dshManagerSteward')
    ctx.llm.registerAdapter(['mock'], adapter)
    const port: SessionQueryReadPort | undefined = ctx.get('sessionQuery')

    const now = Date.now()
    const sourceTicket = await ctx.dshManagerBoard.mintDirectTicket({
      title: 'Session Read Source',
      scope: 'Produce a completed turn the fork can inherit',
    }, now)
    await ctx.dshManagerExecutor.dispatchTicket({ ticketId: sourceTicket.id })
    let sourceDispatchId = ''
    let sourceSessionId = SessionId('')
    await vi.waitFor(async () => {
      const dispatches = (await ctx.dshManagerExecutor.dispatchList({ ticketId: sourceTicket.id })).dispatches
      const ready = dispatches.find(dispatch => dispatch.outcome === 'ready')
      expect(ready?.sessionId).toBeDefined()
      sourceDispatchId = ready!.id
      sourceSessionId = SessionId(ready!.sessionId!)
    }, { timeout: 30_000 })

    let sourceLog: readonly SessionEvent[] = []
    await vi.waitFor(async () => {
      sourceLog = await snapshotSession(port, sourceSessionId)
      expect(sourceLog.at(-1)?.type).toBe('turn/end')
    }, { timeout: 30_000 })
    const liveSourceId = SessionId(`live-fork-source-${now}`)
    ctx.sessions.create(liveSourceId, { seed: sourceLog, meta: { cwd: bootCwd } })
    expect(ctx.sessions.get(liveSourceId)).toBeDefined()
    const liveSourceLog = await snapshotSession(port, liveSourceId)
    const boundary = liveSourceLog.length - 1
    expect(liveSourceLog[boundary]?.seq).toBe(boundary)

    const resume = vi.spyOn(ctx.agents, 'resume').mockRejectedValue(
      Object.assign(new Error('another owner holds this session'), { name: 'SessionAlreadyOwnedError' }),
    )
    const forkTicket = await ctx.dshManagerBoard.mintDirectTicket({
      title: 'Session Read Fork',
      scope: 'Recover from an externally held session',
    }, now + 1)
    const record = await enqueueDispatch(ctx.dshManagerBoard.dispatchStore(), forkTicket.id, now + 2, {
      sessionId: liveSourceId,
      resumeOf: sourceDispatchId,
      instruction: 'continue from the inherited history',
    })
    const fallbackSessionId = SessionId(`dsh-manager-exec-${record.id}`)
    await ctx.dshManagerExecutor.pump()

    await vi.waitFor(async () => {
      const dispatches = (await ctx.dshManagerExecutor.dispatchList({ ticketId: forkTicket.id })).dispatches
      expect(dispatches.find(dispatch => dispatch.id === record.id)?.sessionId).toBe(fallbackSessionId)
    }, { timeout: 30_000 })
    expect(resume).toHaveBeenCalled()

    const forked = ctx.sessions.get(fallbackSessionId)
    expect(forked).toBeDefined()
    expect(forked!.header.isSeeded).toBe(true)
    expect(forked!.inheritedEventCount).toBe(boundary + 1)

    const forkedLog = await snapshotSession(port, fallbackSessionId)
    expect(forkedLog[boundary - 1]?.type).toBe('turn/end')
    expect(forkedLog[boundary + 1]?.type).toBe('session/end-seed')
    expect(forkedLog[boundary + 1]?.data).toEqual({ inherited: true })
    expect(forkedLog.slice(0, boundary + 1).map(event => ({ type: event.type, seq: event.seq })))
      .toEqual(liveSourceLog.slice(0, boundary + 1).map(event => ({ type: event.type, seq: event.seq })))
  } finally {
    await ctx.fiber.dispose()
  }
}, 180_000)
