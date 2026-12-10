import type { UserMessage } from '@deepseek-ai/dsh-llm'
import type { ExternalAgentCatalog } from './llm-providers.ts'
import type { ExternalSessionStore } from './session-store.ts'
import type { ExternalAgentId, ScheduleAgentBinding } from './types.ts'

function extractMessageText(message: UserMessage): string {
  const parts: string[] = []
  for (const block of message.content) {
    if (block.type === 'text' && typeof block.text === 'string' && block.text !== '') {
      parts.push(block.text)
    }
  }
  return parts.join('\n')
}

export function extractScheduleIdsFromMessages(messages: readonly UserMessage[]): readonly string[] {
  const ids: string[] = []
  const seen = new Set<string>()
  const push = (id: unknown): void => {
    if (typeof id !== 'string') return
    const trimmed = id.trim()
    if (trimmed === '' || seen.has(trimmed)) return
    seen.add(trimmed)
    ids.push(trimmed)
  }

  for (const message of messages) {
    if ((message.source as { readonly kind?: string } | undefined)?.kind !== 'schedule') continue
    const text = extractMessageText(message)
    if (text === '') continue

    if (/^\[SCHEDULE REMINDER\]$/mu.test(text)) {
      const singleMatch = /^schedule_id_json:\s*(.+)$/mu.exec(text)
      if (singleMatch?.[1] !== undefined) {
        try {
          push(JSON.parse(singleMatch[1]))
        } catch {
        }
      }
    }

    if (/^\[SCHEDULE REMINDER BATCH\]$/mu.test(text)) {
      const batchMatch = /^reminders_json:\s*(.+)$/mu.exec(text)
      if (batchMatch?.[1] !== undefined) {
        try {
          const parsed = JSON.parse(batchMatch[1]) as unknown
          if (Array.isArray(parsed)) {
            for (const item of parsed) {
              if (item !== null && typeof item === 'object') {
                push((item as { readonly schedule_id?: unknown }).schedule_id)
              }
            }
          }
        } catch {
        }
      }
    }
  }

  return ids
}

export function applyScheduleBindingForTurn(params: {
  readonly sessionId: string
  readonly turn: number
  readonly step: number
  readonly messages: readonly UserMessage[]
  readonly store: ExternalSessionStore
  readonly getScheduleBinding: (scheduleId: string) => ScheduleAgentBinding | undefined
  readonly getDefaultModel?: (agentId: ExternalAgentId) => string | undefined
  readonly catalog?: ExternalAgentCatalog
}): ScheduleAgentBinding | undefined {
  if (params.turn !== 1 || params.step !== 1) return undefined
  const existing = params.store.get(params.sessionId)
  if (existing?.externalSessionId !== undefined) return undefined

  const scheduleIds = extractScheduleIdsFromMessages(params.messages)
  for (const scheduleId of scheduleIds) {
    const binding = params.getScheduleBinding(scheduleId)
    if (binding === undefined) continue
    if (binding.agentId === 'native') {
      params.store.setAgent(params.sessionId, 'native')
      return binding
    }
    const probe = params.catalog?.getProbe(binding.agentId)
    const fallbackModel = binding.model ?? params.getDefaultModel?.(binding.agentId) ?? probe?.defaultModel
    params.store.setAgent(params.sessionId, binding.agentId, {
      ...(fallbackModel === undefined ? {} : { model: fallbackModel }),
      ...(binding.reasoningEffort === undefined ? {} : { reasoningEffort: binding.reasoningEffort }),
      ...(probe?.defaultPermissionMode === undefined ? {} : { permissionMode: probe.defaultPermissionMode }),
    })
    return binding
  }

  return undefined
}
