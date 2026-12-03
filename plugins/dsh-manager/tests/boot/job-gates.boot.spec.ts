/**
 * Boot-tier integration spec for the job runtime's human gates:
 * 1) an optional+human-verified node asks before running, accepts a
 *    rejection opinion as the retry brief, and only then moves on;
 * 2) a node that fails twice stops at a human question instead of looping.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, test } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { LlmAdapter, ToolCallId, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import type {} from '../../src/index.ts'
import { bootTestProfile } from './boot-test-profile.ts'

const gateHome = await mkdtemp(join(tmpdir(), 'dsh-job-gates-'))
const gateCwd = await mkdtemp(join(tmpdir(), 'dsh-job-gates-cwd-'))
const failHome = await mkdtemp(join(tmpdir(), 'dsh-job-fail-'))
const failCwd = await mkdtemp(join(tmpdir(), 'dsh-job-fail-cwd-'))

afterAll(async () => {
  for (const dir of [gateHome, gateCwd, failHome, failCwd]) {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
})

async function writeOverlay(home: string, cwd: string, port: number): Promise<string> {
  const overlayPath = join(home, 'job-gates.patch.yml')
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
    '          tickMs: 400',
    '        executor:',
    '          provider: mock',
    '          model: executor-test',
    '          maxConcurrent: 1',
    '          tickMs: 200',
    '          turnTimeoutMs: 30000',
    `          cwd: ${JSON.stringify(cwd)}`,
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

class ScriptedAdapter extends LlmAdapter {
  constructor(private readonly handler: (options: GenerateOptions) => StreamChunk[]) { super() }
  override resolveModel(provider: string, model: string) {
    return Promise.resolve({ provider, id: model, name: model })
  }
  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    for (const chunk of this.handler(options)) yield chunk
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

async function waitFor<T>(poll: () => Promise<T | undefined>, what: string, timeoutMs = 30_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await poll()
    if (value !== undefined) return value
    if (Date.now() > deadline) throw new Error(`${what} never happened`)
    await new Promise(resolve => { setTimeout(resolve, 100) })
  }
}

async function pendingByRef(ctx: Context, ticketId: string, ref: string) {
  return waitFor(async () => (await ctx.dshManagerExecutor.attentionList({ ticketId })).attentions
    .find(attention => attention.status === 'pending' && attention.ref === ref), `attention ${ref}`)
}

async function addFlow(ctx: Context, name: string, steps: unknown[]): Promise<string> {
  const { flow } = await ctx.dshManagerFlow.flowAdd({
    name,
    when: `${name} work`,
    body: '',
    workspaceMode: 'in-place',
    steps,
  } as never)
  return flow.id
}

async function createRoutedTicket(ctx: Context, title: string): Promise<string> {
  const createTool = ctx.tools.get('dsh_manager_create_ticket')
  expect(createTool).toBeDefined()
  const created = await createTool!.execute({
    title,
    description: `${title} scope`,
    acceptanceCriteria: 'node results are reviewed by a human',
    mode: 'direct',
  }, {} as never) as { ticketId: string; routed: boolean }
  expect(created.routed).toBe(true)
  return created.ticketId
}

test.skip('an optional node waits for approval and a rejected verification re-runs with the opinion', async () => {
  const overlayPath = await writeOverlay(gateHome, gateCwd, 3106)
  let flowId = ''
  const protoPrompts: string[] = []

  const adapter = new ScriptedAdapter((options) => {
    const last = options.messages.at(-1)
    if (last === undefined) return textResponse('done')
    const tail = JSON.stringify(options.messages.slice(-2))
    if (JSON.stringify(last).includes('Generate the session title')) return textResponse('Title')
    if (last.role !== 'user') return textResponse('done')
    if (tail.includes('Route ticket ')) {
      return toolCallsResponse([{ name: 'record_route', args: { flowId, rationale: 'matched gate flow' } }])
    }
    if (tail.includes('Advance job plan for ticket ')) {
      if (tail.includes('Human answered') && tail.includes('rejected')) {
        return toolCallsResponse([{ name: 'dispatch_node', args: { nodeId: 'n2' } }])
      }
      if (tail.includes('| `planned` |')) {
        return toolCallsResponse([{ name: 'dispatch_node', args: {} }])
      }
      return toolCallsResponse([{
        name: 'ask_human',
        args: {
          kind: 'review',
          ref: 'job-close',
          question: 'ticket finished every planned node; close it?',
        },
      }])
    }
    if (tail.includes('工单 ticket-')) {
      if (tail.includes('Prototype')) protoPrompts.push(tail)
      return toolCallsResponse([{ name: 'submit_report', args: { kind: 'ready', message: 'node done' } }])
    }
    return textResponse('done')
  })

  const ctx = await bootTestProfile({ binName: 'dsh-manager-test', profile: 'web', overlayPaths: [overlayPath], home: gateHome })
  try {
    await waitUntilService(ctx, 'dshManagerSteward')
    ctx.llm.registerAdapter(['mock'], adapter)

    flowId = await addFlow(ctx, 'Gate Flow', [
      { id: 'impl', name: 'Implement the change', goal: 'implement it' },
      { id: 'proto', name: 'Prototype the interaction', goal: 'prototype it', optional: true, humanVerify: true },
      { id: 'verify', name: 'Verify the result', goal: 'verify it', readOnly: true },
    ])
    const ticketId = await createRoutedTicket(ctx, 'Gate flow ticket')

    const optional = await pendingByRef(ctx, ticketId, 'job-optional:n2')
    expect(optional.question).toContain('run optional step')
    await ctx.dshManagerExecutor.answerAttention({ attentionId: optional.id, answer: 'approved' })

    const verify = await pendingByRef(ctx, ticketId, 'job-verify:n2')
    expect(verify.question).toContain('accept the result of node')
    await ctx.dshManagerExecutor.answerAttention({ attentionId: verify.id, answer: 'rejected: 颜色不对' })

    const secondVerify = await pendingByRef(ctx, ticketId, 'job-verify:n2')
    expect(protoPrompts).toHaveLength(2)
    expect(protoPrompts[1]).toContain('颜色不对')
    await ctx.dshManagerExecutor.answerAttention({ attentionId: secondVerify.id, answer: 'approved' })

    const close = await pendingByRef(ctx, ticketId, 'job-close')
    expect(close.question).toContain('finished every planned node')
    const job = ctx.dshManagerBoard.jobStore().getJob(ticketId)
    expect(job?.plan.map(node => node.status)).toEqual(['done', 'done', 'done'])
    expect(job?.plan[1]?.attempts).toBe(2)
    await ctx.dshManagerExecutor.answerAttention({ attentionId: close.id, answer: 'confirmed' })
    expect(ctx.dshManagerBoard.ticketRecord(ticketId)?.state).toBe('ended')
  } finally {
    await ctx.fiber.dispose()
  }
}, 240_000)

test.skip('a node that fails twice stops at a human question instead of looping', async () => {
  const overlayPath = await writeOverlay(failHome, failCwd, 3107)
  let flowId = ''
  let attempts = 0

  const adapter = new ScriptedAdapter((options) => {
    const last = options.messages.at(-1)
    if (last === undefined) return textResponse('done')
    const tail = JSON.stringify(options.messages.slice(-2))
    if (JSON.stringify(last).includes('Generate the session title')) return textResponse('Title')
    if (last.role !== 'user') return textResponse('done')
    if (tail.includes('Route ticket ')) {
      return toolCallsResponse([{ name: 'record_route', args: { flowId, rationale: 'matched fail flow' } }])
    }
    if (tail.includes('Advance job plan for ticket ')) {
      if (tail.includes('Latest event:') && tail.includes('(attempts=2)') && tail.includes('outcome=failed')) {
        return toolCallsResponse([{
          name: 'ask_human',
          args: {
            kind: 'question',
            ref: 'job-failed:n1',
            question: 'node n1 failed twice; confirm to run it again',
          },
        }])
      }
      if (tail.includes('Latest event:') && tail.includes('(attempts=1)') && tail.includes('outcome=failed')) {
        return toolCallsResponse([
          { name: 'update_job_node', args: { action: 'requeue', nodeId: 'n1' } },
          { name: 'dispatch_node', args: { nodeId: 'n1' } },
        ])
      }
      if (tail.includes('| `planned` |')) {
        return toolCallsResponse([{ name: 'dispatch_node', args: {} }])
      }
      return toolCallsResponse([{
        name: 'ask_human',
        args: {
          kind: 'review',
          ref: 'job-close',
          question: 'ticket finished every planned node; close it?',
        },
      }])
    }
    if (tail.includes('工单 ticket-')) {
      attempts += 1
      if (attempts <= 2) return toolCallsResponse([{ name: 'submit_report', args: { kind: 'failed', message: 'boom: tests/foo.spec.ts 断言失败' } }])
      return toolCallsResponse([{ name: 'submit_report', args: { kind: 'ready', message: 'fixed' } }])
    }
    return textResponse('done')
  })

  const ctx = await bootTestProfile({ binName: 'dsh-manager-test', profile: 'web', overlayPaths: [overlayPath], home: failHome })
  try {
    await waitUntilService(ctx, 'dshManagerSteward')
    ctx.llm.registerAdapter(['mock'], adapter)

    flowId = await addFlow(ctx, 'Fail Flow', [
      { id: 'impl', name: 'Implement the change', goal: 'implement it' },
    ])
    const ticketId = await createRoutedTicket(ctx, 'Fail flow ticket')

    const failed = await pendingByRef(ctx, ticketId, 'job-failed:n1')
    expect(failed.question).toContain('failed twice')
    expect(attempts).toBe(2)
    expect(ctx.dshManagerBoard.jobStore().getJob(ticketId)?.plan[0]?.status).toBe('failed')

    await ctx.dshManagerExecutor.answerAttention({ attentionId: failed.id, answer: 'confirmed' })
    const close = await pendingByRef(ctx, ticketId, 'job-close')
    expect(close.question).toContain('finished every planned node')
    expect(attempts).toBe(3)
  } finally {
    await ctx.fiber.dispose()
  }
}, 240_000)
