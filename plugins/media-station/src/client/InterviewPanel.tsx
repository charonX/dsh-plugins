import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactElement,
} from 'react'
import type { ArticleDetail, InterviewSession } from '../shared/api.ts'
import { mediaApi } from './api.ts'

export interface InterviewPanelProps {
  readonly t: (key: string, params?: Record<string, unknown>) => string
  readonly mode: 'new' | 'article'
  readonly slug: string | null
  readonly initialTitle?: string
  readonly onClose: () => void
  readonly onArticleReady: (article: ArticleDetail) => void | Promise<void>
  readonly onNotify: (text: string, type?: 'info' | 'error') => void
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function InterviewPanel(props: InterviewPanelProps): ReactElement {
  const [currentSlug, setCurrentSlug] = useState<string | null>(props.mode === 'article' ? props.slug : null)
  const [session, setSession] = useState<InterviewSession | null>(null)
  const [topic, setTopic] = useState(props.mode === 'article' ? (props.initialTitle ?? '') : '')
  const [answer, setAnswer] = useState('')
  const [loading, setLoading] = useState(props.mode === 'article' && props.slug !== null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [busy, setBusy] = useState<'start' | 'send' | 'draft' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const transcriptRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const topicInputRef = useRef<HTMLInputElement>(null)
  const actionRef = useRef<AbortController | null>(null)
  const aliveRef = useRef(true)

  useEffect(() => {
    aliveRef.current = true
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    return () => {
      aliveRef.current = false
      actionRef.current?.abort()
      previous?.focus()
    }
  }, [])

  useEffect(() => {
    if (props.mode !== 'article' || !props.slug) return
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    setLoadFailed(false)
    mediaApi
      .getInterview(props.slug, controller.signal)
      .then((res) => {
        if (!aliveRef.current || controller.signal.aborted) return
        setSession(res.interview)
      })
      .catch((err: unknown) => {
        if (!aliveRef.current || controller.signal.aborted) return
        const text = errorText(err)
        setError(text)
        setLoadFailed(true)
        props.onNotify(text, 'error')
      })
      .finally(() => {
        if (aliveRef.current && !controller.signal.aborted) setLoading(false)
      })
    return () => {
      controller.abort()
    }
  }, [props.mode, props.slug, props.onNotify])

  useEffect(() => {
    const node = transcriptRef.current
    if (node) node.scrollTop = node.scrollHeight
  }, [session?.messages.length, busy])

  useEffect(() => {
    if (loading || loadFailed || session !== null) return
    topicInputRef.current?.focus()
  }, [loading, loadFailed, session])

  const handleClose = (): void => {
    if (answer.trim() !== '' && !window.confirm(props.t('interviewDiscardConfirm'))) return
    actionRef.current?.abort()
    props.onClose()
  }

  const handleStart = async (): Promise<void> => {
    const trimmed = topic.trim()
    if (!trimmed || busy !== null) return
    const controller = new AbortController()
    actionRef.current = controller
    setBusy('start')
    setError(null)
    try {
      const res = currentSlug
        ? await mediaApi.startArticleInterview(currentSlug, trimmed, controller.signal)
        : await mediaApi.startInterview(trimmed, controller.signal)
      if (!aliveRef.current || controller.signal.aborted) return
      setSession(res.interview)
      setCurrentSlug(res.interview.slug)
      await props.onArticleReady(res.article)
      if (!aliveRef.current || controller.signal.aborted) return
      props.onNotify(props.t('interviewStarted'))
    } catch (err) {
      if (!aliveRef.current || controller.signal.aborted) return
      const text = errorText(err)
      setError(text)
      props.onNotify(text, 'error')
    } finally {
      if (actionRef.current === controller) actionRef.current = null
      if (aliveRef.current) setBusy(null)
    }
  }

  const handleSend = async (): Promise<void> => {
    const trimmed = answer.trim()
    if (!trimmed || !currentSlug || !session || busy !== null) return
    const controller = new AbortController()
    actionRef.current = controller
    setBusy('send')
    setError(null)
    try {
      const res = await mediaApi.sendInterviewMessage(currentSlug, trimmed, controller.signal)
      if (!aliveRef.current || controller.signal.aborted) return
      setSession(res.interview)
      setAnswer('')
    } catch (err) {
      if (!aliveRef.current || controller.signal.aborted) return
      const text = errorText(err)
      setError(text)
      props.onNotify(text, 'error')
    } finally {
      if (actionRef.current === controller) actionRef.current = null
      if (aliveRef.current) setBusy(null)
    }
  }

  const handleGenerate = async (): Promise<void> => {
    if (!currentSlug || !session || busy !== null) return
    const controller = new AbortController()
    actionRef.current = controller
    setBusy('draft')
    setError(null)
    try {
      const res = await mediaApi.generateInterviewDraft(currentSlug, controller.signal)
      if (!aliveRef.current || controller.signal.aborted) return
      setSession(res.interview)
      await props.onArticleReady(res.article)
      if (!aliveRef.current || controller.signal.aborted) return
      props.onNotify(props.t('interviewDraftDone'))
    } catch (err) {
      if (!aliveRef.current || controller.signal.aborted) return
      const text = errorText(err)
      setError(text)
      props.onNotify(text, 'error')
    } finally {
      if (actionRef.current === controller) actionRef.current = null
      if (aliveRef.current) setBusy(null)
    }
  }

  const handlePanelKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault()
      handleClose()
      return
    }
    if (event.key !== 'Tab') return
    const panel = panelRef.current
    if (!panel) return
    const focusable = Array.from(
      panel.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), a[href]',
      ),
    ).filter((node) => node.tabIndex !== -1)
    if (focusable.length === 0) return
    const first = focusable[0]!
    const last = focusable[focusable.length - 1]!
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
  }

  const rounds = session?.messages.filter((item) => item.role === 'user').length ?? 0
  const subtitle = session?.title ?? props.initialTitle ?? props.t('interviewSubtitle')

  return (
    <div style={overlayStyle}>
      <div
        ref={panelRef}
        style={panelStyle}
        role="dialog"
        aria-modal="true"
        aria-labelledby="interview-panel-title"
        onKeyDown={handlePanelKeyDown}
      >
        <div style={headerStyle}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
              <span id="interview-panel-title" style={titleStyle}>{props.t('interviewTitle')}</span>
              {session && <span style={roundsBadgeStyle}>{props.t('interviewRounds', { count: rounds })}</span>}
              {session?.status === 'drafted' && <span style={draftedBadgeStyle}>{props.t('interviewDraftDone')}</span>}
            </div>
            <span style={subtitleStyle} title={subtitle}>
              {subtitle}
            </span>
          </div>
          <button type="button" onClick={handleClose} style={closeBtnStyle}>
            {props.t('close')}
          </button>
        </div>

        <div style={bodyStyle}>
          {loading ? (
            <div style={centerHintStyle}>{props.t('interviewLoading')}</div>
          ) : loadFailed ? (
            <div style={startFormStyle}>
              <div style={errorStyle}>{error ?? props.t('interviewLoading')}</div>
              <div style={buttonRowStyle}>
                <button type="button" onClick={handleClose} style={secondaryBtnStyle}>
                  {props.t('close')}
                </button>
              </div>
            </div>
          ) : session === null ? (
            <div style={startFormStyle}>
              <div style={hintBlockStyle}>
                {props.mode === 'article'
                  ? props.t('interviewExistingHint')
                  : props.t('interviewSubtitle')}
              </div>
              <label style={labelStyle}>
                <span>{props.t('interviewTopicLabel')}</span>
                <input
                  ref={topicInputRef}
                  type="text"
                  value={topic}
                  onChange={(event) => setTopic(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') void handleStart()
                  }}
                  placeholder={props.t('interviewTopicPlaceholder')}
                  style={inputStyle}
                />
              </label>
              {error && <div style={errorStyle}>{error}</div>}
              <div style={buttonRowStyle}>
                <button type="button" onClick={handleClose} style={secondaryBtnStyle}>
                  {props.t('close')}
                </button>
                <button
                  type="button"
                  disabled={busy !== null || topic.trim() === ''}
                  onClick={() => void handleStart()}
                  style={primaryBtnStyle}
                >
                  {busy === 'start' ? props.t('interviewStarting') : props.t('interviewStart')}
                </button>
              </div>
            </div>
          ) : (
            <>
              <div ref={transcriptRef} style={transcriptStyle}>
                {session.messages.map((item) => (
                  <div
                    key={item.id}
                    style={item.role === 'user' ? authorMessageStyle : interviewerMessageStyle}
                  >
                    <div style={messageMetaStyle}>
                      <span style={messageRoleStyle}>
                        {item.role === 'user' ? `R${item.round ?? '?'}` : props.t('interviewInterviewer')}
                      </span>
                      {item.role === 'assistant' && item.model && (
                        <span style={modelStyle}>{item.model}</span>
                      )}
                    </div>
                    <div style={messageBodyStyle}>{item.content}</div>
                  </div>
                ))}
                {busy === 'send' && (
                  <div style={pendingStyle}>{props.t('interviewSending')}</div>
                )}
                {busy === 'draft' && (
                  <div style={pendingStyle}>{props.t('interviewGenerating')}</div>
                )}
              </div>

              {error && <div style={errorStyle}>{error}</div>}

              <div style={composerStyle}>
                <textarea
                  autoFocus
                  aria-label={props.t('interviewAnswerLabel')}
                  value={answer}
                  onChange={(event) => setAnswer(event.target.value)}
                  onKeyDown={(event) => {
                    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                      event.preventDefault()
                      void handleSend()
                    }
                  }}
                  placeholder={props.t('interviewPlaceholder')}
                  style={textareaStyle}
                  rows={3}
                  disabled={busy !== null}
                />
                <div style={actionRowStyle}>
                  <span style={hintStyle}>{props.t('interviewDraftHint')}</span>
                  <div style={buttonRowStyle}>
                    <button
                      type="button"
                      disabled={busy !== null || answer.trim() === ''}
                      onClick={() => void handleSend()}
                      style={secondaryBtnStyle}
                    >
                      {busy === 'send' ? props.t('interviewSending') : props.t('interviewSend')}
                    </button>
                    <button
                      type="button"
                      disabled={busy !== null || rounds === 0}
                      onClick={() => void handleGenerate()}
                      style={primaryBtnStyle}
                    >
                      {busy === 'draft' ? props.t('interviewGenerating') : props.t('interviewGenerateDraft')}
                    </button>
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

const overlayStyle: CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: 9000,
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-bg-layer-1) 70%, transparent)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 20,
}

