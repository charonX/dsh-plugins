import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactElement,
} from 'react'
import type { ArticleDetail, TopicDetail, TopicStatus, TopicSummary } from '../shared/api.ts'
import { filterTopics, formatShortTimestamp, shortDraftsDirLabel } from '../shared/layoutHelpers.ts'
import { IconArchive, IconFile, IconPlus, IconRefresh, IconSearch, IconTarget } from './Icons.tsx'
import { mediaApi } from './api.ts'
import type { Translate } from './locales.ts'

const STATUS_ORDER: readonly TopicStatus[] = ['candidate', 'planned', 'drafted', 'archived']

const STATUS_LABEL_KEY: Record<TopicStatus, string> = {
  candidate: 'topicsStatusCandidate',
  planned: 'topicsStatusPlanned',
  drafted: 'topicsStatusDrafted',
  archived: 'topicsStatusArchived',
}

interface TopicForm {
  readonly title: string
  readonly status: TopicStatus
  readonly source: string
  readonly angle: string
  readonly audience: string
  readonly tags: string
  readonly body: string
}

function emptyForm(): TopicForm {
  return { title: '', status: 'candidate', source: '', angle: '', audience: '', tags: '', body: '' }
}

function formFromDetail(detail: TopicDetail): TopicForm {
  return {
    title: detail.title,
    status: detail.status,
    source: detail.source,
    angle: detail.angle,
    audience: detail.audience,
    tags: detail.tags.join(', '),
    body: detail.body,
  }
}

function sameForm(a: TopicForm, b: TopicForm): boolean {
  return a.title === b.title
    && a.status === b.status
    && a.source === b.source
    && a.angle === b.angle
    && a.audience === b.audience
    && a.tags === b.tags
    && a.body === b.body
}

function splitTags(raw: string): string[] {
  return raw
    .split(/[,，]/)
    .map((tag) => tag.trim())
    .filter((tag) => tag !== '')
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function statusPillStyle(status: TopicStatus): CSSProperties {
  if (status === 'drafted') {
    return {
      ...statusTagBaseStyle,
      color: 'var(--dsw-alias-state-success-primary)',
      borderColor: 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 35%, transparent)',
      backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 12%, transparent)',
    }
  }
  if (status === 'planned') {
    return {
      ...statusTagBaseStyle,
      color: 'var(--dsw-alias-brand-primary)',
      borderColor: 'color-mix(in srgb, var(--dsw-alias-brand-primary) 35%, transparent)',
      backgroundColor: 'color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent)',
    }
  }
  if (status === 'archived') {
    return {
      ...statusTagBaseStyle,
      color: 'var(--dsw-alias-label-tertiary)',
      borderColor: 'var(--dsw-alias-border-l2)',
      backgroundColor: 'var(--dsw-alias-bg-layer-2)',
    }
  }
  return {
    ...statusTagBaseStyle,
    color: 'var(--dsw-alias-state-warn-primary)',
    borderColor: 'color-mix(in srgb, var(--dsw-alias-state-warn-primary) 35%, transparent)',
    backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-warn-primary) 12%, transparent)',
  }
}

export interface TopicBoardProps {
  readonly active: boolean
  readonly topicsDir: string | null
  readonly onOpenArticle: (slug: string) => Promise<void> | void
  readonly onPromoted: (article: ArticleDetail) => Promise<void> | void
  readonly onNotify: (text: string, type?: 'info' | 'error') => void
  readonly t: Translate
}

