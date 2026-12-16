import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { LOCALE_NAMESPACE } from '../shared/api.ts'
import { MediaPanelIcon } from './MediaPanelIcon.tsx'
import { MediaStationPage } from './MediaStationPage.tsx'
import { MediaStationConversation } from './SessionConversation.tsx'
import { createMediaStationSessionClient } from './sessionClient.ts'
import { en, zh, type MessageKey, type Translate } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    'media-station': MessageKey
  }
}

export const name = LOCALE_NAMESPACE
export const inject = ['slots', 'locale', 'sessions', 'workspaces', 'uiWorkspace']

const PANEL_ID = LOCALE_NAMESPACE

export function apply(ctx: Context): void {
  ctx.effect(
    () => ctx.locale.register(LOCALE_NAMESPACE, { en, zh }),
    'media-station: dictionaries',
  )
  const bound = ctx.locale.bind(LOCALE_NAMESPACE)
  const t: Translate = (key, params) => bound(key as MessageKey, params)
  const sessionClient = createMediaStationSessionClient(ctx)
  ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: PANEL_ID,
    locale: LOCALE_NAMESPACE,
    inject: () => ({ sessionClient }),
    children: { 'media-station.conversation': { kind: 'single', scope: 'session' } },
  }, MediaStationPage)), 'media-station: main page')
  ctx.effect(() => ctx.slots.inject('media-station.conversation', () => ctx.slots.register({
    name: 'media-station.conversation',
  }, MediaStationConversation)), 'media-station: embedded conversation')
  ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: PANEL_ID,
    order: 25,
    label: () => t('panel'),
    locale: LOCALE_NAMESPACE,
  }, MediaPanelIcon)), 'media-station: sidebar panel')
}