const panelStyle: CSSProperties = {
  width: 'min(760px, 96vw)',
  height: 'min(86vh, 860px)',
  display: 'flex',
  flexDirection: 'column',
  borderRadius: 'var(--dsw-radius-lg)',
  border: '1px solid var(--dsw-alias-border-l3)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  boxShadow: 'var(--dsw-elevation-overlay)',
  overflow: 'hidden',
}

const headerStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'flex-start',
  gap: 12,
  padding: '14px 18px',
  borderBottom: '1px solid var(--dsw-alias-border-l2)',
}

const titleStyle: CSSProperties = {
  fontSize: 14,
  fontWeight: 600,
  color: 'var(--dsw-alias-label-primary)',
}

const subtitleStyle: CSSProperties = {
  fontSize: 12,
  color: 'var(--dsw-alias-label-secondary)',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  maxWidth: 560,
}

const roundsBadgeStyle: CSSProperties = {
  fontSize: 11,
  padding: '1px 7px',
  borderRadius: 999,
  backgroundColor: 'var(--dsw-alias-bg-layer-3)',
  color: 'var(--dsw-alias-label-secondary)',
}

const draftedBadgeStyle: CSSProperties = {
  fontSize: 11,
  padding: '1px 7px',
  borderRadius: 999,
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 12%, var(--dsw-alias-bg-layer-2))',
  color: 'var(--dsw-alias-state-success-primary)',
}