export function TopicBoard(props: TopicBoardProps): ReactElement {
  const { active, t, onNotify, onOpenArticle, onPromoted } = props
  const [topics, setTopics] = useState<TopicSummary[]>([])
  const [filter, setFilter] = useState('')
  const [loading, setLoading] = useState(true)
  const [detail, setDetail] = useState<TopicDetail | null>(null)
  const [creating, setCreating] = useState(false)
  const [form, setForm] = useState<TopicForm | null>(null)
  const [baseForm, setBaseForm] = useState<TopicForm | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const aliveRef = useRef(true)
  const loadSeqRef = useRef(0)
  const didMountRefreshRef = useRef(false)

  const dirty = form !== null && baseForm !== null && !sameForm(form, baseForm)

  const refresh = useCallback(async (): Promise<void> => {
    try {
      const res = await mediaApi.listTopics()
      if (!aliveRef.current) return
      setTopics(res.topics)
    } catch (error) {
      if (aliveRef.current) onNotify(errorText(error), 'error')
    }
  }, [onNotify])

  useEffect(() => {
    aliveRef.current = true
    setLoading(true)
    void refresh().finally(() => {
      if (aliveRef.current) setLoading(false)
    })
    return () => {
      aliveRef.current = false
      loadSeqRef.current += 1
    }
  }, [refresh])

  useEffect(() => {
    if (!active) return
    if (!didMountRefreshRef.current) {
      didMountRefreshRef.current = true
      return
    }
    void refresh()
  }, [active, refresh])

  const updateForm = useCallback((patch: Partial<TopicForm>): void => {
    setForm((prev) => (prev === null ? prev : { ...prev, ...patch }))
  }, [])

  const loadTopic = useCallback(async (id: string): Promise<void> => {
    if (dirty && !window.confirm(t('topicsDiscardConfirm'))) return
    const seq = ++loadSeqRef.current
    setBusy('load')
    try {
      const next = await mediaApi.getTopic(id)
      if (!aliveRef.current || seq !== loadSeqRef.current) return
      const nextForm = formFromDetail(next)
      setDetail(next)
      setForm(nextForm)
      setBaseForm(nextForm)
      setCreating(false)
    } catch (error) {
      if (aliveRef.current) onNotify(errorText(error), 'error')
    } finally {
      if (aliveRef.current && seq === loadSeqRef.current) setBusy(null)
    }
  }, [dirty, t, onNotify])

  const beginCreate = useCallback((): void => {
    if (dirty && !window.confirm(t('topicsDiscardConfirm'))) return
    loadSeqRef.current += 1
    const nextForm = emptyForm()
    setDetail(null)
    setForm(nextForm)
    setBaseForm(nextForm)
    setCreating(true)
  }, [dirty, t])

  const save = useCallback(async (): Promise<TopicDetail | null> => {
    if (form === null) return null
    const title = form.title.trim()
    if (title === '') {
      onNotify(t('topicsTitleRequired'), 'error')
      return null
    }
    const wasCreating = creating || detail === null
    const payload = {
      title,
      status: form.status,
      source: form.source.trim(),
      angle: form.angle.trim(),
      audience: form.audience.trim(),
      tags: splitTags(form.tags),
      body: form.body,
    }
    setBusy('save')
    try {
      const saved = wasCreating
        ? await mediaApi.createTopic(payload)
        : await mediaApi.updateTopic(detail.id, payload)
      if (!aliveRef.current) return null
      const nextForm = formFromDetail(saved)
      setDetail(saved)
      setForm(nextForm)
      setBaseForm(nextForm)
      setCreating(false)
      await refresh()
      onNotify(t(wasCreating ? 'topicsCreatedNotice' : 'topicsSavedNotice', { title: saved.title }))
      return saved
    } catch (error) {
      if (aliveRef.current) onNotify(errorText(error), 'error')
      return null
    } finally {
      if (aliveRef.current) setBusy(null)
    }
  }, [form, creating, detail, refresh, onNotify, t])

  const promote = useCallback(async (): Promise<void> => {
    if (creating) {
      onNotify(t('topicsSaveBeforePromote'), 'error')
      return
    }
    if (detail === null) return
    if (dirty) {
      const saved = await save()
      if (saved === null) return
    }
    setBusy('promote')
    try {
      const res = await mediaApi.promoteTopic(detail.id)
      if (!aliveRef.current) return
      const nextForm = formFromDetail(res.topic)
      setDetail(res.topic)
      setForm(nextForm)
      setBaseForm(nextForm)
      await refresh()
      onNotify(t('topicsPromotedNotice', { title: res.topic.title }))
      await onPromoted(res.article)
    } catch (error) {
      if (aliveRef.current) onNotify(errorText(error), 'error')
    } finally {
      if (aliveRef.current) setBusy(null)
    }
  }, [creating, detail, dirty, save, refresh, onNotify, t, onPromoted])

  const archive = useCallback(async (): Promise<void> => {
    if (detail === null) return
    if (dirty && !window.confirm(t('topicsDiscardConfirm'))) return
    setBusy('archive')
    try {
      const updated = await mediaApi.updateTopic(detail.id, { status: 'archived' })
      if (!aliveRef.current) return
      const nextForm = formFromDetail(updated)
      setDetail(updated)
      setForm(nextForm)
      setBaseForm(nextForm)
      await refresh()
      onNotify(t('topicsArchivedNotice'))
    } catch (error) {
      if (aliveRef.current) onNotify(errorText(error), 'error')
    } finally {
      if (aliveRef.current) setBusy(null)
    }
  }, [detail, dirty, refresh, onNotify, t])

  const remove = useCallback(async (): Promise<void> => {
    if (detail === null) return
    if (!window.confirm(t('topicsDeleteConfirm'))) return
    setBusy('delete')
    try {
      await mediaApi.deleteTopic(detail.id)
      if (!aliveRef.current) return
      loadSeqRef.current += 1
      setDetail(null)
      setForm(null)
      setBaseForm(null)
      setCreating(false)
      await refresh()
      onNotify(t('topicsDeletedNotice'))
    } catch (error) {
      if (aliveRef.current) onNotify(errorText(error), 'error')
    } finally {
      if (aliveRef.current) setBusy(null)
    }
  }, [detail, refresh, onNotify, t])

  const filtered = useMemo(() => filterTopics(topics, filter), [topics, filter])
  const hasFilter = filter.trim() !== ''
  const countLabel = hasFilter
    ? t('topicsFiltered', { shown: filtered.length, total: topics.length })
    : t('topicsTotal', { count: topics.length })

  if (loading) {
    return <div style={centerMessageStyle}>{t('topicsLoading')}</div>
  }

  return (
    <div style={rootStyle}>
      <div style={toolbarStyle}>
        <div style={toolbarLeftStyle}>
          <div style={searchWrapStyle}>
            <span style={searchIconStyle}>
              <IconSearch size={13} />
            </span>
            <input
              type="text"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder={t('topicsFilterPlaceholder')}
              style={searchInputStyle}
            />
          </div>
          {props.topicsDir !== null && (
            <span style={pathHintStyle} title={props.topicsDir}>
              {shortDraftsDirLabel(props.topicsDir)}
            </span>
          )}
          <span style={countBadgeStyle}>{countLabel}</span>
        </div>
        <div style={toolbarActionsStyle}>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void refresh()}
            style={docBtnStyle}
          >
            <IconRefresh size={12} />
            <span>{t('topicsRefresh')}</span>
          </button>
          <button
            type="button"
            disabled={busy !== null}
            onClick={beginCreate}
            style={primaryBtnStyle}
          >
            <IconPlus size={13} />
            <span>{t('topicsNew')}</span>
          </button>
        </div>
      </div>

      <div style={bodyStyle}>
        <div style={listPaneStyle}>
          {filtered.length === 0 ? (
            <div style={emptyHintStyle}>
              {topics.length === 0 ? t('topicsEmpty') : t('topicsEmptyFiltered')}
            </div>
          ) : (
            <div style={listStackStyle}>
              {filtered.map((topic) => {
                const active = detail?.id === topic.id && !creating
                return (
                  <div
                    key={topic.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => void loadTopic(topic.id)}
                    onKeyDown={(e) => {
                      if (e.target !== e.currentTarget) return
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        void loadTopic(topic.id)
                      }
                    }}
                    style={{ ...cardStyle, ...(active ? cardActiveStyle : {}) }}
                  >
                    <div style={cardTopRowStyle}>
                      <span style={statusPillStyle(topic.status)}>
                        {t(STATUS_LABEL_KEY[topic.status])}
                      </span>
                      {topic.articleSlug !== null && (
                        <span style={linkedBadgeStyle} title={topic.articleSlug}>
                          {t('topicsArticleLinked', { slug: topic.articleSlug })}
                        </span>
                      )}
                    </div>
                    <div style={cardTitleStyle}>{topic.title}</div>
                    {topic.angle !== '' && (
                      <div style={cardAngleStyle}>
                        <span style={cardAngleLabelStyle}>{t('topicsAngle')}</span>
                        <span>{topic.angle}</span>
                      </div>
                    )}
                    {topic.excerpt !== '' && <div style={cardExcerptStyle}>{topic.excerpt}</div>}
                    <div style={cardMetaRowStyle}>
                      {topic.source !== '' && (
                        <span style={sourceTextStyle} title={topic.source}>
                          {t('topicsSource')}：{topic.source}
                        </span>
                      )}
                      <span style={timeStyle}>{formatShortTimestamp(topic.updatedAt)}</span>
                    </div>
                    {topic.tags.length > 0 && (
                      <div style={tagRowStyle}>
                        {topic.tags.map((tag) => (
                          <span key={tag} style={tagStyle}>{tag}</span>
                        ))}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>

        <div style={detailPaneStyle}>
          {form === null ? (
            <div style={detailEmptyStyle}>
              <IconTarget size={18} />
              <span>{t('topicsSelectHint')}</span>
            </div>
          ) : (
            <>
              <div style={detailHeaderStyle}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                  <span style={detailTitleStyle}>
                    {creating ? t('topicsCreateTitle') : (detail?.title ?? '')}
                  </span>
                  {creating || dirty
                    ? <span style={unsavedBadgeStyle}>{t('topicsUnsavedBadge')}</span>
                    : <span style={savedBadgeStyle}>{t('topicsSavedBadge')}</span>}
                </div>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void save()}
                  style={primaryBtnStyle}
                >
                  {busy === 'save' ? t('topicsSaving') : t('topicsSave')}
                </button>
              </div>

              <div style={formScrollStyle}>
                <label style={fieldStyle}>
                  <span style={fieldLabelStyle}>{t('topicsTitle')}</span>
                  <input
                    type="text"
                    value={form.title}
                    onChange={(e) => updateForm({ title: e.target.value })}
                    placeholder={t('topicsTitlePlaceholder')}
                    style={inputStyle}
                  />
                </label>

                <div style={fieldRowStyle}>
                  <label style={{ ...fieldStyle, flex: '0 0 140px' }}>
                    <span style={fieldLabelStyle}>{t('topicsStatus')}</span>
                    <select
                      value={form.status}
                      onChange={(e) => updateForm({ status: e.target.value as TopicStatus })}
                      style={inputStyle}
                    >
                      {STATUS_ORDER.map((status) => (
                        <option key={status} value={status}>{t(STATUS_LABEL_KEY[status])}</option>
                      ))}
                    </select>
                  </label>
                  <label style={{ ...fieldStyle, flex: 1, minWidth: 0 }}>
                    <span style={fieldLabelStyle}>{t('topicsSource')}</span>
                    <input
                      type="text"
                      value={form.source}
                      onChange={(e) => updateForm({ source: e.target.value })}
                      placeholder={t('topicsSourcePlaceholder')}
                      style={inputStyle}
                    />
                  </label>
                </div>

                <label style={fieldStyle}>
                  <span style={fieldLabelStyle}>{t('topicsAngle')}</span>
                  <input
                    type="text"
                    value={form.angle}
                    onChange={(e) => updateForm({ angle: e.target.value })}
                    placeholder={t('topicsAnglePlaceholder')}
                    style={inputStyle}
                  />
                </label>

                <label style={fieldStyle}>
                  <span style={fieldLabelStyle}>{t('topicsAudience')}</span>
                  <input
                    type="text"
                    value={form.audience}
                    onChange={(e) => updateForm({ audience: e.target.value })}
                    placeholder={t('topicsAudiencePlaceholder')}
                    style={inputStyle}
                  />
                </label>

                <label style={fieldStyle}>
                  <span style={fieldLabelStyle}>{t('topicsTags')}</span>
                  <input
                    type="text"
                    value={form.tags}
                    onChange={(e) => updateForm({ tags: e.target.value })}
                    placeholder={t('topicsTagsPlaceholder')}
                    style={inputStyle}
                  />
                </label>

                <label style={fieldStyle}>
                  <span style={fieldLabelStyle}>{t('topicsBody')}</span>
                  <textarea
                    value={form.body}
                    onChange={(e) => updateForm({ body: e.target.value })}
                    placeholder={t('topicsBodyPlaceholder')}
                    rows={10}
                    style={bodyInputStyle}
                  />
                </label>

                <div style={actionRowStyle}>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => void promote()}
                      style={primaryBtnStyle}
                    >
                      <IconFile size={12} />
                      <span>{busy === 'promote' ? t('topicsPromoting') : t('topicsPromote')}</span>
                    </button>
                    {detail?.articleSlug != null && (
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => void onOpenArticle(detail.articleSlug!)}
                        style={docBtnStyle}
                      >
                        {t('topicsOpenArticle')}
                      </button>
                    )}
                  </div>
                  {!creating && detail !== null && (
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        disabled={busy !== null || detail.status === 'archived'}
                        onClick={() => void archive()}
                        style={docBtnStyle}
                      >
                        <IconArchive size={12} />
                        <span>{t('topicsArchive')}</span>
                      </button>
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => void remove()}
                        style={dangerBtnStyle}
                      >
                        {t('topicsDelete')}
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

const statusTagBaseStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  padding: '1px 7px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  fontSize: 11,
  fontWeight: 600,
  whiteSpace: 'nowrap',
}

const rootStyle: CSSProperties = {
  flex: 1,
  display: 'flex',
  flexDirection: 'column',
  minHeight: 0,
  minWidth: 0,
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
}

const toolbarStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: 12,
  padding: '10px 18px',
  borderBottom: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  flexShrink: 0,
  flexWrap: 'wrap',
}

const toolbarLeftStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 10,
  minWidth: 0,
  flexWrap: 'wrap',
}

const toolbarActionsStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  flexShrink: 0,
}

const searchWrapStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  padding: '5px 9px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  minWidth: 220,
}

const searchIconStyle: CSSProperties = {
  color: 'var(--dsw-alias-label-tertiary)',
  display: 'inline-flex',
  flexShrink: 0,
}

const searchInputStyle: CSSProperties = {
  border: 'none',
  outline: 'none',
  background: 'transparent',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 12,
  width: '100%',
  minWidth: 0,
}

const pathHintStyle: CSSProperties = {
  fontSize: 11,
  color: 'var(--dsw-alias-label-tertiary)',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  maxWidth: 260,
}

const countBadgeStyle: CSSProperties = {
  padding: '2px 7px',
  borderRadius: 'var(--dsw-radius-sm)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  border: '1px solid var(--dsw-alias-border-l2)',
  fontSize: 11,
  color: 'var(--dsw-alias-label-secondary)',
  whiteSpace: 'nowrap',
}

const docBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  padding: '4px 9px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 11,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const primaryBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  padding: '4px 9px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: 'none',
  backgroundColor: 'var(--dsw-alias-state-success-primary)',
  color: 'var(--dsw-alias-label-primary-foreground)',
  fontSize: 11,
  fontWeight: 600,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const dangerBtnStyle: CSSProperties = {
  ...docBtnStyle,
  color: 'var(--dsw-alias-state-error-primary)',
  borderColor: 'color-mix(in srgb, var(--dsw-alias-state-error-primary) 35%, transparent)',
}

const bodyStyle: CSSProperties = {
  flex: 1,
  display: 'flex',
  minHeight: 0,
  minWidth: 0,
  overflow: 'hidden',
}

const listPaneStyle: CSSProperties = {
  flex: '0 0 38%',
  minWidth: 280,
  maxWidth: 520,
  overflowY: 'auto',
  padding: 14,
  borderRight: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
}

const listStackStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
}

const emptyHintStyle: CSSProperties = {
  padding: '28px 16px',
  fontSize: 12,
  lineHeight: 1.6,
  color: 'var(--dsw-alias-label-tertiary)',
  textAlign: 'center',
}

const cardStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  padding: '10px 12px',
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  cursor: 'pointer',
}

const cardActiveStyle: CSSProperties = {
  borderColor: 'var(--dsw-alias-brand-primary)',
  boxShadow: 'var(--dsw-elevation-panel)',
}

const cardTopRowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  flexWrap: 'wrap',
  minWidth: 0,
}

