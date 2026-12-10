import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentDescriptor,
  ExternalAgentsConfigSnapshot,
  HostToolOption,
  SchedulesSnapshot,
} from '../../src/types.ts'
import type {
  AgentConfigCardProps,
  ExternalAgentsSettingsProps,
} from '../../src/client/ExternalAgentsSettings.tsx'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  IconAgentPresetOutlineRegular: () => null,
  Pill: ({ active, children, onClick, ...rest }: Record<string, unknown>) =>
    createElement('button', { type: 'button', 'data-active': active ? 'true' : 'false', onClick, ...rest }, children as never),
  SegmentedTabs: ({ items, value, onChange, label }: {
    items: ReadonlyArray<{ value: string; label: unknown; id: string; panelId: string }>
    value: string
    onChange: (value: string) => void
    label: string
  }) => createElement(
    'div',
    { role: 'tablist', 'aria-label': label },
    ...items.map(item => createElement('button', {
      key: item.value,
      type: 'button',
      role: 'tab',
      id: item.id,
      'aria-selected': item.value === value,
      'aria-controls': item.panelId,
      onClick: () => onChange(item.value),
    }, item.label as never)),
  ),
}))
vi.mock('../../src/client/ExternalAgentsSettings.module.css', () => ({ default: {} }))

const { AgentConfigCard, ExternalAgentsSettings } = await import('../../src/client/ExternalAgentsSettings.tsx')

