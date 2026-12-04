import { useState } from 'react'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import { Button, SegmentedControl, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import type { FlowInjected } from './flow-source.ts'
import type { TeamConfigInjected } from './team-config-source.ts'
import { SkillCatalogSection } from './SkillCatalogSection.tsx'
import css from './TeamPage.module.css'

export type TeamSubView = 'flows' | 'skills'

export type TeamPageProps = PropsRuntime<'main'>
  & InjectFace<FlowInjected & TeamConfigInjected>
  & PropsLocale<'dshManager'>

export function TeamPage(props: TeamPageProps) {
  const {
    useFlows,
    onSkillCatalogRefresh,
    onPlaybookCatalogRefresh,
    onPlaybookSyncWorkspace,
    onFlowImportPlaybook,
    t,
  } = props
  const [subView, setSubView] = useState<TeamSubView>('flows')
  const [syncingPlaybook, setSyncingPlaybook] = useState<string | undefined>()
  const flowSnapshot = useFlows(s => s)

  const handleCompileSkill = async (skillName: string): Promise<void> => {
    const res = await onFlowImportPlaybook({ kind: 'skill', ref: skillName })
    if (res.ok) setSubView('flows')
  }

  const handleSyncAll = async (): Promise<void> => {
    if (onPlaybookSyncWorkspace !== undefined) {
      await onPlaybookSyncWorkspace()
      return
    }
    await onPlaybookCatalogRefresh()
  }

  const handleImportPlaybook = async (ref: string, id: string): Promise<void> => {
    setSyncingPlaybook(id)
    try {
      await onFlowImportPlaybook({ kind: 'file', ref })
    } finally {
      setSyncingPlaybook(undefined)
    }
  }

  const flows = flowSnapshot.flows ?? []
  const pendingPlaybooks = (flowSnapshot.playbooks ?? []).filter((playbook) => {
    const existing = flows.find(flow => flow.id === playbook.id || flow.source?.ref === playbook.ref)
    if (existing === undefined) return playbook.source === 'workspace'
    return existing.source?.hash !== playbook.hash
  })

  return (
    <div className={css.page}>
      <TeamOverviewStrip {...props} />
      <TeamConfigErrorBanner {...props} />
      <div className={css.subViewBar}>
        <SegmentedControl<TeamSubView>
          id="dsh-team-view"
          value={subView}
          onChange={setSubView}
          label={t('team.panel')}
          options={[
            { value: 'flows', label: t('team.view.flows') },
            { value: 'skills', label: t('team.view.skills') },
          ]}
        />
      </div>
      <div
        id={`dsh-team-view-${subView}-panel`}
        role="tabpanel"
        aria-labelledby={`dsh-team-view-${subView}`}
      >
        {subView === 'flows'
          ? (
            <div id="dsh-team-workbench" className={css.playbookList}>
              <div className={css.workbenchHeader}>
                <p className={css.playbookHint}>{t('team.playbook.hint')}</p>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={flowSnapshot.busy === true || syncingPlaybook !== undefined}
                  onClick={() => { void handleSyncAll() }}
                >
                  {t('team.playbook.sync')}
                </Button>
              </div>
              {flows.map((flow) => {
                const bodyText = flow.body.trim() !== ''
                  ? flow.body
                  : flow.steps.map(step => step.name).join(' -> ')
                return (
                  <article key={flow.id} className={css.playbookCard} data-flow-id={flow.id}>
                    <header className={css.playbookHead}>
                      <strong>{flow.name}</strong>
                      <code className={css.playbookId}>{flow.id}</code>
                      {flow.enabled
                        ? null
                        : <Tag tone="neutral">{t('team.playbook.disabled')}</Tag>}
                    </header>
                    <p className={css.playbookWhen}>{flow.when}</p>
                    <p className={css.playbookBody}>
                      {bodyText.length > 240 ? `${bodyText.slice(0, 240)}…` : bodyText}
                    </p>
                  </article>
                )
              })}
              {flows.length === 0 && pendingPlaybooks.length === 0
                ? <p className={css.playbookHint}>{t('team.playbook.empty')}</p>
                : null}
              {pendingPlaybooks.length > 0
                ? (
                  <>
                    <p className={css.playbookHint}>{t('team.playbook.pendingTitle')}</p>
                    {pendingPlaybooks.map((playbook) => {
                      const exists = flows.some(flow => flow.id === playbook.id || flow.source?.ref === playbook.ref)
                      return (
                        <article key={playbook.id} className={css.playbookCard} data-playbook-id={playbook.id}>
                          <header className={css.playbookHead}>
                            <strong>{playbook.name}</strong>
                            <code className={css.playbookId}>{playbook.id}</code>
                            <Tag tone={exists ? 'warning' : 'info'}>
                              {t(exists ? 'team.playbook.outdated' : 'team.playbook.unimported')}
                            </Tag>
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={flowSnapshot.busy === true || syncingPlaybook !== undefined}
                              onClick={() => { void handleImportPlaybook(playbook.ref, playbook.id) }}
                            >
                              {t('team.playbook.import')}
                            </Button>
                          </header>
                          <p className={css.playbookWhen}>{playbook.when}</p>
                        </article>
                      )
                    })}
                  </>
                )
                : null}
            </div>
          )
          : (
            <SkillCatalogSection
              skills={flowSnapshot.skills ?? []}
              busy={flowSnapshot.busy === true}
              onRefresh={onSkillCatalogRefresh}
              onCompileSkill={handleCompileSkill}
              t={t}
            />
          )}
      </div>
    </div>
  )
}

function TeamConfigErrorBanner({ useTeamConfig, onTeamConfigReload, t }: TeamPageProps) {
  const snapshot = useTeamConfig(s => s)
  const error = snapshot.configStatus?.lastError
  if (error === undefined || error === '') return null
  return (
    <div className={css.configErrorBanner} role="alert">
      <div className={css.configErrorBody}>
        <strong className={css.configErrorTitle}>{t('team.configError.title')}</strong>
        <p className={css.configErrorDetail}>{error}</p>
        <span className={css.configErrorPath}>{snapshot.configStatus?.filePath}</span>
      </div>
      <Button variant="outline" size="sm" disabled={snapshot.busy === true} onClick={() => { void onTeamConfigReload() }}>
        {t('team.configError.reload')}
      </Button>
    </div>
  )
}

function TeamOverviewStrip({ useFlows, t }: TeamPageProps) {
  const flowSnapshot = useFlows(s => s)
  if (flowSnapshot.status !== 'ready') return null
  const flows = flowSnapshot.flows ?? []
  const enabledFlows = flows.filter(f => f.enabled).length
  const skillCount = (flowSnapshot.skills ?? []).length

  return (
    <div className={css.overviewStrip}>
      <div className={css.overviewStats}>
        <Tag tone="info">{t('team.summary.flows', { enabled: enabledFlows, total: flows.length })}</Tag>
        <Tag tone="neutral">{t('team.summary.skills', { count: skillCount })}</Tag>
      </div>
    </div>
  )
}