const linkedBadgeStyle: CSSProperties = {
  padding: '1px 7px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 10,
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  maxWidth: 190,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}

const cardTitleStyle: CSSProperties = {
  fontSize: 13,
  fontWeight: 600,
  color: 'var(--dsw-alias-label-primary)',
  lineHeight: 1.4,
  wordBreak: 'break-word',
}

const cardExcerptStyle: CSSProperties = {
  fontSize: 12,
  color: 'var(--dsw-alias-label-secondary)',
  lineHeight: 1.55,
  display: '-webkit-box',
  WebkitLineClamp: 2,
  WebkitBoxOrient: 'vertical',
  overflow: 'hidden',
}

const cardAngleStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'baseline',
  gap: 5,
  fontSize: 11,
  lineHeight: 1.5,
  color: 'var(--dsw-alias-label-secondary)',
  wordBreak: 'break-word',
}

const cardAngleLabelStyle: CSSProperties = {
  flexShrink: 0,
  fontSize: 10,
  color: 'var(--dsw-alias-label-tertiary)',
  fontWeight: 600,
}

const cardMetaRowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  minWidth: 0,
}

const sourceTextStyle: CSSProperties = {
  fontSize: 11,
  color: 'var(--dsw-alias-label-tertiary)',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  minWidth: 0,
}

