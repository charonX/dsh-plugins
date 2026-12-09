// @vitest-environment jsdom
import { fireEvent } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'
import { SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import type { StewardStatusView } from '../../src/wire-types.ts'
import { registerUi, PANEL_ID, UI_INJECT } from '../../src/client/register.ts'

function statusOf(overrides: Partial<StewardStatusView> = {}): StewardStatusView {
  return {
    homeRepoRoot: '/tmp/home-repos',
    main: {
      sessionId: 'steward-main-1',
      cwd: '/tmp/home-repos',
      createdAt: 1_700_000_000_000,
      pinned: true,
      status: 'idle',
    },
    dispatches: [
      {
        sessionId: 'steward-task-1',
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
    memory: {
      path: '/tmp/home-repos/memory/MEMORY.md',
      content: '# Core Memory\nUse worktree for heavy code changes.',
      bytes: 52,
      truncated: false,
      topics: ['ops'],
      logs: ['2026-12'],
    },
    ...overrides,
  }
}

describe('minimal StewardPage client slot', () => {
  test('renders main session card, dispatched sessions list, memory preview, and opens sessions on click', async () => {
    const openSession = vi.fn()
    const runtime = await SlotTestRuntime.create()
    try {
      const locale = new LocaleRuntime(runtime.ctx)
      runtime.ctx.provide('locale', locale)
      runtime.ctx.provide('uiWorkspace', { openSession })
      runtime.ctx.slots.installLocale(locale)
      await runtime.declare({
        main: { kind: 'keyed', scope: 'root' },
        'sidebar.panellist': { kind: 'list', scope: 'root' },
      })
      const listSessions = vi.fn().mockResolvedValue({
        ok: true,
        value: {
          sessions: [
            { sessionId: 'session-knowledge', title: 'Knowledge notes', cwd: '/tmp/kb', createdAt: 2, workspacePath: '/tmp/kb' },
          ],
        },
      })
      const setMainSession = vi.fn().mockResolvedValue({ ok: true, value: { main: statusOf().main } })
      runtime.remote.provideNamespaces({
        dshManager: {
          status: vi.fn().mockResolvedValue({ ok: true, value: statusOf() }),
          ensureMainSession: vi.fn().mockResolvedValue({ ok: true, value: statusOf().main }),
          listDispatches: vi.fn().mockResolvedValue({ ok: true, value: { dispatches: statusOf().dispatches } }),
          readCoreMemory: vi.fn().mockResolvedValue({ ok: true, value: statusOf().memory }),
          listSessions,
          setMainSession,
        },
      })
      await runtime.mount({ inject: [...UI_INJECT, 'uiWorkspace'], apply: registerUi })
      const view = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })

      await vi.waitFor(() => {
        expect(view.container.textContent).toContain('steward-main-1')
      })
      expect(view.container.textContent).toContain('Fix API timeout')
      expect(view.container.textContent).toContain('Patched timeout and ran tests.')
      expect(view.container.textContent).toContain('Use worktree for heavy code changes.')
      expect(view.container.textContent).toContain('ops')

      const openMainBtn = view.view.getByRole('button', { name: 'Open Main Session' })
      fireEvent.click(openMainBtn)
      await vi.waitFor(() => {
        expect(openSession).toHaveBeenCalledWith('steward-main-1')
      })

      const openDispatchBtn = view.view.getByRole('button', { name: 'Open Session' })
      fireEvent.click(openDispatchBtn)
      expect(openSession).toHaveBeenCalledWith('steward-task-1')

      await vi.waitFor(() => {
        expect(listSessions).toHaveBeenCalled()
      })
      const select = view.container.querySelector<HTMLSelectElement>('#dsh-steward-pin-select')
      expect(select).not.toBeNull()
      await vi.waitFor(() => {
        expect(select?.options.length).toBe(2)
      })
      fireEvent.change(select as HTMLSelectElement, { target: { value: 'session-knowledge' } })
      fireEvent.click(view.view.getByRole('button', { name: 'Set as Steward' }))
      await vi.waitFor(() => {
        expect(setMainSession).toHaveBeenCalledWith({ sessionId: 'session-knowledge' })
      })

      await vi.waitFor(() => {
        expect((select as HTMLSelectElement).disabled).toBe(false)
      })
      fireEvent.click(view.view.getByRole('button', { name: 'Back to automatic anchor' }))
      await vi.waitFor(() => {
        expect(setMainSession).toHaveBeenCalledWith({ sessionId: null })
      })
    } finally {
      await runtime.dispose()
    }
  })
})
