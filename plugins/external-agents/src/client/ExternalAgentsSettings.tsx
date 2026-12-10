import { useCallback, useEffect, useMemo, useState } from 'react'
import { IconAgentPresetOutlineRegular, Pill, SegmentedTabs } from '@deepseek-ai/dsh-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {
  AgentDescriptor,
  AgentQuotaBucket,
  AgentQuotaSnapshot,
  ExternalAgentId,
  ExternalAgentSettings,
  ExternalAgentsConfigSnapshot,
  HostToolOption,
  ScheduleAgentBinding,
  ScheduleBindingEntry,
  SchedulesSnapshot,
  SessionAgentId,
  UpdateExternalAgentsConfigInput,
} from '../types.ts'
import type { ExternalAgentsLocaleKey } from './locales.ts'
import { formatCustomModelsText, parseCustomModelsText } from './model-picker-core.ts'
import css from './ExternalAgentsSettings.module.css'

export interface ExternalAgentsSettingsInjected {
  readonly fetchCatalog: () => Promise<readonly AgentDescriptor[]>
  readonly refreshQuota: (agentId?: ExternalAgentId) => Promise<readonly AgentDescriptor[]>
  readonly fetchConfig: () => Promise<ExternalAgentsConfigSnapshot>
  readonly fetchHostTools: () => Promise<readonly HostToolOption[]>
  readonly fetchSchedules: () => Promise<SchedulesSnapshot>
  readonly updateConfig: (input: UpdateExternalAgentsConfigInput) => Promise<ExternalAgentsConfigSnapshot>
}

export type ExternalAgentsSettingsProps =
  PropsRuntime<'settings.section'>
  & InjectFace<ExternalAgentsSettingsInjected>
  & PropsLocale<'externalAgents'>

export interface AgentConfigCardProps {
  readonly agent: AgentDescriptor
  readonly settings: ExternalAgentSettings
  readonly refreshing: boolean
  readonly saving: boolean
  readonly savedNotice: boolean
  readonly onRefresh: () => void
  readonly onSaveSettings: (next: ExternalAgentSettings) => void
  readonly t: ExternalAgentsSettingsProps['t']
}

type SettingsTabId = 'cli' | 'schedules' | 'hostTools'

