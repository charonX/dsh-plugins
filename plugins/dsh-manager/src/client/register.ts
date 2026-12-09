import type { Context as ClientContext } from '@deepseek-ai/cordis'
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

export const PANEL_ID = 'dsh-manager-board' as MainPanelId

export const UI_INJECT = ['remote.dshManager', 'slots', 'locale']

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    dshManager: keyof typeof zh
  }
}

export function registerUi(ctx: ClientContext): void {
  const dsh = ctx.remote.dshManager
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-manager: dictionaries')

  const openSession = (sessionId: string): void => {
    const target = (ctx as unknown as { uiWorkspace?: { openSession?: (id: string) => void } }).uiWorkspace
    target?.openSession?.(sessionId)
  }

  const pageInjected: StewardPageInjected = {
    readStatus: async () => {
      const result = await dsh.status()
      return result.ok ? result.value : undefined
    },
    ensureMainSession: async () => {
      const result = await dsh.ensureMainSession()
      return result.ok ? result.value : undefined
    },
    listSessions: async () => {
      const result = await dsh.listSessions()
      return result.ok ? result.value.sessions : []
    },
    setMainSession: async (sessionId) => {
      const result = await dsh.setMainSession({ sessionId })
      return result.ok
    },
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
