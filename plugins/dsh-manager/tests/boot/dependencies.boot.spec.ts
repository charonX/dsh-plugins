import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, test, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { LlmAdapter, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import type {} from '../../src/index.ts'
import { bootTestProfile } from './boot-test-profile.ts'

const depHome = await mkdtemp(join(tmpdir(), 'dsh-dep-boot-'))
const depCwd = await mkdtemp(join(tmpdir(), 'dsh-dep-cwd-'))

async function writeOverlay(home: string, port: number): Promise<string> {
  const overlayPath = join(home, 'dependencies.patch.yml')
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
    '        owner:',
    '          provider: mock',
    '          model: owner-test',
    '        executor:',
    `          cwd: ${JSON.stringify(depCwd)}`,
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

class ReadyAdapter extends LlmAdapter {
  override resolveModel(provider: string, model: string) {
    return Promise.resolve({ provider, id: model, name: model })
  }
  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const last = options.messages.at(-1)
    if (last === undefined) {
      for (const c of textResponse('done')) yield c
      return
    }
    if (JSON.stringify(last).includes('Generate the session title')) {
      for (const c of textResponse('Title')) yield c
      return
    }
    for (const c of textResponse('finished stage cleanly')) yield c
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
  for (const dir of [depHome, depCwd]) {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
})

test('blocks dependent tickets until prerequisite ends or dependency is manually removed', async () => {
  const overlayPath = await writeOverlay(depHome, 3108)
  const adapter = new ReadyAdapter()
  const ctx = await bootTestProfile({
    binName: 'dsh-manager-test', profile: 'web', overlayPaths: [overlayPath], home: depHome,
  })
  try {
    await waitUntilService(ctx, 'dshManagerBoard')
    await waitUntilService(ctx, 'dshManagerOwner')
    ctx.llm.registerAdapter(['mock'], adapter)

    const now = Date.now()
    const ticketA = await ctx.dshManagerBoard.mintDirectTicket({
      title: 'Cleanup legacy settings',
      scope: 'board settings cleanup',
    }, now)
    const ticketB = await ctx.dshManagerBoard.mintDirectTicket({
      title: 'Desktop notify settings',
      scope: 'settings notifications',
      dependsOn: [ticketA.id],
    }, now + 1)
    const ticketC = await ctx.dshManagerBoard.mintDirectTicket({
      title: 'Notification sound picker',
      scope: 'sound picker',
      dependsOn: [ticketB.id],
    }, now + 2)

    await expect(ctx.dshManagerOwner.dispatchTicket({ ticketId: ticketB.id })).rejects.toThrow(/waiting on unresolved dependencies/i)

    const viewB = ctx.dshManagerBoard.ticketView(ticketB.id)
    expect(viewB?.waitingOn?.map(dep => dep.id)).toEqual([ticketA.id])

    await ctx.dshManagerOwner.dispatchTicket({ ticketId: ticketA.id })
    await vi.waitFor(async () => {
      const detailA = await ctx.dshManagerOwner.ticketDetail({ ticketId: ticketA.id })
      expect(detailA.ticket.ownerSessionId).toBe(`dsh-manager-owner-${ticketA.id}`)
    }, { timeout: 20_000 })
    expect(ctx.dshManagerBoard.ticketView(ticketB.id)?.state).toBe('todo')

    await ctx.dshManagerBoard.finishTicket(ticketA.id, Date.now())
    await vi.waitFor(async () => {
      const detailB = await ctx.dshManagerOwner.ticketDetail({ ticketId: ticketB.id })
      expect(detailB.ticket.ownerSessionId).toBe(`dsh-manager-owner-${ticketB.id}`)
    }, { timeout: 20_000 })

    expect(ctx.dshManagerBoard.ticketView(ticketC.id)?.state).toBe('todo')
    expect(ctx.dshManagerBoard.ticketView(ticketC.id)?.waitingOn?.map(dep => dep.id)).toEqual([ticketB.id])

    const unblocked = await ctx.dshManagerBoard.setTicketDependencies({ ticketId: ticketC.id, dependsOn: [] })
    expect(unblocked.ticket.dependsOn).toBeUndefined()
    expect(unblocked.ticket.waitingOn).toBeUndefined()
    await vi.waitFor(async () => {
      const detailC = await ctx.dshManagerOwner.ticketDetail({ ticketId: ticketC.id })
      expect(detailC.ticket.ownerSessionId).toBe(`dsh-manager-owner-${ticketC.id}`)
    }, { timeout: 20_000 })
  } finally {
    await ctx.fiber.dispose()
  }
}, 120_000)
