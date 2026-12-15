import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import { LOCALE_NAMESPACE } from '../shared/api.ts'
import { MediaPanelIcon } from './MediaPanelIcon.tsx'
import { MediaStationPage, type Translate } from './MediaStationPage.tsx'
import { en, zh, type MessageKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    'media-station': MessageKey
  }
}

export const name = LOCALE_NAMESPACE
export const inject = ['slots', 'locale']

const PANEL_ID = LOCALE_NAMESPACE

export function apply(ctx: Context): void {
  ctx.effect(
    () => ctx.locale.register(LOCALE_NAMESPACE, { en, zh }),
    'media-station: dictionaries',
  )
  const bound = ctx.locale.bind(LOCALE_NAMESPACE)
  const t: Translate = (key, params) => bound(key as MessageKey, params)
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: PANEL_ID,
    locale: LOCALE_NAMESPACE,
  }, MediaStationPage))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: PANEL_ID,
    order: 25,
    label: () => t('panel'),
    locale: LOCALE_NAMESPACE,
  }, MediaPanelIcon))
}
