import { Service, type Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import z from '@deepseek-ai/schemastery'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import { defaultUiSettings, type UiSettingsRecord } from './settings/settings-core.ts'
import { settingsDomain } from './settings/settings-domain.ts'
import { uiSettingsUpdateInputSchema, type UiSettingsUpdateInput, type UiSettingsView } from './settings/wire-types.ts'
import { DEFAULT_SESSION_GUARD_POLICY, type SessionGuardPolicy } from './session/governor.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    dshManagerSettings: DshManagerSettings
  }
}

export interface SettingsConfig {}

export const SettingsConfig: z<SettingsConfig> = z.object({})

export class DshManagerSettings extends TypertRemoteService {
  static inject = ['storageDomain']

  static Config: z<SettingsConfig> = SettingsConfig

  private domain?: Domain<typeof settingsDomain>

  constructor(ctx: Context, config: SettingsConfig) {
    super(ctx, 'dshManagerSettings', { namespace: 'dshManager' })
    void config
  }

  protected async [Service.init](): Promise<void> {
    const domain = await this.ctx.storageDomain.open(settingsDomain)
    this.domain = domain
    if (this.domain.table('records').get('ui' as never) === undefined) {
      await this.putRecord(defaultUiSettings(Date.now()))
    }
    this.ctx.effect(() => async () => { await domain.close() }, 'dsh-manager: close settings domain')
  }

  @Remote
  async uiSettings(): Promise<{ readonly settings: UiSettingsView }> {
    return { settings: this.view() }
  }

  /** The user's own edit: an empty title clears the custom name. */
  @Remote
  async uiSettingsUpdate(rawInput: UiSettingsUpdateInput): Promise<{ readonly settings: UiSettingsView }> {
    const input = uiSettingsUpdateInputSchema.parse(rawInput)
    const prev = this.record()
    const title = input.title === undefined
      ? prev.title
      : (input.title === '' ? undefined : input.title)
    const evalBatchSize = input.evalBatchSize ?? prev.evalBatchSize
    const sessionGuard = input.sessionGuard ?? prev.sessionGuard
    const next: UiSettingsRecord = {
      id: 'ui',
      ...(title === undefined ? {} : { title }),
      ...(evalBatchSize === undefined ? {} : { evalBatchSize }),
      ...(sessionGuard === undefined ? {} : { sessionGuard }),
      updatedAt: Date.now(),
    }
    await this.putRecord(next)
    return { settings: this.view() }
  }

  configuredEvalBatchSize(): number | undefined {
    return this.record().evalBatchSize
  }

  /** The session-governor gates, merged over the built-in defaults. */
  sessionGuardPolicy(): SessionGuardPolicy {
    const stored = this.record().sessionGuard
    return {
      maxAttempts: stored?.maxAttempts ?? DEFAULT_SESSION_GUARD_POLICY.maxAttempts,
      perKindPerHour: stored?.perKindPerHour ?? DEFAULT_SESSION_GUARD_POLICY.perKindPerHour,
      globalPerHour: stored?.globalPerHour ?? DEFAULT_SESSION_GUARD_POLICY.globalPerHour,
      onRateBreach: stored?.onRateBreach ?? DEFAULT_SESSION_GUARD_POLICY.onRateBreach,
    }
  }

  private record(): UiSettingsRecord {
    const stored = this.domain?.table('records').get('ui' as never)
    return stored ?? defaultUiSettings(0)
  }

  private async putRecord(record: UiSettingsRecord): Promise<void> {
    await this.domain!.table('records').put(record.id as never, record)
  }

  private view(): UiSettingsView {
    const record = this.record()
    return {
      ...(record.title === undefined ? {} : { title: record.title }),
      ...(record.evalBatchSize === undefined ? {} : { evalBatchSize: record.evalBatchSize }),
      ...(record.sessionGuard === undefined ? {} : { sessionGuard: record.sessionGuard }),
    }
  }
}

export default DshManagerSettings
