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
import type { ArticleSessionInfo, DbsSkillInfo } from '../shared/api.ts'
import { buildPrompt } from '../shared/sessionPrompt.ts'
import { mediaApi } from './api.ts'
import type { SelectionRange } from './DraftEditor.tsx'
import type { MediaStationSessionClient } from './sessionClient.ts'
import type { Translate } from './locales.ts'
import type {} from './SessionConversation.tsx'

export interface SessionQuickRequest {
  readonly id: number
  readonly skillId: string
  readonly topic?: string
}

export interface SessionPaneProps {
  readonly slug: string | null
  readonly title: string | null
  readonly skills: readonly DbsSkillInfo[]
  readonly selection: SelectionRange | null
  readonly onClearSelection: () => void
  readonly pendingRequest: SessionQuickRequest | null
  readonly onPendingConsumed: () => void
  readonly onArticleSynced: (detail: import('../shared/api.ts').ArticleDetail) => void
  readonly onNotify: (text: string, type?: 'info' | 'error') => void
  readonly reloadKey?: number
  readonly sessionClient: MediaStationSessionClient
  readonly SessionProvider: SessionProviderComponent
  readonly t: Translate
  readonly renderSlot: PropsRenderSlots<'media-station.conversation'>['renderSlot']
}

interface EnsuredSession {
  readonly reference: SessionReference
  readonly info: ArticleSessionInfo
}

