import { domainTable, defineDomain } from '@deepseek-ai/dsh-storage-domain'
import type { Branded } from '@deepseek-ai/dsh-brand'
import { uiSettingsRecord, type UiSettingsRecord } from './settings-core.ts'

/** Stable settings record identity (always `ui`). */
export type UiSettingsId = Branded<'UiSettingsId'>

export const settingsDomain = defineDomain({
  name: 'dsh_manager_settings',
  version: 1,
  tables: {
    records: domainTable<UiSettingsId, UiSettingsRecord>(uiSettingsRecord),
  },
})
