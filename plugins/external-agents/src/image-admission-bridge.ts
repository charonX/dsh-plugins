/**
 * Bridges `sessionController.prompt()` image admission with `external-agents`
 * without mutating `agent.model.current()` or registering fake `ext-*` LLM
 * providers in `ctx.llm.listProviders()`.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { symbols, type Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type LlmService from '@deepseek-ai/dsh-llm'
import type { LlmResolvedModelInfo } from '@deepseek-ai/dsh-llm'
import type { ExternalAgentId } from './types.ts'

export interface PromptImageAdmissionBridgeDeps {
  readonly ctx: Context
  readonly resolveExternalAgentId: (sessionId: string) => ExternalAgentId | undefined
  readonly resolveSupportsImage: (agentId: ExternalAgentId) => boolean
}

function unwrapService<T extends object>(service: T): T {
  const original: unknown = Reflect.get(service, symbols.original)
  return typeof original === 'object' && original !== null ? (original as T) : service
}

function patchServiceMethod<T extends object, K extends keyof T>(
  serviceProxy: T,
  key: K,
  wrap: (orig: T[K]) => T[K],
  effectCtx: Context,
  label: string,
): void {
  const target = unwrapService(serviceProxy)
  const origDescriptor = Reflect.getOwnPropertyDescriptor(target, key)
  const orig = target[key]
  if (typeof orig !== 'function') return
  target[key] = wrap(orig)
  effectCtx.effect(() => () => {
    if (origDescriptor !== undefined) {
      Object.defineProperty(target, key, origDescriptor)
    } else {
      Reflect.deleteProperty(target, key)
    }
  }, label)
}

export interface PromptImageAdmissionBridgeHandle {
  readonly dispose: () => void
  readonly ready: Promise<void>
}

/**
 * Scope `sessionController.prompt()` with the target `sessionId` via
 * `AsyncLocalStorage` so `ctx.llm.resolveModelInfo()` answers image-modality
 * checks for sessions owned by third-party CLIs instead of failing on the
 * unrelated native `agent.model.current()` route.
 */
export function installPromptImageAdmissionBridge(
  deps: PromptImageAdmissionBridgeDeps,
): PromptImageAdmissionBridgeHandle {
  const promptSessionIdStorage = new AsyncLocalStorage<string>()

  const promptScope = deps.ctx.inject(['sessionController'], (scCtx) => {
    patchServiceMethod(
      scCtx.sessionController,
      'prompt',
      origPrompt => function wrappedPrompt(
        this: typeof scCtx.sessionController,
        request,
        signal,
      ) {
        if (typeof request?.sessionId === 'string') {
          return promptSessionIdStorage.run(request.sessionId, () => origPrompt.call(this, request, signal))
        }
        return origPrompt.call(this, request, signal)
      },
      scCtx,
      'external-agents: sessionController.prompt session scope',
    )
  })

  const llmScope = deps.ctx.inject(['llm'], (llmCtx) => {
    patchServiceMethod(
      llmCtx.llm,
      'resolveModelInfo',
      origResolveModelInfo => async function wrappedResolveModelInfo(
        this: LlmService,
        provider: string,
        model: string,
        signal?: AbortSignal,
      ): Promise<LlmResolvedModelInfo> {
        const sessionId = promptSessionIdStorage.getStore()
        if (sessionId !== undefined) {
          const externalAgentId = deps.resolveExternalAgentId(sessionId)
          if (externalAgentId !== undefined) {
            const supportsImage = deps.resolveSupportsImage(externalAgentId)
            return {
              provider,
              id: model,
              name: model,
              inputModalities: supportsImage ? ['text', 'image'] : ['text'],
            }
          }
        }
        return origResolveModelInfo.call(this, provider, model, signal)
      },
      llmCtx,
      'external-agents: llm.resolveModelInfo external image admission',
    )
  })

  // Only await scopes whose services are already mounted so profiles without
  // `sessionController` or `llm` never block startup.
  const ready = Promise.all([
    deps.ctx.get('sessionController') === undefined ? Promise.resolve() : Promise.resolve(promptScope),
    deps.ctx.get('llm') === undefined ? Promise.resolve() : Promise.resolve(llmScope),
  ]).then(() => undefined)

  return {
    ready,
    dispose: () => {
      promptScope.dispose()
      llmScope.dispose()
    },
  }
}