const timeStyle: CSSProperties = {
  fontSize: 10,
  color: 'var(--dsw-alias-label-tertiary)',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  whiteSpace: 'nowrap',
  flexShrink: 0,
}

const tagRowStyle: CSSProperties = {
  display: 'flex',
  gap: 5,
  flexWrap: 'wrap',
}

const tagStyle: CSSProperties = {
  padding: '1px 6px',
  borderRadius: 'var(--dsw-radius-sm)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  border: '1px solid var(--dsw-alias-border-l1)',
  fontSize: 10,
  color: 'var(--dsw-alias-label-secondary)',
}

const detailPaneStyle: CSSProperties = {
  flex: 1,
  display: 'flex',
  flexDirection: 'column',
  minWidth: 0,
  minHeight: 0,
}

const detailEmptyStyle: CSSProperties = {
  flex: 1,
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 10,
  fontSize: 12,
  color: 'var(--dsw-alias-label-tertiary)',
  textAlign: 'center',
  padding: 24,
}

const detailHeaderStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: 10,
  padding: '9px 18px',
  borderBottom: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  flexShrink: 0,
}

const detailTitleStyle: CSSProperties = {
  fontSize: 13,
  fontWeight: 600,
  color: 'var(--dsw-alias-label-primary)',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  minWidth: 0,
}

