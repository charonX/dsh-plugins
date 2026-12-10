import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import DshManagerSteward from '../src/index.ts'
import { conversationKeyToDraftTarget } from '../src/im-delivery.ts'
import { createStewardTestHarness } from './helpers.ts'

describe('AC-5 spawned session report-back, automatic turn-end relay, and Bot-scoped IM push', () => {
  it('supports explicit steward_report_back, automatic fallback on managed turn end, and skips manual child turns', async () => {
    const fixture = await createStewardTestHarness()
    try {
      const targetRepo = join(fixture.homeRepoRoot, 'app-repo')
      mkdirSync(targetRepo, { recursive: true })

      await fixture.ctx.plugin(DshManagerSteward, {
        homeRepoRoot: fixture.homeRepoRoot,
      })
      const main = await fixture.ctx.dshManagerSteward.ensureMainSession()
      fixture.bindImConversation(main.sessionId, {
        channel: 'weixin',
        botId: 'wx-alpha',
        conversationKey: 'p2p:alice-openid',
        chatType: 'p2p',
        senderName: 'Alice',
      })
      const mainDriver = fixture.drivers.get(main.sessionId)!
      const tools = fixture.ctx.get('tools') as {
        resolve(ctx: { agent: unknown; modelSelection: { provider: string; model: string }; signal: AbortSignal }): Promise<unknown>
        executable(name: string, scope?: unknown, toolSet?: unknown): { execute(args: unknown, exec: unknown): Promise<unknown> } | undefined
      }

      const mainToolSet = await tools.resolve({
        agent: mainDriver.agent,
        modelSelection: { provider: 'mock', model: 'mock' },
        signal: new AbortController().signal,
      })
      expect(tools.executable('steward_report_back', mainDriver.agent, mainToolSet)).toBeUndefined()

      const spawnTool = tools.executable('steward_spawn_session', mainDriver.agent, mainToolSet)!
      const spawned = await spawnTool.execute(
        { cwd: targetRepo, title: 'Audit logs', prompt: 'Audit recent logs' },
        { agent: mainDriver.agent, signal: new AbortController().signal },
      ) as { sessionId: string }
      const childDriver = fixture.drivers.get(spawned.sessionId)!

      const childToolSet = await tools.resolve({
        agent: childDriver.agent,
        modelSelection: { provider: 'mock', model: 'mock' },
        signal: new AbortController().signal,
      })
      const reportTool = tools.executable('steward_report_back', childDriver.agent, childToolSet)!
      const reported = await reportTool.execute(
        { summary: 'Need confirmation before deleting stale logs', needsDecision: true },
        { agent: childDriver.agent, signal: new AbortController().signal },
      ) as { deliveredToIm: boolean }
      expect(reported.deliveredToIm).toBe(true)
      expect(mainDriver.followups).toHaveLength(1)
      expect(mainDriver.followups[0]).toContain(spawned.sessionId)
      expect(mainDriver.followups[0]).toContain('Need confirmation before deleting stale logs')
      expect(fixture.deliveredImSends).toHaveLength(1)
      expect(fixture.deliveredImSends[0]).toMatchObject({
        botId: 'wx-alpha',
        target: { kind: 'user', route: { toUserId: 'alice-openid' } },
        options: { format: 'markdown' },
      })

      childDriver.emitStatus('idle', 'Paused waiting for confirmation')
      await vi.waitFor(async () => {
        const res = await fixture.ctx.dshManagerSteward.listDispatches()
        expect(res.dispatches.find(item => item.sessionId === spawned.sessionId)?.status).toBe('idle')
      })
      expect(mainDriver.followups).toHaveLength(1)
      expect(fixture.deliveredImSends).toHaveLength(1)

      const sendTool = tools.executable('steward_session_send', mainDriver.agent, mainToolSet)!
      await sendTool.execute(
        { sessionId: spawned.sessionId, message: 'Proceed with cleanup' },
        { agent: mainDriver.agent, signal: new AbortController().signal },
      )
      expect(mainDriver.status).toBe('running')
      childDriver.emitStatus('idle', 'Cleaned up 12 stale files')
      await vi.waitFor(() => {
        expect(mainDriver.injects).toHaveLength(1)
        expect(fixture.deliveredImSends).toHaveLength(2)
      })
      expect(mainDriver.injects[0]).toContain('Cleaned up 12 stale files')

      mainDriver.emitStatus('idle', 'Noted')
      childDriver.emitStatus('running')
      await vi.waitFor(async () => {
        const res = await fixture.ctx.dshManagerSteward.listDispatches()
        expect(res.dispatches.find(item => item.sessionId === spawned.sessionId)?.status).toBe('running')
      })
      childDriver.emitStatus('idle', 'Manual chat answer inside child')
      await vi.waitFor(async () => {
        const res = await fixture.ctx.dshManagerSteward.listDispatches()
        expect(res.dispatches.find(item => item.sessionId === spawned.sessionId)?.lastSummary).toBe('Manual chat answer inside child')
      })
      expect(mainDriver.followups).toHaveLength(1)
      expect(mainDriver.injects).toHaveLength(1)
      expect(fixture.deliveredImSends).toHaveLength(2)

      // Unbound Bot B wakes only Bot B (never Bot A) and skips IM push cleanly
      const botB = await fixture.ctx.dshManagerSteward.createBot({ name: 'Ops Beta' })
      const botBDriver = fixture.drivers.get(botB.sessionId)!
      const botBToolSet = await tools.resolve({
        agent: botBDriver.agent,
        modelSelection: { provider: 'mock', model: 'mock' },
        signal: new AbortController().signal,
      })
      const spawnB = tools.executable('steward_spawn_session', botBDriver.agent, botBToolSet)!
      const childB = await spawnB.execute(
        { cwd: targetRepo, title: 'Beta check', prompt: 'Check health' },
        { agent: botBDriver.agent, signal: new AbortController().signal },
      ) as { sessionId: string }
      const childBDriver = fixture.drivers.get(childB.sessionId)!
      const childBToolSet = await tools.resolve({
        agent: childBDriver.agent,
        modelSelection: { provider: 'mock', model: 'mock' },
        signal: new AbortController().signal,
      })
      const reportB = tools.executable('steward_report_back', childBDriver.agent, childBToolSet)!
      const reportedB = await reportB.execute(
        { summary: 'Beta check ok' },
        { agent: childBDriver.agent, signal: new AbortController().signal },
      ) as { deliveredToIm: boolean }
      expect(reportedB.deliveredToIm).toBe(false)
      expect(botBDriver.followups).toHaveLength(1)
      expect(mainDriver.followups).toHaveLength(1)
      expect(fixture.deliveredImSends).toHaveLength(2)

      console.log('PASS AC-5 bidirectional-report-and-im')
    } finally {
      await fixture.dispose()
    }
  })

  it('maps conversationKey to draft delivery targets across supported IM channels', () => {
    expect(conversationKeyToDraftTarget('weixin', 'p2p:wx-user-1')).toEqual({
      kind: 'user',
      route: { toUserId: 'wx-user-1' },
    })
    expect(conversationKeyToDraftTarget('feishu', 'p2p:ou_12345')).toEqual({
      kind: 'user',
      route: { openId: 'ou_12345' },
    })
    expect(conversationKeyToDraftTarget('telegram', 'group:-100999:42')).toEqual({
      kind: 'topic',
      route: { chatId: '-100999', messageThreadId: 42 },
    })
    expect(conversationKeyToDraftTarget('slack', 'group:C123:170000.1')).toEqual({
      kind: 'thread',
      route: { channelId: 'C123', threadTs: '170000.1' },
    })
    expect(conversationKeyToDraftTarget('unknown-channel', 'p2p:x')).toBeNull()
    expect(conversationKeyToDraftTarget('weixin', 'invalid:key')).toBeNull()
  })
})
