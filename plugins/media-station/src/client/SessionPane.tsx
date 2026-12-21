import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactElement,
} from 'react'
import type { SessionReference } from '@deepseek-ai/dsh-api-session-controller/client'
import type { PropsRenderSlots, SessionProviderComponent } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AnalyticsSessionInfo, ArticleSessionInfo, DbsSkillInfo, PlatformId } from '../shared/api.ts'
import {
  buildAnalyticsCommentTopicsPrompt,
  buildAnalyticsSyncViaBrowserPrompt,
  buildAnalyticsWeeklyReviewPrompt,
  buildPlatformPrompt,
  buildPrompt,
} from '../shared/sessionPrompt.ts'
import { mediaApi } from './api.ts'
import type { SelectionRange } from './DraftEditor.tsx'
import type { NotifyOptions } from './FloatingToast.tsx'
import { IconPlus } from './Icons.tsx'
import { InlineActionMenu } from './InlineActionMenu.tsx'
import type { Translate } from './locales.ts'
import type { MediaStationSessionClient } from './sessionClient.ts'
import type {} from './SessionConversation.tsx'

export interface SessionQuickRequest {
  readonly id: number
  readonly skillId?: string
  readonly topic?: string
  readonly platform?: Exclude<PlatformId, 'wechat'>
  readonly customPrompt?: string
  readonly autoSubmit?: boolean
}

export interface SessionPaneProps {
  readonly slug: string | null
  readonly title: string | null
  readonly mode: 'writing' | 'publish' | 'analytics'
  readonly isEmptyDraft: boolean
  readonly skills: readonly DbsSkillInfo[]
  readonly selection: SelectionRange | null
  readonly onClearSelection: () => void
  readonly pendingRequest: SessionQuickRequest | null
  readonly onPendingConsumed: () => void
  readonly onArticleSynced: (detail: import('../shared/api.ts').ArticleDetail) => void
  readonly onNotify: (text: string, type?: 'info' | 'error', options?: NotifyOptions) => void
  readonly reloadKey?: number
  readonly sessionClient: MediaStationSessionClient
  readonly SessionProvider: SessionProviderComponent
  readonly t: Translate
  readonly renderSlot: PropsRenderSlots<'media-station.conversation'>['renderSlot']
}

type BoundSessionInfo = ArticleSessionInfo | AnalyticsSessionInfo

interface EnsuredSession {
  readonly reference: SessionReference
  readonly info: BoundSessionInfo
}

const WRITING_STAGE_ORDER = [
  { stage: 'polish', labelKey: 'sessionStagePolish' },
  { stage: 'check', labelKey: 'sessionStageCheck' },
] as const

const PUBLISH_STAGE_ORDER = [
  { stage: 'package', labelKey: 'sessionStagePackage' },
] as const

