import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, test, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { LlmAdapter, ToolCallId, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import type {} from '../../src/index.ts'
import { bootTestProfile } from './boot-test-profile.ts'

const lifeHome = await mkdtemp(join(tmpdir(), 'dsh-lifecycle-boot-'))
const lifeCwd = await mkdtemp(join(tmpdir(), 'dsh-lifecycle-cwd-'))

async function writeOverlay(home: string): Promise<string> {
  const overlayPath = join(home, 'lifecycle.patch.yml')
  await writeFile(overlayPath, [
    '- insert:',
    '    - id: dsh-manager',
    '      name: "@charonx/dsh-manager"',
    '      config:',
    '        steward:',
    '          provider: mock',
    '          model: steward-test',
    '          tickMs: 250',
    '        owner:',
    '          provider: mock',
    '          model: owner-test',
    '        executor:',
    `          cwd: ${JSON.stringify(lifeCwd)}`,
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

class LifecycleAdapter extends LlmAdapter {
  readonly seenPrompts: string[] = []
  private readonly askedOnce = new Set<string>()

  override resolveModel(provider: string, model: string) {
    return Promise.resolve({ provider, id: model, name: model })
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const last = options.messages.at(-1)
    if (last === undefined) {
      for (const c of textResponse('done')) yield c
      return
    }
    const tail = JSON.stringify(options.messages.slice(-2))
    if (JSON.stringify(last).includes('Generate the session title')) {
      for (const c of textResponse('Title')) yield c
      return
    }
    if (last.role !== 'user') {
      for (const c of textResponse('done')) yield c
      return
    }
    this.seenPrompts.push(tail)
    if (tail.includes('Need-Input Ticket') && !tail.includes('target PostgreSQL')) {
      if (!this.askedOnce.has('need-input')) {
        this.askedOnce.add('need-input')
        for (const c of toolCallsResponse([{
          name: 'ask_user',
          args: { question: 'Which DB?', details: '' },
        }])) yield c
        return
      }
    }
    if (tail.includes('Manual-Close Victim')) {
      for (const c of toolCallsResponse([{
        name: 'ask_user',
        args: { question: 'Should we keep waiting?', details: '' },
      }])) yield c
      return
    }
    for (const c of textResponse(`owner-done:${tail.includes('target PostgreSQL') ? 'target PostgreSQL' : 'ready'}`)) yield c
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

afterAll(async () => {
  for (const dir of [lifeHome, lifeCwd]) {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
})

test('covers manual closeTicket, pending attention cleanup, and post-answer Owner continuation', async () => {
  const overlayPath = await writeOverlay(lifeHome)
  const adapter = new LifecycleAdapter()
  const ctx = await bootTestProfile({
    binName: 'dsh-manager-test', profile: 'web', overlayPaths: [overlayPath], home: lifeHome,
  })
  try {
    await waitUntilService(ctx, 'dshManagerBoard')
    await waitUntilService(ctx, 'dshManagerOwner')
    await waitUntilService(ctx, 'dshManagerSteward')
    ctx.llm.registerAdapter(['mock'], adapter)

    const now = Date.now()
    const victim = await ctx.dshManagerBoard.mintDirectTicket({
      title: 'Manual-Close Victim',
      scope: 'Will be manually closed',
    }, now)
    const afterVictim = await ctx.dshManagerBoard.mintDirectTicket({
      title: 'After-Victim Task',
      scope: 'Waits on victim',
      dependsOn: [victim.id],
    }, now + 1)
    await ctx.dshManagerOwner.dispatchTicket({ ticketId: victim.id })
    await vi.waitFor(async () => {
      const views = (await ctx.dshManagerOwner.attentionList({ ticketId: victim.id })).attentions
      expect(views.some(v => v.status === 'pending')).toBe(true)
    }, { timeout: 15_000 })

    const closedResult = await ctx.dshManagerBoard.closeTicket({ ticketId: victim.id, reason: 'cancelled by human' })
    expect(closedResult.ticket.state).toBe('ended')
    const victimAtts = (await ctx.dshManagerOwner.attentionList({ ticketId: victim.id })).attentions
    expect(victimAtts.every(a => a.status === 'answered')).toBe(true)

    await vi.waitFor(async () => {
      const detail = await ctx.dshManagerOwner.ticketDetail({ ticketId: afterVictim.id })
      expect(detail.ticket.ownerSessionId).toBe(`dsh-manager-owner-${afterVictim.id}`)
    }, { timeout: 20_000 })

    const stewardAskTicket = await ctx.dshManagerBoard.mintDirectTicket({
      title: 'Steward-Asked Ticket',
      scope: 'Needs human dispatch confirmation',
    }, now + 4)
    const { askAttention } = await import('../../src/attention/attention-core.ts')
    const routeAsk = await askAttention(ctx.dshManagerBoard.attentionStore(), {
      ticketId: stewardAskTicket.id,
      dispatchId: 'steward',
      kind: 'question',
      question: `no configured route fits ticket ${stewardAskTicket.id}`,
    }, now + 5)
    await ctx.dshManagerOwner.answerAttention({ attentionId: routeAsk.id, answer: '确认' })
    await vi.waitFor(async () => {
      const detail = await ctx.dshManagerOwner.ticketDetail({ ticketId: stewardAskTicket.id })
      expect(detail.ticket.ownerSessionId).toBe(`dsh-manager-owner-${stewardAskTicket.id}`)
    }, { timeout: 20_000 })

    const resumeTicket = await ctx.dshManagerBoard.mintDirectTicket({
      title: 'Need-Input Ticket',
      scope: 'Ask once then continue',
    }, now + 6)
    await ctx.dshManagerOwner.dispatchTicket({ ticketId: resumeTicket.id })
    let askId = ''
    await vi.waitFor(async () => {
      const atts = (await ctx.dshManagerOwner.attentionList({ ticketId: resumeTicket.id })).attentions
      const pending = atts.find(a => a.status === 'pending' && a.question === 'Which DB?')
      expect(pending).toBeDefined()
      askId = pending!.id
    }, { timeout: 20_000 })

    await ctx.dshManagerOwner.answerAttention({ attentionId: askId, answer: 'target PostgreSQL' })
    await vi.waitFor(async () => {
      const detail = await ctx.dshManagerOwner.ticketDetail({ ticketId: resumeTicket.id })
      expect(detail.events?.some(e => e.kind === 'assistant' && e.body.includes('target PostgreSQL'))).toBe(true)
    }, { timeout: 20_000 })

    const escalatedRedispatch = await ctx.dshManagerBoard.mintDirectTicket({
      title: 'Escalated Redispatch Ticket',
      scope: 'Settle sibling escalations on manual re-dispatch',
    }, now + 7)
    const escA = await askAttention(ctx.dshManagerBoard.attentionStore(), {
      ticketId: escalatedRedispatch.id,
      dispatchId: 'dispatch-old-1',
      kind: 'question',
      question: `the Steward reworked ticket ${escalatedRedispatch.id} 2 times and it still falls short; decide whether to accept it or rework it yourself`,
    }, now + 8)
    const escB = await askAttention(ctx.dshManagerBoard.attentionStore(), {
      ticketId: escalatedRedispatch.id,
      dispatchId: 'dispatch-old-2',
      kind: 'question',
      question: `the Steward reworked ticket ${escalatedRedispatch.id} 2 times and it still falls short; decide whether to accept it or rework it yourself`,
    }, now + 9)
    await ctx.dshManagerOwner.dispatchTicket({ ticketId: escalatedRedispatch.id })
    const remainingAfterRedispatch = (await ctx.dshManagerOwner.attentionList({ ticketId: escalatedRedispatch.id })).attentions
      .filter(a => a.status === 'pending' && (a.id === escA.id || a.id === escB.id))
    expect(remainingAfterRedispatch).toHaveLength(0)

    const escalatedConfirm = await ctx.dshManagerBoard.mintDirectTicket({
      title: 'Escalated Confirm Ticket',
      scope: 'Settle sibling escalations on confirm',
    }, now + 10)
    const escC = await askAttention(ctx.dshManagerBoard.attentionStore(), {
      ticketId: escalatedConfirm.id,
      dispatchId: 'dispatch-old-3',
      kind: 'question',
      question: `the Steward reworked ticket ${escalatedConfirm.id} 2 times and it still falls short; decide whether to accept it or rework it yourself`,
    }, now + 11)
    const escD = await askAttention(ctx.dshManagerBoard.attentionStore(), {
      ticketId: escalatedConfirm.id,
      dispatchId: 'dispatch-old-4',
      kind: 'question',
      question: `the Steward reworked ticket ${escalatedConfirm.id} 2 times and it still falls short; decide whether to accept it or rework it yourself`,
    }, now + 12)
    await ctx.dshManagerOwner.answerAttention({ attentionId: escC.id, answer: 'confirmed' })
    const resolvedEsc = (await ctx.dshManagerOwner.attentionList({ ticketId: escalatedConfirm.id })).attentions
      .find(a => a.id === escD.id)
    expect(resolvedEsc?.status).toBe('answered')
    expect(ctx.dshManagerBoard.ticketView(escalatedConfirm.id)?.state).toBe('ended')
  } finally {
    await ctx.fiber.dispose()
  }
}, 120_000)
