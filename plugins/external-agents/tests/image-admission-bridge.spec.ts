import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { Context, Service } from '@deepseek-ai/cordis'
import AgentRegistryPlugin from '@deepseek-ai/dsh-agent'
import AgentLoopPlugin from '@deepseek-ai/dsh-agent-loop'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import LlmPlugin, { LlmAdapter, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionPlugin from '@deepseek-ai/dsh-session-projection'
import { SessionStore } from '@deepseek-ai/dsh-session-store'
import type { SubprocessHandle, SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import SystemPromptPlugin from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistryPlugin from '@deepseek-ai/dsh-tool-registry-native'
import ToolsPlugin from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it } from 'vitest'
import ExternalAgentsService from '../src/index.ts'
import { installPromptImageAdmissionBridge } from '../src/image-admission-bridge.ts'
import type { ExternalAgentId } from '../src/types.ts'

class TextOnlyAdapter extends LlmAdapter {
  override providerInfo(provider: string) {
    return { id: provider, name: 'Text Only' }
  }

  override async listModels(provider: string) {
    return [{ provider, id: 'text-model', name: 'Text Model', inputModalities: ['text'] as const }]
  }

  override async resolveModel(provider: string, model: string) {
    return { provider, id: model, name: model, inputModalities: ['text'] as const }
  }

  override stream(_options: GenerateOptions<string>): AsyncIterable<StreamChunk> {
    return (async function * () {})()
  }
}

class StubSessionController extends Service {
  static inject = ['agents', 'llm']

  constructor(ctx: Context) {
    super(ctx, 'sessionController')
  }

  async prompt(
    request: { readonly sessionId: string; readonly hasImage?: boolean },
    _signal: AbortSignal,
  ): Promise<{ readonly accepted: true; readonly modalities?: readonly string[]; readonly invocationSeen?: unknown }> {
    // Yield once before resolving model info to match SessionCommandController's
    // async resolveAgent() + serializeImageAdmission() continuation chain.
    await Promise.resolve()
    const agent = this.ctx.agents.get(brandString<SessionId>(request.sessionId))
    const current = agent?.model.current()
    let modalities: readonly string[] | undefined
    if (request.hasImage && current !== undefined) {
      const info = await this.ctx.llm.resolveModelInfo(current.provider, current.model)
      modalities = info.inputModalities
    }
    const invocation = (this.ctx as unknown as { invocation?: unknown }).invocation
    return {
      accepted: true,
      ...(modalities === undefined ? {} : { modalities }),
      ...(invocation === undefined ? {} : { invocationSeen: invocation }),
    }
  }
}

function createFakeSubprocess(availableBinaries: ReadonlySet<string>): SubprocessRuntime {
  return {
    resolveExecutable: async (command: string) => {
      if (availableBinaries.has(command)) return `/usr/local/bin/${command}`
      throw new Error(`Executable "${command}" not found`)
    },
    spawn: () => {
      const stdout = new PassThrough()
      const stderr = new PassThrough()
      stdout.end()
      stderr.end()
      return {
        pid: 12345,
        stdin: new PassThrough(),
        stdout,
        stderr,
        collected: {},
        done: Promise.resolve({ exitCode: 1, signal: null }),
        terminate: async () => {},
      } as unknown as SubprocessHandle
    },
  } as unknown as SubprocessRuntime
}

describe('prompt image admission bridge', () => {
  const cleanups: Array<() => Promise<void> | void> = []

  afterEach(async () => {
    for (const fn of cleanups.splice(0).reverse()) {
      await fn()
    }
  })

  it('allows image prompts for external-agent sessions without mutating agent.model or polluting ctx.llm', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ext-img-bridge-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))

    const ctx = new Context()
    ctx.accessor('invocation' as never, { get: () => undefined })
    cleanups.push(() => ctx.fiber.dispose())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionPlugin)
    await ctx.plugin(LlmPlugin)
    await ctx.plugin(ToolsPlugin)
    await ctx.plugin(NativeToolRegistryPlugin)
    await ctx.plugin(SystemPromptPlugin)
    ctx.provide('subprocess')
    ;(ctx as unknown as { subprocess: SubprocessRuntime }).subprocess = createFakeSubprocess(new Set(['claude']))
    await ctx.plugin(AgentRegistryPlugin)
    await ctx.plugin(AgentLoopPlugin)
    await ctx.plugin(StubSessionController)

    const disposeTextAdapter = ctx.llm.registerAdapter(['text-only'], new TextOnlyAdapter())
    cleanups.push(disposeTextAdapter)

    const extPlugin = await ctx.plugin(ExternalAgentsService, {
      storeFile: join(dir, 'sessions.json'),
      configFile: join(dir, 'config.json'),
      quotaFile: join(dir, 'quotas.json'),
      registerAgentPresets: false,
      registerSubagents: false,
    })

    const svc = ctx.externalAgents
    expect(ctx.llm.listProviders().map(p => p.id)).toEqual(['text-only'])

    const missingNativeHandle = await ctx.agents.create({
      sessionId: brandString<SessionId>('sess-ext-missing-native'),
      meta: { cwd: dir },
      agentOptions: { provider: 'unregistered-provider', model: 'missing-model' },
    })
    cleanups.push(() => missingNativeHandle.dispose())

    const textOnlyNativeHandle = await ctx.agents.create({
      sessionId: brandString<SessionId>('sess-native-text-only'),
      meta: { cwd: dir },
      agentOptions: { provider: 'text-only', model: 'text-model' },
    })
    cleanups.push(() => textOnlyNativeHandle.dispose())

    await svc.selectSessionAgent({ sessionId: 'sess-ext-missing-native', agentId: 'claude-code' })
    expect(missingNativeHandle.agent.model.current()?.provider).toBe('unregistered-provider')

    const controller = (ctx as unknown as { sessionController: StubSessionController }).sessionController

    // External session succeeds with image even though its underlying native provider is unregistered (NO_ADAPTER).
    const extRes = await controller.prompt(
      { sessionId: 'sess-ext-missing-native', hasImage: true },
      new AbortController().signal,
    )
    expect(extRes).toEqual({ accepted: true, modalities: ['text', 'image'] })

    // Calling via a dynamic Reflect.get + Reflect.apply callReceiver (like TypertGateway) preserves `this.ctx`.
    const extendedCtx = ctx.extend({ invocation: { kind: 'peer', principal: 'test-user' } })
    const callReceiver = extendedCtx.get('sessionController') as StubSessionController
    const promptMethod = Reflect.get(callReceiver, 'prompt') as StubSessionController['prompt']
    const gwRes = await Reflect.apply(promptMethod, callReceiver, [
      { sessionId: 'sess-ext-missing-native', hasImage: true },
      new AbortController().signal,
    ])
    expect(gwRes).toEqual({
      accepted: true,
      modalities: ['text', 'image'],
      invocationSeen: { kind: 'peer', principal: 'test-user' },
    })

    // Native session still resolves against the real LlmRuntime and gets text-only modalities.
    const nativeRes = await controller.prompt(
      { sessionId: 'sess-native-text-only', hasImage: true },
      new AbortController().signal,
    )
    expect(nativeRes).toEqual({ accepted: true, modalities: ['text'] })

    // Direct resolveModelInfo calls outside prompt() still throw NO_ADAPTER for unregistered providers.
    await expect(ctx.llm.resolveModelInfo('unregistered-provider', 'missing-model')).rejects.toMatchObject({
      code: 'NO_ADAPTER',
    })

    // Unloading ExternalAgentsService cleanly restores original prompt() and resolveModelInfo().
    await extPlugin.dispose()
    await expect(
      controller.prompt({ sessionId: 'sess-ext-missing-native', hasImage: true }, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'NO_ADAPTER' })
  })

  it('respects adapter supportsImage=false and isolates per-request AsyncLocalStorage', async () => {
    const ctx = new Context()
    ctx.accessor('invocation' as never, { get: () => undefined })
    cleanups.push(() => ctx.fiber.dispose())
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionPlugin)
    await ctx.plugin(LlmPlugin)
    await ctx.plugin(ToolsPlugin)
    await ctx.plugin(NativeToolRegistryPlugin)
    await ctx.plugin(SystemPromptPlugin)
    await ctx.plugin(AgentRegistryPlugin)
    await ctx.plugin(AgentLoopPlugin)
    await ctx.plugin(StubSessionController)

    const dir = mkdtempSync(join(tmpdir(), 'ext-img-cap-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))

    const textOnlyAgent = await ctx.agents.create({
      sessionId: brandString<SessionId>('sess-no-img'),
      meta: { cwd: dir },
      agentOptions: { provider: 'unregistered-provider', model: 'missing-model' },
    })
    cleanups.push(() => textOnlyAgent.dispose())

    const sessionAgentMap = new Map<string, ExternalAgentId>([['sess-no-img', 'codex']])
    const bridge = installPromptImageAdmissionBridge({
      ctx,
      resolveExternalAgentId: id => sessionAgentMap.get(id),
      resolveSupportsImage: agentId => agentId !== 'codex',
    })
    cleanups.push(bridge.dispose)
    await bridge.ready

    const controller = (ctx as unknown as { sessionController: StubSessionController }).sessionController
    const res = await controller.prompt(
      { sessionId: 'sess-no-img', hasImage: true },
      new AbortController().signal,
    )
    expect(res).toEqual({ accepted: true, modalities: ['text'] })

    bridge.dispose()
    await expect(
      controller.prompt({ sessionId: 'sess-no-img', hasImage: true }, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'NO_ADAPTER' })
  })
})
