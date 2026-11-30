/**
 * Boot-tier integration spec verifying:
 * 1) Zero-impact isolation for `builtin` flows when `@charonx/dsh-external-agents` is NOT installed:
 *    - `agentKindOptions()` marks `builtin` available and external kinds unavailable.
 *    - `builtin` dispatch + `submit_report` + `present` succeeds normally.
 *    - External-kind dispatch fails cleanly without blocking `builtin` execution.
 * 2) Unified delegation when `externalAgents` service IS present:
 *    - `agentKindOptions({ refresh: true })` surfaces catalog & slashCommands from `externalAgents`.
 *    - `cursor` dispatch delegates to `externalAgents.runHeadlessTurn`, records `externalSessionId`,
 *      and rework passes `resumeSessionId` to continue the prior external session.
 */
import { createServer } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { LlmAdapter, ToolCallId, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { afterAll, expect, test, vi } from 'vitest'
import type {} from '../../src/index.ts'
import { bootTestProfile } from './boot-test-profile.ts'

const home = await mkdtemp(join(tmpdir(), 'dsh-cli-delegation-home-'))
const execCwd = await mkdtemp(join(tmpdir(), 'dsh-cli-delegation-cwd-'))

const server = createServer((_req, res) => {
  res.writeHead(404)
  res.end()
})
await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', () => { resolve() }) })
const addr = server.address()
if (addr === null || typeof addr === 'string') throw new Error('expected ephemeral port')
const port = addr.port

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
        { type: 'block-start', index, blockType: 'tool-call' },
        { type: 'tool-call-delta', index, id: callId, name: call.name, argumentsDelta: argumentsJson },
        { type: 'block-end', index, block: { type: 'tool-call', id: callId, name: call.name, arguments: argumentsJson } },
      ] satisfies StreamChunk[]
    }),
    { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ]
}

class AdaptiveAdapter extends LlmAdapter {
  constructor(private readonly responder: (options: GenerateOptions) => Promise<StreamChunk[]>) {
    super()
  }

  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    for (const chunk of await this.responder(options)) yield chunk
  }
}

async function waitUntilService(ctx: Context, name: string, timeoutMs = 30_000): Promise<void> {
  const reflect = (ctx as unknown as { reflect: { get(name: string, strict?: boolean): unknown } }).reflect
  const deadline = Date.now() + timeoutMs
  while (reflect.get(name, true) === undefined) {
    if (Date.now() > deadline) throw new Error(`service ${name} did not become ready within ${timeoutMs}ms`)
    await new Promise(resolve => { setTimeout(resolve, 100) })
  }
}

async function dispatchesOf(ctx: Context, ticketId: string) {
  return (await ctx.dshManagerExecutor.dispatchList({ ticketId })).dispatches
}