function formatIsoShort(iso: string | undefined): string {
  if (iso === undefined) return ''
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms) || ms <= 0) return ''
  try {
    return new Date(ms).toLocaleString([], {
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    return iso
  }
}

function progressClassForBucket(bucket: AgentQuotaBucket): string {
  const base = css.progressFill ?? ''
  const remaining = bucket.remainingPercent
  if (bucket.status === 'rejected' || (remaining !== undefined && remaining <= 10)) {
    return `${base} ${css.progressError ?? ''}`
  }
  if (bucket.status === 'warning' || (remaining !== undefined && remaining <= 30)) {
    return `${base} ${css.progressWarn ?? ''}`
  }
  return base
}

function QuotaSection({
  agent,
  refreshing,
  onRefresh,
  t,
}: {
  readonly agent: AgentDescriptor
  readonly refreshing: boolean
  readonly onRefresh: () => void
  readonly t: ExternalAgentsSettingsProps['t']
}) {
  const quota: AgentQuotaSnapshot | undefined = agent.quota
  const observedText = formatIsoShort(quota?.observedAt)

  return (
    <div className={css.quotaBox}>
      <div className={css.quotaHeader}>
        <span className={css.quotaTitle}>{t('settingsQuotaTitle')}</span>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          {observedText !== '' && (
            <span className={css.quotaObserved}>{t('settingsQuotaObservedAt', { time: observedText })}</span>
          )}
          {agent.available && agent.id !== 'pi' && quota?.status !== 'unsupported' && (
            <button
              type="button"
              className={`${css.button} ${css.buttonSmall}`}
              disabled={refreshing}
              onClick={onRefresh}
            >
              {refreshing ? t('settingsQuotaRefreshing') : t('settingsQuotaRefresh')}
            </button>
          )}
        </div>
      </div>

      {quota?.status === 'ok' && quota.groups !== undefined && quota.groups.length > 0 ? (
        quota.groups.map(group => (
          <div key={group.name} className={css.quotaGroup}>
            <span className={css.quotaGroupName}>{group.name}</span>
            {group.buckets.map((bucket) => {
              const remaining = bucket.remainingPercent
              const resetText = formatIsoShort(bucket.resetAt)
              return (
                <div key={bucket.id} className={css.bucketRow}>
                  <div className={css.bucketTop}>
                    <span className={css.bucketLabel}>{bucket.label}</span>
                    <span className={css.bucketStats}>
                      {remaining !== undefined && (
                        <span>{t('settingsQuotaRemaining', { pct: Math.round(remaining) })}</span>
                      )}
                      {resetText !== '' && (
                        <span className={css.bucketReset}>{t('settingsQuotaResetAt', { time: resetText })}</span>
                      )}
                    </span>
                  </div>
                  {remaining !== undefined && (
                    <div className={css.progressTrack}>
                      <div
                        className={progressClassForBucket(bucket)}
                        style={{ width: `${Math.max(0, Math.min(100, remaining))}%` }}
                      />
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        ))
      ) : (
        <span className={css.fieldHint}>
          {quota?.status === 'unsupported' || agent.id === 'pi'
            ? t('settingsQuotaUnsupported')
            : !agent.available
              ? t('settingsQuotaNotInstalled')
              : quota?.note ?? (agent.id === 'agy' ? t('settingsQuotaActiveHint') : t('settingsQuotaPassiveHint'))}
        </span>
      )}
    </div>
  )
}

export function AgentConfigCard({
  agent,
  settings,
  refreshing,
  saving,
  savedNotice,
  onRefresh,
  onSaveSettings,
  t,
}: AgentConfigCardProps) {
  const [customDraft, setCustomDraft] = useState<string>(() => formatCustomModelsText(settings.customModels))

  useEffect(() => {
    setCustomDraft(formatCustomModelsText(settings.customModels))
  }, [settings.customModels])

  const efforts = agent.reasoning?.efforts ?? []
  const models = useMemo(() => {
    if (agent.models.length > 0) return agent.models
    return [{ id: 'default', name: t('modelDefaultLabel') }]
  }, [agent.models, t])

  return (
    <article className={css.card} data-external-agent={agent.id}>
      <div className={css.cardHeader}>
        <div className={css.cardTitleGroup}>
          <h3 className={css.cardTitle}>{agent.label}</h3>
          <span className={`${css.badge} ${agent.available ? css.badgeReady : css.badgeMissing}`}>
            {agent.available ? t('settingsStatusReady') : t('settingsStatusMissing')}
          </span>
          {agent.version !== undefined && (
            <span className={css.badge}>{`${t('settingsVersionLabel')}: ${agent.version}`}</span>
          )}
          {agent.authStatus?.summary !== undefined && (
            <span className={css.badge}>{`${t('settingsAuthLabel')}: ${agent.authStatus.summary}`}</span>
          )}
          <span className={css.badge}>{t('settingsModelsCount', { count: models.length })}</span>
        </div>
        {savedNotice && <span className={css.saveStatus}>{t('settingsSaved')}</span>}
      </div>

      <div className={css.metaGrid}>
        {agent.executablePath !== undefined && (
          <span className={css.metaItem}>
            <span className={css.metaKey}>{t('settingsPathLabel')}:</span>
            <span className={css.mono}>{agent.executablePath}</span>
          </span>
        )}
        {!agent.available && (
          <span className={css.fieldHint}>{t('settingsNotInstalledHint', { command: agent.command })}</span>
        )}
        {agent.probeError !== undefined && (
          <span className={css.errorText}>{t('settingsProbeFailedHint', { message: agent.probeError })}</span>
        )}
      </div>

      <QuotaSection agent={agent} refreshing={refreshing} onRefresh={onRefresh} t={t} />

      <div className={css.configGrid}>
        <label className={css.field}>
          <span className={css.fieldLabel}>{t('settingsDefaultModelLabel')}</span>
          <select
            className={`${css.select} ${css.selectFull}`}
            disabled={saving}
            value={settings.defaultModel ?? agent.defaultModel ?? 'default'}
            onChange={(e) => {
              const value = e.target.value
              const { defaultModel: _removed, ...rest } = settings
              onSaveSettings(value === 'default' ? rest : { ...rest, defaultModel: value })
            }}
          >
            {models.map(item => (
              <option key={item.id} value={item.id}>
                {item.id === 'default' ? t('modelDefaultLabel') : item.name}
              </option>
            ))}
          </select>
        </label>

        {efforts.length > 0 && (
          <label className={css.field}>
            <span className={css.fieldLabel}>{t('settingsDefaultEffortLabel')}</span>
            <select
              className={`${css.select} ${css.selectFull}`}
              disabled={saving}
              value={settings.defaultReasoningEffort ?? ''}
              onChange={(e) => {
                const value = e.target.value
                const { defaultReasoningEffort: _removed, ...rest } = settings
                onSaveSettings(value === '' ? rest : { ...rest, defaultReasoningEffort: value })
              }}
            >
              <option value="">{t('modelEffortDefault')}</option>
              {efforts.map(item => (
                <option key={item.id} value={item.id}>{item.name}</option>
              ))}
            </select>
          </label>
        )}
      </div>

      <div className={css.customModelsRow}>
        <span className={css.fieldLabel}>{t('settingsCustomModelsLabel')}</span>
        <div className={css.customModelsControls}>
          <textarea
            className={css.textarea}
            placeholder={t('settingsCustomModelsPlaceholder')}
            value={customDraft}
            disabled={saving}
            onChange={e => setCustomDraft(e.target.value)}
          />
          <button
            type="button"
            className={`${css.button} ${css.buttonSmall}`}
            disabled={saving}
            onClick={() => {
              const parsed = parseCustomModelsText(customDraft)
              onSaveSettings({
                ...settings,
                customModels: parsed,
              })
            }}
          >
            {saving ? t('settingsSaving') : t('settingsCustomModelsSave')}
          </button>
        </div>
      </div>
    </article>
  )
}

function scheduleStatusLabel(status: ScheduleBindingEntry['status'], t: ExternalAgentsSettingsProps['t']): string {
  if (status === 'active') return t('settingsScheduleStatusActive')
  if (status === 'paused') return t('settingsScheduleStatusPaused')
  return t('settingsScheduleStatusEnded')
}

function scheduleTargetLabel(kind: ScheduleBindingEntry['targetKind'], t: ExternalAgentsSettingsProps['t']): string {
  if (kind === 'new') return t('settingsScheduleTargetNew')
  if (kind === 'new_once') return t('settingsScheduleTargetNewOnce')
  return t('settingsScheduleTargetSession')
}

function ScheduleBindingRow({
  schedule,
  binding,
  defaultAgentLabel,
  externalAgents,
  saving,
  savedNotice,
  onSaveBinding,
  t,
}: {
  readonly schedule: ScheduleBindingEntry
  readonly binding: ScheduleAgentBinding | undefined
  readonly defaultAgentLabel: string
  readonly externalAgents: readonly AgentDescriptor[]
  readonly saving: boolean
  readonly savedNotice: boolean
  readonly onSaveBinding: (next: ScheduleAgentBinding | null) => void
  readonly t: ExternalAgentsSettingsProps['t']
}) {
  const selectedAgentValue = binding?.agentId ?? ''
  const selectedDescriptor = selectedAgentValue !== '' && selectedAgentValue !== 'native'
    ? externalAgents.find(item => item.id === selectedAgentValue)
    : undefined
  const models = useMemo(() => {
    const base = selectedDescriptor?.models ?? []
    if (binding?.model !== undefined && !base.some(m => m.id === binding.model)) {
      return [...base, { id: binding.model, name: binding.model }]
    }
    return base
  }, [binding?.model, selectedDescriptor])
  const efforts = selectedDescriptor?.reasoning?.efforts ?? []
  const nextText = formatIsoShort(schedule.scheduledAt)

  return (
    <div className={css.scheduleCard} data-schedule-id={schedule.id}>
      <div className={css.scheduleHeader}>
        <div className={css.scheduleTitleGroup}>
          <h4 className={css.scheduleTitle}>{schedule.title}</h4>
          <span className={`${css.badge} ${schedule.status === 'active' ? css.badgeReady : css.badgeMissing}`}>
            {scheduleStatusLabel(schedule.status, t)}
          </span>
          <span className={css.badge}>{scheduleTargetLabel(schedule.targetKind, t)}</span>
          {nextText !== '' && (
            <span className={css.quotaObserved}>{t('settingsScheduleNextRun', { time: nextText })}</span>
          )}
        </div>
        {savedNotice && <span className={css.saveStatus}>{t('settingsSaved')}</span>}
      </div>

      <div className={css.scheduleControls}>
        <label className={css.field}>
          <span className={css.fieldLabel}>{t('settingsScheduleAgentLabel')}</span>
          <select
            data-schedule-field="agent"
            className={`${css.select} ${css.selectFull}`}
            disabled={saving}
            value={selectedAgentValue}
            onChange={(e) => {
              const value = e.target.value
              if (value === '') {
                onSaveBinding(null)
              } else {
                onSaveBinding({ agentId: value as SessionAgentId })
              }
            }}
          >
            <option value="">{t('settingsScheduleFollowDefault', { agent: defaultAgentLabel })}</option>
            <option value="native">{t('nativeName')}</option>
            {externalAgents.map(item => (
              <option key={item.id} value={item.id}>
                {item.available ? item.label : `${item.label} (${t('unavailable')})`}
              </option>
            ))}
          </select>
        </label>

        {selectedAgentValue !== '' && selectedAgentValue !== 'native' && (
          <label className={css.field}>
            <span className={css.fieldLabel}>{t('settingsScheduleModelLabel')}</span>
            <select
              data-schedule-field="model"
              className={`${css.select} ${css.selectFull}`}
              disabled={saving}
              value={binding?.model ?? ''}
              onChange={(e) => {
                const nextModel = e.target.value
                onSaveBinding({
                  agentId: selectedAgentValue as ExternalAgentId,
                  ...(nextModel === '' ? {} : { model: nextModel }),
                  ...(binding?.reasoningEffort === undefined ? {} : { reasoningEffort: binding.reasoningEffort }),
                })
              }}
            >
              <option value="">{t('settingsScheduleModelDefault')}</option>
              {models.map(item => (
                <option key={item.id} value={item.id}>
                  {item.id === 'default' ? t('modelDefaultLabel') : item.name}
                </option>
              ))}
            </select>
          </label>
        )}

        {selectedAgentValue !== '' && selectedAgentValue !== 'native' && efforts.length > 0 && (
          <label className={css.field}>
            <span className={css.fieldLabel}>{t('settingsScheduleEffortLabel')}</span>
            <select
              data-schedule-field="effort"
              className={`${css.select} ${css.selectFull}`}
              disabled={saving}
              value={binding?.reasoningEffort ?? ''}
              onChange={(e) => {
                const nextEffort = e.target.value
                onSaveBinding({
                  agentId: selectedAgentValue as ExternalAgentId,
                  ...(binding?.model === undefined ? {} : { model: binding.model }),
                  ...(nextEffort === '' ? {} : { reasoningEffort: nextEffort }),
                })
              }}
            >
              <option value="">{t('modelEffortDefault')}</option>
              {efforts.map(item => (
                <option key={item.id} value={item.id}>{item.name}</option>
              ))}
            </select>
          </label>
        )}
      </div>
    </div>
  )
}

export function ExternalAgentsSettingsIcon({ size }: PropsRuntime<'settings.section.icon'>) {
  return <IconAgentPresetOutlineRegular size={size} />
}

function draftFromHostTools(tools: readonly HostToolOption[]): Record<string, boolean> {
  const draft: Record<string, boolean> = {}
  for (const tool of tools) draft[tool.name] = tool.enabled
  return draft
}

export function ExternalAgentsSettings({
  fetchCatalog,
  refreshQuota,
  fetchConfig,
  fetchHostTools,
  fetchSchedules,
  updateConfig,
  t,
}: ExternalAgentsSettingsProps) {
  const [activeTab, setActiveTab] = useState<SettingsTabId>('cli')
  const [cliFilter, setCliFilter] = useState<'all' | ExternalAgentId>('all')
  const [agents, setAgents] = useState<readonly AgentDescriptor[]>([])
  const [config, setConfig] = useState<ExternalAgentsConfigSnapshot>({
    defaultAgent: 'native',
    agents: {},
    hostTools: {},
    scheduleAgents: {},
  })
  const [hostTools, setHostTools] = useState<readonly HostToolOption[]>([])
  const [hostToolDraft, setHostToolDraft] = useState<Record<string, boolean>>({})
  const [schedulesState, setSchedulesState] = useState<SchedulesSnapshot>({ available: true, schedules: [] })
  const [refreshingTarget, setRefreshingTarget] = useState<'all' | ExternalAgentId | null>(null)
  const [savingTarget, setSavingTarget] = useState<string | null>(null)
  const [savedTarget, setSavedTarget] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [hostToolsError, setHostToolsError] = useState<string | null>(null)
  const [schedulesError, setSchedulesError] = useState<string | null>(null)

  const loadHostTools = useCallback(async () => {
    try {
      const tools = await fetchHostTools()
      setHostTools(tools)
      setHostToolDraft(draftFromHostTools(tools))
      setHostToolsError(null)
    } catch (err) {
      setHostToolsError(t('settingsHostToolsLoadError', { message: err instanceof Error ? err.message : String(err) }))
    }
  }, [fetchHostTools, t])

  const loadSchedules = useCallback(async () => {
    if (fetchSchedules === undefined) {
      setSchedulesState({ available: false, schedules: [] })
      return
    }
    try {
      const next = await fetchSchedules()
      setSchedulesState(next)
      setSchedulesError(null)
    } catch (err) {
      setSchedulesError(t('settingsSchedulesLoadError', { message: err instanceof Error ? err.message : String(err) }))
    }
  }, [fetchSchedules, t])

  const loadAll = useCallback(async () => {
    try {
      const [catalogItems, cfg] = await Promise.all([fetchCatalog(), fetchConfig()])
      setAgents(catalogItems)
      setConfig(cfg)
      setError(null)
    } catch (err) {
      setError(t('settingsLoadError', { message: err instanceof Error ? err.message : String(err) }))
    }
    await Promise.all([loadHostTools(), loadSchedules()])
  }, [fetchCatalog, fetchConfig, loadHostTools, loadSchedules, t])

  useEffect(() => {
    void loadAll()
  }, [loadAll])

  const handleRefresh = (agentId?: ExternalAgentId): void => {
    setRefreshingTarget(agentId ?? 'all')
    setError(null)
    void refreshQuota(agentId).then((next) => {
      setAgents(next)
    }).catch((err: unknown) => {
      setError(t('settingsLoadError', { message: err instanceof Error ? err.message : String(err) }))
    }).finally(() => {
      setRefreshingTarget(null)
    })
  }

  const markSaved = (target: string): void => {
    setSavedTarget(target)
    setTimeout(() => {
      setSavedTarget(curr => (curr === target ? null : curr))
    }, 1800)
  }

  const handleDefaultAgentChange = (nextDefault: SessionAgentId): void => {
    setSavingTarget('defaultAgent')
    setError(null)
    void updateConfig({ defaultAgent: nextDefault }).then((next) => {
      setConfig(next)
      markSaved('defaultAgent')
    }).catch((err: unknown) => {
      setError(err instanceof Error ? err.message : String(err))
    }).finally(() => {
      setSavingTarget(null)
    })
  }

  const handleSaveAgent = (agentId: ExternalAgentId, settings: ExternalAgentSettings): void => {
    setSavingTarget(agentId)
    setError(null)
    void updateConfig({ agentId, settings }).then(async (next) => {
      setConfig(next)
      const catalogItems = await fetchCatalog().catch(() => agents)
      setAgents(catalogItems)
      markSaved(agentId)
    }).catch((err: unknown) => {
      setError(err instanceof Error ? err.message : String(err))
    }).finally(() => {
      setSavingTarget(null)
    })
  }

  const handleSaveScheduleBinding = (scheduleId: string, scheduleBinding: ScheduleAgentBinding | null): void => {
    const targetKey = `schedule:${scheduleId}`
    setSavingTarget(targetKey)
    setError(null)
    void updateConfig({ scheduleId, scheduleBinding }).then((next) => {
      setConfig(next)
      markSaved(targetKey)
    }).catch((err: unknown) => {
      setError(err instanceof Error ? err.message : String(err))
    }).finally(() => {
      setSavingTarget(null)
    })
  }

  const handleSaveHostTools = (): void => {
    setSavingTarget('hostTools')
    setError(null)
    const overrides: Record<string, boolean> = {}
    for (const tool of hostTools) {
      const draft = hostToolDraft[tool.name]
      if (draft !== undefined && draft !== tool.isDefault) overrides[tool.name] = draft
    }
    void updateConfig({ hostTools: overrides }).then(async (next) => {
      setConfig(next)
      const tools = await fetchHostTools().catch(() => hostTools)
      setHostTools(tools)
      setHostToolDraft(draftFromHostTools(tools))
      markSaved('hostTools')
    }).catch((err: unknown) => {
      setError(err instanceof Error ? err.message : String(err))
    }).finally(() => {
      setSavingTarget(null)
    })
  }

  const externalAgents = useMemo(
    () => agents.filter(item => item.id !== 'native'),
    [agents],
  )
  const visibleAgents = useMemo(
    () => (cliFilter === 'all' ? externalAgents : externalAgents.filter(item => item.id === cliFilter)),
    [cliFilter, externalAgents],
  )
  const defaultAgentLabel = useMemo(() => {
    if (config.defaultAgent === 'native') return t('nativeName')
    return externalAgents.find(item => item.id === config.defaultAgent)?.label ?? config.defaultAgent
  }, [config.defaultAgent, externalAgents, t])

  const tabItems = useMemo(() => ([
    {
      value: 'cli' as const,
      label: t('settingsTabCli'),
      id: 'ext-agents-tab-cli',
      panelId: 'ext-agents-panel-cli',
    },
    {
      value: 'schedules' as const,
      label: t('settingsTabSchedules', { count: schedulesState.schedules.length }),
      id: 'ext-agents-tab-schedules',
      panelId: 'ext-agents-panel-schedules',
    },
    {
      value: 'hostTools' as const,
      label: t('settingsTabHostTools', { count: hostTools.length }),
      id: 'ext-agents-tab-host-tools',
      panelId: 'ext-agents-panel-host-tools',
    },
  ] as const), [hostTools.length, schedulesState.schedules.length, t])

  return (
    <section className={css.page}>
      <div className={css.header}>
        <div className={css.titleGroup}>
          <h2 className={css.title}>{t('settingsTitle')}</h2>
          <p className={css.subtitle}>{t('settingsSubtitle')}</p>
        </div>
        <button
          type="button"
          className={css.button}
          disabled={refreshingTarget !== null}
          onClick={() => handleRefresh()}
        >
          {refreshingTarget === 'all' ? t('settingsRefreshing') : t('settingsRefreshAll')}
        </button>
      </div>

      {error !== null && <p className={css.errorText} role="alert">{error}</p>}

      <SegmentedTabs
        size="sm"
        className={css.tabsBar}
        label={t('settingsTabsAria')}
        items={tabItems}
        value={activeTab}
        onChange={setActiveTab}
      />

      {activeTab === 'cli' && (
        <div id="ext-agents-panel-cli" role="tabpanel" aria-labelledby="ext-agents-tab-cli" className={css.tabPanel}>
          <div className={css.card}>
            <div className={css.globalRow}>
              <div className={css.globalCopy}>
                <span className={css.fieldTitle}>{t('settingsDefaultAgentLabel')}</span>
                <span className={css.fieldHint}>{t('settingsDefaultAgentHint')}</span>
              </div>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                {savedTarget === 'defaultAgent' && <span className={css.saveStatus}>{t('settingsSaved')}</span>}
                <select
                  className={css.select}
                  disabled={savingTarget === 'defaultAgent'}
                  value={config.defaultAgent}
                  onChange={e => handleDefaultAgentChange(e.target.value as SessionAgentId)}
                >
                  <option value="native">{t('nativeName')}</option>
                  {externalAgents.map(item => (
                    <option key={item.id} value={item.id}>
                      {item.available ? item.label : `${item.label} (${t('unavailable')})`}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {externalAgents.length > 0 && (
            <div className={css.cliFilterRow}>
              <Pill
                active={cliFilter === 'all'}
                className={css.cliFilterPill}
                data-cli-filter="all"
                onClick={() => setCliFilter('all')}
              >
                {t('settingsCliFilterAll', { count: externalAgents.length })}
              </Pill>
              {externalAgents.map(item => (
                <Pill
                  key={item.id}
                  active={cliFilter === item.id}
                  className={css.cliFilterPill}
                  data-cli-filter={item.id}
                  onClick={() => setCliFilter(item.id as ExternalAgentId)}
                >
                  <span className={`${css.statusDot} ${item.available ? css.statusDotReady : ''}`} />
                  {item.label}
                </Pill>
              ))}
            </div>
          )}

          {visibleAgents.map((agent) => {
            const extId = agent.id as ExternalAgentId
            return (
              <AgentConfigCard
                key={extId}
                agent={agent}
                settings={config.agents[extId] ?? {}}
                refreshing={refreshingTarget === 'all' || refreshingTarget === extId}
                saving={savingTarget === extId}
                savedNotice={savedTarget === extId}
                onRefresh={() => handleRefresh(extId)}
                onSaveSettings={next => handleSaveAgent(extId, next)}
                t={t}
              />
            )
          })}
        </div>
      )}

      {activeTab === 'schedules' && (
        <div
          id="ext-agents-panel-schedules"
          role="tabpanel"
          aria-labelledby="ext-agents-tab-schedules"
          className={css.tabPanel}
        >
          <div className={css.card}>
            <div className={css.cardHeader}>
              <div className={css.cardTitleGroup}>
                <h3 className={css.cardTitle}>{t('settingsSchedulesTitle')}</h3>
                <span className={css.badge}>{schedulesState.schedules.length}</span>
              </div>
            </div>
            <p className={css.fieldHint}>{t('settingsSchedulesHint')}</p>
            {schedulesError !== null && <p className={css.errorText} role="alert">{schedulesError}</p>}
            {schedulesError !== null
              ? null
              : !schedulesState.available
                ? <span className={css.fieldHint}>{t('settingsSchedulesUnavailable')}</span>
                : schedulesState.schedules.length === 0
                  ? <span className={css.fieldHint}>{t('settingsSchedulesEmpty')}</span>
                  : (
                    <div className={css.scheduleList}>
                      {schedulesState.schedules.map(schedule => (
                        <ScheduleBindingRow
                          key={schedule.id}
                          schedule={schedule}
                          binding={config.scheduleAgents?.[schedule.id]}
                          defaultAgentLabel={defaultAgentLabel}
                          externalAgents={externalAgents}
                          saving={savingTarget === `schedule:${schedule.id}`}
                          savedNotice={savedTarget === `schedule:${schedule.id}`}
                          onSaveBinding={next => handleSaveScheduleBinding(schedule.id, next)}
                          t={t}
                        />
                      ))}
                    </div>
                  )}
          </div>
        </div>
      )}

      {activeTab === 'hostTools' && (
        <div
          id="ext-agents-panel-host-tools"
          role="tabpanel"
          aria-labelledby="ext-agents-tab-host-tools"
          className={css.tabPanel}
        >
          <div className={css.card}>
            <div className={css.cardHeader}>
              <div className={css.cardTitleGroup}>
                <h3 className={css.cardTitle}>{t('settingsHostToolsTitle')}</h3>
                <span className={css.badge}>{t('settingsHostToolsCount', { count: hostTools.length })}</span>
              </div>
              <div className={css.hostToolsActions}>
                {savedTarget === 'hostTools' && <span className={css.saveStatus}>{t('settingsSaved')}</span>}
                <button
                  type="button"
                  className={`${css.button} ${css.buttonSmall}`}
                  disabled={savingTarget === 'hostTools' || hostTools.length === 0}
                  onClick={handleSaveHostTools}
                >
                  {savingTarget === 'hostTools' ? t('settingsHostToolsSaving') : t('settingsHostToolsSave')}
                </button>
              </div>
            </div>
            <p className={css.fieldHint}>{t('settingsHostToolsHint')}</p>
            {hostToolsError !== null && <p className={css.errorText} role="alert">{hostToolsError}</p>}
            {hostToolsError !== null
              ? null
              : hostTools.length === 0
                ? <span className={css.fieldHint}>{t('settingsHostToolsEmpty')}</span>
                : (
                  <ul className={css.hostToolList}>
                    {hostTools.map(tool => (
                      <li key={tool.name} className={css.hostToolItem}>
                        <label className={css.hostToolLabel}>
                          <input
                            type="checkbox"
                            className={css.checkbox}
                            checked={hostToolDraft[tool.name] ?? tool.enabled}
                            disabled={savingTarget === 'hostTools'}
                            onChange={(event) => {
                              const checked = event.target.checked
                              setHostToolDraft(prev => ({ ...prev, [tool.name]: checked }))
                            }}
                          />
                          <span className={css.hostToolCopy}>
                            <span className={css.hostToolName}>
                              {tool.name}
                              {tool.isDefault && <span className={css.badge}>{t('settingsHostToolsDefaultBadge')}</span>}
                            </span>
                            {tool.description !== '' && (
                              <span className={css.hostToolDescription}>{tool.description}</span>
                            )}
                          </span>
                        </label>
                      </li>
                    ))}
                  </ul>
                )}
          </div>
        </div>
      )}
    </section>
  )
}
