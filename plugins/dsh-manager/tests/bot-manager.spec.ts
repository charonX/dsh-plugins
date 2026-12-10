import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import DshManagerSteward from '../src/index.ts'
import { MAIN_RECORD_KEY, stewardDomain, type DispatchId } from '../src/domain.ts'
import { createStewardTestHarness } from './helpers.ts'

describe('AC-1 & AC-4 multi-Bot CRUD, v2->v3 migration, session mutex, and model override', () => {
  it('migrates legacy v2 main and dispatch records to default bot without losing session identity', async () => {
    const fixture = await createStewardTestHarness()
    try {
      const legacySessionId = 'steward-main-legacy-v2'
      await (await fixture.ctx.agents.create({
        sessionId: brandString<SessionId>(legacySessionId),
        meta: { cwd: fixture.homeRepoRoot },
      })).dispose()

      const legacyDispatchCwd = join(fixture.homeRepoRoot, 'legacy-repo')
      mkdirSync(legacyDispatchCwd, { recursive: true })

      const seedDomain = await fixture.ctx.storageDomain.open(stewardDomain)
      await seedDomain.table('main').put(MAIN_RECORD_KEY, {
        id: 'steward-main',
        sessionId: legacySessionId,
        cwd: fixture.homeRepoRoot,
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_500,
        pinned: true,
      })
      await seedDomain.table('dispatches').put('legacy-dispatch-1' as DispatchId, {
        id: 'legacy-dispatch-1',
        botId: 'default',
        title: 'Legacy dispatch',
        cwd: legacyDispatchCwd,
        parentSessionId: legacySessionId,
        promptPreview: 'Legacy prompt',
        status: 'idle',
        managedTurnActive: false,
        reportedThisTurn: false,
        createdAt: 1_700_000_001_000,
        updatedAt: 1_700_000_002_000,
      })
      await seedDomain.close()

      const plugin = await fixture.ctx.plugin(DshManagerSteward, {
        homeRepoRoot: fixture.homeRepoRoot,
      })

      const status = await fixture.ctx.dshManagerSteward.status()
      expect(status.bots).toHaveLength(1)
      expect(status.bots[0]).toMatchObject({
        id: 'default',
        sessionId: legacySessionId,
        cwd: fixture.homeRepoRoot,
        pinned: true,
        memoryMode: 'isolated',
        enabled: true,
      })
      expect(status.main?.sessionId).toBe(legacySessionId)

      const dispatches = await fixture.ctx.dshManagerSteward.listDispatches({ botId: 'default' })
      expect(dispatches.dispatches).toHaveLength(1)
      expect(dispatches.dispatches[0]?.botId).toBe('default')

      await plugin.dispose()

      const verifyDomain = await fixture.ctx.storageDomain.open(stewardDomain)
      expect(verifyDomain.table('main').get(MAIN_RECORD_KEY)).toBeUndefined()
      await verifyDomain.close()

      console.log('PASS AC-1 legacy-v2-migration')
    } finally {
      await fixture.dispose()
    }
  })

  it('supports Bot CRUD, reload persistence, cross-Bot session uniqueness, enable/disable, and modelOverride propagation', async () => {
    const fixture = await createStewardTestHarness()
    try {
      const repoAlpha = join(fixture.homeRepoRoot, 'alpha')
      const repoBeta = join(fixture.homeRepoRoot, 'beta')
      mkdirSync(repoAlpha, { recursive: true })
      mkdirSync(repoBeta, { recursive: true })

      const plugin1 = await fixture.ctx.plugin(DshManagerSteward, {
        homeRepoRoot: fixture.homeRepoRoot,
      })
      const defaultBot = await fixture.ctx.dshManagerSteward.ensureMainSession()

      const created = await fixture.ctx.dshManagerSteward.createBot({
        id: 'alpha-bot',
        name: 'Alpha Reviewer',
        cwd: repoAlpha,
        persona: 'Focus strictly on security audits.',
        memoryMode: 'isolated',
        modelOverride: {
          provider: 'deepseek',
          model: 'deepseek-reasoner',
          reasoningEffort: 'high',
        },
      })
      expect(created.id).toBe('alpha-bot')
      expect(created.sessionId).toBeTruthy()
      expect(created.cwd).toBe(repoAlpha)
      expect(created.memoryMode).toBe('isolated')
      expect(fixture.createdAgentOptions.get(created.sessionId)).toMatchObject({
        agentOptions: {
          provider: 'deepseek',
          model: 'deepseek-reasoner',
          reasoningEffort: 'high',
        },
      })

      fixture.bindImConversation(created.sessionId, {
        channel: 'weixin',
        botId: 'wx-bot-alpha',
        conversationKey: 'p2p:user-42',
        senderName: 'Owner',
      })

      // Session uniqueness across Bots
      await expect(
        fixture.ctx.dshManagerSteward.setBotSession({ botId: 'default', sessionId: created.sessionId }),
      ).rejects.toThrow(/already bound/)

      const listSessions = await fixture.ctx.dshManagerSteward.listSessions()
      const alphaCandidate = listSessions.sessions.find(item => item.sessionId === created.sessionId)
      expect(alphaCandidate?.boundBotId).toBe('alpha-bot')

      const botsRes = await fixture.ctx.dshManagerSteward.listBots()
      expect(botsRes.bots.map(b => b.id)).toEqual(['default', 'alpha-bot'])
      expect(botsRes.bots.find(b => b.id === 'alpha-bot')?.imBinding).toMatchObject({
        channel: 'weixin',
        botId: 'wx-bot-alpha',
        conversationKey: 'p2p:user-42',
      })

      // Spawn inside Alpha inherits Alpha's modelOverride when not overridden
      const alphaAgent = fixture.ctx.agents.get(created.sessionId as never)!
      const tools = fixture.ctx.get('tools') as {
        resolve(ctx: { agent: unknown; modelSelection: { provider: string; model: string }; signal: AbortSignal }): Promise<unknown>
        executable(name: string, scope?: unknown, toolSet?: unknown): { execute(args: unknown, exec: unknown): Promise<unknown> } | undefined
      }
      const alphaToolSet = await tools.resolve({
        agent: alphaAgent,
        modelSelection: { provider: 'mock', model: 'mock' },
        signal: new AbortController().signal,
      })
      const spawnTool = tools.executable('steward_spawn_session', alphaAgent, alphaToolSet)!
      const child = await spawnTool.execute(
        { cwd: repoAlpha, title: 'Alpha audit', prompt: 'Inspect alpha repo' },
        { agent: alphaAgent, signal: new AbortController().signal },
      ) as { sessionId: string }
      expect(fixture.createdAgentOptions.get(child.sessionId)).toMatchObject({
        agentOptions: {
          provider: 'deepseek',
          model: 'deepseek-reasoner',
          reasoningEffort: 'high',
        },
      })

      // Disabled Bot stops boot auto-anchor; cannot delete 'default'
      await fixture.ctx.dshManagerSteward.updateBot({
        botId: 'alpha-bot',
        enabled: false,
        cwd: repoBeta,
      })
      await expect(
        fixture.ctx.dshManagerSteward.ensureBotSession({ botId: 'alpha-bot' }),
      ).rejects.toThrow(/disabled/)

      await expect(
        fixture.ctx.dshManagerSteward.deleteBot({ botId: 'default' }),
      ).rejects.toThrow(/cannot be deleted/)

      await plugin1.dispose()

      const plugin2 = await fixture.ctx.plugin(DshManagerSteward, {
        homeRepoRoot: fixture.homeRepoRoot,
      })
      const persisted = await fixture.ctx.dshManagerSteward.listBots()
      expect(persisted.bots.find(b => b.id === 'default')?.sessionId).toBe(defaultBot.sessionId)
      const persistedAlpha = persisted.bots.find(b => b.id === 'alpha-bot')!
      expect(persistedAlpha.enabled).toBe(false)
      expect(persistedAlpha.cwd).toBe(repoBeta)
      expect(persistedAlpha.persona).toBe('Focus strictly on security audits.')
      expect(fixture.resumedSessions).not.toContain(persistedAlpha.sessionId)

      const deleted = await fixture.ctx.dshManagerSteward.deleteBot({ botId: 'alpha-bot' })
      expect(deleted.deleted).toBe(true)
      expect((await fixture.ctx.dshManagerSteward.listBots()).bots.map(b => b.id)).toEqual(['default'])
      await plugin2.dispose()
      console.log('PASS AC-1 AC-4 multi-bot-crud-and-isolation')
    } finally {
      await fixture.dispose()
    }
  })
})
