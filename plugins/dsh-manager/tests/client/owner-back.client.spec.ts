// @vitest-environment jsdom
import { act, fireEvent } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'
import { SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { registerUi, PANEL_ID, UI_INJECT } from '../../src/client/register.ts'
import { consumePendingTicket, subscribeOpenTicket } from '../../src/client/open-ticket.ts'

const HEADER_SLOT = 'conversation.session.header.actions'

const emptyOk = (): ReturnType<typeof vi.fn> => vi.fn().mockResolvedValue({ ok: true, value: {} })
const emptyList = (key: string): ReturnType<typeof vi.fn> => vi.fn().mockResolvedValue({ ok: true, value: { [key]: [] } })

interface Seam {
  readonly runtime: SlotTestRuntime
  readonly selected: string[]
}

function dshManagerStubs(): Record<string, unknown> {
  return {
    summary: vi.fn().mockResolvedValue({ ok: true, value: { columns: [] } }),
    ticketList: emptyList('tickets'),
    candidateList: emptyList('candidates'),
    connectionList: emptyList('connections'),
    notificationList: emptyList('notifications'),
    evalList: emptyList('evals'),
    attentionList: emptyList('attentions'),
    projectList: emptyList('projects'),
    uiSettings: vi.fn().mockResolvedValue({ ok: true, value: { settings: {} } }),
    ...Object.fromEntries([
      'ticketDetail', 'ticketChangeDiff', 'answerAttention', 'acceptCandidate', 'evalRequeue',
      'manualInput', 'connectionTest', 'mappingList', 'triggerList', 'stewardStatus', 'flowList',
      'imSettings', 'teamConfigStatus', 'teamConfigReload', 'dispatchTicket', 'dispatchCancel',
      'closeTicket', 'ticketWorktree', 'ticketWorktreeRemove', 'setTicketDependencies',
    ].map(name => [name, emptyOk()])),
  }
}

async function createSeam(declareHeader: boolean): Promise<Seam> {
  const runtime = await SlotTestRuntime.create()
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.ctx.slots.installLocale(locale)
  await runtime.declare({
    main: { kind: 'keyed', scope: 'root' },
    'sidebar.panellist': { kind: 'list', scope: 'root' },
    ...(declareHeader ? { [HEADER_SLOT]: { kind: 'list', scope: 'session' } } : {}),
  })
  const selected: string[] = []
  runtime.ctx.provide('layout', { selectPanel: (panelId: string) => { selected.push(panelId) } })
  runtime.ctx.provide('uiWorkspace', { openSession: () => {} })
  runtime.remote.provideNamespaces({ dshManager: dshManagerStubs() })
  return { runtime, selected }
}

async function mountManager(runtime: SlotTestRuntime): Promise<void> {
  await runtime.mount({ inject: [...UI_INJECT, 'uiWorkspace'], apply: registerUi })
}

async function sessionOf(runtime: SlotTestRuntime, sessionId: string): Promise<Awaited<ReturnType<SlotTestRuntime['sessions']['retain']>>> {
  const id = await runtime.sessions.add({ id: sessionId })
  const reference = runtime.sessions.retain(id)
  await reference.ready
  return reference
}

describe('owner back-to-ticket action', () => {
  test('the declared session header slot gets exactly one back action that opens the ticket and the board', async () => {
    const { runtime, selected } = await createSeam(true)
    await mountManager(runtime)

    const entries = runtime.slots.entriesOfSlot(HEADER_SLOT)
    expect(entries).toHaveLength(1)
    expect(entries[0]?.options.id).toBe('dsh-manager-owner-back')

    const session = await sessionOf(runtime, 'dsh-manager-owner-ticket-abc')
    const seen: string[] = []
    const off = subscribeOpenTicket(ticketId => { seen.push(ticketId) })
    const view = runtime.renderSlot(HEADER_SLOT, {}, { session })

    const button = view.container.querySelector('[data-dsh-manager-back]')
    expect(button).not.toBeNull()
    expect(button?.getAttribute('data-dsh-manager-back')).toBe('ticket-abc')
    expect(view.container.textContent).toBe('← 回到工单 ticket-abc')

    await act(async () => { fireEvent.click(button as HTMLElement) })
    off()
    expect(seen).toEqual(['ticket-abc'])
    expect(consumePendingTicket()).toBe('ticket-abc')
    expect(selected).toEqual([PANEL_ID])
    await runtime.dispose()
  })

  test('a non-owner session renders no back action', async () => {
    const { runtime } = await createSeam(true)
    await mountManager(runtime)

    const session = await sessionOf(runtime, 'plain-session')
    const view = runtime.renderSlot(HEADER_SLOT, {}, { session })

    expect(view.container.querySelector('[data-dsh-manager-back]')).toBeNull()
    expect(view.container.textContent).toBe('')
    await runtime.dispose()
  })

  test('a host that never declares the header slot mounts cleanly and keeps the manager navigation', async () => {
    const { runtime } = await createSeam(false)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    await mountManager(runtime)

    const navigation = runtime.slots.entriesOfSlot('sidebar.panellist')
    expect(navigation).toHaveLength(1)
    expect(navigation[0]?.options.id).toBe(PANEL_ID)
    expect(runtime.slots.entriesOfSlot(HEADER_SLOT)).toHaveLength(0)
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
    await runtime.dispose()
  })

  test('a duplicate header entry fails the client mount instead of degrading the action away', async () => {
    const { runtime } = await createSeam(true)
    runtime.slots.register({
      name: HEADER_SLOT,
      id: 'dsh-manager-owner-back',
    }, () => null)

    await expect(mountManager(runtime)).rejects.toThrow(/already has an entry with id "dsh-manager-owner-back"/)
    await runtime.dispose()
  })
})
