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
import { formatShortTimestamp } from '../shared/layoutHelpers.ts'
import { filterTopicsByStatus, type TopicStatusFilter } from '../shared/navigation.ts'
import type { NotifyOptions } from './FloatingToast.tsx'
import { IconPlus, IconSearch, IconTarget } from './Icons.tsx'
import { InlineActionMenu } from './InlineActionMenu.tsx'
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
      borderColor: 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 28%, transparent)',
      backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, transparent)',
    }
  }
  if (status === 'planned') {
    return {
      ...statusTagBaseStyle,
      color: 'var(--dsw-alias-brand-primary)',
      borderColor: 'color-mix(in srgb, var(--dsw-alias-brand-primary) 28%, transparent)',
      backgroundColor: 'color-mix(in srgb, var(--dsw-alias-brand-primary) 10%, transparent)',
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
    borderColor: 'color-mix(in srgb, var(--dsw-alias-state-warn-primary) 28%, transparent)',
    backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-warn-primary) 10%, transparent)',
  }
}

export type TopicNotifyOptions = NotifyOptions

export interface TopicBoardProps {
  readonly active: boolean
  readonly createSignal: number
  readonly focusTopicId: string | null
  readonly onFocusTopicConsumed: () => void
  readonly onTopicsCountChange?: (activeCount: number) => void
  readonly onGoKnowledge?: () => void
  readonly onOpenArticle: (slug: string) => Promise<void> | void
  readonly onPromoted: (article: ArticleDetail) => Promise<void> | void
  readonly onNotify: (text: string, type?: 'info' | 'error', options?: TopicNotifyOptions) => void
  readonly t: Translate
}