test(
  'builtin flow runs cleanly without external-agents, and external CLI dispatches delegate via externalAgents with rework resume',
  async () => {
    const overlayPath = join(home, 'cli-delegation.patch.yml')
    await writeFile(overlayPath, [
      '- id: webserver',
      '  config:',
      '    host: 127.0.0.1',
      `    port: ${port}`,
      '    compression: gzip',
      '    compressionLevel: 1',
      '    compressionThresholdBytes: 1024',
      '- insert:',
      '    - id: dsh-manager',
      '      name: "@charonx/dsh-manager"',
      '      config:',
      '        steward:',
      '          provider: mock',
      '          model: steward-test',
      '          tickMs: 3600000',
      '        executor:',
      '          provider: mock',
      '          model: executor-test',
      '          maxConcurrent: 2',
      '          tickMs: 3600000',
      '          turnTimeoutMs: 30000',
      `          cwd: ${JSON.stringify(execCwd)}`,
      '',
    ].join('\n'))

    const ctx = await bootTestProfile({
      binName: 'dsh-manager-test',
      profile: 'web',
      overlayPaths: [overlayPath],
      home,
    })
    try {
      await waitUntilService(ctx, 'dshManagerExecutor')
      await waitUntilService(ctx, 'dshManagerFlow')
      const reflect = (ctx as unknown as { reflect: { get(name: string, strict?: boolean): unknown } }).reflect
      const externalAgentsAbsent = reflect.get('externalAgents', true) === undefined

      const adapter = new AdaptiveAdapter(async (options) => {
        const last = options.messages.at(-1)
        const text = JSON.stringify(last ?? '')
        if (text.includes('Generate the session title')) return textResponse('Title')
        if (last?.role !== 'user') return textResponse('done')
        return toolCallsResponse([
          { name: 'present', args: { files: [{ path: join(execCwd, 'builtin.md'), description: 'Builtin deliverable' }] } },
          { name: 'submit_report', args: { kind: 'ready', message: 'builtin completed cleanly' } },
        ])
      })
      ctx.llm.registerAdapter(['mock'], adapter)

      // 1. Without external-agents installed, agentKindOptions keeps builtin available and external kinds unavailable.
      const withoutExt = await ctx.dshManagerFlow.agentKindOptions()
      expect(withoutExt.kinds.find(k => k.kind === 'builtin')).toEqual({
        kind: 'builtin',
        command: '',
        available: true,
      })
      if (externalAgentsAbsent) {
        for (const ext of withoutExt.kinds.filter(k => k.kind !== 'builtin')) {
          expect(ext.available).toBe(false)
        }
      }

      // 2. Builtin flow dispatch runs cleanly without external-agents.
      const builtinTicket = await ctx.dshManagerBoard.mintDirectTicket({
        title: 'Builtin zero-impact check',
        scope: 'Run builtin executor',
      }, Date.now())
      await ctx.dshManagerExecutor.dispatchTicket({ ticketId: builtinTicket.id })
      await vi.waitFor(async () => {
        const d = (await dispatchesOf(ctx, builtinTicket.id))[0]
        expect(d?.state).toBe('ended')
        expect(d?.outcome).toBe('ready')
      }, { timeout: 20_000 })

      // 3. Configure a Cursor flow without externalAgents -> fails cleanly without disrupting builtin.
      const { flow: cursorFlow } = await ctx.dshManagerFlow.flowAdd({
        name: 'Cursor Read-Only Audit',
        when: 'When asked to audit with cursor',
        workspaceMode: 'in-place',
        steps: [
          {
            id: 'audit',
            name: 'Audit',
            skills: [],
            readOnly: true,
            agent: { kind: 'cursor', model: 'default' },
          },
        ],
      })
      if (externalAgentsAbsent) {
        const unbackedTicket = await ctx.dshManagerBoard.mintDirectTicket({
          title: 'Cursor without external-agents',
          scope: 'Check unavailable handling',
        }, Date.now())
        await ctx.dshManagerBoard.annotateFlow(unbackedTicket.id, {
          pipelineId: cursorFlow.id,
          pipelineName: cursorFlow.name,
          stageIndex: 0,
          stageCount: 1,
        })
        await ctx.dshManagerExecutor.dispatchTicket({ ticketId: unbackedTicket.id })
        await vi.waitFor(async () => {
          const d = (await dispatchesOf(ctx, unbackedTicket.id))[0]
          expect(d?.state).toBe('ended')
          expect(d?.outcome).toBe('failed')
          expect(d?.reports.at(-1)?.message).toContain('external-agents')
        }, { timeout: 20_000 })
      }

      // 4. Register externalAgents service -> agentKindOptions & cursor dispatch + rework resume work end-to-end.
      const headlessCalls: Array<{ agentId: string; resumeSessionId?: string; writable?: boolean }> = []
      let turnCounter = 0
      if (externalAgentsAbsent) ctx.provide('externalAgents')
      ;(ctx as unknown as { externalAgents: unknown }).externalAgents = {
        listAgentCatalog: async () => [
          { id: 'native', command: '', available: true, commands: [] },
          {
            id: 'cursor',
            command: 'agent',
            available: true,
            executablePath: '/usr/local/bin/agent',
            version: '2026.11.22',
            commands: [{ name: 'audit', description: 'Run audit' }],
          },
          { id: 'claude-code', command: 'claude', available: true, version: '2.1.332', commands: [] },
        ],
        runHeadlessTurn: async (req: {
          agentId: string
          resumeSessionId?: string
          writable?: boolean
          onEvent?: (evt: unknown) => Promise<void> | void
        }) => {
          turnCounter += 1
          headlessCalls.push({
            agentId: req.agentId,
            ...(req.resumeSessionId === undefined ? {} : { resumeSessionId: req.resumeSessionId }),
            ...(req.writable === undefined ? {} : { writable: req.writable }),
          })
          const sid = req.resumeSessionId ?? 'cursor-acp-session-101'
          await req.onEvent?.({ type: 'session', externalSessionId: sid })
          await req.onEvent?.({
            type: 'tool_start',
            callId: `call-${turnCounter}`,
            name: 'read_file',
            arguments: JSON.stringify({ path: 'README.md' }),
          })
          await req.onEvent?.({ type: 'text_delta', delta: `cursor turn ${turnCounter} ok` })
          return {
            externalSessionId: sid,
            finalText: `cursor turn ${turnCounter} ok`,
            terminalConfirmed: true,
          }
        },
      }

      const withExt = await ctx.dshManagerFlow.agentKindOptions({ refresh: true })
      const cursorOpt = withExt.kinds.find(k => k.kind === 'cursor')
      expect(cursorOpt?.available).toBe(true)
      expect(cursorOpt?.slashCommands).toEqual([{ name: 'audit', description: 'Run audit' }])

      const cursorTicket = await ctx.dshManagerBoard.mintDirectTicket({
        title: 'Cursor delegated dispatch',
        scope: 'Run audit via externalAgents',
      }, Date.now())
      await ctx.dshManagerBoard.annotateFlow(cursorTicket.id, {
        pipelineId: cursorFlow.id,
        pipelineName: cursorFlow.name,
        stageIndex: 0,
        stageCount: 1,
      })
      await ctx.dshManagerExecutor.dispatchTicket({ ticketId: cursorTicket.id })
      let firstDispatchId = ''
      await vi.waitFor(async () => {
        const d = (await dispatchesOf(ctx, cursorTicket.id))[0]
        expect(d?.state).toBe('ended')
        expect(d?.outcome).toBe('ready')
        expect(d?.externalSessionId).toBe('cursor-acp-session-101')
        firstDispatchId = d!.id
      }, { timeout: 20_000 })

      // Rework -> dispatch 2 automatically passes resumeSessionId='cursor-acp-session-101'
      await ctx.dshManagerBoard.reviewStore().putReview({
        id: 'review-rework-1',
        ticketId: cursorTicket.id,
        dispatchId: firstDispatchId,
        round: 1,
        verdict: 'rework',
        origin: 'human',
        feedback: 'Check edge case',
        decidedAt: Date.now(),
      })
      await ctx.dshManagerExecutor.dispatchTicket({ ticketId: cursorTicket.id })
      await vi.waitFor(async () => {
        const dispatches = await dispatchesOf(ctx, cursorTicket.id)
        expect(dispatches).toHaveLength(2)
        expect(dispatches[0]?.state).toBe('ended')
        expect(dispatches[0]?.outcome).toBe('ready')
      }, { timeout: 20_000 })

      expect(headlessCalls).toEqual([
        { agentId: 'cursor', writable: false },
        { agentId: 'cursor', resumeSessionId: 'cursor-acp-session-101', writable: false },
      ])
    } finally {
      await ctx.fiber.dispose()
    }
  },
  120_000,
)

afterAll(async () => {
  await new Promise<void>(resolve => { server.close(() => { resolve() }) })
  await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  await rm(execCwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})
