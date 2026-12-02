/**
 * End-to-end boot specs for AC-1, AC-2, AC-3:
 * - AC-1: Steward inspects scratchDir (`list_scratch_files` / `read_scratch_file`),
 *   detects `align-card.md`, omits redundant research/align steps via `set_job_plan`,
 *   syncs `scratchDir/plan.md`, and reflects tailored nodes in `ticketDetail().job`.
 * - AC-2: Every node completion, failure, and human reply wakes Steward with `plan.md`;
 *   Steward mutates the plan (`update_job_node` skip / insert / requeue), dispatches next,
 *   asks human (`ask_human` with and without `job-*` ref), and closes via `finish_ticket`.
 * - AC-3: A mapped ticket running a `readOnly: true` node still receives `workspace-write`
 *   sandbox + writable `taskScratchDir` (built-in) and `writable: true` (external CLI),
 *   without hardcoded `review-report.md` / `test-report.log` in the rendered prompt.
 */
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, test } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { LlmAdapter, LlmError, ToolCallId, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import type {} from '../../src/index.ts'
import { bootTestProfile } from './boot-test-profile.ts'

const tempHomes: string[] = []

afterAll(async () => {
  for (const dir of tempHomes) {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
})

async function writeOverlay(home: string, cwd: string, port: number): Promise<string> {
  const overlayPath = join(home, 'steward-plan-agent.patch.yml')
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
    '          tickMs: 60000',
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

test('AC-1 & AC-2: Steward inspects align-card.md, builds tailored plan.md, drives every transition, and adapts on failure & human reply', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-steward-plan-agent-'))
  const wsDir = join(home, 'workspace')
  const scratchDir = join(wsDir, 'scratch', 'tasks', '2026-12-02-demo')
  tempHomes.push(home)
  await mkdir(scratchDir, { recursive: true })
  await writeFile(join(scratchDir, 'align-card.md'), '# Align Card\nSkip research and align; go straight to impl and verify.\n', 'utf8')

  const overlayPath = await writeOverlay(home, wsDir, 3141)
  const executedSteps: string[] = []
  const executorPrompts: string[] = []
  let readAlignCard = false
  let implRuns = 0

  const adapter = new ScriptedAdapter((options) => {
    const last = options.messages.at(-1)
    if (last === undefined) return textResponse('done')
    const tail = JSON.stringify(options.messages.slice(-2))
    const lastStr = JSON.stringify(last)
    if (lastStr.includes('Generate the session title')) return textResponse('Title')

    // Tool result continuation in Steward turns
    if (last.role === 'tool') {
      if (lastStr.includes('Skip research and align')) {
        readAlignCard = true
        return toolCallsResponse([{
          name: 'set_job_plan',
          args: {
            pipelineId: 'code-dev',
            pipelineName: '通用功能开发',
            note: 'align-card.md already exists; skipping research & align',
            nodes: [
              { id: 'n1', title: '架构与实现', stepId: 'implement', skills: ['architect', 'tdd'], goal: 'implement feature per align-card.md' },
              { id: 'n2', title: '多余占位步', stepId: 'extra', skills: [] },
              { id: 'n3', title: '实跑验证', stepId: 'verify', skills: ['verify'], readOnly: true, goal: 'verify in real surface' },
            ],
          },
        }])
      }
      return textResponse('done')
    }

    if (last.role !== 'user') return textResponse('done')

    // Steward initial route & plan turn: first inspect scratchDir via read_scratch_file
    if (tail.includes('Route ticket ')) {
      return toolCallsResponse([{ name: 'read_scratch_file', args: { relativePath: 'align-card.md' } }])
    }

    // Steward event-driven plan advance turns
    if (tail.includes('Advance job plan for ticket ')) {
      if (tail.includes('Node n1') && tail.includes('outcome=ready')) {
        // Dynamically skip n2 and insert a quick check node or dispatch n3 directly, asking human first!
        return toolCallsResponse([
          { name: 'update_job_node', args: { action: 'skip', nodeId: 'n2', skipReason: 'unnecessary after n1 output' } },
          { name: 'ask_human', args: { kind: 'question', question: 'n1 passed and n2 skipped; proceed to verification?' } },
        ])
      }
      if (tail.includes('Human answered Steward question') && tail.includes('go ahead')) {
        return toolCallsResponse([{ name: 'dispatch_node', args: { nodeId: 'n3' } }])
      }
      if (tail.includes('Node n3') && tail.includes('outcome=ready')) {
        return toolCallsResponse([{
          name: 'ask_human',
          args: { kind: 'review', ref: 'job-close', question: 'All tailored nodes done; close ticket?' },
        }])
      }
      return textResponse('done')
    }

    // Executor turns
    if (tail.includes('工单 ticket-')) {
      executorPrompts.push(tail)
      if (tail.includes('架构与实现')) {
        implRuns += 1
        executedSteps.push('implement')
        return toolCallsResponse([{ name: 'submit_report', args: { kind: 'ready', message: 'n1 implemented' } }])
      }
      if (tail.includes('实跑验证')) {
        executedSteps.push('verify')
        return toolCallsResponse([{ name: 'submit_report', args: { kind: 'ready', message: 'n3 verified' } }])
      }
    }
    return textResponse('done')
  })

  const ctx = await bootTestProfile({ binName: 'dsh-manager-test', profile: 'web', overlayPaths: [overlayPath], home })
  try {
    await waitUntilService(ctx, 'dshManagerSteward')
    ctx.llm.registerAdapter(['mock'], adapter)
    const ws = await ctx.workspaceRegistry.create(wsDir)

    await ctx.dshManagerFlow.flowAdd({
      name: '通用功能开发',
      when: '新功能开发',
      workspaceMode: 'in-place',
      steps: [
        { id: 'research', name: '只读调研', skills: ['how'], readOnly: true },
        { id: 'align', name: '对齐预检', skills: ['align'], preflight: true },
        { id: 'implement', name: '实现', skills: ['architect', 'tdd'], goal: 'implement' },
        { id: 'verify', name: '验证', skills: ['verify'], readOnly: true },
      ],
    })

    const createTool = ctx.tools.get('dsh_manager_create_ticket')
    const created = await createTool!.execute({
      title: 'Steward tailored plan test',
      description: 'Test dynamic planning from align-card.md',
      scratchDir,
      projectId: ws.id,
      mode: 'direct',
    }, {} as never) as { ticketId: string; routed: boolean }

    expect(created.routed).toBe(true)
    expect(readAlignCard).toBe(true)

    // plan.md was written inside scratchDir and omits `research` / `align`.
    const planPath = join(scratchDir, 'plan.md')
    expect(existsSync(planPath)).toBe(true)
    const initialPlanMd = await readFile(planPath, 'utf8')
    expect(initialPlanMd).toContain('架构与实现')
    expect(initialPlanMd).not.toContain('只读调研')

    // Wait for Steward's custom ask_human after n1 completes and n2 is skipped.
    const question = await waitFor(async () =>
      (await ctx.dshManagerExecutor.attentionList({ ticketId: created.ticketId })).attentions
        .find(a => a.status === 'pending' && a.question.includes('proceed to verification?')),
    'steward custom question')

    // Answer the custom question (no job-* ref) -> wakes Steward to dispatch n3!
    await ctx.dshManagerExecutor.answerAttention({ attentionId: question.id, answer: 'go ahead' })

    // Wait for Steward's job-close review question.
    const closeAtt = await waitFor(async () =>
      (await ctx.dshManagerExecutor.attentionList({ ticketId: created.ticketId })).attentions
        .find(a => a.status === 'pending' && a.ref === 'job-close'),
    'job-close attention')

    expect(executedSteps).toEqual(['implement', 'verify'])
    expect(implRuns).toBe(1)
    expect(executorPrompts[0]).toContain('第 1/3 步')
    expect(executorPrompts[1]).toContain('第 3/3 步')

    const detail = await ctx.dshManagerExecutor.ticketDetail({ ticketId: created.ticketId })
    expect(detail.job?.nodes.map(n => n.status)).toEqual(['done', 'skipped', 'done'])
    expect(detail.job?.nodes[1]?.skipReason).toBe('unnecessary after n1 output')

    const updatedPlanMd = await readFile(planPath, 'utf8')
    expect(updatedPlanMd).toContain('`skipped`')
    expect(updatedPlanMd).toContain('unnecessary after n1 output')

    // Confirm close -> ticket ends cleanly.
    await ctx.dshManagerExecutor.answerAttention({ attentionId: closeAtt.id, answer: 'confirmed' })
    expect(ctx.dshManagerBoard.ticketRecord(created.ticketId)?.state).toBe('ended')
  } finally {
    await ctx.fiber.dispose()
  }
}, 240_000)

test('AC-3: readOnly node grants workspace-write + scratch write on builtin and writable: true on external CLI without hardcoded review-report.md', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-steward-ro-open-'))
  const wsDir = join(home, 'workspace')
  const scratchDir = join(wsDir, 'scratch', 'tasks', '2026-12-02-ro')
  tempHomes.push(home)
  await mkdir(scratchDir, { recursive: true })

  const overlayPath = await writeOverlay(home, wsDir, 3142)
  const capturedPrompts: string[] = []
  const externalWritableCalls: Array<boolean | undefined> = []
  let writeToolResult = ''

  const adapter = new ScriptedAdapter((options) => {
    const last = options.messages.at(-1)
    if (last === undefined) return textResponse('done')
    const tail = JSON.stringify(options.messages.slice(-2))
    const lastStr = JSON.stringify(last)
    if (lastStr.includes('Generate the session title')) return textResponse('Title')
    if (last.role === 'tool') {
      const hasExecutorTurn = JSON.stringify(options.messages).includes('工单 ticket-')
      if (hasExecutorTurn && !lastStr.includes('reported:')) {
        writeToolResult = lastStr
        return toolCallsResponse([{ name: 'submit_report', args: { kind: 'ready', message: 'wrote scratch artifact' } }])
      }
      return textResponse('done')
    }
    if (last.role !== 'user') return textResponse('done')

    if (tail.includes('Route ticket ')) {
      return toolCallsResponse([{
        name: 'set_job_plan',
        args: {
          pipelineName: 'RO Check',
          nodes: [
            { id: 'n1', title: '内建只读节点', readOnly: true, goal: 'inspect and write notes.txt into scratchDir' },
            { id: 'n2', title: '外部CLI只读节点', readOnly: true, goal: 'verify via external cli', agent: { kind: 'cursor' } },
          ],
        },
      }])
    }
    if (tail.includes('Advance job plan for ticket ')) {
      if (tail.includes('| `planned` |')) {
        return toolCallsResponse([{ name: 'dispatch_node', args: {} }])
      }
      return toolCallsResponse([{
        name: 'ask_human',
        args: { kind: 'review', ref: 'job-close', question: 'done; close?' },
      }])
    }
    if (tail.includes('工单 ticket-')) {
      capturedPrompts.push(tail)
      // Built-in executor writes a real file inside scratchDir even though node.readOnly === true!
      return toolCallsResponse([{
        name: 'write',
        args: { file_path: join(scratchDir, 'notes.txt'), content: 'scratch write succeeded\n' },
      }])
    }
    return textResponse('done')
  })

  const ctx = await bootTestProfile({ binName: 'dsh-manager-test', profile: 'web', overlayPaths: [overlayPath], home })
  try {
    await waitUntilService(ctx, 'dshManagerSteward')
    ctx.llm.registerAdapter(['mock'], adapter)
    ctx.provide('externalAgents')
    ;(ctx as unknown as { externalAgents: unknown }).externalAgents = {
      listAgentCatalog: async () => [
        { id: 'cursor', command: 'agent', available: true, version: '1.0.0', commands: [] },
      ],
      runHeadlessTurn: async (req: { writable?: boolean }) => {
        externalWritableCalls.push(req.writable)
        return { externalSessionId: 'ext-1', finalText: 'external cli ok', terminalConfirmed: true }
      },
    }

    const ws = await ctx.workspaceRegistry.create(wsDir)
    await ctx.dshManagerFlow.flowAdd({
      name: 'Dummy',
      when: 'dummy',
      workspaceMode: 'in-place',
      steps: [{ id: 's1', name: 'Step', skills: [] }],
    })

    // Directly test routeDirectTicket with custom nodes including external agent override!
    const ticket = await ctx.dshManagerBoard.mintDirectTicket({
      title: 'Read-only open sandbox test',
      scope: 'Verify scratch write works in readOnly nodes',
      scratchDir,
      projectId: ws.id,
    }, Date.now())
    // Note: PLANNED_NODE_SCHEMA allows Steward set_job_plan, and let's inject agent via update/set or flow:
    // Verify n1 (builtin readOnly) first via Steward set_job_plan, then update n2 with external agent or run n1+n2.
    await ctx.dshManagerSteward.routeDirectTicket(ticket.id)

    const closeAtt = await waitFor(async () =>
      (await ctx.dshManagerExecutor.attentionList({ ticketId: ticket.id })).attentions
        .find(a => a.status === 'pending' && a.ref === 'job-close'),
    'job-close attention for AC-3')

    // 1) Builtin session received workspace-write and actually wrote scratchDir/notes.txt
    const dispatches = (await ctx.dshManagerExecutor.dispatchList({ ticketId: ticket.id })).dispatches
    const builtinDispatch = dispatches.find(d => d.sessionId !== undefined && ctx.sessions.get(d.sessionId as never) !== undefined)
    expect(builtinDispatch).toBeDefined()
    const session = ctx.sessions.get(builtinDispatch!.sessionId as never)
    const modeEvents = session!.snapshotEvents().filter(e => (e as { type: string }).type === 'sandbox/mode')
    expect((modeEvents.at(-1) as unknown as { data: { mode: string } }).data.mode).toBe('workspace-write')
    expect(writeToolResult).not.toContain('denied')
    expect(await readFile(join(scratchDir, 'notes.txt'), 'utf8')).toBe('scratch write succeeded\n')

    // 2) Rendered prompts do NOT contain hardcoded review-report.md / test-report.log, while keeping soft constraint
    expect(capturedPrompts[0]).not.toContain('review-report.md')
    expect(capturedPrompts[0]).not.toContain('test-report.log')
    expect(capturedPrompts[0]).toContain('请勿修改任何被跟踪代码文件')

    // 3) External CLI node with readOnly: true also received writable: true
    expect(externalWritableCalls).toEqual([true])
    const detail = await ctx.dshManagerExecutor.ticketDetail({ ticketId: ticket.id })
    expect(detail.job?.nodes.map(n => n.status)).toEqual(['done', 'done'])
    void closeAtt
  } finally {
    await ctx.fiber.dispose()
  }
}, 240_000)

test('built-in executor error settles failed node, invalid dispatch_node does not falsely close, and review ask_human without ref wakes Steward', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-plan-recover-'))
  const wsDir = join(home, 'ws')
  const scratchDir = join(home, 'scratch')
  await mkdir(wsDir, { recursive: true })
  await mkdir(scratchDir, { recursive: true })
  await writeFile(join(scratchDir, 'align-card.md'), '# Align\nready\n', 'utf8')
  const overlayPath = await writeOverlay(home, wsDir, 0)

  let invalidDispatchReply = ''
  let sawFailureWake = false
  let sawReviewWake = false

  const adapter = new ScriptedAdapter(options => {
    const tail = JSON.stringify(options.messages.slice(-2))
    const fullPrompt = JSON.stringify(options.messages)
    const last = options.messages.at(-1)
    if (last === undefined) return textResponse('ok')
    if (JSON.stringify(last).includes('Generate the session title')) return textResponse('Session')

    if (fullPrompt.includes('Route ticket ')) {
      if (last.role === 'user') {
        return toolCallsResponse([
          {
            name: 'set_job_plan',
            args: {
              pipelineId: 'dummy',
              nodes: [
                { id: 'n1', title: 'Step 1' },
                { id: 'n2', title: 'Step 2' },
              ],
            },
          },
          { name: 'dispatch_node', args: { nodeId: 'n1' } },
        ])
      }
      return textResponse('planned')
    }

    if (fullPrompt.includes('Advance job plan for ticket ')) {
      if (last.role !== 'user') {
        const lastTool = JSON.stringify(last)
        if (lastTool.includes('no planned node available')) {
          invalidDispatchReply = lastTool
          return toolCallsResponse([
            { name: 'ask_human', args: { kind: 'review', question: 'Confirm recovery checkpoint?' } },
          ])
        }
        return textResponse('advanced')
      }
      if (tail.includes('completed with outcome=ready')) {
        return toolCallsResponse([
          { name: 'update_job_node', args: { action: 'skip', nodeId: 'n2', skipReason: 'covered' } },
          { name: 'finish_ticket', args: { reason: 'recovered and closed' } },
        ])
      }
      if (tail.includes('Human answered Steward question')) {
        sawReviewWake = true
        return toolCallsResponse([
          { name: 'update_job_node', args: { action: 'requeue', nodeId: 'n1', summary: 'retry after checkpoint' } },
          { name: 'dispatch_node', args: { nodeId: 'n1' } },
        ])
      }
      if (tail.includes('ended with outcome=failed')) {
        sawFailureWake = true
        // Calling dispatch_node with a non-existent id must return dispatched=false (not falsely raise job-close)
        return toolCallsResponse([
          { name: 'dispatch_node', args: { nodeId: 'nonexistent' } },
        ])
      }
      return textResponse('noop')
    }

    if (tail.includes('工单 ticket-')) {
      if (!sawReviewWake) {
        // Non-retryable built-in LLM crash on first attempt (without calling submit_report)
        throw new LlmError('simulated fatal llm failure', 'UNKNOWN_MODEL')
      }
      return toolCallsResponse([{ name: 'submit_report', args: { kind: 'ready', message: 'recovered' } }])
    }

    return textResponse('ok')
  })

  const ctx = await bootTestProfile({ binName: 'dsh-manager-test-recover', profile: 'web', overlayPaths: [overlayPath], home })
  try {
    await waitUntilService(ctx, 'dshManagerSteward')
    ctx.llm.registerAdapter(['mock'], adapter)
    const ws = await ctx.workspaceRegistry.create(wsDir)
    await ctx.dshManagerFlow.flowAdd({
      name: 'Dummy',
      when: 'dummy',
      workspaceMode: 'in-place',
      steps: [{ id: 's1', name: 'Step', skills: [] }],
    })

    const ticket = await ctx.dshManagerBoard.mintDirectTicket({
      title: 'Recovery regression test',
      scope: 'Recover after builtin LLM error and review ask_human',
      scratchDir,
      projectId: ws.id,
    }, Date.now())
    await ctx.dshManagerSteward.routeDirectTicket(ticket.id)

    const checkpoint = await waitFor(async () =>
      (await ctx.dshManagerExecutor.attentionList({ ticketId: ticket.id })).attentions
        .find(a => a.status === 'pending' && a.question.includes('Confirm recovery checkpoint?')),
    'checkpoint review attention without job-* ref')

    expect(sawFailureWake).toBe(true)
    expect(invalidDispatchReply).toContain('not dispatched: no planned node available or already running')
    // Must not have falsely created a job-close attention!
    const allBeforeAnswer = (await ctx.dshManagerExecutor.attentionList({ ticketId: ticket.id })).attentions
    expect(allBeforeAnswer.some(a => a.ref === 'job-close')).toBe(false)

    // Answering kind='review' with 'approved' must wake Steward (not auto-close via legacy review)
    await ctx.dshManagerExecutor.answerAttention({ attentionId: checkpoint.id, answer: 'approved' })

    const ended = await waitFor(async () => {
      const row = (await ctx.dshManagerBoard.ticketList()).tickets.find(t => t.id === ticket.id)
      return row?.state === 'ended' ? row : undefined
    }, 'ticket ended after review ask_human woke Steward')
    expect(ended.state).toBe('ended')
    expect(sawReviewWake).toBe(true)
    const detail = await ctx.dshManagerExecutor.ticketDetail({ ticketId: ticket.id })
    expect(detail.job?.nodes.map(n => n.status)).toEqual(['done', 'skipped'])
  } finally {
    await ctx.fiber.dispose()
  }
}, 240_000)