export function TopicBoard(props: TopicBoardProps): ReactElement {
  const { active, t, onNotify, onOpenArticle, onPromoted, onTopicsCountChange } = props
  const [topics, setTopics] = useState<TopicSummary[]>([])
  const [statusFilter, setStatusFilter] = useState<TopicStatusFilter>('active')
  const [filter, setFilter] = useState('')
  const [loading, setLoading] = useState(true)
  const [detail, setDetail] = useState<TopicDetail | null>(null)
  const [creating, setCreating] = useState(false)
  const [form, setForm] = useState<TopicForm | null>(null)
  const [baseForm, setBaseForm] = useState<TopicForm | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveFailed, setSaveFailed] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)

  const aliveRef = useRef(true)
  const loadSeqRef = useRef(0)
  const didMountRefreshRef = useRef(false)
  const lastCreateSignalRef = useRef(props.createSignal)
  const saveTimerRef = useRef<number | null>(null)
  const savingPromiseRef = useRef<Promise<TopicDetail | null> | null>(null)
  const formRef = useRef<TopicForm | null>(null)
  const baseFormRef = useRef<TopicForm | null>(null)
  const detailRef = useRef<TopicDetail | null>(null)
  const creatingRef = useRef(false)
  const titleInputRef = useRef<HTMLInputElement | null>(null)

  formRef.current = form
  baseFormRef.current = baseForm
  detailRef.current = detail
  creatingRef.current = creating

  const dirty = form !== null && baseForm !== null && !sameForm(form, baseForm)

  const refresh = useCallback(async (): Promise<TopicSummary[]> => {
    try {
      const res = await mediaApi.listTopics()
      if (!aliveRef.current) return []
      setTopics(res.topics)
      onTopicsCountChange?.(res.topics.filter((item) => item.status !== 'archived').length)
      return res.topics
    } catch (error) {
      if (aliveRef.current) onNotify(errorText(error), 'error')
      return []
    }
  }, [onNotify, onTopicsCountChange])

  const persistCurrent = useCallback(async (options?: { requireTitleNotice?: boolean }): Promise<TopicDetail | null> => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current)
      saveTimerRef.current = null
    }
    if (savingPromiseRef.current !== null) {
      await savingPromiseRef.current
    }
    const startSeq = loadSeqRef.current
    const task = (async (): Promise<TopicDetail | null> => {
      let lastSaved: TopicDetail | null = detailRef.current
      for (;;) {
        if (!aliveRef.current || startSeq !== loadSeqRef.current) return lastSaved
        const currentForm = formRef.current
        const currentBase = baseFormRef.current
        const currentDetail = detailRef.current
        const isCreating = creatingRef.current
        if (currentForm === null) return lastSaved
        const title = currentForm.title.trim()
        if (title === '') {
          if (options?.requireTitleNotice) onNotify(t('topicsTitleRequired'), 'error')
          return null
        }
        if (!isCreating && currentDetail !== null && currentBase !== null && sameForm(currentForm, currentBase)) {
          return currentDetail
        }
        const payload = {
          title,
          status: currentForm.status,
          source: currentForm.source.trim(),
          angle: currentForm.angle.trim(),
          audience: currentForm.audience.trim(),
          tags: splitTags(currentForm.tags),
          body: currentForm.body,
        }
        setSaving(true)
        setSaveFailed(false)
        try {
          const saved = isCreating || currentDetail === null
            ? await mediaApi.createTopic(payload)
            : await mediaApi.updateTopic(currentDetail.id, payload)
          lastSaved = saved
          if (!aliveRef.current || startSeq !== loadSeqRef.current) return saved
          const savedForm = formFromDetail(saved)
          detailRef.current = saved
          creatingRef.current = false
          baseFormRef.current = savedForm
          setDetail(saved)
          setCreating(false)
          setBaseForm(savedForm)
          if (formRef.current && sameForm(formRef.current, currentForm)) {
            formRef.current = savedForm
            setForm(savedForm)
            await refresh()
            return saved
          }
          await refresh()
        } catch (error) {
          if (aliveRef.current && startSeq === loadSeqRef.current) {
            setSaveFailed(true)
            onNotify(errorText(error), 'error')
          }
          return null
        } finally {
          if (aliveRef.current) setSaving(false)
        }
      }
    })()
    savingPromiseRef.current = task
    try {
      return await task
    } finally {
      if (savingPromiseRef.current === task) savingPromiseRef.current = null
    }
  }, [onNotify, refresh, t])

  const scheduleAutoSave = useCallback((): void => {
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current)
    saveTimerRef.current = window.setTimeout(() => {
      void persistCurrent()
    }, 650)
  }, [persistCurrent])

  const updateForm = useCallback((patch: Partial<TopicForm>): void => {
    setForm((prev) => {
      if (prev === null) return prev
      const next = { ...prev, ...patch }
      formRef.current = next
      return next
    })
    scheduleAutoSave()
  }, [scheduleAutoSave])

  const loadTopic = useCallback(async (id: string): Promise<void> => {
    if (formRef.current !== null && formRef.current.title.trim() !== '') {
      await persistCurrent()
    }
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
  }, [onNotify, persistCurrent])

  const beginCreate = useCallback(async (): Promise<void> => {
    if (formRef.current !== null && formRef.current.title.trim() !== '') {
      await persistCurrent()
    }
    loadSeqRef.current += 1
    const nextForm = emptyForm()
    setDetail(null)
    setForm(nextForm)
    setBaseForm(nextForm)
    setCreating(true)
    setStatusFilter('active')
    window.setTimeout(() => titleInputRef.current?.focus(), 20)
  }, [persistCurrent])

  useEffect(() => {
    aliveRef.current = true
    setLoading(true)
    void refresh().then((list) => {
      if (!aliveRef.current) return
      const firstActive = list.find((item) => item.status === 'candidate' || item.status === 'planned') ?? list[0]
      if (firstActive && detailRef.current === null && !creatingRef.current) {
        void loadTopic(firstActive.id)
      }
    }).finally(() => {
      if (aliveRef.current) setLoading(false)
    })
    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current)
        saveTimerRef.current = null
      }
      const pendingForm = formRef.current
      const pendingBase = baseFormRef.current
      const pendingDetail = detailRef.current
      const pendingCreating = creatingRef.current
      if (pendingForm !== null && pendingForm.title.trim() !== '') {
        const needsSave = pendingCreating
          || pendingDetail === null
          || pendingBase === null
          || !sameForm(pendingForm, pendingBase)
        if (needsSave) {
          const payload = {
            title: pendingForm.title.trim(),
            status: pendingForm.status,
            source: pendingForm.source.trim(),
            angle: pendingForm.angle.trim(),
            audience: pendingForm.audience.trim(),
            tags: splitTags(pendingForm.tags),
            body: pendingForm.body,
          }
          void (pendingCreating || pendingDetail === null
            ? mediaApi.createTopic(payload)
            : mediaApi.updateTopic(pendingDetail.id, payload)
          ).catch(() => {})
        }
      }
      aliveRef.current = false
      loadSeqRef.current += 1
    }
  }, [refresh, loadTopic])

  useEffect(() => {
    if (!active) return
    if (!didMountRefreshRef.current) {
      didMountRefreshRef.current = true
      return
    }
    void refresh()
  }, [active, refresh])

  useEffect(() => {
    if (props.createSignal === lastCreateSignalRef.current) return
    lastCreateSignalRef.current = props.createSignal
    void beginCreate()
  }, [props.createSignal, beginCreate])

  useEffect(() => {
    if (props.focusTopicId === null) return
    const targetId = props.focusTopicId
    props.onFocusTopicConsumed()
    setStatusFilter('active')
    void refresh().then(() => loadTopic(targetId))
  }, [props, refresh, loadTopic])

  const promote = useCallback(async (): Promise<void> => {
    const saved = await persistCurrent({ requireTitleNotice: true })
    if (saved === null) return
    setBusy('promote')
    try {
      const res = await mediaApi.promoteTopic(saved.id)
      if (!aliveRef.current) return
      const nextForm = formFromDetail(res.topic)
      setDetail(res.topic)
      setForm(nextForm)
      setBaseForm(nextForm)
      setCreating(false)
      await refresh()
      onNotify(t('topicsPromotedNotice', { title: res.topic.title }))
      await onPromoted(res.article)
    } catch (error) {
      if (aliveRef.current) onNotify(errorText(error), 'error')
    } finally {
      if (aliveRef.current) setBusy(null)
    }
  }, [persistCurrent, refresh, onNotify, t, onPromoted])

  const archiveWithUndo = useCallback(async (): Promise<void> => {
    const current = await persistCurrent()
    if (current === null) return
    const prevStatus = current.status
    setBusy('archive')
    try {
      const updated = await mediaApi.updateTopic(current.id, { status: 'archived' })
      if (!aliveRef.current) return
      const nextForm = formFromDetail(updated)
      setDetail(updated)
      setForm(nextForm)
      setBaseForm(nextForm)
      await refresh()
      onNotify(t('topicsArchivedNotice'), 'info', {
        undoLabel: t('undo'),
        onUndo: () => {
          void mediaApi.updateTopic(updated.id, { status: prevStatus }).then(async (restored) => {
            if (!aliveRef.current) return
            if (detailRef.current?.id === restored.id && !creatingRef.current) {
              const restoredForm = formFromDetail(restored)
              detailRef.current = restored
              baseFormRef.current = restoredForm
              formRef.current = restoredForm
              setDetail(restored)
              setForm(restoredForm)
              setBaseForm(restoredForm)
            }
            await refresh()
            onNotify(t('topicsRestoredNotice'))
          }).catch((error) => {
            if (aliveRef.current) onNotify(errorText(error), 'error')
          })
        },
      })
    } catch (error) {
      if (aliveRef.current) onNotify(errorText(error), 'error')
    } finally {
      if (aliveRef.current) setBusy(null)
    }
  }, [persistCurrent, refresh, onNotify, t])

  const restoreTopic = useCallback(async (): Promise<void> => {
    const current = detailRef.current
    if (current === null) return
    setBusy('restore')
    try {
      const updated = await mediaApi.updateTopic(current.id, { status: 'candidate' })
      if (!aliveRef.current) return
      const nextForm = formFromDetail(updated)
      setDetail(updated)
      setForm(nextForm)
      setBaseForm(nextForm)
      await refresh()
      onNotify(t('topicsRestoredNotice'))
    } catch (error) {
      if (aliveRef.current) onNotify(errorText(error), 'error')
    } finally {
      if (aliveRef.current) setBusy(null)
    }
  }, [refresh, onNotify, t])

  const remove = useCallback(async (): Promise<void> => {
    const current = detailRef.current
    if (current === null) return
    setBusy('delete')
    try {
      await mediaApi.deleteTopic(current.id)
      if (!aliveRef.current) return
      loadSeqRef.current += 1
      setDetail(null)
      setForm(null)
      setBaseForm(null)
      setCreating(false)
      const list = await refresh()
      const next = list.find((item) => item.status !== 'archived') ?? list[0]
      if (next) void loadTopic(next.id)
      onNotify(t('topicsDeletedNotice'))
    } catch (error) {
      if (aliveRef.current) onNotify(errorText(error), 'error')
    } finally {
      if (aliveRef.current) setBusy(null)
    }
  }, [refresh, loadTopic, onNotify, t])

  const filtered = useMemo(
    () => filterTopicsByStatus(topics, statusFilter, filter),
    [topics, statusFilter, filter],
  )

  if (loading) {
    return <div style={centerMessageStyle}>{t('topicsLoading')}</div>
  }

  if (topics.length === 0 && !creating) {
    return (
      <div style={emptyPageStyle}>
        <div style={emptyCardStyle}>
          <strong style={emptyTitleStyle}>{t('topicsEmptyTitle')}</strong>
          <span style={emptySubStyle}>{t('topicsEmpty')}</span>
          <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
            <button type="button" onClick={() => void beginCreate()} style={primaryBtnStyle}>
              <IconPlus size={13} />
              <span>{t('topicsNew')}</span>
            </button>
            {props.onGoKnowledge && (
              <button type="button" onClick={props.onGoKnowledge} style={secondaryBtnStyle}>
                {t('domainKnowledge')}
              </button>
            )}
          </div>
        </div>
      </div>
    )
  }

  return (
    <div style={rootStyle}>
      <div style={listPaneStyle}>
        <div style={listHeaderStyle}>
          <div style={searchWrapStyle}>
            <span style={searchIconStyle}>
              <IconSearch size={13} />
            </span>
            <input
              type="text"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              placeholder={t('topicsFilterPlaceholder')}
              style={searchInputStyle}
            />
          </div>
          <div style={statusFilterWrapStyle} role="tablist" aria-label="Topic status filter">
            {([
              ['active', 'topicsFilterActive'],
              ['drafted', 'topicsFilterDrafted'],
              ['archived', 'topicsFilterArchived'],
              ['all', 'topicsFilterAll'],
            ] as const).map(([id, key]) => {
              const selected = statusFilter === id
              return (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => setStatusFilter(id)}
                  style={{ ...statusFilterBtnStyle, ...(selected ? statusFilterBtnActiveStyle : {}) }}
                >
                  {t(key)}
                </button>
              )
            })}
          </div>
        </div>

        <div style={listScrollStyle}>
          {filtered.length === 0 ? (
            <div style={emptyListHintStyle}>{t('topicsEmptyFiltered')}</div>
          ) : (
            filtered.map((topic) => {
              const selected = detail?.id === topic.id && !creating
              return (
                <div
                  key={topic.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => void loadTopic(topic.id)}
                  onKeyDown={(event) => {
                    if (event.target !== event.currentTarget) return
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      void loadTopic(topic.id)
                    }
                  }}
                  style={{ ...cardStyle, ...(selected ? cardActiveStyle : {}) }}
                >
                  <div style={cardTopRowStyle}>
                    <span style={statusPillStyle(topic.status)}>
                      {t(STATUS_LABEL_KEY[topic.status])}
                    </span>
                    <span style={timeStyle}>{formatShortTimestamp(topic.updatedAt)}</span>
                  </div>
                  <div style={cardTitleStyle}>{topic.title}</div>
                  {topic.angle !== '' && <div style={cardAngleStyle}>{topic.angle}</div>}
                </div>
              )
            })
          )}
        </div>
      </div>

      <div style={detailPaneStyle}>
        {form === null ? (
          <div style={detailEmptyStyle}>
            <IconTarget size={18} />
            <span>{t('topicsSelectHint')}</span>
          </div>
        ) : (
          <div style={detailInnerStyle}>
            <div style={detailHeaderStyle}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={statusPillStyle(form.status)}>
                  {t(STATUS_LABEL_KEY[form.status])}
                </span>
                {saveFailed ? (
                  <button type="button" onClick={() => void persistCurrent()} style={retryMetaBtnStyle}>
                    保存失败，点击重试
                  </button>
                ) : (
                  <span style={saving ? savingMetaStyle : savedMetaStyle}>
                    {saving
                      ? t('topicsSaving')
                      : creating && form.title.trim() === ''
                        ? t('topicsTitlePlaceholder')
                        : dirty
                          ? t('topicsSaving')
                          : t('topicsSavedBadge')}
                  </span>
                )}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {detail?.articleSlug != null ? (
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void onOpenArticle(detail.articleSlug!)}
                    style={primaryBtnStyle}
                  >
                    {t('topicsOpenArticle')}
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void promote()}
                    style={primaryBtnStyle}
                  >
                    {busy === 'promote' ? t('topicsPromoting') : t('topicsPromote')}
                  </button>
                )}

                {!creating && detail !== null && (
                  <InlineActionMenu
                    ariaLabel="Topic actions"
                    items={[
                      detail.status === 'archived'
                        ? {
                            id: 'restore',
                            label: t('topicsRestore'),
                            disabled: busy !== null,
                            onSelect: restoreTopic,
                          }
                        : {
                            id: 'archive',
                            label: t('topicsArchive'),
                            disabled: busy !== null,
                            onSelect: archiveWithUndo,
                          },
                      {
                        id: 'delete',
                        label: t('topicsDelete'),
                        confirmLabel: t('topicsConfirmDelete'),
                        danger: true,
                        disabled: busy !== null,
                        onSelect: remove,
                      },
                    ]}
                  />
                )}
              </div>
            </div>

            <input
              ref={titleInputRef}
              type="text"
              value={form.title}
              onChange={(event) => updateForm({ title: event.target.value })}
              onBlur={() => void persistCurrent()}
              placeholder={t('topicsTitlePlaceholder')}
              style={titleInputStyle}
            />

            <div style={fieldRowStyle}>
              <label style={{ ...fieldStyle, flex: '0 0 132px' }}>
                <span style={fieldLabelStyle}>{t('topicsStatus')}</span>
                <select
                  value={form.status}
                  onChange={(event) => updateForm({ status: event.target.value as TopicStatus })}
                  onBlur={() => void persistCurrent()}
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
                  onChange={(event) => updateForm({ source: event.target.value })}
                  onBlur={() => void persistCurrent()}
                  placeholder={t('topicsSourcePlaceholder')}
                  style={inputStyle}
                />
              </label>
              <label style={{ ...fieldStyle, flex: 1, minWidth: 0 }}>
                <span style={fieldLabelStyle}>{t('topicsAudience')}</span>
                <input
                  type="text"
                  value={form.audience}
                  onChange={(event) => updateForm({ audience: event.target.value })}
                  onBlur={() => void persistCurrent()}
                  placeholder={t('topicsAudiencePlaceholder')}
                  style={inputStyle}
                />
              </label>
            </div>

            <label style={fieldStyle}>
              <span style={fieldLabelStyle}>{t('topicsAngle')}</span>
              <input
                type="text"
                value={form.angle}
                onChange={(event) => updateForm({ angle: event.target.value })}
                onBlur={() => void persistCurrent()}
                placeholder={t('topicsAnglePlaceholder')}
                style={inputStyle}
              />
            </label>

            <label style={fieldStyle}>
              <span style={fieldLabelStyle}>{t('topicsTags')}</span>
              <input
                type="text"
                value={form.tags}
                onChange={(event) => updateForm({ tags: event.target.value })}
                onBlur={() => void persistCurrent()}
                placeholder={t('topicsTagsPlaceholder')}
                style={inputStyle}
              />
            </label>

            <label style={fieldStyle}>
              <span style={fieldLabelStyle}>{t('topicsBody')}</span>
              <textarea
                value={form.body}
                onChange={(event) => updateForm({ body: event.target.value })}
                onBlur={() => void persistCurrent()}
                placeholder={t('topicsBodyPlaceholder')}
                rows={10}
                style={bodyInputStyle}
              />
            </label>
          </div>
        )}
      </div>
    </div>
  )
}

