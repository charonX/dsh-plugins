import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { AgentDescriptor } from '../../src/types.ts'
import type { AgentConfigCardProps } from '../../src/client/ExternalAgentsSettings.tsx'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  IconAgentPresetOutlineRegular: () => null,
}))
vi.mock('../../src/client/ExternalAgentsSettings.module.css', () => ({ default: {} }))

const { AgentConfigCard } = await import('../../src/client/ExternalAgentsSettings.tsx')

function agent(id: 'ext-agy' | 'ext-claude-code'): AgentDescriptor {
  return {
    id,
    label: id === 'ext-agy' ? 'Antigravity' : 'Claude Code',
    command: id === 'ext-agy' ? 'agy' : 'claude',
    available: true,
    models: [{ id: 'default', name: 'Default' }],
    defaultModel: 'default',
    permissionModes: ['acceptEdits'],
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

describe('external agents settings cards', () => {
  it('renders one identified card per agent with its label as the heading', () => {
    const descriptors = [agent('ext-agy'), agent('ext-claude-code')]
    const markup = renderToStaticMarkup(createElement(
      'div',
      null,
      ...descriptors.map(descriptor => createElement(AgentConfigCard, { key: descriptor.id, ...cardDescriptor(descriptor) })),
    ))
    expect(markup.match(/data-external-agent="ext-agy"/g)).toHaveLength(1)
    expect(markup.match(/data-external-agent="ext-claude-code"/g)).toHaveLength(1)
    expect(markup.match(/>Antigravity</g)).toHaveLength(1)
    expect(markup.match(/>Claude Code</g)).toHaveLength(1)
    expect(markup.match(/<article/g)).toHaveLength(2)
  })
})