const savedBadgeStyle: CSSProperties = {
  padding: '2px 7px',
  borderRadius: 'var(--dsw-radius-sm)',
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 14%, transparent)',
  color: 'var(--dsw-alias-state-success-primary)',
  fontSize: 11,
  fontWeight: 600,
  whiteSpace: 'nowrap',
}

const unsavedBadgeStyle: CSSProperties = {
  padding: '2px 7px',
  borderRadius: 'var(--dsw-radius-sm)',
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-warn-primary) 16%, transparent)',
  color: 'var(--dsw-alias-state-warn-primary)',
  fontSize: 11,
  fontWeight: 600,
  whiteSpace: 'nowrap',
}

const formScrollStyle: CSSProperties = {
  flex: 1,
  overflowY: 'auto',
  padding: '16px 18px',
  display: 'flex',
  flexDirection: 'column',
  gap: 14,
  minHeight: 0,
}

const fieldStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 5,
  minWidth: 0,
}

const fieldRowStyle: CSSProperties = {
  display: 'flex',
  gap: 12,
  minWidth: 0,
  flexWrap: 'wrap',
}

const fieldLabelStyle: CSSProperties = {
  fontSize: 11,
  color: 'var(--dsw-alias-label-secondary)',
  fontWeight: 600,
}

const inputStyle: CSSProperties = {
  width: '100%',
  boxSizing: 'border-box',
  padding: '6px 8px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 12,
  outline: 'none',
}

const bodyInputStyle: CSSProperties = {
  ...inputStyle,
  minHeight: 190,
  resize: 'vertical',
  lineHeight: 1.6,
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
}

const actionRowStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: 12,
  flexWrap: 'wrap',
  paddingTop: 4,
}

const centerMessageStyle: CSSProperties = {
  flex: 1,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 24,
  color: 'var(--dsw-alias-label-tertiary)',
  fontSize: 13,
}