const rootStyle: CSSProperties = {
  flex: 1,
  display: 'flex',
  minHeight: 0,
  minWidth: 0,
  overflow: 'hidden',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
}

const centerMessageStyle: CSSProperties = {
  flex: 1,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  color: 'var(--dsw-alias-label-tertiary)',
  fontSize: 13,
}

const emptyPageStyle: CSSProperties = {
  flex: 1,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 24,
}

const emptyCardStyle: CSSProperties = {
  maxWidth: 440,
  padding: '40px 28px',
  borderRadius: 'var(--dsw-radius-lg)',
  border: '1px dashed var(--dsw-alias-border-l3)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  textAlign: 'center',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  gap: 10,
}

const emptyTitleStyle: CSSProperties = {
  fontSize: 15,
  fontWeight: 600,
  color: 'var(--dsw-alias-label-primary)',
}

const emptySubStyle: CSSProperties = {
  fontSize: 12.5,
  color: 'var(--dsw-alias-label-secondary)',
  lineHeight: 1.6,
}

const listPaneStyle: CSSProperties = {
  width: 320,
  flexShrink: 0,
  display: 'flex',
  flexDirection: 'column',
  minHeight: 0,
  borderRight: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
}

const listHeaderStyle: CSSProperties = {
  padding: '10px 12px',
  borderBottom: '1px solid var(--dsw-alias-border-l1)',
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  flexShrink: 0,
}

const searchWrapStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 7,
  padding: '6px 10px',
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
}

const searchIconStyle: CSSProperties = {
  display: 'inline-flex',
  color: 'var(--dsw-alias-label-tertiary)',
  flexShrink: 0,
}

const searchInputStyle: CSSProperties = {
  flex: 1,
  minWidth: 0,
  border: 'none',
  outline: 'none',
  backgroundColor: 'transparent',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 12.5,
}

const statusFilterWrapStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 2,
  padding: 2,
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
}

const statusFilterBtnStyle: CSSProperties = {
  flex: 1,
  padding: '4px 6px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: 'none',
  backgroundColor: 'transparent',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 11.5,
  fontWeight: 500,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const statusFilterBtnActiveStyle: CSSProperties = {
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-primary)',
  fontWeight: 600,
}

const listScrollStyle: CSSProperties = {
  flex: 1,
  overflowY: 'auto',
  padding: 12,
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
}

const emptyListHintStyle: CSSProperties = {
  padding: '28px 12px',
  textAlign: 'center',
  fontSize: 12.5,
  color: 'var(--dsw-alias-label-tertiary)',
}

const cardStyle: CSSProperties = {
  padding: '12px 14px',
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  boxShadow: 'var(--dsw-elevation-panel)',
  cursor: 'pointer',
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
}

