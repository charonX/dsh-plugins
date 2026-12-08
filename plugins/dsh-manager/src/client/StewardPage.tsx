import { useCallback, useEffect, useState } from 'react'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type { MainSessionView, StewardStatusView } from '../wire-types.ts'
import css from './StewardPage.module.css'

export interface StewardPageInjected {
  readonly readStatus: () => Promise<StewardStatusView | undefined>
  readonly ensureMainSession: () => Promise<MainSessionView | undefined>
  readonly openSession: (sessionId: string) => void
}

function joinClasses(...names: Array<string | undefined>): string {
  return names.filter((name): name is string => name !== undefined && name !== '').join(' ')
}

function mainStatusClass(status: MainSessionView['status']): string {
  if (status === 'running') return joinClasses(css.badge, css.badgeRunning)
  if (status === 'idle') return joinClasses(css.badge, css.badgeIdle)
  return joinClasses(css.badge, css.badgeOffline)
}

function dispatchStatusClass(status: 'running' | 'idle' | 'ended'): string {
  if (status === 'running') return joinClasses(css.badge, css.badgeRunning)
  if (status === 'idle') return joinClasses(css.badge, css.badgeIdle)
  return joinClasses(css.badge)
}

export function StewardPage({
  t,
  readStatus,
  ensureMainSession,
  openSession,
}: PropsRuntime<'main'> & InjectFace<StewardPageInjected> & PropsLocale<'dshManager'>) {
  const [status, setStatus] = useState<StewardStatusView | undefined>(undefined)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)

  const refresh = useCallback(async () => {
    setError(false)
    const next = await readStatus()
    if (next === undefined) {
      setError(true)
    } else {
      setStatus(next)
    }
    setLoading(false)
  }, [readStatus])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const handleOpenOrAnchorMain = async () => {
    const ensured = status?.main ?? (await ensureMainSession())
    if (ensured !== undefined) {
      await refresh()
      openSession(ensured.sessionId)
    }
  }

  return (
    <div id="dsh-steward-page" className={css.page}>
      <div className={css.inner}>
        <header className={css.header}>
          <div className={css.titleBlock}>
            <h1 className={css.title}>{t('app.title')}</h1>
            <p className={css.subtitle}>{t('page.subtitle')}</p>
          </div>
          <div className={css.headerMeta}>
            {status !== undefined ? <span className={css.pathTag}>{status.homeRepoRoot}</span> : null}
            <button type="button" className={css.secondaryBtn} onClick={() => void refresh()}>
              {t('page.refresh')}
            </button>
          </div>
        </header>

        {loading ? <p className={css.empty}>{t('page.loading')}</p> : null}
        {error ? <p className={css.empty}>{t('page.error')}</p> : null}

        {status !== undefined ? (
          <>
            <section id="dsh-steward-main-card" className={css.card}>
              <div className={css.cardHeader}>
                <h2 className={css.cardTitle}>{t('main.heading')}</h2>
                <button
                  type="button"
                  id="dsh-steward-open-main"
                  className={css.primaryBtn}
                  onClick={() => void handleOpenOrAnchorMain()}
                >
                  {status.main !== undefined ? t('main.open') : t('main.anchor')}
                </button>
              </div>
              {status.main !== undefined ? (
                <div className={css.metaRow}>
                  <span className={mainStatusClass(status.main.status)}>
                    {t(`main.status.${status.main.status}`)}
                  </span>
                  <span className={css.mono}>{status.main.sessionId}</span>
                  <span>{status.main.cwd}</span>
                </div>
              ) : (
                <p className={css.empty}>{t('main.empty')}</p>
              )}
            </section>

            <section id="dsh-steward-dispatches-card" className={css.card}>
              <h2 className={css.cardTitle}>{t('dispatches.heading')}</h2>
              {status.dispatches.length === 0 ? (
                <p className={css.empty}>{t('dispatches.empty')}</p>
              ) : (
                <div className={css.list}>
                  {status.dispatches.map(item => (
                    <div key={item.sessionId} className={css.row}>
                      <div className={css.rowTop}>
                        <span className={css.rowTitle}>{item.title}</span>
                        <div className={css.headerMeta}>
                          <span className={dispatchStatusClass(item.status)}>
                            {t(`dispatches.status.${item.status}`)}
                          </span>
                          <button
                            type="button"
                            className={css.secondaryBtn}
                            onClick={() => openSession(item.sessionId)}
                          >
                            {t('dispatches.open')}
                          </button>
                        </div>
                      </div>
                      <div className={css.metaRow}>
                        <span className={css.mono}>{item.sessionId}</span>
                        <span>{item.cwd}</span>
                      </div>
                      {item.lastSummary !== undefined ? <p className={css.summary}>{item.lastSummary}</p> : null}
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section id="dsh-steward-memory-card" className={css.card}>
              <div className={css.cardHeader}>
                <h2 className={css.cardTitle}>{t('memory.heading')}</h2>
                {status.memory.truncated ? <span className={css.badge}>{t('memory.truncated')}</span> : null}
              </div>
              {status.memory.content.trim() === '' ? (
                <p className={css.empty}>{t('memory.empty')}</p>
              ) : (
                <pre id="dsh-steward-memory-preview" className={css.memoryPre}>{status.memory.content}</pre>
              )}
              <div className={css.metaRow}>
                <span>
                  {t('memory.topics')}: {status.memory.topics.length > 0 ? status.memory.topics.join(', ') : t('memory.none')}
                </span>
                <span>
                  {t('memory.logs')}: {status.memory.logs.length > 0 ? status.memory.logs.join(', ') : t('memory.none')}
                </span>
              </div>
            </section>
          </>
        ) : null}
      </div>
    </div>
  )
}