const STAGE_ORDER = [
  { stage: 'polish', labelKey: 'sessionStagePolish' },
  { stage: 'check', labelKey: 'sessionStageCheck' },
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
  const [info, setInfo] = useState<ArticleSessionInfo | null>(null)
  const infoRef = useRef<ArticleSessionInfo | null>(null)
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
  const slugRef = useRef(props.slug)
  const onArticleSyncedRef = useRef(props.onArticleSynced)
  const tRef = useRef(props.t)
  slugRef.current = props.slug
  onArticleSyncedRef.current = props.onArticleSynced
  tRef.current = props.t

  const setInfoState = useCallback((next: ArticleSessionInfo | null): void => {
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
    if (props.slug === null) {
      setLoading(false)
      return
    }
    setLoading(true)
    void (async () => {
      try {
        const next = await mediaApi.getArticleSession(props.slug!)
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
              await mediaApi.unbindArticleSession(props.slug!)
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
  }, [props.slug, props.sessionClient, props.reloadKey, reloadNonce, releaseReference, replaceReference, setInfoState])

  const ensureSession = useCallback(async (forceNew = false): Promise<EnsuredSession | null> => {
    if (props.slug === null) return null
    if (!forceNew && referenceRef.current !== null && infoRef.current?.sessionId === referenceRef.current.sessionId) {
      return { reference: referenceRef.current, info: infoRef.current }
    }
    if (ensurePromiseRef.current !== null) return await ensurePromiseRef.current
    const seq = loadSeqRef.current
    const task = (async (): Promise<EnsuredSession | null> => {
      setBusy(true)
      setError(null)
      setNotice(null)
      try {
        let current = infoRef.current
        if (forceNew) {
          try {
            await mediaApi.unbindArticleSession(props.slug!)
          } catch {
          }
          releaseReference()
          if (current !== null) current = { ...current, sessionId: null }
        }
        if (current === null) {
          current = await mediaApi.getArticleSession(props.slug!)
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
              await mediaApi.unbindArticleSession(props.slug!)
            } catch {
            }
            current = { ...current, sessionId: null }
          }
        }
        const sessionId = await props.sessionClient.createSession(current.cwd)
        if (!aliveRef.current || seq !== loadSeqRef.current) return null
        const bound = await mediaApi.bindArticleSession(props.slug!, sessionId)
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
  }, [props.slug, props.sessionClient, props.onNotify, releaseReference, replaceReference, setInfoState])

  const session = reference?.binding.session
  const subscribe = useCallback((listener: () => void): (() => void) => {
    if (session === undefined) return () => {}
    return session.subscribe(listener)
  }, [session])
  const getRunning = useCallback((): boolean => session?.getSnapshot().running ?? false, [session])
  const running = useSyncExternalStore(subscribe, getRunning)

  const reconcileNow = useCallback(async (): Promise<void> => {
    const slug = props.slug
    if (slug === null) return
    const seq = loadSeqRef.current
    try {
      const detail = await mediaApi.reconcileArticle(slug)
      if (!aliveRef.current || seq !== loadSeqRef.current || slugRef.current !== slug) return
      onArticleSyncedRef.current(detail)
    } catch {
    }
  }, [props.slug])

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
    const ensured = await ensureSession()
    if (ensured === null) return
    try {
      await props.sessionClient.fillDraft(
        ensured.reference,
        buildPrompt(ensured.info, skillId, props.selection, topic),
      )
    } catch (caught) {
      const text = errorText(caught)
      setError(text)
      props.onNotify(text, 'error')
    }
  }, [ensureSession, props.sessionClient, props.selection, props.onNotify])

  useEffect(() => {
    if (props.pendingRequest === null || props.slug === null) return
    if (lastPendingRef.current === props.pendingRequest.id) return
    if (info === null || loading) return
    lastPendingRef.current = props.pendingRequest.id
    if (error !== null) {
      props.onPendingConsumed()
      return
    }
    void (async () => {
      const ensured = await ensureSession()
      if (ensured === null) {
        props.onPendingConsumed()
        return
      }
      try {
        await props.sessionClient.fillDraft(
          ensured.reference,
          buildPrompt(ensured.info, props.pendingRequest!.skillId, null, props.pendingRequest!.topic),
        )
      } catch (caught) {
        props.onNotify(errorText(caught), 'error')
      } finally {
        props.onPendingConsumed()
      }
    })()
  }, [props.pendingRequest, props.slug, props.sessionClient, info, loading, error, ensureSession, props.onPendingConsumed, props.onNotify])

  const handleNewSession = useCallback(async (): Promise<void> => {
    if (referenceRef.current === null) return
    if (!window.confirm(props.t('sessionNewConfirm'))) return
    await ensureSession(true)
  }, [ensureSession, props.t])

  const handleOpenInMain = useCallback((): void => {
    const current = referenceRef.current
    if (current === null) return
    props.sessionClient.openInMain(current.sessionId)
  }, [props.sessionClient])

  const groups = useMemo(() => STAGE_ORDER.map((entry) => ({
    key: entry.stage,
    labelKey: entry.labelKey,
    skills: props.skills.filter((skill) => skill.stage === entry.stage),
  })), [props.skills])

  const disabled = props.slug === null || loading || busy || error !== null
  const sessionStatus = reference === null
    ? (loading ? props.t('sessionStatusLoading') : props.t('sessionStatusNotStarted'))
    : running ? props.t('sessionStatusRunning') : props.t('sessionStatusIdle')

  return (
    <div style={rootStyle}>
      <style>{SESSION_CONV_HOST_CSS}</style>
      <div style={headerStyle}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: '1 1 160px' }}>
          <span style={titleStyle} title={props.title ?? ''}>{props.title ?? props.t('sessionUntitled')}</span>
          <span style={statusStyle}>{sessionStatus}</span>
        </div>
        <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
          <button type="button" disabled={reference === null} onClick={handleOpenInMain} style={ghostBtnStyle}>
            {props.t('sessionOpenInMain')}
          </button>
          <button
            type="button"
            disabled={reference === null || busy || running}
            onClick={() => void handleNewSession()}
            style={ghostBtnStyle}
          >
            {props.t('sessionNew')}
          </button>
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
            <div style={groupStyle}>
              <span style={groupLabelStyle}>{props.t('sessionStageDraft')}</span>
              <div style={chipsStyle}>
                <button type="button" disabled={disabled} onClick={() => void fillQuick('interview-writing')} style={chipStyle} title={props.t('sessionInterviewHint')}>
                  {props.t('sessionInterviewAction')}
                </button>
              </div>
            </div>
            {groups.map((group) => (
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
        {props.slug === null ? (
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
            <button type="button" disabled={disabled} onClick={() => void ensureSession()} style={primaryBtnStyle}>
              {props.t('sessionStart')}
            </button>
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
  flexWrap: 'wrap',
  gap: 8,
  minWidth: 0,
  flexShrink: 0,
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
  color: 'var(--dsw-alias-label-tertiary)',
  flexShrink: 0,
}

const ghostBtnStyle: CSSProperties = {
  padding: '4px 8px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 11,
  cursor: 'pointer',
}

const quickBoxStyle: CSSProperties = {
  border: '1px solid var(--dsw-alias-border-l2)',
  borderRadius: 'var(--dsw-radius-md)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  padding: 8,
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  flexShrink: 0,
}

const quickHeaderStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  flexWrap: 'wrap',
  gap: 8,
  minWidth: 0,
}

const quickToggleStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 8,
  border: 'none',
  background: 'transparent',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 12,
  fontWeight: 600,
  cursor: 'pointer',
  padding: 0,
}

const selectionHintStyle: CSSProperties = {
  fontSize: 11,
  color: 'var(--dsw-alias-label-secondary)',
}

const linkBtnStyle: CSSProperties = {
  border: 'none',
  background: 'transparent',
  color: 'var(--dsw-alias-state-success-primary)',
  fontSize: 11,
  cursor: 'pointer',
  padding: 0,
  flexShrink: 0,
}

const quickGroupsStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
}

const groupStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
}

const groupLabelStyle: CSSProperties = {
  fontSize: 11,
  color: 'var(--dsw-alias-label-tertiary)',
}

const chipsStyle: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: 5,
}

const chipStyle: CSSProperties = {
  padding: '4px 8px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 11,
  cursor: 'pointer',
  textAlign: 'left',
}

const noticeStyle: CSSProperties = {
  fontSize: 11,
  color: 'var(--dsw-alias-state-warn-primary)',
  lineHeight: 1.6,
  flexShrink: 0,
}

const errorStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'flex-start',
  gap: 8,
  fontSize: 12,
  color: 'var(--dsw-alias-state-error-primary)',
  lineHeight: 1.6,
  flexShrink: 0,
}

const conversationHostStyle: CSSProperties = {
  flex: 1,
  width: '100%',
  maxWidth: '100%',
  minHeight: 0,
  minWidth: 0,
  overflow: 'hidden',
  display: 'flex',
  flexDirection: 'column',
}

const emptyStyle: CSSProperties = {
  flex: 1,
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 10,
  padding: 18,
  textAlign: 'center',
  fontSize: 12,
  lineHeight: 1.8,
  color: 'var(--dsw-alias-label-tertiary)',
}

const primaryBtnStyle: CSSProperties = {
  padding: '7px 14px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: 'none',
  backgroundColor: 'var(--dsw-alias-state-success-primary)',
  color: 'var(--dsw-alias-label-primary-foreground)',
  fontSize: 12,
  cursor: 'pointer',
}
