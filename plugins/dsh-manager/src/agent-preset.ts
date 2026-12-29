import type { Context } from '@deepseek-ai/cordis'
import type { AgentSetup } from '@deepseek-ai/dsh-agent'
import type { Session } from '@deepseek-ai/dsh-session'
import { getOptionalService } from './optional-service.ts'

interface AgentPresetServiceLike {
  readonly defaultId: string | undefined
  presetForSession?(session: Session): string | null
  mount(ctx: Context, id: string): Promise<unknown>
}

export interface AgentPresetSessionFields {
  readonly meta: { readonly agentPreset?: string }
  readonly setup?: AgentSetup
}

export function agentPresetFields(ctx: Context): AgentPresetSessionFields {
  const presets = getOptionalService<AgentPresetServiceLike>(ctx, 'agentPresets')
  if (presets === undefined) return { meta: {} }
  const fallback = presets.defaultId
  const setup: AgentSetup = async (agentCtx, agent) => {
    const recorded = presets.presetForSession?.(agent.session) ?? null
    const presetId = recorded ?? fallback
    if (presetId === undefined) return
    await presets.mount(agentCtx, presetId)
  }
  return {
    meta: fallback === undefined ? {} : { agentPreset: fallback },
    setup,
  }
}
