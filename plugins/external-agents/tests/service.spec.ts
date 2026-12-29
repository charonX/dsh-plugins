import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistryPlugin from '@deepseek-ai/dsh-agent'
import AgentLoopPlugin from '@deepseek-ai/dsh-agent-loop'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import LlmPlugin, { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionPlugin from '@deepseek-ai/dsh-session-projection'
import { SessionStore } from '@deepseek-ai/dsh-session-store'
import type { SubprocessHandle, SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import SubprocessLocalPlugin from '@deepseek-ai/dsh-subprocess-local'
import SystemPromptPlugin from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistryPlugin from '@deepseek-ai/dsh-tool-registry-native'
import ToolsPlugin from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ExternalAgentsService from '../src/index.ts'

describe('ExternalAgentsService', () => {
  const cleanups: Array<() => Promise<void> | void> = []

  afterEach(async () => {
    for (const fn of cleanups.splice(0).reverse()) {
      await fn()
    }
  })

  it('registers ext-* presets that mount tool-schedule inside the session scope', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ext-svc-presets-'))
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

    const registered: Array<{ id: string; name?: string; plugins?: readonly unknown[] }> = []
    ctx.provide('agentPresets')
    ;(ctx as unknown as { agentPresets: unknown }).agentPresets = {
      defaultId: 'standard',
      presetForSession: () => null,
      register: async (def: { id: string; name?: string; plugins?: readonly unknown[] }) => {
        registered.push(def)
        return async () => {}
      },
      select: async () => {},
    }

    await ctx.plugin(ExternalAgentsService, {
      storeFile: join(dir, 'sessions.json'),
      configFile: join(dir, 'config.json'),
      quotaFile: join(dir, 'quotas.json'),
      registerSubagents: false,
      registerAgentPresets: true,
    })
    await vi.waitFor(() => {
      expect(registered.length).toBeGreaterThan(0)
    })

    // Every external preset mounts the harness schedule plugin, so the third-party
    // session's own Agent scope owns schedule_* and `this_session` targets it.
    expect(registered.length).toBeGreaterThan(0)
    for (const def of registered) {
      expect(def.plugins).toEqual([
        { id: 'tool-schedule', name: '@deepseek-ai/dsh-tool-schedule' },
      ])
    }
    expect(registered.map(def => def.id)).toEqual(expect.arrayContaining(['ext-agy']))
  })

  it('does not register ext-* LLM providers or presets by default, switches agents without mutating agent.model, and manages config/session model state', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ext-svc-'))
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

    const registeredPresetIds: string[] = []
    ctx.provide('agentPresets')
    ;(ctx as unknown as { agentPresets: unknown }).agentPresets = {
      defaultId: 'standard',
      presetForSession: () => null,
      register: async (def: { id: string }) => {
        registeredPresetIds.push(def.id)
        return async () => {}
      },
      select: async () => {},
    }

    await ctx.plugin(ExternalAgentsService, {
      storeFile: join(dir, 'sessions.json'),
      configFile: join(dir, 'config.json'),
      quotaFile: join(dir, 'quotas.json'),
      registerSubagents: false,
    })

    const svc = ctx.externalAgents
    expect(svc).toBeDefined()

    expect(ctx.llm.listProviders().some(p => p.id.startsWith('ext-'))).toBe(false)
    expect(registeredPresetIds).toEqual([])

    const catalog = await svc.getCatalog()
    expect(catalog.agents.map(a => a.id)).toEqual(['native', 'agy', 'claude-code', 'pi', 'codex', 'cursor'])

    // Catalog exposes reasoning, permission modes, and quota snapshots for settings & dsh-manager flow nodes.
    const agyDesc = catalog.agents.find(a => a.id === 'agy')
    const claudeDesc = catalog.agents.find(a => a.id === 'claude-code')
    const piDesc = catalog.agents.find(a => a.id === 'pi')
    const codexDesc = catalog.agents.find(a => a.id === 'codex')
    const cursorDesc = catalog.agents.find(a => a.id === 'cursor')
    expect(agyDesc?.label).toBe('Antigravity')
    expect(agyDesc?.permissionModes.map(m => m.id)).toContain('accept-edits')
    expect(claudeDesc?.permissionModes.map(m => m.id)).toContain('dontAsk')
    expect(codexDesc?.permissionModes.map(m => m.id)).toContain('workspace-write')
    expect(codexDesc?.reasoning?.efforts.map(e => e.id)).toEqual(['minimal', 'low', 'medium', 'high', 'xhigh'])
    expect(piDesc?.permissionModes).toEqual([])
    expect(piDesc?.quota?.status).toBe('unsupported')
    expect(cursorDesc?.label).toBe('Cursor')
    expect(cursorDesc?.defaultPermissionMode).toBe('agent')
    expect(cursorDesc?.permissionModes.map(m => m.id)).toEqual(['agent', 'plan', 'ask'])
    expect(cursorDesc?.quota?.status).toBe('unsupported')

    // Global config defaults & per-agent settings round-trip.
    const updatedCfg = await svc.updateConfig({
      defaultAgent: 'native',
      agentId: 'pi',
      settings: {
        defaultModel: 'custom/pi-model',
        defaultReasoningEffort: 'high',
        customModels: [{ id: 'custom/pi-model', name: 'Custom Pi' }],
      },
    })
    expect(updatedCfg.agents.pi?.defaultModel).toBe('custom/pi-model')
    expect(updatedCfg.agents.pi?.defaultReasoningEffort).toBe('high')

    const handle = await ctx.agents.create({
      sessionId: brandString<SessionId>('sess-svc-1'),
      meta: { cwd: dir },
      agentOptions: { provider: 'deepseek', model: 'deepseek-chat' },
    })
    cleanups.push(() => handle.dispose())

    // Before first turn, switching to an installed agent (e.g. pi) preserves native agent.model and seeds configured defaults.
    if (piDesc?.available) {
      const switched = await svc.selectSessionAgent({ sessionId: 'sess-svc-1', agentId: 'pi' })
      expect(switched.agentId).toBe('pi')
      expect(switched.permissionMode).toBeUndefined()
      expect(switched.locked).toBe(false)
      expect(switched.selectedExternalModel).toEqual({
        model: 'custom/pi-model',
        reasoningEffort: 'high',
      })
      // Underlying DSH native model stays clean instead of being overwritten with `ext-*`.
      expect(handle.agent.model.current()?.provider).toBe('deepseek')

      // Updating external model & effort via selectSessionModel updates session state without touching native agent.model.
      const updatedModel = await svc.selectSessionModel({
        sessionId: 'sess-svc-1',
        model: 'default',
        reasoningEffort: 'xhigh',
      })
      expect(updatedModel.selectedExternalModel).toEqual({
        model: 'default',
        reasoningEffort: 'xhigh',
      })
      expect(handle.agent.model.current()?.provider).toBe('deepseek')

      // Passing reasoningEffort: null clears explicit effort back to CLI default.
      const clearedEffort = await svc.selectSessionModel({
        sessionId: 'sess-svc-1',
        reasoningEffort: null,
      })
      expect(clearedEffort.selectedExternalModel).toEqual({ model: 'default' })

      // Pi has no permission mode system -> updating permissionMode rejects.
      await expect(
        svc.selectSessionPermission({ sessionId: 'sess-svc-1', permissionMode: 'plan' }),
      ).rejects.toThrow(/does not support permission modes/i)

      const back = await svc.selectSessionAgent({ sessionId: 'sess-svc-1', agentId: 'native' })
      expect(back.agentId).toBe('native')
      expect(back.selectedExternalModel).toBeUndefined()
      expect(handle.agent.model.current()?.provider).toBe('deepseek')
      expect(handle.agent.model.current()?.model).toBe('deepseek-chat')
    }

    if (agyDesc?.available) {
      const switchedAgy = await svc.selectSessionAgent({ sessionId: 'sess-svc-1', agentId: 'agy' })
      expect(switchedAgy.permissionMode).toBe('accept-edits')
      const updatedPerm = await svc.selectSessionPermission({ sessionId: 'sess-svc-1', permissionMode: 'plan' })
      expect(updatedPerm.permissionMode).toBe('plan')
      await expect(
        svc.selectSessionPermission({ sessionId: 'sess-svc-1', permissionMode: 'nonexistent' }),
      ).rejects.toThrow(/Invalid permission mode/i)
    }

    // Switching to an uninstalled agent (codex, if absent on host) fails loudly.
    if (codexDesc && !codexDesc.available) {
      await expect(
        svc.selectSessionAgent({ sessionId: 'sess-svc-1', agentId: 'codex' }),
      ).rejects.toThrow()
    }

    // Simulate a started turn -> agent selection must lock, while model selection remains editable.
    handle.agent.session.append('turn/start', { turn: 1 })
    handle.agent.session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'hi' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    handle.agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    const lockedState = await svc.getSessionState('sess-svc-1')
    expect(lockedState.locked).toBe(true)

    await expect(
      svc.selectSessionAgent({ sessionId: 'sess-svc-1', agentId: 'claude-code' }),
    ).rejects.toThrow(/cannot be switched/i)

    if (agyDesc?.available) {
      const midTurnModel = await svc.selectSessionModel({
        sessionId: 'sess-svc-1',
        model: 'gemini-4-neon',
        reasoningEffort: 'high',
      })
      expect(midTurnModel.selectedExternalModel).toEqual({
        model: 'gemini-4-neon',
        reasoningEffort: 'high',
      })
    }
  }, 20_000)

  it('auto-binds newly created blank sessions when config.defaultAgent is set to an available CLI', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ext-default-agent-'))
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

    await ctx.plugin(ExternalAgentsService, {
      storeFile: join(dir, 'sessions.json'),
      configFile: join(dir, 'config.json'),
      quotaFile: join(dir, 'quotas.json'),
      registerSubagents: false,
    })

    const svc = ctx.externalAgents
    const catalog = await svc.getCatalog()
    const availableExt = catalog.agents.find(a => a.id !== 'native' && a.available)
    if (availableExt === undefined) return

    await svc.updateConfig({
      defaultAgent: availableExt.id,
      agentId: availableExt.id as never,
      settings: { defaultReasoningEffort: 'medium' },
    })

    const handle = await ctx.agents.create({
      sessionId: brandString<SessionId>('sess-auto-default'),
      meta: { cwd: dir },
      agentOptions: { provider: 'deepseek', model: 'deepseek-chat' },
    })
    cleanups.push(() => handle.dispose())

    await new Promise(resolve => setTimeout(resolve, 100))
    const state = await svc.getSessionState('sess-auto-default')
    expect(state.agentId).toBe(availableExt.id)
    expect(state.selectedExternalModel?.reasoningEffort).toBe('medium')
  }, 20_000)

  it('probes and caches session slash commands using each session workspace cwd', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ext-cwd-cmds-'))
    const dirA = join(root, 'workspace-a')
    const dirB = join(root, 'workspace-b')
    mkdirSync(dirA, { recursive: true })
    mkdirSync(dirB, { recursive: true })
    cleanups.push(() => rmSync(root, { recursive: true, force: true }))

    const spawnLog: Array<{ bin: string; cwd?: string | undefined; args: readonly string[] }> = []
    const fakeSubprocess = {
      resolveExecutable: async (cmd: string) => {
        if (cmd === 'claude' || cmd === 'agent') return `/fake/bin/${cmd}`
        throw new Error(`ENOENT: ${cmd} not found`)
      },
      spawn: ((opts: { argv: readonly string[]; cwd?: string }) => {
        const bin = opts.argv[0] ?? ''
        spawnLog.push({ bin, cwd: opts.cwd, args: opts.argv })
        const stdout = new PassThrough()
        const stdin = new PassThrough()
        let resolveDone!: (res: { exitCode: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }) => void
        const done = new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }>((r) => {
          resolveDone = r
        })

        if (opts.argv.includes('--version')) {
          queueMicrotask(() => {
            stdout.end('1.0.0\n')
            resolveDone({ exitCode: 0, signal: null, stdout: '1.0.0\n', stderr: '' })
          })
        } else if (bin.endsWith('/claude') && opts.argv.includes('auth')) {
          queueMicrotask(() => {
            stdout.end('{"loggedIn":false}\n')
            resolveDone({ exitCode: 0, signal: null, stdout: '{"loggedIn":false}\n', stderr: '' })
          })
        } else if (bin.endsWith('/claude')) {
          stdin.on('data', () => {
            const cmds = opts.cwd === dirA
              ? [{ name: 'align', description: 'Skill from A', builtin: false }]
              : opts.cwd === dirB
                ? [{ name: 'how', description: 'Skill from B', builtin: false }]
                : [{ name: 'global-only', description: 'Global', builtin: true }]
            stdout.write(`${JSON.stringify({
              type: 'control_response',
              response: { subtype: 'success', response: { commands: cmds, models: [] } },
            })}\n`)
          })
        } else {
          queueMicrotask(() => {
            stdout.end()
            resolveDone({ exitCode: 1, signal: null, stdout: '', stderr: '' })
          })
        }

        return {
          stdin,
          stdout,
          done,
          collected: {
            stdout: { readFrom: () => ({ text: opts.argv.includes('--version') ? '1.0.0\n' : '' }) },
            stderr: { readFrom: () => ({ text: '' }) },
          },
          terminate: async () => {
            stdout.end()
            resolveDone({ exitCode: 0, signal: null, stdout: '', stderr: '' })
          },
        } as unknown as SubprocessHandle
      }) as SubprocessRuntime['spawn'],
    } as unknown as SubprocessRuntime

    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionPlugin)
    await ctx.plugin(LlmPlugin)
    await ctx.plugin(ToolsPlugin)
    await ctx.plugin(NativeToolRegistryPlugin)
    await ctx.plugin(SystemPromptPlugin)
    ctx.provide('subprocess')
    ;(ctx as unknown as { subprocess: SubprocessRuntime }).subprocess = fakeSubprocess
    await ctx.plugin(AgentRegistryPlugin)
    await ctx.plugin(AgentLoopPlugin)
    await ctx.plugin(ExternalAgentsService, {
      storeFile: join(root, 'sessions.json'),
      configFile: join(root, 'config.json'),
      quotaFile: join(root, 'quotas.json'),
      registerAgentPresets: false,
      registerSubagents: false,
    })

    const svc = ctx.externalAgents

    const handleA = await ctx.agents.create({
      sessionId: brandString<SessionId>('sess-cwd-a'),
      meta: { cwd: dirA },
      agentOptions: { provider: 'deepseek', model: 'deepseek-chat' },
    })
    cleanups.push(() => handleA.dispose())

    const handleB = await ctx.agents.create({
      sessionId: brandString<SessionId>('sess-cwd-b'),
      meta: { cwd: dirB },
      agentOptions: { provider: 'deepseek', model: 'deepseek-chat' },
    })
    cleanups.push(() => handleB.dispose())

    // Native session returns empty external commands.
    expect(await svc.getSessionCommands('sess-cwd-a')).toEqual({
      agentId: 'native',
      commands: [],
    })

    await svc.selectSessionAgent({ sessionId: 'sess-cwd-a', agentId: 'claude-code' })
    await svc.selectSessionAgent({ sessionId: 'sess-cwd-b', agentId: 'claude-code' })

    const beforeCount = spawnLog.filter(s => s.bin.endsWith('/claude') && s.cwd === dirA).length
    expect(beforeCount).toBe(0)

    const [resA1, resA2] = await Promise.all([
      svc.getSessionCommands('sess-cwd-a'),
      svc.getSessionCommands('sess-cwd-a'),
    ])
    expect(resA1).toEqual({
      agentId: 'claude-code',
      commands: [{ name: 'align', description: 'Skill from A', source: 'custom' }],
    })
    expect(resA2).toEqual(resA1)
    // Concurrent calls for the same (agentId, cwd) share a single probe.
    expect(spawnLog.filter(s => s.bin.endsWith('/claude') && s.cwd === dirA)).toHaveLength(1)

    const resB = await svc.getSessionCommands('sess-cwd-b')
    expect(resB).toEqual({
      agentId: 'claude-code',
      commands: [{ name: 'how', description: 'Skill from B', source: 'custom' }],
    })
    expect(spawnLog.filter(s => s.bin.endsWith('/claude') && s.cwd === dirB)).toHaveLength(1)
  })

  it('degrades gracefully when cursor/external CLIs are missing without affecting DSH Native sessions', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ext-missing-cursor-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))

    const missingSubprocess = {
      resolveExecutable: async (cmd: string) => {
        throw new Error(`ENOENT: ${cmd} not found`)
      },
      spawn: () => {
        throw new Error('should not spawn missing CLI')
      },
    } as unknown as SubprocessRuntime

    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionPlugin)
    await ctx.plugin(LlmPlugin)
    await ctx.plugin(ToolsPlugin)
    await ctx.plugin(NativeToolRegistryPlugin)
    await ctx.plugin(SystemPromptPlugin)
    ctx.provide('subprocess')
    ;(ctx as unknown as { subprocess: SubprocessRuntime }).subprocess = missingSubprocess
    await ctx.plugin(AgentRegistryPlugin)
    await ctx.plugin(AgentLoopPlugin)
    await ctx.plugin(ExternalAgentsService, {
      storeFile: join(dir, 'sessions.json'),
      configFile: join(dir, 'config.json'),
      quotaFile: join(dir, 'quotas.json'),
      registerAgentPresets: false,
      registerSubagents: false,
    })

    const svc = ctx.externalAgents
    const catalog = await svc.getCatalog()
    const nativeDesc = catalog.agents.find(a => a.id === 'native')
    const cursorDesc = catalog.agents.find(a => a.id === 'cursor')
    expect(nativeDesc?.available).toBe(true)
    expect(cursorDesc?.available).toBe(false)

    const handle = await ctx.agents.create({
      sessionId: brandString<SessionId>('sess-native-safe'),
      meta: { cwd: dir },
      agentOptions: { provider: 'deepseek', model: 'deepseek-chat' },
    })
    cleanups.push(() => handle.dispose())

    const state = await svc.getSessionState('sess-native-safe')
    expect(state.agentId).toBe('native')
    expect(handle.agent.model.current()?.provider).toBe('deepseek')

    await expect(
      svc.selectSessionAgent({ sessionId: 'sess-native-safe', agentId: 'cursor' }),
    ).rejects.toThrow()

    // Session remains cleanly on native after failed switch to uninstalled cursor.
    expect((await svc.getSessionState('sess-native-safe')).agentId).toBe('native')
  })

  it('exposes listAgentCatalog and runHeadlessTurn for dsh-manager delegation with permission mapping and resumeRejected handling', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ext-headless-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))

    const spawnCalls: Array<{ bin: string; args: readonly string[]; cwd?: string | undefined }> = []
    const fakeSubprocess = {
      resolveExecutable: async (cmd: string) => {
        if (cmd === 'claude' || cmd === 'agent') return `/fake/bin/${cmd}`
        throw new Error(`ENOENT: ${cmd} not found`)
      },
      spawn: ((opts: { argv: readonly string[]; cwd?: string }) => {
        const bin = opts.argv[0] ?? ''
        spawnCalls.push({ bin, args: opts.argv, cwd: opts.cwd })
        const stdout = new PassThrough()
        const stdin = new PassThrough()
        let resolveDone!: (res: { exitCode: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }) => void
        const done = new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }>((r) => {
          resolveDone = r
        })

        if (opts.argv.includes('--version')) {
          queueMicrotask(() => {
            stdout.end('1.2.3\n')
            resolveDone({ exitCode: 0, signal: null, stdout: '1.2.3\n', stderr: '' })
          })
        } else if (bin.endsWith('/claude') && opts.argv.includes('auth')) {
          queueMicrotask(() => {
            stdout.end('{"loggedIn":true}\n')
            resolveDone({ exitCode: 0, signal: null, stdout: '{"loggedIn":true}\n', stderr: '' })
          })
        } else if (bin.endsWith('/agent') && opts.argv.includes('acp')) {
          let buf = ''
          stdin.on('data', (chunk: Buffer) => {
            buf += chunk.toString('utf8')
            let nl = buf.indexOf('\n')
            while (nl !== -1) {
              const line = buf.slice(0, nl).trim()
              buf = buf.slice(nl + 1)
              nl = buf.indexOf('\n')
              if (line === '') continue
              const msg = JSON.parse(line) as { id?: number; method?: string; params?: { sessionId?: string } }
              if (msg.id === undefined || msg.method === undefined) continue
              if (msg.method === 'initialize') {
                stdout.write(`${JSON.stringify({
                  jsonrpc: '2.0',
                  id: msg.id,
                  result: { protocolVersion: 1, agentCapabilities: { loadSession: true } },
                })}\n`)
              } else if (msg.method === 'session/new') {
                stdout.write(`${JSON.stringify({
                  jsonrpc: '2.0',
                  id: msg.id,
                  result: { sessionId: 'cursor-probe-1', modes: { currentModeId: 'agent', availableModes: [] } },
                })}\n`)
                stdout.write(`${JSON.stringify({
                  jsonrpc: '2.0',
                  method: 'session/update',
                  params: {
                    sessionId: 'cursor-probe-1',
                    update: { sessionUpdate: 'available_commands_update', availableCommands: [] },
                  },
                })}\n`)
              } else if (msg.method === 'session/load') {
                stdout.write(`${JSON.stringify({
                  jsonrpc: '2.0',
                  id: msg.id,
                  error: { code: -32001, message: `Session not found: ${msg.params?.sessionId ?? ''}` },
                })}\n`)
              } else {
                stdout.write(`${JSON.stringify({
                  jsonrpc: '2.0',
                  id: msg.id,
                  result: {},
                })}\n`)
              }
            }
          })
          stdin.on('end', () => {
            stdout.end()
            resolveDone({ exitCode: 0, signal: null, stdout: '', stderr: '' })
          })
          return {
            stdin,
            stdout,
            done,
            collected: { stdout: { readFrom: () => ({ text: '' }) }, stderr: { readFrom: () => ({ text: '' }) } },
            terminate: async () => {
              stdout.end()
              resolveDone({ exitCode: 0, signal: null, stdout: '', stderr: '' })
            },
          } as unknown as SubprocessHandle
        } else if (bin.endsWith('/claude') && opts.argv.includes('-p')) {
          queueMicrotask(() => {
            stdout.write(`${JSON.stringify({ type: 'system', subtype: 'init', session_id: 'claude-headless-1' })}\n`)
            stdout.write(`${JSON.stringify({
              type: 'assistant',
              message: { content: [{ type: 'text', text: 'Headless claude ok' }] },
            })}\n`)
            stdout.write(`${JSON.stringify({
              type: 'result',
              subtype: 'success',
              is_error: false,
              result: 'Headless claude ok',
              session_id: 'claude-headless-1',
            })}\n`)
            stdout.end()
            resolveDone({ exitCode: 0, signal: null, stdout: '', stderr: '' })
          })
        } else if (bin.endsWith('/claude')) {
          stdin.on('data', () => {
            stdout.write(`${JSON.stringify({
              type: 'control_response',
              response: { subtype: 'success', response: { commands: [{ name: 'align', description: 'Align' }], models: [] } },
            })}\n`)
          })
        } else {
          queueMicrotask(() => {
            stdout.end()
            resolveDone({ exitCode: 1, signal: null, stdout: '', stderr: '' })
          })
        }

        return {
          stdin,
          stdout,
          done,
          collected: {
            stdout: { readFrom: () => ({ text: opts.argv.includes('--version') ? '1.2.3\n' : '' }) },
            stderr: { readFrom: () => ({ text: '' }) },
          },
          terminate: async () => {
            stdout.end()
            resolveDone({ exitCode: 0, signal: null, stdout: '', stderr: '' })
          },
        } as unknown as SubprocessHandle
      }) as SubprocessRuntime['spawn'],
    } as unknown as SubprocessRuntime

    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionPlugin)
    await ctx.plugin(LlmPlugin)
    await ctx.plugin(ToolsPlugin)
    await ctx.plugin(NativeToolRegistryPlugin)
    await ctx.plugin(SystemPromptPlugin)
    ctx.provide('subprocess')
    ;(ctx as unknown as { subprocess: SubprocessRuntime }).subprocess = fakeSubprocess
    await ctx.plugin(AgentRegistryPlugin)
    await ctx.plugin(AgentLoopPlugin)
    await ctx.plugin(ExternalAgentsService, {
      storeFile: join(dir, 'sessions.json'),
      configFile: join(dir, 'config.json'),
      quotaFile: join(dir, 'quotas.json'),
      registerAgentPresets: false,
      registerSubagents: false,
    })

    const svc = ctx.externalAgents
    const catalog = await svc.listAgentCatalog({ refresh: true })
    const claudeEntry = catalog.find(a => a.id === 'claude-code')
    expect(claudeEntry?.available).toBe(true)
    expect(claudeEntry?.version).toBe('1.2.3')

    // Read-only headless turn maps writable=false -> --permission-mode plan
    spawnCalls.length = 0
    const seenEvents: string[] = []
    const controller = new AbortController()
    const outcome = await svc.runHeadlessTurn({
      agentId: 'claude-code',
      prompt: 'Inspect codebase',
      cwd: dir,
      writable: false,
      signal: controller.signal,
      onEvent: (evt) => { seenEvents.push(evt.type) },
    })
    expect(outcome.externalSessionId).toBe('claude-headless-1')
    expect(outcome.finalText).toBe('Headless claude ok')
    expect(seenEvents).toContain('session')
    const roSpawn = spawnCalls.find(s => s.bin.endsWith('/claude') && s.args.includes('-p'))
    expect(roSpawn?.args).toContain('plan')

    // Writable headless turn maps writable=true -> --permission-mode acceptEdits
    spawnCalls.length = 0
    await svc.runHeadlessTurn({
      agentId: 'claude-code',
      prompt: 'Edit codebase',
      cwd: dir,
      writable: true,
      signal: controller.signal,
    })
    const rwSpawn = spawnCalls.find(s => s.bin.endsWith('/claude') && s.args.includes('-p'))
    expect(rwSpawn?.args).toContain('acceptEdits')

    // Stale ACP resume session surfaces resumeRejected: true cleanly without crashing
    const rejected = await svc.runHeadlessTurn({
      agentId: 'cursor',
      prompt: 'Resume stale',
      cwd: dir,
      resumeSessionId: 'stale-sid',
      writable: true,
      signal: controller.signal,
    })
    expect(rejected.resumeRejected).toBe(true)
  }, 20_000)

  it('lists host schedules cleanly with graceful fallback and updates per-schedule agent bindings', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ext-svc-sched-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))

    const ctxNoSchedule = new Context()
    cleanups.push(() => ctxNoSchedule.fiber.dispose())
    await ctxNoSchedule.plugin(MemorySessionDataService)
    await ctxNoSchedule.plugin(SessionStore)
    await ctxNoSchedule.plugin(SessionProjectionPlugin)
    await ctxNoSchedule.plugin(LlmPlugin)
    await ctxNoSchedule.plugin(ToolsPlugin)
    await ctxNoSchedule.plugin(NativeToolRegistryPlugin)
    await ctxNoSchedule.plugin(SystemPromptPlugin)
    await ctxNoSchedule.plugin(SubprocessLocalPlugin)
    await ctxNoSchedule.plugin(AgentRegistryPlugin)
    await ctxNoSchedule.plugin(AgentLoopPlugin)
    await ctxNoSchedule.plugin(ExternalAgentsService, {
      storeFile: join(dir, 'no-sched-sessions.json'),
      configFile: join(dir, 'no-sched-config.json'),
      quotaFile: join(dir, 'no-sched-quotas.json'),
      registerAgentPresets: false,
      registerSubagents: false,
    })

    expect(await ctxNoSchedule.externalAgents.getSchedules()).toEqual({
      available: false,
      schedules: [],
    })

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

    ctx.provide('schedule')
    ;(ctx as unknown as { schedule: unknown }).schedule = {
      catalog: async () => [
        {
          id: 'schedule-daily-review',
          kind: 'rrule',
          title: '晚间思考复盘',
          prompt: 'review',
          rrule: 'DTSTART;TZID=Asia/Shanghai:20261208T220000\nRRULE:FREQ=DAILY',
          scheduledAt: '2026-12-10T14:00:00.000Z',
          target: { kind: 'new', create: { cwd: dir, agentPreset: 'standard' } },
          involvedSessionIds: [],
          status: 'active',
        },
        {
          id: 'schedule-once-reserved',
          kind: 'rrule',
          title: '保留会话任务',
          prompt: 'once',
          rrule: 'DTSTART;TZID=Asia/Shanghai:20261208T220000\nRRULE:FREQ=DAILY',
          scheduledAt: '2026-12-11T14:00:00.000Z',
          target: { kind: 'new_once', sessionId: 'session-reserved-1', create: { cwd: dir } },
          involvedSessionIds: [],
          status: 'paused',
        },
      ],
    }

    await ctx.plugin(ExternalAgentsService, {
      storeFile: join(dir, 'sessions.json'),
      configFile: join(dir, 'config.json'),
      quotaFile: join(dir, 'quotas.json'),
      registerAgentPresets: false,
      registerSubagents: false,
    })

    const snapshot = await ctx.externalAgents.getSchedules()
    expect(snapshot).toEqual({
      available: true,
      schedules: [
        {
          id: 'schedule-daily-review',
          title: '晚间思考复盘',
          status: 'active',
          targetKind: 'new',
          scheduledAt: '2026-12-10T14:00:00.000Z',
        },
        {
          id: 'schedule-once-reserved',
          title: '保留会话任务',
          status: 'paused',
          targetKind: 'new_once',
          scheduledAt: '2026-12-11T14:00:00.000Z',
          targetSessionId: 'session-reserved-1',
        },
      ],
    })

    const updated = await ctx.externalAgents.updateConfig({
      scheduleId: 'schedule-daily-review',
      scheduleBinding: {
        agentId: 'agy',
        model: 'gemini-4-hydrogen',
        reasoningEffort: 'high',
      },
    })
    expect(updated.scheduleAgents).toEqual({
      'schedule-daily-review': {
        agentId: 'agy',
        model: 'gemini-4-hydrogen',
        reasoningEffort: 'high',
      },
    })

    const cleared = await ctx.externalAgents.updateConfig({
      scheduleId: 'schedule-daily-review',
      scheduleBinding: null,
    })
    expect(cleared.scheduleAgents).toEqual({})
  })
})
