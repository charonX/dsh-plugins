import { describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ToolDefinition, ToolsService } from '@deepseek-ai/dsh-tools'
import { HostToolCatalog } from '../src/host-tools.ts'

function tool(name: string): ToolDefinition {
  return { name, description: `${name} tool` } as unknown as ToolDefinition
}

function catalogWith(definitions: ToolsService['definitions'], agents: readonly Agent[]): HostToolCatalog {
  const tools = { definitions } as unknown as ToolsService
  const ctx = {
    get: (service: string) => (service === 'tools' ? tools : { list: () => agents }),
  } as unknown as Context
  return new HostToolCatalog(ctx)
}

describe('host tool catalog scope failures', () => {
  it('skips an unlistable agent scope and still collects the remaining tools', () => {
    const unlistable = { id: 'agent-unlistable' } as unknown as Agent
    const healthy = { id: 'agent-healthy' } as unknown as Agent
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const catalog = catalogWith((scope?: unknown) => {
        if (scope === undefined) return [tool('dsh_manager_board_summary')]
        if (scope === unlistable) throw new Error('scope has no selected root')
        return [tool('schedule_list')]
      }, [unlistable, healthy])
      expect(catalog.listOptions().map(option => option.name)).toEqual([
        'dsh_manager_board_summary',
        'schedule_list',
      ])
      expect(warn).toHaveBeenCalledTimes(1)
      expect(String(warn.mock.calls[0]?.[0])).toContain('cannot enumerate tools')
      expect(catalog.listOptions().map(option => option.name)).toContain('schedule_list')
      expect(warn).toHaveBeenCalledTimes(1)
    } finally {
      warn.mockRestore()
    }
  })

  it('propagates unexpected scope failures instead of hiding them', () => {
    const broken = { id: 'agent-broken' } as unknown as Agent
    const catalog = catalogWith((scope?: unknown) => {
      if (scope === undefined) return []
      throw new Error('tools registry exploded')
    }, [broken])
    expect(() => catalog.listOptions()).toThrow('tools registry exploded')
  })

  it('degrades to an empty catalog when the tools service exposes no read method', () => {
    const tools = {} as unknown as ToolsService
    const ctx = {
      get: (service: string) => (service === 'tools' ? tools : { list: () => [] }),
    } as unknown as Context
    expect(new HostToolCatalog(ctx).listOptions()).toEqual([])
  })
})