const SESSION_CONV_HOST_CSS = `
.ms-session-conv-host, .ms-session-conv-host > * { min-width: 0; max-width: 100%; box-sizing: border-box; }
.ms-session-conv-host table { display: block; width: max-content; max-width: 100%; overflow-x: auto; border-collapse: collapse; }
.ms-session-conv-host th, .ms-session-conv-host td { min-width: 64px; white-space: normal; word-break: break-word; overflow-wrap: anywhere; }
.ms-session-conv-host pre { max-width: 100%; overflow-x: auto; }
.ms-session-conv-host img { max-width: 100%; height: auto; }
.ms-session-conv-host p, .ms-session-conv-host li, .ms-session-conv-host a, .ms-session-conv-host blockquote { overflow-wrap: anywhere; }
.ms-session-conv-host h1, .ms-session-conv-host h2, .ms-session-conv-host h3, .ms-session-conv-host h4, .ms-session-conv-host code { overflow-wrap: anywhere; }
`

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function SessionPane(props: SessionPaneProps): ReactElement {
  const [info, setInfo] = useState<BoundSessionInfo | null>(null)
  const infoRef = useRef<BoundSessionInfo | null>(null)
  const [reference, setReference] = useState<SessionReference | null>(null)
  const referenceRef = useRef<SessionReference | null>(null)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [reloadNonce, setReloadNonce] = useState(0)
  const aliveRef = useRef(true)
  const loadSeqRef = useRef(0)
  const ensurePromiseRef = useRef<Promise<EnsuredSession | null> | null>(null)
  const lastPendingRef = useRef<number | null>(null)
  const previousRunningRef = useRef<boolean | null>(null)
  const reconciledSessionRef = useRef<string | null>(null)
  const isAnalyticsMode = props.mode === 'analytics'
  const targetKey = isAnalyticsMode ? '__analytics__' : props.slug
  const targetKeyRef = useRef(targetKey)
  const onArticleSyncedRef = useRef(props.onArticleSynced)
  const tRef = useRef(props.t)
  targetKeyRef.current = targetKey
  onArticleSyncedRef.current = props.onArticleSynced
  tRef.current = props.t

  const setInfoState = useCallback((next: BoundSessionInfo | null): void => {
    infoRef.current = next
    setInfo(next)
  }, [])

  const replaceReference = useCallback((next: SessionReference | null): void => {
    const previous = referenceRef.current
    if (previous !== null && previous !== next) previous.release()
    referenceRef.current = next
    setReference(next)
  }, [])

  const releaseReference = useCallback((): void => {
    replaceReference(null)
  }, [replaceReference])

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      loadSeqRef.current += 1
      const current = referenceRef.current
      referenceRef.current = null
      current?.release()
    }
  }, [])

  useEffect(() => {
    const seq = ++loadSeqRef.current
    ensurePromiseRef.current = null
    lastPendingRef.current = null
    releaseReference()
    setInfoState(null)
    setError(null)
    setNotice(null)
    setBusy(false)
    if (targetKey === null) {
      setLoading(false)
      return
    }
    setLoading(true)
    void (async () => {
      try {
        const next = isAnalyticsMode
          ? await mediaApi.getAnalyticsSession()
          : await mediaApi.getArticleSession(targetKey)
        if (!aliveRef.current || seq !== loadSeqRef.current) return
        setInfoState(next)
        if (next.sessionId !== null) {
          const ref = props.sessionClient.retainSession(next.sessionId)
          try {
            await ref.ready
            if (!aliveRef.current || seq !== loadSeqRef.current) {
              ref.release()
              return
            }
            replaceReference(ref)
          } catch {
            ref.release()
            try {
              if (isAnalyticsMode) await mediaApi.unbindAnalyticsSession()
              else await mediaApi.unbindArticleSession(targetKey)
            } catch {
            }
            if (!aliveRef.current || seq !== loadSeqRef.current) return
            setInfoState({ ...next, sessionId: null })
            setNotice(tRef.current('sessionMissingNotice'))
          }
        }
      } catch (caught) {
        if (aliveRef.current && seq === loadSeqRef.current) setError(errorText(caught))
      } finally {
        if (aliveRef.current && seq === loadSeqRef.current) setLoading(false)
      }
    })()
  }, [targetKey, isAnalyticsMode, props.sessionClient, props.reloadKey, reloadNonce, releaseReference, replaceReference, setInfoState])

  const ensureSession = useCallback(async (forceNew = false): Promise<EnsuredSession | null> => {
    if (targetKey === null) return null
    if (!forceNew && referenceRef.current !== null && infoRef.current?.sessionId === referenceRef.current.sessionId) {
      return { reference: referenceRef.current, info: infoRef.current }
    }
    const seq = loadSeqRef.current
    if (ensurePromiseRef.current !== null) {
      const inflight = await ensurePromiseRef.current
      if (!forceNew) return inflight
      if (!aliveRef.current || seq !== loadSeqRef.current) return null
    }
    const task = (async (): Promise<EnsuredSession | null> => {
      setBusy(true)
      setError(null)
      setNotice(null)
      try {
        let current = infoRef.current
        if (forceNew) {
          try {
            if (isAnalyticsMode) await mediaApi.unbindAnalyticsSession()
            else await mediaApi.unbindArticleSession(targetKey)
          } catch {
          }
          releaseReference()
          if (current !== null) current = { ...current, sessionId: null }
        }
        if (current === null) {
          current = isAnalyticsMode
            ? await mediaApi.getAnalyticsSession()
            : await mediaApi.getArticleSession(targetKey)
          if (!aliveRef.current || seq !== loadSeqRef.current) return null
          setInfoState(current)
        }
        if (current.sessionId !== null) {
          const ref = props.sessionClient.retainSession(current.sessionId)
          try {
            await ref.ready
            if (!aliveRef.current || seq !== loadSeqRef.current) {
              ref.release()
              return null
            }
            replaceReference(ref)
            return { reference: ref, info: current }
          } catch {
            ref.release()
            try {
              if (isAnalyticsMode) await mediaApi.unbindAnalyticsSession()
              else await mediaApi.unbindArticleSession(targetKey)
            } catch {
            }
            current = { ...current, sessionId: null }
          }
        }
        const sessionId = await props.sessionClient.createSession(current.cwd)
        if (!aliveRef.current || seq !== loadSeqRef.current) return null
        const bound = isAnalyticsMode
          ? await mediaApi.bindAnalyticsSession(sessionId)
          : await mediaApi.bindArticleSession(targetKey, sessionId)
        if (!aliveRef.current || seq !== loadSeqRef.current) return null
        setInfoState(bound)
        const ref = props.sessionClient.retainSession(bound.sessionId ?? sessionId)
        await ref.ready
        if (!aliveRef.current || seq !== loadSeqRef.current) {
          ref.release()
          return null
        }
        replaceReference(ref)
        try {
          await ref.binding.session.rename(current.title)
        } catch {
        }
        return { reference: ref, info: bound }
      } catch (caught) {
        const text = errorText(caught)
        if (aliveRef.current && seq === loadSeqRef.current) {
          setError(text)
          props.onNotify(text, 'error')
        }
        return null
      } finally {
        if (aliveRef.current && seq === loadSeqRef.current) setBusy(false)
      }
    })()
    ensurePromiseRef.current = task
    try {
      return await task
    } finally {
      if (ensurePromiseRef.current === task) ensurePromiseRef.current = null
    }
  }, [targetKey, isAnalyticsMode, props.sessionClient, props.onNotify, releaseReference, replaceReference, setInfoState])

  const session = reference?.binding.session
  const subscribe = useCallback((listener: () => void): (() => void) => {
    if (session === undefined) return () => {}
    return session.subscribe(listener)
  }, [session])
  const getRunning = useCallback((): boolean => session?.getSnapshot().running ?? false, [session])
  const running = useSyncExternalStore(subscribe, getRunning)

  const reconcileNow = useCallback(async (): Promise<void> => {
    if (isAnalyticsMode || targetKey === null) return
    const seq = loadSeqRef.current
    try {
      const detail = await mediaApi.reconcileArticle(targetKey)
      if (!aliveRef.current || seq !== loadSeqRef.current || targetKeyRef.current !== targetKey) return
      onArticleSyncedRef.current(detail)
    } catch {
    }
  }, [isAnalyticsMode, targetKey])

  useEffect(() => {
    if (reference === null) {
      previousRunningRef.current = null
      reconciledSessionRef.current = null
      return
    }
    if (reconciledSessionRef.current !== reference.sessionId) {
      reconciledSessionRef.current = reference.sessionId
      previousRunningRef.current = running
      if (!running) void reconcileNow()
      return
    }
    const previous = previousRunningRef.current
    previousRunningRef.current = running
    if (previous === true && running === false) void reconcileNow()
  }, [reference, running, reconcileNow])

  const fillQuick = useCallback(async (skillId: string, topic?: string): Promise<void> => {
    if (isAnalyticsMode) return
    const ensured = await ensureSession()
    if (ensured === null) return
    try {
      await props.sessionClient.fillDraft(
        ensured.reference,
        buildPrompt(ensured.info as ArticleSessionInfo, skillId, props.selection, topic),
      )
    } catch (caught) {
      const text = errorText(caught)
      setError(text)
      props.onNotify(text, 'error')
    }
  }, [isAnalyticsMode, ensureSession, props.sessionClient, props.selection, props.onNotify])

  const fillPlatformPrompt = useCallback(async (platform: Exclude<PlatformId, 'wechat'>): Promise<void> => {
    if (isAnalyticsMode) return
    const ensured = await ensureSession()
    if (ensured === null) return
    try {
      await props.sessionClient.fillDraft(
        ensured.reference,
        buildPlatformPrompt(ensured.info as ArticleSessionInfo, platform),
      )
    } catch (caught) {
      const text = errorText(caught)
      setError(text)
      props.onNotify(text, 'error')
    }
  }, [isAnalyticsMode, ensureSession, props.sessionClient, props.onNotify])

  const fillAnalyticsPrompt = useCallback(async (prompt: string): Promise<void> => {
    const ensured = await ensureSession()
    if (ensured === null) return
    try {
      await props.sessionClient.fillDraft(ensured.reference, prompt)
    } catch (caught) {
      const text = errorText(caught)
      setError(text)
      props.onNotify(text, 'error')
    }
  }, [ensureSession, props.sessionClient, props.onNotify])

  useEffect(() => {
    if (props.pendingRequest === null || targetKey === null) return
    if (lastPendingRef.current === props.pendingRequest.id) return
    if (info === null || loading) return
    lastPendingRef.current = props.pendingRequest.id
    if (error !== null) {
      props.onPendingConsumed()
      return
    }
    const req = props.pendingRequest
    void (async () => {
      const ensured = await ensureSession()
      if (ensured === null) {
        props.onPendingConsumed()
        return
      }
      try {
        const draftPrompt = req.customPrompt !== undefined
          ? req.customPrompt
          : req.platform !== undefined
            ? buildPlatformPrompt(ensured.info as ArticleSessionInfo, req.platform)
            : buildPrompt(ensured.info as ArticleSessionInfo, req.skillId ?? 'draft-writing', null, req.topic)
        if (req.autoSubmit === true) {
          const outcome = await props.sessionClient.fillAndSubmitDraft(ensured.reference, draftPrompt)
          if (outcome === 'held') props.onNotify(props.t('sessionDraftHeldNotice'), 'info')
        } else {
          await props.sessionClient.fillDraft(ensured.reference, draftPrompt)
        }
      } catch (caught) {
        props.onNotify(errorText(caught), 'error')
      } finally {
        props.onPendingConsumed()
      }
    })()
  }, [props.pendingRequest, targetKey, props.sessionClient, info, loading, error, ensureSession, props.onPendingConsumed, props.onNotify])

  const handleRestoreSession = useCallback((scopeOrSlug: string, previousSessionId: string): void => {
    const req = isAnalyticsMode
      ? mediaApi.bindAnalyticsSession(previousSessionId)
      : mediaApi.bindArticleSession(scopeOrSlug, previousSessionId)
    void req.then(() => {
      if (aliveRef.current && targetKeyRef.current === scopeOrSlug) {
        setReloadNonce((value) => value + 1)
      }
      props.onNotify(props.t('sessionRestoredNotice'))
    }).catch((caught) => {
      props.onNotify(errorText(caught), 'error')
    })
  }, [isAnalyticsMode, props])

  const handleNewSession = useCallback(async (): Promise<void> => {
    if (targetKey === null) return
    const previousSessionId = referenceRef.current?.sessionId ?? infoRef.current?.sessionId ?? null
    if (previousSessionId === null) return
    const ensured = await ensureSession(true)
    if (ensured === null) return
    props.onNotify(props.t('sessionResetNotice'), 'info', {
      undoLabel: props.t('undo'),
      onUndo: () => handleRestoreSession(targetKey, previousSessionId),
    })
  }, [targetKey, ensureSession, handleRestoreSession, props])

  const handleUnbindSession = useCallback(async (): Promise<void> => {
    if (targetKey === null) return
    const previousSessionId = referenceRef.current?.sessionId ?? infoRef.current?.sessionId ?? null
    if (previousSessionId === null) return
    const seq = loadSeqRef.current
    setBusy(true)
    setError(null)
    try {
      if (isAnalyticsMode) await mediaApi.unbindAnalyticsSession()
      else await mediaApi.unbindArticleSession(targetKey)
      if (!aliveRef.current || seq !== loadSeqRef.current || targetKeyRef.current !== targetKey) return
      releaseReference()
      setInfoState(infoRef.current ? { ...infoRef.current, sessionId: null } : null)
      props.onNotify(props.t('sessionUnboundNotice'), 'info', {
        undoLabel: props.t('undo'),
        onUndo: () => handleRestoreSession(targetKey, previousSessionId),
      })
    } catch (caught) {
      if (aliveRef.current && seq === loadSeqRef.current) {
        props.onNotify(errorText(caught), 'error')
      }
    } finally {
      if (aliveRef.current && seq === loadSeqRef.current) setBusy(false)
    }
  }, [targetKey, isAnalyticsMode, handleRestoreSession, props, releaseReference, setInfoState])

  const handleOpenInMain = useCallback((): void => {
    const current = referenceRef.current
    if (current === null) return
    props.sessionClient.openInMain(current.sessionId)
  }, [props.sessionClient])

  const groups = useMemo(() => {
    if (props.mode === 'analytics') return []
    const order = props.mode === 'publish' ? PUBLISH_STAGE_ORDER : WRITING_STAGE_ORDER
    return order.map((entry) => ({
      key: entry.stage,
      labelKey: entry.labelKey,
      skills: props.skills.filter((skill) => skill.stage === entry.stage),
    }))
  }, [props.skills, props.mode])

  const hasBoundSession = reference !== null || (info !== null && info.sessionId !== null)
  const disabled = targetKey === null || loading || busy || error !== null
  const sessionStatus = reference === null
    ? (loading ? props.t('sessionStatusLoading') : props.t('sessionStatusNotStarted'))
    : running ? props.t('sessionStatusRunning') : props.t('sessionStatusIdle')
  const displayTitle = isAnalyticsMode ? props.t('analyticsSessionTitle') : (props.title ?? props.t('sessionUntitled'))

  return (
    <div style={rootStyle}>
      <style>{SESSION_CONV_HOST_CSS}</style>
      <div style={headerStyle}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: '1 1 160px' }}>
          <span style={titleStyle} title={displayTitle}>{displayTitle}</span>
          <span style={statusStyle}>{sessionStatus}</span>
        </div>
        <div style={headerActionsStyle}>
          {hasBoundSession && (
            <button
              type="button"
              disabled={targetKey === null || loading || busy}
              onClick={() => void handleNewSession()}
              style={newSessionBtnStyle}
              title={props.t('sessionNewHint')}
            >
              <IconPlus size={12} />
              <span>{props.t('sessionNewBtn')}</span>
            </button>
          )}
          <InlineActionMenu
            ariaLabel={props.t('dockAssistant')}
            compact
            items={[
              {
                id: 'open-main',
                label: props.t('sessionOpenInMain'),
                disabled: reference === null,
                onSelect: handleOpenInMain,
              },
              {
                id: 'unbind',
                label: props.t('sessionUnbind'),
                disabled: !hasBoundSession || loading || busy,
                onSelect: handleUnbindSession,
              },
            ]}
          />
        </div>
      </div>

      <div style={quickBoxStyle}>
        <div style={quickHeaderStyle}>
          <button type="button" onClick={() => setExpanded((value) => !value)} style={quickToggleStyle}>
            <span>{props.t('sessionQuick')}</span>
            <span style={{ color: 'var(--dsw-alias-label-tertiary)' }}>{expanded ? props.t('sessionCollapse') : props.t('sessionExpand')}</span>
          </button>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
            {props.selection !== null && (
              <>
                <span style={selectionHintStyle}>{props.t('sessionSelected', { count: props.selection.text.length })}</span>
                <button type="button" onClick={props.onClearSelection} style={linkBtnStyle}>{props.t('sessionClear')}</button>
              </>
            )}
          </div>
        </div>
        {expanded && (
          <div style={quickGroupsStyle}>
            {props.mode === 'analytics' ? (
              <div style={groupStyle}>
                <span style={groupLabelStyle}>{props.t('analyticsSessionStage')}</span>
                <div style={chipsStyle}>
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => void fillAnalyticsPrompt(buildAnalyticsWeeklyReviewPrompt())}
                    style={chipStyle}
                  >
                    {props.t('analyticsQuickWeekly')}
                  </button>
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => void fillAnalyticsPrompt(buildAnalyticsCommentTopicsPrompt())}
                    style={chipStyle}
                  >
                    {props.t('analyticsQuickCommentTopics')}
                  </button>
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => void fillAnalyticsPrompt(buildAnalyticsSyncViaBrowserPrompt())}
                    style={chipStyle}
                  >
                    {props.t('analyticsQuickBrowserSync')}
                  </button>
                </div>
              </div>
            ) : props.mode === 'writing' ? (
              <div style={groupStyle}>
                <span style={groupLabelStyle}>{props.t('sessionStageDraft')}</span>
                <div style={chipsStyle}>
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => void fillQuick('draft-writing')}
                    style={chipStyle}
                    title={props.t('sessionInterviewHint')}
                  >
                    {props.t('sessionInterviewAction')}
                  </button>
                </div>
              </div>
            ) : (
              <div style={groupStyle}>
                <span style={groupLabelStyle}>{props.t('sessionStagePackage')}</span>
                <div style={chipsStyle}>
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => void fillPlatformPrompt('xiaohongshu')}
                    style={chipStyle}
                  >
                    {props.t('publishGenerateWithAi', { platform: props.t('platformXiaohongshu') })}
                  </button>
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => void fillPlatformPrompt('wechat-tuwen')}
                    style={chipStyle}
                  >
                    {props.t('publishGenerateWithAi', { platform: props.t('platformWechatTuwen') })}
                  </button>
                </div>
              </div>
            )}
            {groups.map((group) => (
              group.skills.length > 0 ? (
                <div key={group.key} style={groupStyle}>
                  <span style={groupLabelStyle}>{props.t(group.labelKey)}</span>
                  <div style={chipsStyle}>
                    {group.skills.map((skill) => (
                      <button
                        key={skill.id}
                        type="button"
                        disabled={disabled || !skill.available}
                        onClick={() => void fillQuick(skill.id)}
                        style={chipStyle}
                        title={skill.description}
                      >
                        {skill.title}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null
            ))}
          </div>
        )}
      </div>

      {notice !== null && <div style={noticeStyle}>{notice}</div>}
      {error !== null && (
        <div style={errorStyle}>
          <span>{error}</span>
          <button type="button" onClick={() => setReloadNonce((value) => value + 1)} style={linkBtnStyle}>{props.t('sessionRetry')}</button>
        </div>
      )}

      <div className="ms-session-conv-host" style={conversationHostStyle}>
        {targetKey === null ? (
          <div style={emptyStyle}>{props.t('sessionNoArticleHint')}</div>
        ) : loading ? (
          <div style={emptyStyle}>{props.t('sessionPreparing')}</div>
        ) : reference !== null ? (
          <props.SessionProvider session={reference}>
            {props.renderSlot('media-station.conversation', {})}
          </props.SessionProvider>
        ) : (
          <div style={emptyStyle}>
            <p style={{ margin: 0 }}>{props.t('sessionEmpty')}</p>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
              {props.mode === 'writing' && props.isEmptyDraft ? (
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => void fillQuick('draft-writing', props.title ?? undefined)}
                  style={primaryBtnStyle}
                >
                  {props.t('sessionDraftFromVault')}
                </button>
              ) : null}
              <button
                type="button"
                disabled={disabled}
                onClick={() => void ensureSession()}
                style={props.mode === 'writing' && props.isEmptyDraft ? secondaryBtnStyle : primaryBtnStyle}
              >
                {props.t('sessionStart')}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

const rootStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  flex: 1,
  minHeight: 0,
  minWidth: 0,
  padding: 12,
  gap: 10,
}

const headerStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: 8,
  minWidth: 0,
  flexShrink: 0,
}

const headerActionsStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  flexShrink: 0,
}

const newSessionBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  padding: '3px 8px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 11.5,
  fontWeight: 500,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const titleStyle: CSSProperties = {
  fontSize: 13,
  fontWeight: 600,
  color: 'var(--dsw-alias-label-primary)',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}

const statusStyle: CSSProperties = {
  fontSize: 11,
  padding: '1px 7px',
  borderRadius: 'var(--dsw-radius-sm)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  border: '1px solid var(--dsw-alias-border-l2)',
  color: 'var(--dsw-alias-label-secondary)',
  whiteSpace: 'nowrap',
  flexShrink: 0,
}

const quickBoxStyle: CSSProperties = {
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  padding: '7px 10px',
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  flexShrink: 0,
}

const quickHeaderStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: 8,
}

const quickToggleStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 8,
  border: 'none',
  backgroundColor: 'transparent',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 12,
  fontWeight: 600,
  cursor: 'pointer',
  padding: 0,
}

const selectionHintStyle: CSSProperties = {
  fontSize: 11,
  color: 'var(--dsw-alias-brand-primary)',
  whiteSpace: 'nowrap',
}

const quickGroupsStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  paddingTop: 6,
  borderTop: '1px solid var(--dsw-alias-border-l1)',
}

const groupStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 5,
}

const groupLabelStyle: CSSProperties = {
  fontSize: 11,
  color: 'var(--dsw-alias-label-tertiary)',
  fontWeight: 600,
}

