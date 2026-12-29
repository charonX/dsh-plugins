import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { RemoteResult } from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import '../remote.ts'
import { en, NS, zh } from './locales.ts'
import { StewardNavIcon } from './NavIcon.tsx'
import { StewardPage, type StewardPageInjected } from './StewardPage.tsx'
import {
  bindWeixinChatToBotSession,
  loadWeixinPanelState,
  type ConnectionRpcClientLike,
  type ModelCatalogLike,
} from './weixin.ts'

export const PANEL_ID = 'dsh-manager-board' as MainPanelId

export const UI_INJECT = ['remote.dshManager', 'slots', 'locale']

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    dshManager: keyof typeof zh
  }
}

function getOptionalServiceSafe<T>(ctx: ClientContext, key: string): T | undefined {
  try {
    const viaGet = (ctx as unknown as { get?: (name: string) => T | undefined }).get?.(key)
    if (viaGet !== undefined) return viaGet
  } catch {
  }
  try {
    return (ctx as unknown as Record<string, T | undefined>)[key]
  } catch {
    return undefined
  }
}

export function registerUi(ctx: ClientContext): void {
  const dsh = ctx.remote.dshManager
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-manager: dictionaries')

  const openSession = (sessionId: string): void => {
    const target = getOptionalServiceSafe<{ readonly openSession?: (id: string) => void }>(ctx, 'uiWorkspace')
    target?.openSession?.(sessionId)
  }

  const getConnection = (): ConnectionRpcClientLike | undefined =>
    getOptionalServiceSafe<ConnectionRpcClientLike>(ctx, 'connection')

  const readModelCatalog = async (): Promise<ModelCatalogLike | undefined> => {
    try {
      const modelsRemote = getOptionalServiceSafe<{
        readonly catalog?: () => Promise<RemoteResult<ModelCatalogLike>>
      }>(ctx, 'remote.models')
      if (modelsRemote?.catalog !== undefined) {
        const res = await modelsRemote.catalog()
        return res.ok ? res.value : undefined
      }
      const sessionRemote = getOptionalServiceSafe<{
        readonly modelCatalog?: () => Promise<RemoteResult<ModelCatalogLike>>
      }>(ctx, 'remote.session')
      if (sessionRemote?.modelCatalog === undefined) return undefined
      const res = await sessionRemote.modelCatalog()
      return res.ok ? res.value : undefined
    } catch {
      return undefined
    }
  }

  const pageInjected: StewardPageInjected = {
    readStatus: async () => {
      const result = await dsh.status()
      return result.ok ? result.value : undefined
    },
    createBot: async (input) => {
      const result = await dsh.createBot(input)
      return result.ok
        ? { ok: true, bot: result.value }
        : { ok: false, error: result.error.message }
    },
    updateBot: async (input) => {
      const result = await dsh.updateBot(input)
      return result.ok
        ? { ok: true, bot: result.value }
        : { ok: false, error: result.error.message }
    },
    deleteBot: async (botId) => {
      const result = await dsh.deleteBot({ botId })
      return result.ok
        ? { ok: result.value.deleted }
        : { ok: false, error: result.error.message }
    },
    ensureBotSession: async (botId) => {
      const result = await dsh.ensureBotSession({ botId })
      return result.ok ? result.value : undefined
    },
    setBotSession: async (botId, sessionId) => {
      const result = await dsh.setBotSession({ botId, sessionId })
      return result.ok
        ? { ok: true }
        : { ok: false, error: result.error.message }
    },
    listDispatches: async (botId) => {
      const result = await dsh.listDispatches({ botId })
      return result.ok ? result.value.dispatches : []
    },
    readCoreMemory: async (botId) => {
      const result = await dsh.readCoreMemory({ botId })
      return result.ok ? result.value : undefined
    },
    listSessions: async () => {
      const result = await dsh.listSessions()
      return result.ok ? result.value.sessions : []
    },
    readModelCatalog,
    readWeixinState: async () => await loadWeixinPanelState(getConnection()),
    bindWeixinChat: async input => await bindWeixinChatToBotSession(getConnection(), input),
    openSession,
  }

  ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: PANEL_ID,
    locale: NS,
    inject: () => pageInjected,
  }, StewardPage)), 'dsh-manager: steward main panel')

  ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: PANEL_ID,
    order: 30,
    locale: NS,
    label: () => ctx.locale.bind(NS)('app.title'),
    inject: () => ({}),
  }, StewardNavIcon)), 'dsh-manager: steward sidebar navigation')
}
