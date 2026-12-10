// @vitest-environment jsdom
import { fireEvent } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'
import { SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import type { BotView, CoreMemoryView, DispatchView, StewardStatusView } from '../../src/wire-types.ts'
import { registerUi, PANEL_ID, UI_INJECT } from '../../src/client/register.ts'

const DEFAULT_BOT: BotView = {
  id: 'default',
  name: 'Steward Main',
  sessionId: 'steward-main-1',
  cwd: '/tmp/home-repos',
  persona: '',
  memoryMode: 'shared',
  memoryPath: '/tmp/home-repos/memory/MEMORY.md',
  enableDispatch: true,
  enabled: true,
  pinned: true,
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
  status: 'idle',
  imBinding: {
    channel: 'weixin',
    botId: 'wx-main',
    conversationKey: 'p2p:owner-1',
    senderName: 'Owner',
  },
}

const OPS_BOT: BotView = {
  id: 'ops',
  name: 'Ops Bot',
  sessionId: 'steward-bot-ops-1',
  cwd: '/tmp/home-repos/repos/ops',
  persona: 'Monitor services and alerts.',
  memoryMode: 'isolated',
  memoryPath: '/tmp/home-repos/bots/ops/memory/MEMORY.md',
  enableDispatch: true,
  enabled: true,
  pinned: false,
  createdAt: 1_700_000_005_000,
  updatedAt: 1_700_000_005_000,
  status: 'idle',
}

const DISPATCHES_BY_BOT: Record<string, readonly DispatchView[]> = {
  default: [
    {
      sessionId: 'steward-task-1',
      botId: 'default',
      title: 'Fix API timeout',
      cwd: '/tmp/home-repos/repos/dsh',
      parentSessionId: 'steward-main-1',
      promptPreview: 'Investigate API timeout',
      status: 'idle',
      lastSummary: 'Patched timeout and ran tests.',
      createdAt: 1_700_000_010_000,
      updatedAt: 1_700_000_020_000,
    },
  ],
  ops: [
    {
      sessionId: 'steward-task-ops',
      botId: 'ops',
      title: 'Inspect logs',
      cwd: '/tmp/home-repos/repos/ops',
      parentSessionId: 'steward-bot-ops-1',
      promptPreview: 'Check nginx logs',
      status: 'running',
      lastSummary: 'Streaming nginx errors.',
      createdAt: 1_700_000_030_000,
      updatedAt: 1_700_000_040_000,
    },
  ],
}

const MEMORY_BY_BOT: Record<string, CoreMemoryView> = {
  default: {
    path: '/tmp/home-repos/memory/MEMORY.md',
    content: '# Core Memory\nUse worktree for heavy code changes.',
    bytes: 52,
    truncated: false,
    topics: ['ops'],
    logs: ['2026-12'],
  },
  ops: {
    path: '/tmp/home-repos/bots/ops/memory/MEMORY.md',
    content: '# Ops Memory\nAlert on 5xx spikes.',
    bytes: 34,
    truncated: false,
    topics: ['alerts'],
    logs: [],
  },
}

function statusOf(bots: readonly BotView[] = [DEFAULT_BOT, OPS_BOT]): StewardStatusView {
  const mainBot = bots[0]
  return {
    homeRepoRoot: '/tmp/home-repos',
    bots: [...bots],
    ...(mainBot === undefined ? {} : {
      main: {
        sessionId: mainBot.sessionId,
        cwd: mainBot.cwd,
        createdAt: mainBot.createdAt,
        pinned: mainBot.pinned,
        status: mainBot.status === 'disabled' ? 'offline' : mainBot.status,
      },
    }),
    dispatches: [...(DISPATCHES_BY_BOT.default ?? [])],
    memory: MEMORY_BY_BOT.default!,
  }
}

describe('Steward Bots workbench client slot', () => {
  test('renders multi-bot sidebar, switches bots, edits config, pins session, and binds Weixin chat with workspace sync', async () => {
    const openSession = vi.fn()
    const runtime = await SlotTestRuntime.create()
    try {
      const locale = new LocaleRuntime(runtime.ctx)
      runtime.ctx.provide('locale', locale)
      runtime.ctx.provide('uiWorkspace', { openSession })

      let wxHasChat = false
      const wxRpcCalls: Array<{ method: string; payload: Record<string, unknown> }> = []
      runtime.ctx.provide('connection', {
        rpc: {
          call: vi.fn(async (_ns: string, _ep: string, req: { method: string; payload: Record<string, unknown> }) => {
            wxRpcCalls.push(req)
            if (req.method === 'connection.status') {
              return {
                ok: true,
                value: {
                  bots: [
                    {
                      botId: 'wx-ops',
                      connected: true,
                      state: 'online',
                      workspace: '/tmp/other-workspace',
                      bot: { name: 'Weixin Ops', accountIdMasked: 'wx***ops' },
                    },
                  ],
                },
              }
            }
            if (req.method === 'bot.session-binding.get') {
              return {
                ok: true,
                value: {
                  sessions: wxHasChat ? { 'p2p:ops-owner': '' } : {},
                },
              }
            }
            return { ok: true, value: {} }
          }),
        },
      })

      runtime.ctx.slots.installLocale(locale)
      await runtime.declare({
        main: { kind: 'keyed', scope: 'root' },
        'sidebar.panellist': { kind: 'list', scope: 'root' },
      })

      let botsState: BotView[] = [DEFAULT_BOT, OPS_BOT]
      const listSessions = vi.fn().mockResolvedValue({
        ok: true,
        value: {
          sessions: [
            { sessionId: 'session-knowledge', title: 'Knowledge notes', cwd: '/tmp/kb', createdAt: 2, workspacePath: '/tmp/kb' },
            { sessionId: 'steward-bot-ops-1', title: 'Ops Bot session', cwd: '/tmp/home-repos/repos/ops', createdAt: 1, boundBotId: 'ops' },
          ],
        },
      })
      const setBotSession = vi.fn().mockResolvedValue({ ok: true, value: { bot: DEFAULT_BOT, bots: botsState } })
      const createBot = vi.fn(async (input: { name: string }) => {
        const created: BotView = {
          id: 'qa-bot',
          name: input.name,
          sessionId: 'steward-bot-qa-1',
          cwd: '/tmp/home-repos',
          persona: '',
          memoryMode: 'isolated',
          memoryPath: '/tmp/home-repos/bots/qa-bot/memory/MEMORY.md',
          enableDispatch: true,
          enabled: true,
          pinned: false,
          createdAt: 1_700_000_050_000,
          updatedAt: 1_700_000_050_000,
          status: 'idle',
        }
        botsState = [...botsState, created]
        return { ok: true as const, value: created }
      })
      const updateBot = vi.fn(async (input: { botId: string; persona?: string; enabled?: boolean }) => {
        const target = botsState.find(b => b.id === input.botId) ?? DEFAULT_BOT
        const nextEnabled = input.enabled ?? target.enabled
        const updated: BotView = {
          ...target,
          ...(input.persona === undefined ? {} : { persona: input.persona }),
          enabled: nextEnabled,
          status: nextEnabled ? 'idle' : 'disabled',
        }
        botsState = botsState.map(b => (b.id === updated.id ? updated : b))
        return { ok: true as const, value: updated }
      })
      const deleteBot = vi.fn(async ({ botId }: { botId: string }) => {
        botsState = botsState.filter(b => b.id !== botId)
        return { ok: true as const, value: { deleted: true } }
      })

      runtime.remote.provideNamespaces({
        dshManager: {
          status: vi.fn(async () => ({ ok: true as const, value: statusOf(botsState) })),
          createBot,
          updateBot,
          deleteBot,
          ensureBotSession: vi.fn().mockResolvedValue({ ok: true, value: DEFAULT_BOT }),
          setBotSession,
          ensureMainSession: vi.fn().mockResolvedValue({ ok: true, value: DEFAULT_BOT }),
          listDispatches: vi.fn(async ({ botId }: { botId?: string } = {}) => ({
            ok: true as const,
            value: { dispatches: [...(DISPATCHES_BY_BOT[botId ?? 'default'] ?? [])] },
          })),
          readCoreMemory: vi.fn(async ({ botId }: { botId?: string } = {}) => ({
            ok: true as const,
            value: MEMORY_BY_BOT[botId ?? 'default'] ?? MEMORY_BY_BOT.default!,
          })),
          listSessions,
          setMainSession: vi.fn().mockResolvedValue({ ok: true, value: { main: DEFAULT_BOT } }),
        },
        session: {
          modelCatalog: vi.fn().mockResolvedValue({
            ok: true,
            value: {
              groups: [
                {
                  id: 'deepseek',
                  name: 'DeepSeek',
                  models: [
                    {
                      id: 'deepseek-chat',
                      name: 'DeepSeek Chat',
                      reasoning: {
                        efforts: [{ id: 'high', name: 'High' }],
                      },
                    },
                  ],
                },
              ],
            },
          }),
        },
      })

      await runtime.mount({ inject: [...UI_INJECT, 'uiWorkspace', 'connection', 'remote.session'], apply: registerUi })
      const view = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })

      await vi.waitFor(() => {
        expect(view.container.textContent).toContain('steward-main-1')
      })
      expect(view.container.querySelector('#dsh-bots-sidebar')).not.toBeNull()
      expect(view.container.textContent).toContain('Fix API timeout')
      expect(view.container.textContent).toContain('Use worktree for heavy code changes.')
      expect(view.container.textContent).not.toContain('管家')
      expect(locale.bind('dshManager')('app.title')).toBe('Bots')
      expect(view.container.querySelector('#dsh-bot-delete')).toBeNull()

      fireEvent.click(view.view.getByRole('button', { name: 'Open Main Session' }))
      await vi.waitFor(() => {
        expect(openSession).toHaveBeenCalledWith('steward-main-1')
      })

      fireEvent.click(view.view.getByRole('button', { name: 'Open Session' }))
      expect(openSession).toHaveBeenCalledWith('steward-task-1')

      const select = view.container.querySelector<HTMLSelectElement>('#dsh-steward-pin-select')!
      await vi.waitFor(() => {
        expect(select.options.length).toBe(3)
      })
      const opsOption = [...select.options].find(opt => opt.value === 'steward-bot-ops-1')
      expect(opsOption?.disabled).toBe(true)

      fireEvent.change(select, { target: { value: 'session-knowledge' } })
      fireEvent.click(view.view.getByRole('button', { name: 'Set as Bot Session' }))
      await vi.waitFor(() => {
        expect(setBotSession).toHaveBeenCalledWith({ botId: 'default', sessionId: 'session-knowledge' })
      })

      const clearBtn = view.container.querySelector<HTMLButtonElement>('#dsh-steward-pin-clear')!
      await vi.waitFor(() => {
        expect(clearBtn.disabled).toBe(false)
      })
      fireEvent.click(clearBtn)
      await vi.waitFor(() => {
        expect(setBotSession).toHaveBeenCalledWith({ botId: 'default', sessionId: null })
        expect(clearBtn.disabled).toBe(false)
      })

      const opsSidebarBtn = view.container.querySelector<HTMLButtonElement>('[data-bot-id="ops"]')!
      fireEvent.click(opsSidebarBtn)
      await vi.waitFor(() => {
        expect(view.container.textContent).toContain('steward-bot-ops-1')
        expect(view.container.textContent).toContain('Inspect logs')
        expect(view.container.textContent).toContain('Alert on 5xx spikes.')
      })

      const bindWxBtn = view.container.querySelector<HTMLButtonElement>('#dsh-bot-wx-bind')!
      // F-04: Initially Weixin bot has no chats -> bind button disabled; after chat appears & reload, bind button enables
      expect(bindWxBtn.disabled).toBe(true)
      wxHasChat = true
      fireEvent.click(view.container.querySelector<HTMLButtonElement>('#dsh-steward-pin-reload')!)
      await vi.waitFor(() => {
        expect(bindWxBtn.disabled).toBe(false)
      })
      fireEvent.click(bindWxBtn)
      await vi.waitFor(() => {
        expect(wxRpcCalls.some(c => c.method === 'bot.workspace.set' && c.payload.workspace === '/tmp/home-repos/repos/ops')).toBe(true)
        expect(wxRpcCalls.some(c => c.method === 'bot.session-binding.set' && c.payload.sessionId === 'steward-bot-ops-1')).toBe(true)
      })

      // F-06: Toggle Bot enabled state (disable -> re-enable)
      const toggleBtn = view.container.querySelector<HTMLButtonElement>('#dsh-bot-toggle-enabled')!
      await vi.waitFor(() => expect(toggleBtn.disabled).toBe(false))
      fireEvent.click(toggleBtn)
      await vi.waitFor(() => {
        expect(updateBot).toHaveBeenCalledWith({ botId: 'ops', enabled: false })
        expect(view.container.querySelector<HTMLButtonElement>('#dsh-steward-open-main')!.disabled).toBe(true)
      })
      await vi.waitFor(() => expect(toggleBtn.disabled).toBe(false))
      fireEvent.click(toggleBtn)
      await vi.waitFor(() => {
        expect(updateBot).toHaveBeenCalledWith({ botId: 'ops', enabled: true })
        expect(view.container.querySelector<HTMLButtonElement>('#dsh-steward-open-main')!.disabled).toBe(false)
      })

      const personaInput = view.container.querySelector<HTMLTextAreaElement>('#dsh-bot-config-persona')!
      fireEvent.change(personaInput, { target: { value: 'Updated Ops Persona' } })
      const modelSelect = view.container.querySelector<HTMLSelectElement>('#dsh-bot-config-model')!
      await vi.waitFor(() => {
        expect(modelSelect.options.length).toBeGreaterThan(1)
      })
      fireEvent.change(modelSelect, { target: { value: JSON.stringify(['deepseek', 'deepseek-chat']) } })
      fireEvent.click(view.container.querySelector<HTMLButtonElement>('#dsh-bot-config-save')!)
      const createToggleBtn = view.container.querySelector<HTMLButtonElement>('#dsh-bot-create-toggle')!
      await vi.waitFor(() => {
        expect(updateBot).toHaveBeenCalledWith(expect.objectContaining({
          botId: 'ops',
          persona: 'Updated Ops Persona',
          modelOverride: { provider: 'deepseek', model: 'deepseek-chat' },
        }))
        expect(createToggleBtn.disabled).toBe(false)
      })

      fireEvent.click(createToggleBtn)
      fireEvent.change(view.container.querySelector<HTMLInputElement>('#dsh-bot-create-name')!, { target: { value: 'QA Bot' } })
      fireEvent.click(view.container.querySelector<HTMLButtonElement>('#dsh-bot-create-submit')!)
      await vi.waitFor(() => {
        expect(createBot).toHaveBeenCalledWith(expect.objectContaining({ name: 'QA Bot', memoryMode: 'isolated', enableDispatch: true }))
        expect(view.container.querySelector('[data-bot-id="qa-bot"]')).not.toBeNull()
        expect(createToggleBtn.disabled).toBe(false)
      })

      const deleteBtn = view.container.querySelector<HTMLButtonElement>('#dsh-bot-delete')!
      await vi.waitFor(() => {
        expect(deleteBtn.disabled).toBe(false)
      })
      fireEvent.click(deleteBtn)
      fireEvent.click(deleteBtn)
      await vi.waitFor(() => {
        expect(deleteBot).toHaveBeenCalledWith({ botId: 'qa-bot' })
      })
    } finally {
      await runtime.dispose()
    }
  })

  test('ignores out-of-order stale bot detail responses when switching rapidly between Bots', async () => {
    const runtime = await SlotTestRuntime.create()
    try {
      const locale = new LocaleRuntime(runtime.ctx)
      runtime.ctx.provide('locale', locale)
      runtime.ctx.slots.installLocale(locale)
      await runtime.declare({
        main: { kind: 'keyed', scope: 'root' },
        'sidebar.panellist': { kind: 'list', scope: 'root' },
      })

      let resolveSlowMemory!: (v: { ok: true; value: CoreMemoryView }) => void
      let slowMode = false
      runtime.remote.provideNamespaces({
        dshManager: {
          status: vi.fn().mockResolvedValue({ ok: true, value: statusOf() }),
          createBot: vi.fn(),
          updateBot: vi.fn(),
          deleteBot: vi.fn(),
          ensureBotSession: vi.fn(),
          setBotSession: vi.fn(),
          listDispatches: vi.fn(async ({ botId }: { botId?: string } = {}) => ({
            ok: true as const,
            value: { dispatches: [...(DISPATCHES_BY_BOT[botId ?? 'default'] ?? [])] },
          })),
          readCoreMemory: vi.fn((args?: { botId?: string }) => {
            const id = args?.botId ?? 'default'
            if (slowMode && id === 'default') {
              return new Promise(resolve => { resolveSlowMemory = resolve })
            }
            return Promise.resolve({ ok: true as const, value: MEMORY_BY_BOT[id] ?? MEMORY_BY_BOT.default! })
          }),
          listSessions: vi.fn().mockResolvedValue({ ok: true, value: { sessions: [] } }),
        },
      })

      await runtime.mount({ inject: UI_INJECT, apply: registerUi })
      const view = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
      await vi.waitFor(() => {
        expect(view.container.textContent).toContain('Use worktree for heavy code changes.')
      })

      slowMode = true
      fireEvent.click(view.container.querySelector<HTMLButtonElement>('[data-bot-id="ops"]')!)
      fireEvent.click(view.container.querySelector<HTMLButtonElement>('[data-bot-id="default"]')!)
      fireEvent.click(view.container.querySelector<HTMLButtonElement>('[data-bot-id="ops"]')!)

      await vi.waitFor(() => {
        expect(view.container.textContent).toContain('Alert on 5xx spikes.')
      })

      resolveSlowMemory({ ok: true, value: MEMORY_BY_BOT.default! })
      await new Promise(resolve => setTimeout(resolve, 20))
      expect(view.container.textContent).toContain('Alert on 5xx spikes.')
      expect(view.container.textContent).not.toContain('Use worktree for heavy code changes.')
    } finally {
      await runtime.dispose()
    }
  })
})