const cardActiveStyle: CSSProperties = {
  borderColor: 'var(--dsw-alias-brand-primary)',
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-brand-primary) 4%, var(--dsw-alias-bg-layer-1))',
}

const cardTopRowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
}

const statusTagBaseStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  padding: '2px 7px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid transparent',
  fontSize: 11,
  fontWeight: 600,
  lineHeight: 1.4,
}

const timeStyle: CSSProperties = {
  fontSize: 11,
  color: 'var(--dsw-alias-label-tertiary)',
  whiteSpace: 'nowrap',
}

const cardTitleStyle: CSSProperties = {
  fontSize: 13.5,
  fontWeight: 600,
  color: 'var(--dsw-alias-label-primary)',
  lineHeight: 1.4,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  display: '-webkit-box',
  WebkitLineClamp: 2,
  WebkitBoxOrient: 'vertical',
}

const cardAngleStyle: CSSProperties = {
  fontSize: 12,
  color: 'var(--dsw-alias-label-secondary)',
  lineHeight: 1.5,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  display: '-webkit-box',
  WebkitLineClamp: 2,
  WebkitBoxOrient: 'vertical',
}

const detailPaneStyle: CSSProperties = {
  flex: 1,
  minWidth: 0,
  minHeight: 0,
  overflowY: 'auto',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  padding: '24px 32px 44px',
}