const closeBtnStyle: CSSProperties = {
  padding: '4px 9px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 12,
  cursor: 'pointer',
  flexShrink: 0,
}

const bodyStyle: CSSProperties = {
  flex: 1,
  minHeight: 0,
  display: 'flex',
  flexDirection: 'column',
  padding: 18,
  gap: 12,
}

const centerHintStyle: CSSProperties = {
  flex: 1,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  fontSize: 12,
  color: 'var(--dsw-alias-label-tertiary)',
}

const startFormStyle: CSSProperties = {
  width: '100%',
  maxWidth: 560,
  margin: '0 auto',
  display: 'flex',
  flexDirection: 'column',
  gap: 14,
  paddingTop: 20,
}

const hintBlockStyle: CSSProperties = {
  padding: 12,
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  fontSize: 12,
  lineHeight: 1.7,
  color: 'var(--dsw-alias-label-secondary)',
}

const labelStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  fontSize: 12,
  color: 'var(--dsw-alias-label-secondary)',
}

const inputStyle: CSSProperties = {
  padding: '8px 10px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 13,
  outline: 'none',
  fontFamily: 'inherit',
}

const transcriptStyle: CSSProperties = {
  flex: 1,
  minHeight: 0,
  overflowY: 'auto',
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  padding: '4px 2px',
}