const chipsStyle: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: 6,
}

const chipStyle: CSSProperties = {
  padding: '4px 9px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 11.5,
  cursor: 'pointer',
}

const linkBtnStyle: CSSProperties = {
  border: 'none',
  backgroundColor: 'transparent',
  color: 'var(--dsw-alias-brand-primary)',
  fontSize: 11.5,
  cursor: 'pointer',
  padding: 0,
}

const noticeStyle: CSSProperties = {
  padding: '7px 10px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  fontSize: 12,
  color: 'var(--dsw-alias-label-secondary)',
  flexShrink: 0,
}

const errorStyle: CSSProperties = {
  padding: '8px 10px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 40%, transparent)',
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, var(--dsw-alias-bg-layer-1))',
  color: 'var(--dsw-alias-state-error-primary)',
  fontSize: 12,
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: 8,
  flexShrink: 0,
}

const conversationHostStyle: CSSProperties = {
  flex: 1,
  minHeight: 0,
  minWidth: 0,
  display: 'flex',
  flexDirection: 'column',
  overflow: 'hidden',
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
}

const emptyStyle: CSSProperties = {
  flex: 1,
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 12,
  padding: 20,
  textAlign: 'center',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 12.5,
  lineHeight: 1.6,
}

const primaryBtnStyle: CSSProperties = {
  padding: '6px 13px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: 'none',
  backgroundColor: 'var(--dsw-alias-brand-primary)',
  color: 'var(--dsw-alias-label-primary-foreground)',
  fontSize: 12.5,
  fontWeight: 600,
  cursor: 'pointer',
}

const secondaryBtnStyle: CSSProperties = {
  padding: '6px 12px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 12.5,
  fontWeight: 500,
  cursor: 'pointer',
}