const detailInnerStyle: CSSProperties = {
  maxWidth: 700,
  margin: '0 auto',
  display: 'flex',
  flexDirection: 'column',
  gap: 14,
}

const detailEmptyStyle: CSSProperties = {
  height: '100%',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 10,
  color: 'var(--dsw-alias-label-tertiary)',
  fontSize: 13,
}

const detailHeaderStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 10,
  flexWrap: 'wrap',
}

const savedMetaStyle: CSSProperties = {
  fontSize: 11.5,
  color: 'var(--dsw-alias-label-tertiary)',
}

const savingMetaStyle: CSSProperties = {
  fontSize: 11.5,
  color: 'var(--dsw-alias-brand-primary)',
}

const retryMetaBtnStyle: CSSProperties = {
  padding: '2px 7px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 40%, transparent)',
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent)',
  color: 'var(--dsw-alias-state-error-primary)',
  fontSize: 11.5,
  fontWeight: 600,
  cursor: 'pointer',
}

const titleInputStyle: CSSProperties = {
  width: '100%',
  border: 'none',
  outline: 'none',
  backgroundColor: 'transparent',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 21,
  fontWeight: 700,
  lineHeight: 1.35,
  padding: '4px 0',
}

const fieldRowStyle: CSSProperties = {
  display: 'flex',
  gap: 12,
  flexWrap: 'wrap',
}

const fieldStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 5,
}

const fieldLabelStyle: CSSProperties = {
  fontSize: 12,
  color: 'var(--dsw-alias-label-secondary)',
}

const inputStyle: CSSProperties = {
  width: '100%',
  padding: '8px 10px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 13,
  outline: 'none',
  boxSizing: 'border-box',
}

const bodyInputStyle: CSSProperties = {
  ...inputStyle,
  resize: 'vertical',
  minHeight: 190,
  lineHeight: 1.7,
}

const primaryBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  padding: '6px 13px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: 'none',
  backgroundColor: 'var(--dsw-alias-brand-primary)',
  color: 'var(--dsw-alias-label-primary-foreground)',
  fontSize: 12.5,
  fontWeight: 600,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const secondaryBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  padding: '6px 12px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 12.5,
  fontWeight: 500,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}