const interviewerMessageStyle: CSSProperties = {
  alignSelf: 'flex-start',
  maxWidth: '88%',
  padding: '10px 12px',
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
}

const authorMessageStyle: CSSProperties = {
  alignSelf: 'flex-end',
  maxWidth: '88%',
  padding: '10px 12px',
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid color-mix(in srgb, var(--dsw-alias-state-success-primary) 30%, var(--dsw-alias-border-l2))',
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 8%, var(--dsw-alias-bg-layer-1))',
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
}

const messageMetaStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: 12,
}

const messageRoleStyle: CSSProperties = {
  fontSize: 11,
  fontWeight: 600,
  color: 'var(--dsw-alias-label-secondary)',
}

const modelStyle: CSSProperties = {
  fontSize: 10,
  color: 'var(--dsw-alias-label-tertiary)',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
}

const messageBodyStyle: CSSProperties = {
  fontSize: 13,
  lineHeight: 1.75,
  color: 'var(--dsw-alias-label-primary)',
  whiteSpace: 'pre-wrap',
  wordBreak: 'break-word',
}

const pendingStyle: CSSProperties = {
  fontSize: 12,
  color: 'var(--dsw-alias-label-tertiary)',
  padding: '4px 2px',
}

const composerStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  borderTop: '1px solid var(--dsw-alias-border-l2)',
  paddingTop: 12,
}

const textareaStyle: CSSProperties = {
  width: '100%',
  resize: 'vertical',
  minHeight: 76,
  padding: '8px 10px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 13,
  lineHeight: 1.7,
  fontFamily: 'inherit',
  outline: 'none',
  boxSizing: 'border-box',
}

const actionRowStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'flex-end',
  gap: 12,
}

const hintStyle: CSSProperties = {
  fontSize: 11,
  lineHeight: 1.5,
  color: 'var(--dsw-alias-label-tertiary)',
}

const buttonRowStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'flex-end',
  gap: 8,
  flexShrink: 0,
}

const primaryBtnStyle: CSSProperties = {
  padding: '7px 14px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: 'none',
  backgroundColor: 'var(--dsw-alias-state-success-primary)',
  color: 'var(--dsw-alias-label-primary-foreground)',
  fontSize: 12,
  fontWeight: 500,
  cursor: 'pointer',
}

const secondaryBtnStyle: CSSProperties = {
  padding: '7px 14px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 12,
  cursor: 'pointer',
}

const errorStyle: CSSProperties = {
  fontSize: 12,
  lineHeight: 1.6,
  color: 'var(--dsw-alias-state-error-primary)',
}