function agent(id: 'agy' | 'claude-code' | 'pi'): AgentDescriptor {
  return {
    id,
    label: id === 'agy' ? 'Antigravity' : id === 'claude-code' ? 'Claude Code' : 'Pi',
    command: id === 'agy' ? 'agy' : id === 'claude-code' ? 'claude' : 'pi',
    available: true,
    models: id === 'agy'
      ? [{ id: 'default', name: 'Default' }, { id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' }]
      : [{ id: 'default', name: 'Default' }],
    defaultModel: 'default',
    reasoning: id === 'agy'
      ? { defaultEffort: 'high', efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] }
      : undefined,
    permissionModes: [{ id: 'acceptEdits', name: 'Accept Edits' }],
    commands: [],
  } as unknown as AgentDescriptor
}

function cardDescriptor(descriptor: AgentDescriptor): AgentConfigCardProps {
  return {
    agent: descriptor,
    settings: {},
    refreshing: false,
    saving: false,
    savedNotice: false,
    onRefresh: () => {},
    onSaveSettings: () => {},
    t: ((key: string) => key) as AgentConfigCardProps['t'],
  }
}

async function flushUi(): Promise<void> {
  await Promise.resolve()
  await new Promise(resolve => setTimeout(resolve, 25))
}

describe('external agents settings cards & tabs', () => {
  const cleanups: Array<() => void> = []

  afterEach(() => {
    for (const fn of cleanups.splice(0).reverse()) fn()
  })

  it('renders one identified card per agent with its label as the heading', () => {
    const descriptors = [agent('agy'), agent('claude-code')]
    const markup = renderToStaticMarkup(createElement(
      'div',
      null,
      ...descriptors.map(descriptor => createElement(AgentConfigCard, { key: descriptor.id, ...cardDescriptor(descriptor) })),
    ))
    expect(markup.match(/data-external-agent="agy"/g)).toHaveLength(1)
    expect(markup.match(/data-external-agent="claude-code"/g)).toHaveLength(1)
    expect(markup.match(/>Antigravity</g)).toHaveLength(1)
    expect(markup.match(/>Claude Code</g)).toHaveLength(1)
    expect(markup.match(/<article/g)).toHaveLength(2)
  })

  it('splits settings into three tabs, filters CLI cards by pill, and updates per-schedule CLI & model bindings', async () => {
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>')
    const prevWindow = globalThis.window
    const prevDocument = globalThis.document
    const prevNode = globalThis.Node
    ;(globalThis as unknown as { window: unknown }).window = dom.window
    ;(globalThis as unknown as { document: unknown }).document = dom.window.document
    ;(globalThis as unknown as { Node: unknown }).Node = dom.window.Node
    cleanups.push(() => {
      ;(globalThis as unknown as { window: unknown }).window = prevWindow
      ;(globalThis as unknown as { document: unknown }).document = prevDocument
      ;(globalThis as unknown as { Node: unknown }).Node = prevNode
      dom.window.close()
    })

    const { act } = await import('react')
    const { createRoot } = await import('react-dom/client')
    ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const updateCalls: Array<unknown> = []
    let currentConfig: ExternalAgentsConfigSnapshot = {
      defaultAgent: 'native',
      agents: {},
      hostTools: {},
      scheduleAgents: {},
    }
    const schedulesSnapshot: SchedulesSnapshot = {
      available: true,
      schedules: [
        {
          id: 'schedule-evening',
          title: '晚间思考复盘',
          status: 'active',
          targetKind: 'new',
          scheduledAt: '2026-12-10T14:00:00.000Z',
        },
      ],
    }
    const hostTools: HostToolOption[] = [
      { name: 'schedule_create', description: 'Create schedule', isDefault: true, enabled: true },
    ]

    const props: ExternalAgentsSettingsProps = {
      fetchCatalog: async () => [agent('agy'), agent('claude-code'), agent('pi')],
      refreshQuota: async () => [agent('agy'), agent('claude-code'), agent('pi')],
      fetchConfig: async () => currentConfig,
      fetchHostTools: async () => hostTools,
      fetchSchedules: async () => schedulesSnapshot,
      updateConfig: async (input) => {
        updateCalls.push(input)
        if (input.scheduleId !== undefined) {
          const nextSchedules = { ...currentConfig.scheduleAgents }
          if (input.scheduleBinding === null) delete nextSchedules[input.scheduleId]
          else if (input.scheduleBinding !== undefined) nextSchedules[input.scheduleId] = input.scheduleBinding
          currentConfig = { ...currentConfig, scheduleAgents: nextSchedules }
        }
        return currentConfig
      },
      t: ((key: string, params?: Record<string, unknown>) =>
        params === undefined ? key : `${key}:${JSON.stringify(params)}`) as ExternalAgentsSettingsProps['t'],
    } as unknown as ExternalAgentsSettingsProps

    const container = dom.window.document.getElementById('root')!
    const root = createRoot(container)
    cleanups.push(() => {
      act(() => { root.unmount() })
      delete (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT
    })
    await act(async () => {
      root.render(createElement(ExternalAgentsSettings, props))
      await flushUi()
    })

    await vi.waitFor(() => {
      expect(container.querySelectorAll('[role="tab"]')).toHaveLength(3)
      expect(container.querySelectorAll('[data-external-agent]')).toHaveLength(3)
    })
    const tabs = [...container.querySelectorAll('[role="tab"]')]
    expect(tabs[0]?.getAttribute('aria-selected')).toBe('true')
    expect(container.querySelector('[data-schedule-id="schedule-evening"]')).toBeNull()

    // Filter down to Antigravity using CLI pill
    const agyPill = container.querySelector<HTMLButtonElement>('[data-cli-filter="agy"]')
    expect(agyPill).not.toBeNull()
    await act(async () => {
      agyPill!.click()
      await flushUi()
    })
    expect(container.querySelectorAll('[data-external-agent]')).toHaveLength(1)
    expect(container.querySelector('[data-external-agent="agy"]')).not.toBeNull()

    // Switch to schedules tab and bind schedule-evening -> agy + gemini-4-hydrogen
    await act(async () => {
      ;(tabs[1] as HTMLButtonElement).click()
      await flushUi()
    })
    expect(tabs[1]?.getAttribute('aria-selected')).toBe('true')
    const row = container.querySelector('[data-schedule-id="schedule-evening"]')
    expect(row).not.toBeNull()

    const agentSelect = row!.querySelector<HTMLSelectElement>('[data-schedule-field="agent"]')!
    await act(async () => {
      agentSelect.value = 'agy'
      agentSelect.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
      await flushUi()
    })

    const modelSelect = row!.querySelector<HTMLSelectElement>('[data-schedule-field="model"]')!
    await act(async () => {
      modelSelect.value = 'gemini-4-hydrogen'
      modelSelect.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
      await flushUi()
    })

    expect(updateCalls).toEqual([
      { scheduleId: 'schedule-evening', scheduleBinding: { agentId: 'agy' } },
      { scheduleId: 'schedule-evening', scheduleBinding: { agentId: 'agy', model: 'gemini-4-hydrogen' } },
    ])

    // Switch to host tools tab
    await act(async () => {
      ;(tabs[2] as HTMLButtonElement).click()
      await flushUi()
    })
    expect(container.textContent).toContain('schedule_create')
  })
})
