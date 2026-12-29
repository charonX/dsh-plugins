import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
} from 'react'
import type { InjectFace, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import type {
  AigcSegment,
  ArticleDetail,
  ArticleSummary,
  AspectRatio,
  CardChannel,
  CardValidationResponse,
  DbsSkillInfo,
  DraftSnapshot,
  GeminiImageAspectRatio,
  GeminiImageResolution,
  MediaStationSettingsPatch,
  MediaStationSettingsView,
  PlatformId,
  PublishBrief,
  PublishPlan,
  StyleSummary,
  WechatValidationResponse,
} from '../shared/api.ts'
import {
  buildAigcBlockMarks,
  getAigcLabelCounts,
  mergeAigcReportIntoArticle,
  mergeIncomingArticleAigc,
} from '../shared/aigc.ts'
import { countDraftWords, normalizeLineEndings } from '../shared/draftBlocks.ts'
import {
  buildCardRevisePrompt,
  buildCardsFixPrompt,
  buildCardsGeneratePrompt,
  buildGeminiImagePrompt,
  buildPlatformPrompt,
  buildPublishBriefPrompt,
  buildPublishCardsAddendum,
  buildPublishPlanPrompt,
  buildStyleExtractPrompt,
  buildWechatFixPrompt,
  buildWechatLayoutPrompt,
} from '../shared/sessionPrompt.ts'
import {
  DOCK_DEFAULT_WIDTH,
  DOCK_MAX_WIDTH,
  DOCK_MIN_WIDTH,
  DOCK_WIDTH_STORAGE_KEY,
  clampDockWidth,
  isEmptyDraftContent,
  parseStoredDockWidth,
} from '../shared/layoutHelpers.ts'
import {
  CREATE_STAGES,
  DEFAULT_WORKSPACE_ROUTE,
  WORKSPACE_ROUTE_STORAGE_KEY,
  parseStoredWorkspaceRoute,
  serializeWorkspaceRoute,
  type CreateStageId,
  type KnowledgeStageId,
  type TopDomain,
  type WorkspaceRoute,
} from '../shared/navigation.ts'
import { mediaApi } from './api.ts'
import { AigcCheckPane } from './AigcCheckPane.tsx'
import { AnalyticsWorkspace } from './AnalyticsWorkspace.tsx'
import { AssetManagerPane } from './AssetManagerPane.tsx'
import { DraftCatalog } from './DraftCatalog.tsx'
import { DraftEditor, type FocusTarget, type SelectionRange } from './DraftEditor.tsx'
import { FloatingToast, type ToastState } from './FloatingToast.tsx'
import {
  IconArchive,
  IconArrowLeft,
  IconArrowRight,
  IconBook,
  IconChart,
  IconFile,
  IconLayouts,
  IconPen,
  IconPlus,
  IconSettings,
  IconTarget,
} from './Icons.tsx'
import { KnowledgeStudio } from './KnowledgeStudio.tsx'
import type { MessageKey, Translate } from './locales.ts'
import { PublishWorkspace } from './PublishWorkspace.tsx'
import { RightDock, type DockTab, type DockTabDescriptor } from './RightDock.tsx'
import { SessionPane, type SessionQuickRequest } from './SessionPane.tsx'
import { SettingsModal } from './SettingsModal.tsx'
import { SnapshotHistory } from './SnapshotHistory.tsx'
import { TopicBoard, type TopicNotifyOptions } from './TopicBoard.tsx'
import type { MediaStationSessionClient } from './sessionClient.ts'

export interface MediaStationPageInjected {
  readonly sessionClient: MediaStationSessionClient
}

export type MediaStationPageProps = PropsRuntime<'main'>
  & InjectFace<MediaStationPageInjected>
  & PropsRenderSlots<'media-station.conversation'>
  & { readonly t: TranslateNS<'media-station'> }

function readStoredDockWidth(): number {
  try {
    return parseStoredDockWidth(window.localStorage.getItem(DOCK_WIDTH_STORAGE_KEY))
  } catch {
    return DOCK_DEFAULT_WIDTH
  }
}

function writeStoredDockWidth(width: number): void {
  try {
    window.localStorage.setItem(DOCK_WIDTH_STORAGE_KEY, String(width))
  } catch {
  }
}

function readStoredRoute(): WorkspaceRoute {
  try {
    return parseStoredWorkspaceRoute(window.localStorage.getItem(WORKSPACE_ROUTE_STORAGE_KEY))
  } catch {
    return DEFAULT_WORKSPACE_ROUTE
  }
}

function writeStoredRoute(route: WorkspaceRoute): void {
  try {
    window.localStorage.setItem(WORKSPACE_ROUTE_STORAGE_KEY, serializeWorkspaceRoute(route))
  } catch {
  }
}

function stageIcon(id: CreateStageId): ReactElement {
  if (id === 'topics') return <IconTarget size={13} />
  if (id === 'drafts') return <IconFile size={13} />
  if (id === 'analytics') return <IconChart size={13} />
  return <IconLayouts size={13} />
}

export function MediaStationPage({ t, sessionClient, renderSlot, SessionProvider }: MediaStationPageProps): ReactElement {
  const initialRoute = useMemo(() => readStoredRoute(), [])
  const [domain, setDomain] = useState<TopDomain>(initialRoute.domain)
  const [createStage, setCreateStage] = useState<CreateStageId>(initialRoute.createStage)
  const [knowledgeStage, setKnowledgeStage] = useState<KnowledgeStageId>(initialRoute.knowledgeStage)
  const [inEditor, setInEditor] = useState(false)

  const [articles, setArticles] = useState<ArticleSummary[]>([])
  const [topicsActiveCount, setTopicsActiveCount] = useState<number | null>(null)
  const [skills, setSkills] = useState<DbsSkillInfo[]>([])
  const [settings, setSettings] = useState<MediaStationSettingsView | null>(null)
  const [styles, setStyles] = useState<StyleSummary[]>([])

  const [filterText, setFilterText] = useState('')
  const [activeSlug, setActiveSlug] = useState<string | null>(null)
  const [articleKey, setArticleKey] = useState(0)
  const [article, setArticle] = useState<ArticleDetail | null>(null)
  const [draftText, setDraftText] = useState('')
  const [dirty, setDirty] = useState(false)
  const [autoSaving, setAutoSaving] = useState(false)
  const [saveFailed, setSaveFailed] = useState(false)

  const [diffMode, setDiffMode] = useState(false)
  const [sourceMode, setSourceMode] = useState(false)
  const [activeSnapshotId, setActiveSnapshotId] = useState<string | null>(null)
  const [editorDockTab, setEditorDockTab] = useState<'session' | 'aigc' | 'snapshots'>('session')
  const [publishDockTab, setPublishDockTab] = useState<'assets' | 'session'>('assets')
  const [publishDockOpen, setPublishDockOpen] = useState(false)
  const [selection, setSelection] = useState<SelectionRange | null>(null)
  const [focusRange, setFocusRange] = useState<FocusTarget | null>(null)
  const [pendingRequest, setPendingRequest] = useState<SessionQuickRequest | null>(null)
  const [syncConflict, setSyncConflict] = useState<ArticleDetail | null>(null)
  const [sessionReloadKey, setSessionReloadKey] = useState(0)

  const [topicsMounted, setTopicsMounted] = useState(initialRoute.domain === 'create' && initialRoute.createStage === 'topics')
  const [knowledgeMounted, setKnowledgeMounted] = useState(initialRoute.domain === 'knowledge')
  const [topicCreateSignal, setTopicCreateSignal] = useState(0)
  const [focusTopicId, setFocusTopicId] = useState<string | null>(null)
  const [vaultRefreshKey, setVaultRefreshKey] = useState(0)
  const [dockWidth, setDockWidth] = useState<number>(() => readStoredDockWidth())
  const [splitterHovered, setSplitterHovered] = useState(false)
  const [splitterDragging, setSplitterDragging] = useState(false)

  const [loading, setLoading] = useState(true)
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [toast, setToast] = useState<ToastState | null>(null)
  const [showSettings, setShowSettings] = useState(false)
  const [creatingTitle, setCreatingTitle] = useState<string | null>(null)

  const openSeqRef = useRef(0)
  const activeSlugRef = useRef<string | null>(null)
  const articleRef = useRef<ArticleDetail | null>(null)
  const draftTextRef = useRef('')
  const dirtyRef = useRef(false)
  const syncConflictRef = useRef<ArticleDetail | null>(null)
  const autoSaveTimerRef = useRef<number | null>(null)
  const savePromiseRef = useRef<Promise<ArticleDetail | null> | null>(null)
  const twoColBodyRef = useRef<HTMLDivElement | null>(null)
  const dragStateRef = useRef<{
    pointerId: number
    startX: number
    startWidth: number
    maxWidth: number
  } | null>(null)

  activeSlugRef.current = activeSlug
  articleRef.current = article
  draftTextRef.current = draftText
  dirtyRef.current = dirty
  syncConflictRef.current = syncConflict

  const tr = useCallback<Translate>((key, params) => t(key as MessageKey, params), [t])

  useEffect(() => {
    writeStoredRoute({ domain, createStage, knowledgeStage })
  }, [domain, createStage, knowledgeStage])

  const notify = useCallback((text: string, type: 'info' | 'error' = 'info', options?: TopicNotifyOptions) => {
    setToast({
      id: Date.now() + Math.random(),
      type,
      text,
      undoLabel: options?.undoLabel,
      onUndo: options?.onUndo,
    })
  }, [])

  useEffect(() => {
    if (!toast || toast.type === 'error') return
    const delay = toast.onUndo ? 4500 : 2800
    const timer = window.setTimeout(() => setToast((curr) => (curr?.id === toast.id ? null : curr)), delay)
    return () => window.clearTimeout(timer)
  }, [toast])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      if (creatingTitle !== null) {
        setCreatingTitle(null)
        return
      }
      if (showSettings) {
        setShowSettings(false)
        return
      }
      if (diffMode) {
        setDiffMode(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [creatingTitle, showSettings, diffMode])

  const updateDockWidth = useCallback((nextWidth: number): void => {
    const clamped = clampDockWidth(nextWidth)
    setDockWidth(clamped)
    writeStoredDockWidth(clamped)
  }, [])

  const handleSplitterPointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    const containerWidth = twoColBodyRef.current?.getBoundingClientRect().width
      ?? event.currentTarget.parentElement?.getBoundingClientRect().width
      ?? 0
    const maxWidth = containerWidth > 0
      ? Math.max(DOCK_MIN_WIDTH, Math.round(containerWidth - 380))
      : DOCK_MAX_WIDTH
    const renderedWidth = event.currentTarget.nextElementSibling?.getBoundingClientRect().width ?? 0
    const startWidth = renderedWidth > 0
      ? Math.min(Math.round(renderedWidth), maxWidth)
      : Math.min(dockWidth, maxWidth)
    dragStateRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth,
      maxWidth,
    }
    setSplitterDragging(true)
  }, [dockWidth])

  const handleSplitterPointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = dragStateRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const containerWidth = twoColBodyRef.current?.getBoundingClientRect().width
      ?? event.currentTarget.parentElement?.getBoundingClientRect().width
      ?? 0
    const maxWidth = containerWidth > 0
      ? Math.max(DOCK_MIN_WIDTH, Math.round(containerWidth - 380))
      : drag.maxWidth
    const delta = drag.startX - event.clientX
    updateDockWidth(Math.min(maxWidth, drag.startWidth + delta))
  }, [updateDockWidth])

  const finishSplitterDrag = useCallback((event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = dragStateRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    dragStateRef.current = null
    setSplitterDragging(false)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }, [])

  const liveWordCount = useMemo(() => countDraftWords(draftText), [draftText])
  const emptyDraft = useMemo(() => isEmptyDraftContent(draftText), [draftText])
  const aigcMarks = useMemo(
    () => buildAigcBlockMarks(draftText, article?.latestAigcCheck ?? null),
    [draftText, article?.latestAigcCheck],
  )

  const refreshArticleList = useCallback(async () => {
    const res = await mediaApi.listArticles()
    setArticles(res.articles)
  }, [])

  const flushDraftSave = useCallback(async (): Promise<ArticleDetail | null> => {
    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current)
      autoSaveTimerRef.current = null
    }
    if (savePromiseRef.current !== null) {
      await savePromiseRef.current
    }
    const startSeq = openSeqRef.current
    const task = (async (): Promise<ArticleDetail | null> => {
      let latestArticle = articleRef.current
      for (;;) {
        if (startSeq !== openSeqRef.current) return latestArticle
        const currentArticle = articleRef.current
        if (!currentArticle || !dirtyRef.current) return currentArticle
        if (syncConflictRef.current !== null) {
          notify(tr('conflictSaveBlocked'), 'error')
          return null
        }
        const textToSave = draftTextRef.current
        setAutoSaving(true)
        setSaveFailed(false)
        try {
          const updated = await mediaApi.saveDraft(currentArticle.summary.slug, textToSave)
          if (startSeq !== openSeqRef.current) return null
          const normalized = normalizeLineEndings(updated.content)
          const nextArticle = mergeIncomingArticleAigc(
            articleRef.current,
            { ...updated, content: normalized },
          )
          latestArticle = nextArticle
          articleRef.current = nextArticle
          setArticle(nextArticle)
          setActiveSlug(nextArticle.summary.slug)
          if (draftTextRef.current === textToSave) {
            setDraftText(normalized)
            setDirty(false)
            dirtyRef.current = false
            await refreshArticleList()
            return nextArticle
          }
          await refreshArticleList()
        } catch (error) {
          if (startSeq === openSeqRef.current) {
            setSaveFailed(true)
            notify(error instanceof Error ? error.message : String(error), 'error')
          }
          return null
        } finally {
          if (startSeq === openSeqRef.current) setAutoSaving(false)
        }
      }
    })()
    savePromiseRef.current = task
    try {
      return await task
    } finally {
      if (savePromiseRef.current === task) savePromiseRef.current = null
    }
  }, [notify, refreshArticleList, tr])

  useEffect(() => {
    return () => {
      if (autoSaveTimerRef.current !== null) {
        window.clearTimeout(autoSaveTimerRef.current)
        autoSaveTimerRef.current = null
      }
      const currentArticle = articleRef.current
      if (currentArticle && dirtyRef.current && syncConflictRef.current === null) {
        void mediaApi.saveDraft(currentArticle.summary.slug, draftTextRef.current).catch(() => {})
      }
    }
  }, [])

  const scheduleDraftAutoSave = useCallback((): void => {
    if (syncConflictRef.current !== null) return
    setSaveFailed(false)
    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current)
    }
    autoSaveTimerRef.current = window.setTimeout(() => {
      void flushDraftSave()
    }, 800)
  }, [flushDraftSave])

  const loadArticleDetail = useCallback(async (slug: string): Promise<ArticleDetail | null> => {
    if (dirtyRef.current && slug !== activeSlugRef.current) {
      await flushDraftSave()
    }
    const seq = ++openSeqRef.current
    setBusyAction('load')
    try {
      let detail = await mediaApi.getArticle(slug)
      if (seq !== openSeqRef.current) return null
      if (detail.summary.kind === 'legacy-file') {
        detail = await mediaApi.migrateLegacy(detail.summary.slug)
        if (seq !== openSeqRef.current) return null
        void refreshArticleList()
      }
      const normalized = normalizeLineEndings(detail.content)
      const nextArticle = { ...detail, content: normalized }
      articleRef.current = nextArticle
      setActiveSlug(detail.summary.slug)
      setArticle(nextArticle)
      setArticleKey((k) => k + 1)
      setDraftText(normalized)
      draftTextRef.current = normalized
      setDirty(false)
      dirtyRef.current = false
      setSaveFailed(false)
      setDiffMode(false)
      setActiveSnapshotId(detail.snapshots[0]?.id ?? null)
      setSelection(null)
      setPendingRequest(null)
      setSyncConflict(null)
      return nextArticle
    } catch (error) {
      if (seq === openSeqRef.current) {
        notify(error instanceof Error ? error.message : String(error), 'error')
      }
      return null
    } finally {
      if (seq === openSeqRef.current) {
        setBusyAction(null)
      }
    }
  }, [flushDraftSave, notify, refreshArticleList])

  const openArticleInEditor = useCallback(async (slug: string): Promise<void> => {
    if (slug === activeSlugRef.current && articleRef.current !== null) {
      setDomain('create')
      setCreateStage('drafts')
      setInEditor(true)
      return
    }
    const loaded = await loadArticleDetail(slug)
    if (loaded !== null) {
      setDomain('create')
      setCreateStage('drafts')
      setInEditor(true)
    }
  }, [loadArticleDetail])

  const openArticleInPublish = useCallback(async (slug: string): Promise<void> => {
    if (dirtyRef.current) {
      await flushDraftSave()
    }
    if (slug !== activeSlugRef.current || articleRef.current === null) {
      const loaded = await loadArticleDetail(slug)
      if (loaded === null) return
    }
    setDomain('create')
    setCreateStage('publish')
    setInEditor(false)
  }, [flushDraftSave, loadArticleDetail])

  useEffect(() => {
    let alive = true
    void (async () => {
      try {
        const [boot, topicRes] = await Promise.all([
          mediaApi.bootstrap(),
          mediaApi.listTopics().catch(() => ({ topics: [] })),
        ])
        if (!alive) return
        setArticles(boot.articles)
        setTopicsActiveCount(topicRes.topics.filter((item) => item.status !== 'archived').length)
        setSkills(boot.skills)
        setSettings(boot.settings)
        setStyles(boot.styles)
        if (boot.articles.length > 0) {
          const seq = ++openSeqRef.current
          let detail = await mediaApi.getArticle(boot.articles[0]!.slug)
          if (!alive || seq !== openSeqRef.current) return
          if (detail.summary.kind === 'legacy-file') {
            detail = await mediaApi.migrateLegacy(detail.summary.slug)
            if (!alive || seq !== openSeqRef.current) return
            const refreshed = await mediaApi.listArticles()
            if (!alive || seq !== openSeqRef.current) return
            setArticles(refreshed.articles)
          }
          const normalized = normalizeLineEndings(detail.content)
          const nextArticle = { ...detail, content: normalized }
          articleRef.current = nextArticle
          setActiveSlug(detail.summary.slug)
          setArticle(nextArticle)
          setArticleKey((k) => k + 1)
          setDraftText(normalized)
          draftTextRef.current = normalized
          setActiveSnapshotId(detail.snapshots[0]?.id ?? null)
          setDirty(false)
          dirtyRef.current = false
          setSelection(null)
          setPendingRequest(null)
          setSyncConflict(null)
        }
      } catch (error) {
        if (alive) {
          notify(error instanceof Error ? error.message : String(error), 'error')
        }
      } finally {
        if (alive) setLoading(false)
      }
    })()
    return () => {
      alive = false
    }
  }, [notify])

  const handleCreateArticle = async (): Promise<void> => {
    const title = (creatingTitle ?? '').trim()
    if (!title) return
    if (dirtyRef.current) {
      await flushDraftSave()
    }
    const reqSeq = ++openSeqRef.current
    setBusyAction('create')
    try {
      const created = await mediaApi.createArticle(title)
      if (reqSeq !== openSeqRef.current) return
      const normalized = normalizeLineEndings(created.content)
      setCreatingTitle(null)
      setArticle({ ...created, content: normalized })
      setActiveSlug(created.summary.slug)
      setArticleKey((k) => k + 1)
      setDraftText(normalized)
      setDirty(false)
      dirtyRef.current = false
      setDiffMode(false)
      setActiveSnapshotId(null)
      setSelection(null)
      setSyncConflict(null)
      setPendingRequest(null)
      setEditorDockTab('session')
      setDomain('create')
      setCreateStage('drafts')
      setInEditor(true)
      await refreshArticleList()
      notify(tr('createdDraftNotice', { title: created.summary.title }))
    } catch (error) {
      if (reqSeq === openSeqRef.current) {
        notify(error instanceof Error ? error.message : String(error), 'error')
      }
    } finally {
      if (reqSeq === openSeqRef.current) setBusyAction(null)
    }
  }

  const handlePendingConsumed = useCallback((): void => {
    setPendingRequest(null)
  }, [])

  const refreshStyles = useCallback(async (): Promise<void> => {
    try {
      const res = await mediaApi.listStyles()
      setStyles(res.styles)
    } catch (error) {
      notify(t('publishRefreshStylesFailed', { message: error instanceof Error ? error.message : String(error) }), 'error')
    }
  }, [notify, t])

  const applyArticleDetail = useCallback((detail: ArticleDetail): void => {
    const normalized = normalizeLineEndings(detail.content)
    setArticle({ ...detail, content: normalized })
    setActiveSlug(detail.summary.slug)
    setArticleKey((k) => k + 1)
    setDraftText(normalized)
    setDirty(false)
    dirtyRef.current = false
    setDiffMode(false)
    setActiveSnapshotId(detail.snapshots[0]?.id ?? null)
    setSelection(null)
    setSyncConflict(null)
    void refreshArticleList()
    void refreshStyles()
  }, [refreshArticleList, refreshStyles])

  const handleArticleSynced = useCallback((detail: ArticleDetail): void => {
    const currentArticle = articleRef.current
    if (currentArticle === null || detail.summary.slug !== currentArticle.summary.slug) return
    if (activeSlugRef.current !== detail.summary.slug) return
    const incoming = normalizeLineEndings(detail.content)
    const current = normalizeLineEndings(currentArticle.content)
    if (dirtyRef.current) {
      if (incoming !== current) {
        setSyncConflict(detail)
      } else {
        setArticle({ ...detail, content: incoming })
      }
      return
    }
    if (incoming !== current) {
      applyArticleDetail(detail)
      return
    }
    setArticle({ ...detail, content: incoming })
    setActiveSnapshotId((previous) => (
      previous !== null && detail.snapshots.some((snapshot) => snapshot.id === previous)
        ? previous
        : detail.snapshots[0]?.id ?? null
    ))
    void refreshArticleList()
  }, [applyArticleDetail, refreshArticleList])

  const handleLoadConflict = useCallback((): void => {
    if (syncConflict !== null) applyArticleDetail(syncConflict)
  }, [syncConflict, applyArticleDetail])

  const handleKeepLocal = async (): Promise<void> => {
    if (article === null || syncConflict === null) return
    const reqSeq = openSeqRef.current
    setBusyAction('sync-keep')
    try {
      const updated = await mediaApi.createSnapshot(article.summary.slug, tr('snapshotKeepLabel'))
      if (reqSeq !== openSeqRef.current) return
      setArticle({ ...updated, content: normalizeLineEndings(updated.content) })
      setSyncConflict(null)
      await refreshArticleList()
      notify(tr('syncKeepNotice'))
      scheduleDraftAutoSave()
    } catch (error) {
      if (reqSeq === openSeqRef.current) {
        notify(error instanceof Error ? error.message : String(error), 'error')
      }
    } finally {
      if (reqSeq === openSeqRef.current) setBusyAction(null)
    }
  }

  const handleCreateSnapshot = async (): Promise<void> => {
    if (!article) return
    const reqSeq = openSeqRef.current
    let slug = article.summary.slug
    if (dirtyRef.current) {
      const saved = await flushDraftSave()
      if (!saved || reqSeq !== openSeqRef.current) return
      slug = saved.summary.slug
    }
    setBusyAction('snapshot')
    try {
      const updated = await mediaApi.createSnapshot(slug, '手动存版')
      if (reqSeq !== openSeqRef.current) return
      const normalized = { ...updated, content: normalizeLineEndings(updated.content) }
      articleRef.current = normalized
      setArticle(normalized)
      setActiveSlug(normalized.summary.slug)
      setActiveSnapshotId(normalized.snapshots[0]?.id ?? null)
      await refreshArticleList()
      notify('已存下当前版本')
    } catch (error) {
      if (reqSeq === openSeqRef.current) {
        notify(error instanceof Error ? error.message : String(error), 'error')
      }
    } finally {
      if (reqSeq === openSeqRef.current) setBusyAction(null)
    }
  }

  const handleRollback = async (snapshotId: string): Promise<void> => {
    if (!article) return
    const reqSeq = openSeqRef.current
    setBusyAction('rollback')
    try {
      const updated = await mediaApi.rollbackSnapshot(article.summary.slug, snapshotId)
      if (reqSeq !== openSeqRef.current) return
      const normalized = normalizeLineEndings(updated.content)
      setArticle({ ...updated, content: normalized })
      setActiveSlug(updated.summary.slug)
      setArticleKey((k) => k + 1)
      setDraftText(normalized)
      setActiveSnapshotId(updated.snapshots[0]?.id ?? null)
      setDirty(false)
      dirtyRef.current = false
      setDiffMode(false)
      setSelection(null)
      setSyncConflict(null)
      await refreshArticleList()
      notify('已恢复到所选版本（原版本已自动备份）')
    } catch (error) {
      if (reqSeq === openSeqRef.current) {
        notify(error instanceof Error ? error.message : String(error), 'error')
      }
    } finally {
      if (reqSeq === openSeqRef.current) setBusyAction(null)
    }
  }

  const handleRunAigcCheck = async (): Promise<void> => {
    if (!article || busyAction !== null) return
    const reqSeq = openSeqRef.current
    setBusyAction('aigc-check')
    try {
      const saved = await flushDraftSave()
      if (!saved || reqSeq !== openSeqRef.current) return
      const updated = await mediaApi.detectAigc(saved.summary.slug)
      if (reqSeq !== openSeqRef.current) return
      const current = articleRef.current
      const report = updated.latestAigcCheck
      if (current && current.summary.slug === saved.summary.slug) {
        const merged = mergeAigcReportIntoArticle(current, saved.summary.slug, report)
        if (merged !== current) {
          articleRef.current = merged
          setArticle(merged)
        }
      }
      if (report) {
        const counts = getAigcLabelCounts(report.segments)
        notify(tr('aigcCompletedNotice', {
          ai: counts.ai,
          suspected: counts.suspectedAi,
          human: counts.human,
        }))
      } else {
        notify(tr('aigcCompletedSimple'))
      }
    } catch (error) {
      if (reqSeq === openSeqRef.current) {
        notify(error instanceof Error ? error.message : String(error), 'error')
      }
    } finally {
      if (reqSeq === openSeqRef.current) setBusyAction(null)
    }
  }

  const handleLocateAigcSegment = (segment: AigcSegment): void => {
    if (segment.start === null || segment.end === null || segment.end <= segment.start) return
    setDiffMode(false)
    setFocusRange({
      start: segment.start,
      end: segment.end,
      nonce: Date.now(),
    })
  }

  const handleToggleSnapshotDiff = (snapshot: DraftSnapshot): void => {
    if (diffMode && activeSnapshotId === snapshot.id) {
      setDiffMode(false)
      return
    }
    setActiveSnapshotId(snapshot.id)
    setDiffMode(true)
  }

  const sendSessionCustomPrompt = useCallback(async (
    builder: (info: import('../shared/api.ts').ArticleSessionInfo) => string,
    options?: { autoSubmit?: boolean },
  ): Promise<boolean> => {
    if (!article) return false
    setPublishDockTab('session')
    try {
      const info = await mediaApi.getArticleSession(article.summary.slug)
      setPendingRequest({
        id: Date.now(),
        customPrompt: builder(info),
        ...(options?.autoSubmit === true ? { autoSubmit: true } : {}),
      })
      return true
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
      return false
    }
  }, [article, notify])

  const handleValidateWechat = async (): Promise<WechatValidationResponse | null> => {
    if (!article) return null
    const reqSeq = openSeqRef.current
    setBusyAction('validate-wechat')
    try {
      const res = await mediaApi.validateWechat(article.summary.slug, {
        styleId: article.platforms.wechatMeta?.styleId,
      })
      if (reqSeq !== openSeqRef.current) return null
      return res
    } catch (error) {
      if (reqSeq === openSeqRef.current) {
        notify(error instanceof Error ? error.message : String(error), 'error')
      }
      return null
    } finally {
      if (reqSeq === openSeqRef.current) setBusyAction(null)
    }
  }

  const handleRethemeCards = async (channel: CardChannel, paletteId: string, styleId?: string): Promise<void> => {
    if (!article) return
    const reqSeq = openSeqRef.current
    setBusyAction(`retheme-${channel}`)
    try {
      const res = await mediaApi.rethemeCards(article.summary.slug, channel, paletteId, styleId)
      if (reqSeq !== openSeqRef.current) return
      const normalized = { ...res.article, content: normalizeLineEndings(res.article.content) }
      articleRef.current = normalized
      setArticle(normalized)
      notify(
        res.ok
          ? t('publishRethemeSuccess', { theme: res.themeApplied ?? paletteId })
          : t('publishRethemeProblems', { problems: res.problems.join('; ') }),
        res.ok ? 'info' : 'error',
      )
    } catch (error) {
      if (reqSeq === openSeqRef.current) {
        notify(error instanceof Error ? error.message : String(error), 'error')
      }
    } finally {
      if (reqSeq === openSeqRef.current) setBusyAction(null)
    }
  }

  const handleValidateCards = async (channel: CardChannel, styleId?: string): Promise<CardValidationResponse | null> => {
    if (!article) return null
    const reqSeq = openSeqRef.current
    setBusyAction(`validate-cards-${channel}`)
    try {
      const res = await mediaApi.validateCards(article.summary.slug, channel, styleId)
      if (reqSeq !== openSeqRef.current) return null
      return res
    } catch (error) {
      if (reqSeq === openSeqRef.current) {
        notify(error instanceof Error ? error.message : String(error), 'error')
      }
      return null
    } finally {
      if (reqSeq === openSeqRef.current) setBusyAction(null)
    }
  }

  const handleApplyCardAsCover = async (channel: CardChannel, filename: string): Promise<void> => {
    if (!article) return
    const reqSeq = openSeqRef.current
    setBusyAction(`apply-cover-${channel}`)
    try {
      const res = await mediaApi.applyCardAsCover(article.summary.slug, channel, filename)
      if (reqSeq !== openSeqRef.current) return
      const normalized = { ...res.article, content: normalizeLineEndings(res.article.content) }
      articleRef.current = normalized
      setArticle(normalized)
      await refreshArticleList()
      notify(t('publishCoverApplied', { name: res.asset.name }))
    } catch (error) {
      if (reqSeq === openSeqRef.current) {
        notify(error instanceof Error ? error.message : String(error), 'error')
      }
    } finally {
      if (reqSeq === openSeqRef.current) setBusyAction(null)
    }
  }

  const handleSavePlatform = async (
    slug: string,
    platform: Exclude<PlatformId, 'wechat'>,
    content: string,
  ): Promise<boolean> => {
    const reqSeq = openSeqRef.current
    try {
      const updated = await mediaApi.savePlatform(slug, platform, content)
      if (reqSeq === openSeqRef.current && activeSlugRef.current === slug) {
        const normalized = { ...updated, content: normalizeLineEndings(updated.content) }
        articleRef.current = normalized
        setArticle(normalized)
        setActiveSlug(normalized.summary.slug)
      }
      await refreshArticleList()
      return true
    } catch (error) {
      if (reqSeq === openSeqRef.current) {
        notify(error instanceof Error ? error.message : String(error), 'error')
      }
      return false
    }
  }

  const handleRequestAiPlatform = useCallback((platform: Exclude<PlatformId, 'wechat'>): void => {
    setPublishDockTab('session')
    setPendingRequest({ id: Date.now(), platform })
  }, [])

  const handleRequestPublishPlan = useCallback(async (
    channel: PlatformId,
    brief: PublishBrief,
    options?: { revision?: string; previous?: PublishPlan | null },
  ): Promise<boolean> => {
    const current = articleRef.current
    if (current === null) return false
    try {
      const updated = await mediaApi.savePublishBrief(current.summary.slug, channel, brief)
      if (articleRef.current?.summary.slug === updated.summary.slug) {
        const normalized = { ...updated, content: normalizeLineEndings(updated.content) }
        articleRef.current = normalized
        setArticle(normalized)
      }
      return await sendSessionCustomPrompt(
        (info) => buildPublishPlanPrompt(info, channel, brief, options),
        { autoSubmit: true },
      )
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
      return false
    }
  }, [sendSessionCustomPrompt, notify])

  const handleRequestPublishBrief = useCallback(async (channel: PlatformId): Promise<boolean> => {
    return await sendSessionCustomPrompt(
      (info) => buildPublishBriefPrompt(info, channel),
      { autoSubmit: true },
    )
  }, [sendSessionCustomPrompt])

  const handleConfirmPublishPlan = useCallback(async (
    channel: PlatformId,
    selection?: { styleId?: string; paletteId?: string },
  ): Promise<boolean> => {
    const current = articleRef.current
    if (current === null) return false
    try {
      const updated = await mediaApi.confirmPublishPlan(current.summary.slug, channel, selection)
      const plan = updated.publishPrep[channel].plan
      if (plan === null) throw new Error('发布方案还没准备好，请先生成方案')
      const normalized = { ...updated, content: normalizeLineEndings(updated.content) }
      articleRef.current = normalized
      setArticle(normalized)
      return await sendSessionCustomPrompt((info) => {
        if (channel === 'wechat') {
          return buildWechatLayoutPrompt(info, {
            styleId: plan.styleId,
            ...(plan.paletteId === '' ? {} : { paletteId: plan.paletteId }),
            plan,
          })
        }
        return [
          buildPlatformPrompt(info, channel, plan),
          buildPublishCardsAddendum(info, channel, plan),
        ].join('\n')
      }, { autoSubmit: true })
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
      return false
    }
  }, [sendSessionCustomPrompt, notify])

  const handleRequestGeminiImage = useCallback((
    prompt: string,
    aspectRatio: GeminiImageAspectRatio,
    resolution: GeminiImageResolution,
  ): void => {
    if (!article) return
    void sendSessionCustomPrompt((info) => buildGeminiImagePrompt(info, { prompt, aspectRatio, resolution }))
  }, [article, sendSessionCustomPrompt])

  const handleUploadAsset = async (filename: string, dataBase64: string): Promise<void> => {
    if (!article) return
    const reqSeq = openSeqRef.current
    setBusyAction('upload-asset')
    try {
      const res = await mediaApi.uploadAsset(article.summary.slug, filename, dataBase64)
      if (reqSeq !== openSeqRef.current) return
      setArticle(res.article)
      setActiveSlug(res.article.summary.slug)
      await refreshArticleList()
      notify(`已添加图片：${res.asset.name}`)
    } catch (error) {
      if (reqSeq === openSeqRef.current) {
        notify(error instanceof Error ? error.message : String(error), 'error')
      }
    } finally {
      if (reqSeq === openSeqRef.current) setBusyAction(null)
    }
  }

  const handleImportExtraAsset = async (extraId: string): Promise<void> => {
    if (!article) return
    const reqSeq = openSeqRef.current
    setBusyAction('import-asset')
    try {
      const res = await mediaApi.importExtraAsset(article.summary.slug, extraId)
      if (reqSeq !== openSeqRef.current) return
      setArticle(res.article)
      setActiveSlug(res.article.summary.slug)
      await refreshArticleList()
      notify(`已加入本篇配图：${res.asset.name}`)
    } catch (error) {
      if (reqSeq === openSeqRef.current) {
        notify(error instanceof Error ? error.message : String(error), 'error')
      }
    } finally {
      if (reqSeq === openSeqRef.current) setBusyAction(null)
    }
  }

  const handleDeleteAsset = async (assetName: string): Promise<void> => {
    if (!article) return
    const reqSeq = openSeqRef.current
    setBusyAction('delete-asset')
    try {
      const res = await mediaApi.deleteAsset(article.summary.slug, assetName)
      if (reqSeq !== openSeqRef.current) return
      setArticle(res.article)
      await refreshArticleList()
      notify(`已删除图片：${assetName}`)
    } catch (error) {
      if (reqSeq === openSeqRef.current) {
        notify(error instanceof Error ? error.message : String(error), 'error')
      }
    } finally {
      if (reqSeq === openSeqRef.current) setBusyAction(null)
    }
  }

  const handleGenerateImage = async (prompt: string, aspectRatio: AspectRatio): Promise<void> => {
    if (!article) return
    const reqSeq = openSeqRef.current
    setBusyAction('generate-image')
    try {
      const res = await mediaApi.generateImage(article.summary.slug, prompt, aspectRatio)
      if (reqSeq !== openSeqRef.current) return
      setArticle(res.article)
      setActiveSlug(res.article.summary.slug)
      await refreshArticleList()
      notify(`图片已生成：${res.asset.name}`)
    } catch (error) {
      if (reqSeq === openSeqRef.current) {
        notify(error instanceof Error ? error.message : String(error), 'error')
      }
    } finally {
      if (reqSeq === openSeqRef.current) setBusyAction(null)
    }
  }

  const handleSaveSettings = async (patch: MediaStationSettingsPatch): Promise<void> => {
    const res = await mediaApi.updateSettings(patch)
    setSettings(res.settings)
    setArticles(res.articles)
    setSkills(res.skills)
    if (activeSlug && res.articles.some((item) => item.slug === activeSlug)) {
      const refreshed = await mediaApi.getArticle(activeSlug)
      const normalized = normalizeLineEndings(refreshed.content)
      setArticle({ ...refreshed, content: normalized })
      if (!dirtyRef.current) {
        setDraftText(normalized)
      }
    } else if (res.articles.length > 0) {
      await loadArticleDetail(res.articles[0]!.slug)
    } else {
      setActiveSlug(null)
      setArticle(null)
      setDraftText('')
      setDirty(false)
      dirtyRef.current = false
    }
    setVaultRefreshKey((k) => k + 1)
    setSessionReloadKey((k) => k + 1)
    void refreshStyles()
    notify('设置已保存')
  }

  const handleOpenDraftFromKnowledge = useCallback(async (created: ArticleDetail): Promise<void> => {
    if (dirtyRef.current) {
      await flushDraftSave()
    }
    openSeqRef.current += 1
    await refreshArticleList()
    const normalized = normalizeLineEndings(created.content)
    const nextArticle = { ...created, content: normalized }
    articleRef.current = nextArticle
    setArticle(nextArticle)
    setActiveSlug(created.summary.slug)
    setArticleKey((k) => k + 1)
    setDraftText(normalized)
    draftTextRef.current = normalized
    setDirty(false)
    dirtyRef.current = false
    setSaveFailed(false)
    setDiffMode(false)
    setSelection(null)
    setPendingRequest(null)
    setSyncConflict(null)
    setActiveSnapshotId(created.snapshots[0]?.id ?? null)
    setEditorDockTab('session')
    setDomain('create')
    setCreateStage('drafts')
    setInEditor(true)
  }, [flushDraftSave, refreshArticleList])

  const handleCreateTopicFromKnowledge = useCallback(async (title: string, sourcePath: string): Promise<void> => {
    try {
      const created = await mediaApi.createTopic({ title, source: sourcePath, status: 'candidate' })
      setTopicsMounted(true)
      setFocusTopicId(created.id)
      setDomain('create')
      setCreateStage('topics')
      setInEditor(false)
      notify(tr('createdTopicFromDocNotice', { title: created.title }))
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
    }
  }, [notify, tr])

  const handlePromotedTopicArticle = useCallback(async (created: ArticleDetail): Promise<void> => {
    if (dirtyRef.current) {
      await flushDraftSave()
    }
    openSeqRef.current += 1
    await refreshArticleList()
    const normalized = normalizeLineEndings(created.content)
    const nextArticle = { ...created, content: normalized }
    articleRef.current = nextArticle
    setArticle(nextArticle)
    setActiveSlug(created.summary.slug)
    setArticleKey((k) => k + 1)
    setDraftText(normalized)
    draftTextRef.current = normalized
    setDirty(false)
    dirtyRef.current = false
    setSaveFailed(false)
    setDiffMode(false)
    setSelection(null)
    setSyncConflict(null)
    setActiveSnapshotId(created.snapshots[0]?.id ?? null)
    setPendingRequest({ id: Date.now(), skillId: 'draft-writing', topic: created.summary.title })
    setEditorDockTab('session')
    setDomain('create')
    setCreateStage('drafts')
    setInEditor(true)
  }, [flushDraftSave, refreshArticleList])

  const selectDomain = useCallback((next: TopDomain): void => {
    if (dirtyRef.current) void flushDraftSave()
    if (next === 'knowledge') setKnowledgeMounted(true)
    if (next === 'create' && domain === 'create' && inEditor) {
      setInEditor(false)
      return
    }
    setDomain(next)
  }, [domain, inEditor, flushDraftSave])

  const selectCreateStage = useCallback((next: CreateStageId): void => {
    if (dirtyRef.current) void flushDraftSave()
    if (next === 'topics') setTopicsMounted(true)
    setDomain('create')
    setCreateStage(next)
    setInEditor(false)
  }, [flushDraftSave])

  const inWritingStage = domain === 'create' && createStage === 'drafts' && inEditor
  const inPublishStage = domain === 'create' && createStage === 'publish'
  const inAnalyticsStage = domain === 'create' && createStage === 'analytics'
  const showWorkspaceSplit = inWritingStage || inPublishStage || inAnalyticsStage
  const showCreateSubnav = domain === 'create' && !inWritingStage
  const publishDockVisible = !inPublishStage || publishDockOpen

  useEffect(() => {
    if (!inPublishStage) setPublishDockOpen(false)
  }, [inPublishStage])

  const dockTabs: readonly DockTabDescriptor[] = inPublishStage
    ? [
        { id: 'assets', label: `${t('dockAssets')}${article ? ` (${article.assets.length})` : ''}` },
        { id: 'session', label: t('dockAssistant') },
      ]
    : inAnalyticsStage
      ? [
          { id: 'session', label: t('dockAssistant') },
        ]
      : [
          { id: 'session', label: t('dockAssistant') },
          { id: 'aigc', label: t('dockAigc') },
          { id: 'snapshots', label: `${t('dockSnapshots')}${article ? ` (${article.snapshots.length})` : ''}` },
        ]

  const activeDockTab: DockTab = inPublishStage
    ? publishDockTab
    : inAnalyticsStage
      ? 'session'
      : editorDockTab
  const handleDockTabChange = (tab: DockTab): void => {
    if (inPublishStage) {
      if (tab === 'assets' || tab === 'session') setPublishDockTab(tab)
    } else if (!inAnalyticsStage && (tab === 'session' || tab === 'aigc' || tab === 'snapshots')) {
      setEditorDockTab(tab)
    }
  }

  if (loading) {
    return <div style={centerMessageStyle}>{t('loadingWorkbench')}</div>
  }

  return (
    <div style={pageShellStyle}>
      <header style={globalHeaderStyle}>
        <span style={brandTitleStyle}>{t('title')}</span>

        <div style={domainSwitcherWrapStyle} role="tablist" aria-label="Workspace domain">
          <button
            type="button"
            role="tab"
            aria-selected={domain === 'create'}
            onClick={() => selectDomain('create')}
            style={{
              ...domainBtnStyle,
              ...(domain === 'create' ? domainBtnActiveStyle : {}),
            }}
          >
            <IconPen size={13} />
            <span>{t('domainCreate')}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={domain === 'knowledge'}
            onClick={() => selectDomain('knowledge')}
            style={{
              ...domainBtnStyle,
              ...(domain === 'knowledge' ? domainBtnActiveStyle : {}),
            }}
          >
            <IconBook size={13} />
            <span>{t('domainKnowledge')}</span>
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
          {domain === 'knowledge' && activeSlug !== null && (
            <button
              type="button"
              onClick={() => void openArticleInEditor(activeSlug)}
              style={secondaryHeaderBtnStyle}
            >
              {t('backToRecentDraft')}
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowSettings(true)}
            style={iconBtnStyle}
            aria-label={t('settings')}
            title={t('settings')}
          >
            <IconSettings size={15} />
          </button>
        </div>
      </header>

      {showCreateSubnav && (
        <div style={subnavBarStyle} role="tablist" aria-label="Creation stage">
          <div style={subnavTabsStyle}>
            {CREATE_STAGES.map((stage, index) => {
              const active = createStage === stage.id
              const count = stage.id === 'topics'
                ? topicsActiveCount
                : stage.id === 'drafts'
                  ? articles.length
                  : null
              return (
                <div key={stage.id} style={{ display: 'inline-flex', alignItems: 'center', height: '100%', gap: 6 }}>
                  {index > 0 && <span style={stepSepStyle}>›</span>}
                  <button
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => selectCreateStage(stage.id)}
                    style={{
                      ...subnavTabBtnStyle,
                      ...(active ? subnavTabBtnActiveStyle : {}),
                    }}
                  >
                    {stageIcon(stage.id)}
                    <span>{tr(stage.labelKey)}</span>
                    {count !== null && <span style={subnavCountStyle}>{count}</span>}
                  </button>
                </div>
              )
            })}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {createStage === 'topics' && (
              <button
                type="button"
                onClick={() => {
                  setTopicsMounted(true)
                  setTopicCreateSignal((value) => value + 1)
                }}
                style={primaryBtnStyle}
              >
                <IconPlus size={13} />
                <span>{t('topicsNew')}</span>
              </button>
            )}
            {createStage === 'drafts' && (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => setCreatingTitle('')}
                style={primaryBtnStyle}
              >
                <IconPlus size={13} />
                <span>{t('newArticle')}</span>
              </button>
            )}
          </div>
        </div>
      )}

      {syncConflict !== null && (
        <div style={syncConflictBarStyle}>
          <span>{tr('conflictBar')}</span>
          <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
            <button type="button" onClick={handleLoadConflict} style={docBarBtnStyle}>
              {tr('conflictLoad')}
            </button>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleKeepLocal()}
              style={primaryBtnStyle}
            >
              {busyAction === 'sync-keep' ? tr('conflictWorking') : tr('conflictKeep')}
            </button>
          </div>
        </div>
      )}

      {domain === 'create' && createStage === 'drafts' && !inEditor && (
        <DraftCatalog
          t={tr}
          articles={articles}
          activeSlug={activeSlug}
          filterText={filterText}
          onFilterChange={setFilterText}
          onOpenCreateModal={() => setCreatingTitle('')}
          onGoTopics={() => selectCreateStage('topics')}
          onOpenArticle={openArticleInEditor}
          onOpenPublish={openArticleInPublish}
        />
      )}

      {topicsMounted && (
        <div
          style={{
            flex: 1,
            minHeight: 0,
            minWidth: 0,
            display: domain === 'create' && createStage === 'topics' ? 'flex' : 'none',
          }}
        >
          <TopicBoard
            active={domain === 'create' && createStage === 'topics'}
            createSignal={topicCreateSignal}
            focusTopicId={focusTopicId}
            onFocusTopicConsumed={() => setFocusTopicId(null)}
            onTopicsCountChange={setTopicsActiveCount}
            onGoKnowledge={() => selectDomain('knowledge')}
            onOpenArticle={openArticleInEditor}
            onPromoted={handlePromotedTopicArticle}
            onNotify={notify}
            t={tr}
          />
        </div>
      )}

      <div
        ref={twoColBodyRef}
        style={{
          ...workspaceSplitStyle,
          display: showWorkspaceSplit ? 'flex' : 'none',
          userSelect: splitterDragging ? 'none' : undefined,
        }}
      >
        <main style={primaryColStyle}>
          {inAnalyticsStage ? (
            <AnalyticsWorkspace
              active={inAnalyticsStage}
              articles={articles}
              onOpenArticle={openArticleInEditor}
              onRefreshArticles={refreshArticleList}
              onTopicsChanged={() => {
                void mediaApi.listTopics().then((res) => {
                  const active = res.topics.filter((item) => item.status === 'candidate' || item.status === 'planned').length
                  setTopicsActiveCount(active)
                }).catch(() => {})
              }}
              onRequestAiPrompt={(prompt) => {
                setPendingRequest({ id: Date.now(), customPrompt: prompt })
              }}
              onNotify={notify}
              t={tr}
            />
          ) : inPublishStage ? (
            <PublishWorkspace
              t={tr}
              articles={articles}
              article={article}
              articleKey={articleKey}
              styles={styles}
              busyAction={busyAction}
              onSelectArticle={openArticleInPublish}
              onBackToDraft={() => {
                setCreateStage('drafts')
                setInEditor(true)
              }}
              onGoDrafts={() => selectCreateStage('drafts')}
              onSavePlatform={handleSavePlatform}
              onRequestAiPlatform={handleRequestAiPlatform}
              onRequestWechatLayout={(styleId, paletteId) => {
                void sendSessionCustomPrompt((info) => buildWechatLayoutPrompt(info, {
                  styleId,
                  paletteId,
                  plan: article?.publishPrep.wechat.plan ?? null,
                }))
              }}
              onRequestWechatFix={(validation) => {
                void sendSessionCustomPrompt((info) => buildWechatFixPrompt(info, {
                  styleId: article?.platforms.wechatMeta?.styleId,
                  paletteId: article?.platforms.wechatMeta?.paletteId,
                  findings: validation.findings,
                }))
              }}
              onValidateWechat={handleValidateWechat}
              onRequestCardsGenerate={(options) => {
                const plan = options.channel === 'wechat-cover'
                  ? article?.publishPrep.wechat.plan ?? null
                  : article?.publishPrep[options.channel].plan ?? null
                void sendSessionCustomPrompt((info) => buildCardsGeneratePrompt(info, { ...options, plan }))
              }}
              onRethemeCards={handleRethemeCards}
              onValidateCards={handleValidateCards}
              onRequestCardsFix={(channel, validation) => {
                void sendSessionCustomPrompt((info) => buildCardsFixPrompt(info, { channel, findings: validation.findings }))
              }}
              onRequestCardRevise={(channel, posterId, instruction) => {
                void sendSessionCustomPrompt((info) => buildCardRevisePrompt(info, { channel, posterId, instruction }))
              }}
              onApplyCardAsCover={handleApplyCardAsCover}
              onRequestExtractStyle={() => {
                void sendSessionCustomPrompt((info) => buildStyleExtractPrompt(info.stylesPath))
              }}
              onRefreshStyles={() => void refreshStyles()}
              onRequestPublishPlan={handleRequestPublishPlan}
              onRequestPublishBrief={handleRequestPublishBrief}
              onConfirmPublishPlan={handleConfirmPublishPlan}
              onOpenDock={(tab) => {
                setPublishDockTab(tab)
                setPublishDockOpen(true)
              }}
              onCloseDock={() => setPublishDockOpen(false)}
              onFocusAssets={() => {
                setPublishDockTab('assets')
                setPublishDockOpen(true)
              }}
              onNotify={notify}
            />
          ) : article && settings ? (
            <>
              <div style={docTopBarStyle}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                  <button
                    type="button"
                    onClick={() => {
                      void flushDraftSave()
                      setInEditor(false)
                    }}
                    style={breadcrumbBackBtnStyle}
                  >
                    <IconArrowLeft size={13} />
                    <span>{t('backToCatalog')}</span>
                  </button>
                  <span style={stepSepStyle}>/</span>
                  <select
                    aria-label="Switch draft"
                    value={article.summary.slug}
                    onChange={(event) => void openArticleInEditor(event.target.value)}
                    style={titleSelectStyle}
                  >
                    {articles.map((item) => (
                      <option key={item.slug} value={item.slug}>
                        {item.title || item.slug}
                      </option>
                    ))}
                  </select>
                  {saveFailed ? (
                    <button type="button" onClick={() => void flushDraftSave()} style={retrySaveBtnStyle}>
                      保存失败，点击重试
                    </button>
                  ) : (
                    <span style={autoSaving || dirty ? savingTextStyle : savedTextStyle}>
                      {autoSaving || dirty ? t('saving') : t('savedBadge')}
                    </span>
                  )}
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                  <span style={wordCountMetaStyle}>
                    {liveWordCount.toLocaleString()} {t('words')}
                  </span>
                  <button
                    type="button"
                    onClick={() => setSourceMode((prev) => !prev)}
                    style={{ ...docBarBtnStyle, ...(sourceMode ? docBarBtnActiveStyle : {}) }}
                  >
                    {sourceMode ? t('readerMode') : t('sourceMode')}
                  </button>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void handleCreateSnapshot()}
                    style={docBarBtnStyle}
                  >
                    <IconArchive size={12} />
                    <span>{t('snapshot')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void openArticleInPublish(article.summary.slug)}
                    style={primaryBtnStyle}
                  >
                    <span>{t('goToPublish')}</span>
                    <IconArrowRight size={12} />
                  </button>
                </div>
              </div>

              <DraftEditor
                articleKey={articleKey}
                content={draftText}
                snapshots={article.snapshots}
                diffMode={diffMode}
                sourceMode={sourceMode}
                activeSnapshotId={activeSnapshotId}
                focusRange={focusRange}
                busy={busyAction !== null}
                aigcMarks={aigcMarks}
                onChange={(next) => {
                  setDraftText(next)
                  draftTextRef.current = next
                  const changed = next !== article.content
                  setDirty(changed)
                  dirtyRef.current = changed
                  if (changed) scheduleDraftAutoSave()
                }}
                onBlur={() => {
                  if (dirtyRef.current) void flushDraftSave()
                }}
                onConsumeFocusRange={() => setFocusRange(null)}
                onRequestSourceMode={() => setSourceMode(true)}
                onSelectSnapshotId={setActiveSnapshotId}
                onSelectionChange={setSelection}
                onRollback={handleRollback}
                onExitDiff={() => setDiffMode(false)}
              />
            </>
          ) : (
            <div style={emptyEditorStateStyle}>
              <span>{t('emptyArticleHint')}</span>
              <button type="button" onClick={() => selectCreateStage('drafts')} style={primaryBtnStyle}>
                {t('goToCatalog')}
              </button>
            </div>
          )}
        </main>

        <div
          role="separator"
          aria-orientation="vertical"
          onPointerDown={handleSplitterPointerDown}
          onPointerMove={handleSplitterPointerMove}
          onPointerUp={finishSplitterDrag}
          onPointerCancel={finishSplitterDrag}
          onDoubleClick={() => updateDockWidth(DOCK_DEFAULT_WIDTH)}
          onMouseEnter={() => setSplitterHovered(true)}
          onMouseLeave={() => setSplitterHovered(false)}
          style={publishDockVisible ? splitterStyle : { ...splitterStyle, display: 'none' }}
        >
          <span
            style={{
              ...splitterIndicatorStyle,
              backgroundColor: splitterDragging || splitterHovered
                ? 'var(--dsw-alias-brand-primary)'
                : 'var(--dsw-alias-border-l3)',
            }}
          />
        </div>

        <RightDock
          t={tr}
          tabs={dockTabs}
          activeTab={activeDockTab}
          onTabChange={handleDockTabChange}
          width={dockWidth}
          onWidthChange={updateDockWidth}
          hidden={!publishDockVisible}
          onClose={inPublishStage ? () => setPublishDockOpen(false) : undefined}
          sessionPane={(
            <SessionPane
              t={tr}
              slug={inAnalyticsStage ? null : (article?.summary.slug ?? null)}
              title={inAnalyticsStage ? t('analyticsSessionTitle') : (article?.summary.title ?? null)}
              mode={inAnalyticsStage ? 'analytics' : inPublishStage ? 'publish' : 'writing'}
              isEmptyDraft={emptyDraft}
              skills={skills}
              selection={inPublishStage || inAnalyticsStage ? null : selection}
              onClearSelection={() => setSelection(null)}
              pendingRequest={pendingRequest}
              onPendingConsumed={handlePendingConsumed}
              reloadKey={sessionReloadKey}
              onArticleSynced={handleArticleSynced}
              onNotify={notify}
              sessionClient={sessionClient}
              SessionProvider={SessionProvider}
              renderSlot={renderSlot}
            />
          )}
          secondaryPanes={inPublishStage
            ? [{
                tabId: 'assets',
                content: (
                  <AssetManagerPane
                    t={tr}
                    article={article}
                    settings={settings}
                    busyAction={busyAction}
                    onUploadAsset={handleUploadAsset}
                    onImportExtraAsset={handleImportExtraAsset}
                    onDeleteAsset={handleDeleteAsset}
                    onGenerateImage={handleGenerateImage}
                    onRequestGeminiImage={handleRequestGeminiImage}
                    onOpenSettings={() => setShowSettings(true)}
                    onNotify={notify}
                  />
                ),
              }]
            : inAnalyticsStage
              ? []
              : [
                  {
                    tabId: 'aigc',
                    content: (
                      <AigcCheckPane
                        t={tr}
                        article={article}
                        draftText={draftText}
                        settings={settings}
                        busyAction={busyAction}
                        onRun={handleRunAigcCheck}
                        onOpenSettings={() => setShowSettings(true)}
                        onLocate={handleLocateAigcSegment}
                      />
                    ),
                  },
                  {
                    tabId: 'snapshots',
                    content: (
                      <SnapshotHistory
                        t={tr}
                        article={article}
                        activeSnapshotId={activeSnapshotId}
                        diffMode={diffMode}
                        busyAction={busyAction}
                        onToggleSnapshotDiff={handleToggleSnapshotDiff}
                        onRollbackSnapshot={handleRollback}
                      />
                    ),
                  },
                ]}
        />
      </div>

      {knowledgeMounted && (
        <div
          style={{
            flex: 1,
            minHeight: 0,
            minWidth: 0,
            display: domain === 'knowledge' ? 'flex' : 'none',
          }}
        >
          <KnowledgeStudio
            t={tr}
            vaultRefreshKey={vaultRefreshKey}
            activeSubTab={knowledgeStage}
            onSubTabChange={setKnowledgeStage}
            onOpenDraftInStudio={(created) => void handleOpenDraftFromKnowledge(created)}
            onCreateTopicFromDoc={handleCreateTopicFromKnowledge}
            onNotify={notify}
          />
        </div>
      )}

      {creatingTitle !== null && (
        <div
          style={modalMaskStyle}
          onClick={(event) => {
            if (event.target === event.currentTarget) setCreatingTitle(null)
          }}
        >
          <div style={modalCardStyle} role="dialog" aria-modal="true" aria-label={t('newDraftModalTitle')}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong style={{ fontSize: 15 }}>{t('newDraftModalTitle')}</strong>
              <button type="button" onClick={() => setCreatingTitle(null)} style={iconBtnStyle} aria-label={t('close')}>
                ×
              </button>
            </div>
            <input
              type="text"
              autoFocus
              value={creatingTitle}
              onChange={(event) => setCreatingTitle(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void handleCreateArticle()
                if (event.key === 'Escape') setCreatingTitle(null)
              }}
              placeholder={t('createPlaceholder')}
              style={modalInputStyle}
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" onClick={() => setCreatingTitle(null)} style={docBarBtnStyle}>
                {t('cancel')}
              </button>
              <button
                type="button"
                disabled={busyAction !== null || !creatingTitle.trim()}
                onClick={() => void handleCreateArticle()}
                style={primaryBtnStyle}
              >
                {t('newDraftSubmit')}
              </button>
            </div>
          </div>
        </div>
      )}

      {showSettings && settings && (
        <SettingsModal
          t={tr}
          settings={settings}
          onSave={handleSaveSettings}
          onClose={() => setShowSettings(false)}
        />
      )}

      <FloatingToast toast={toast} onClose={() => setToast(null)} closeLabel={t('close')} />
    </div>
  )
}

const pageShellStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  width: '100%',
  height: '100%',
  minHeight: 0,
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-primary)',
  overflow: 'hidden',
}

const globalHeaderStyle: CSSProperties = {
  height: 44,
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  padding: '0 20px',
  borderBottom: '1px solid var(--dsw-alias-border-l1)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  flexShrink: 0,
  gap: 12,
}

const brandTitleStyle: CSSProperties = {
  fontSize: 14,
  fontWeight: 600,
  color: 'var(--dsw-alias-label-primary)',
  whiteSpace: 'nowrap',
}

const domainSwitcherWrapStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  padding: 2,
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  gap: 2,
}

const domainBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  padding: '4px 18px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: 'none',
  backgroundColor: 'transparent',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 12.5,
  fontWeight: 500,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const domainBtnActiveStyle: CSSProperties = {
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  fontWeight: 600,
  boxShadow: 'var(--dsw-elevation-panel)',
}

const secondaryHeaderBtnStyle: CSSProperties = {
  padding: '4px 10px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 12,
  fontWeight: 500,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const subnavBarStyle: CSSProperties = {
  height: 40,
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  padding: '0 20px',
  borderBottom: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  flexShrink: 0,
  gap: 12,
}

const subnavTabsStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  height: '100%',
}

const subnavTabBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  height: '100%',
  padding: '0 12px',
  borderTop: 'none',
  borderLeft: 'none',
  borderRight: 'none',
  borderBottomWidth: 2,
  borderBottomStyle: 'solid',
  borderBottomColor: 'transparent',
  backgroundColor: 'transparent',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 13,
  fontWeight: 500,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const subnavTabBtnActiveStyle: CSSProperties = {
  color: 'var(--dsw-alias-label-primary)',
  fontWeight: 600,
  borderBottomColor: 'var(--dsw-alias-brand-primary)',
}

const subnavCountStyle: CSSProperties = {
  fontSize: 11,
  color: 'var(--dsw-alias-label-tertiary)',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
}

const stepSepStyle: CSSProperties = {
  color: 'var(--dsw-alias-border-l3)',
  fontSize: 12,
  userSelect: 'none',
}

const syncConflictBarStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: 12,
  flexShrink: 0,
  padding: '8px 20px',
  fontSize: 12,
  borderBottom: '1px solid var(--dsw-alias-border-l1)',
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-warn-primary) 12%, var(--dsw-alias-bg-layer-2))',
  color: 'var(--dsw-alias-state-warn-primary)',
}

const iconBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 28,
  height: 28,
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-secondary)',
  cursor: 'pointer',
}

const workspaceSplitStyle: CSSProperties = {
  flex: 1,
  display: 'flex',
  minHeight: 0,
  minWidth: 0,
  overflow: 'hidden',
}

const primaryColStyle: CSSProperties = {
  flex: 1,
  display: 'flex',
  flexDirection: 'column',
  minWidth: 360,
  minHeight: 0,
  overflow: 'hidden',
}

const docTopBarStyle: CSSProperties = {
  height: 44,
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: 10,
  padding: '0 20px',
  borderBottom: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  flexShrink: 0,
}

const breadcrumbBackBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  padding: '4px 6px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: 'none',
  backgroundColor: 'transparent',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 12.5,
  fontWeight: 500,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const titleSelectStyle: CSSProperties = {
  maxWidth: 340,
  padding: '4px 8px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 13,
  fontWeight: 600,
  outline: 'none',
}

const savedTextStyle: CSSProperties = {
  fontSize: 11.5,
  color: 'var(--dsw-alias-label-tertiary)',
  whiteSpace: 'nowrap',
}

const savingTextStyle: CSSProperties = {
  fontSize: 11.5,
  color: 'var(--dsw-alias-brand-primary)',
  whiteSpace: 'nowrap',
}

const retrySaveBtnStyle: CSSProperties = {
  padding: '2px 7px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 40%, transparent)',
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent)',
  color: 'var(--dsw-alias-state-error-primary)',
  fontSize: 11.5,
  fontWeight: 600,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const wordCountMetaStyle: CSSProperties = {
  fontSize: 12,
  color: 'var(--dsw-alias-label-tertiary)',
  whiteSpace: 'nowrap',
}

const docBarBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  padding: '5px 10px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 12,
  fontWeight: 500,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const docBarBtnActiveStyle: CSSProperties = {
  borderColor: 'var(--dsw-alias-brand-primary)',
  color: 'var(--dsw-alias-brand-primary)',
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-brand-primary) 8%, var(--dsw-alias-bg-layer-1))',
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

const emptyEditorStateStyle: CSSProperties = {
  flex: 1,
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 12,
  color: 'var(--dsw-alias-label-tertiary)',
  fontSize: 13,
}

const splitterStyle: CSSProperties = {
  width: 6,
  flexShrink: 0,
  cursor: 'col-resize',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  touchAction: 'none',
}

const splitterIndicatorStyle: CSSProperties = {
  width: 2,
  height: 36,
  borderRadius: 999,
  transition: 'background-color 120ms ease',
}

const modalMaskStyle: CSSProperties = {
  position: 'fixed',
  inset: 0,
  backgroundColor: 'rgba(10, 14, 22, 0.42)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  zIndex: 55,
  padding: 16,
}

const modalCardStyle: CSSProperties = {
  width: 420,
  maxWidth: '100%',
  borderRadius: 'var(--dsw-radius-lg)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  boxShadow: 'var(--dsw-elevation-overlay)',
  padding: '18px 20px',
  display: 'flex',
  flexDirection: 'column',
  gap: 14,
}

const modalInputStyle: CSSProperties = {
  width: '100%',
  padding: '10px 12px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 14,
  outline: 'none',
  boxSizing: 'border-box',
}

const centerMessageStyle: CSSProperties = {
  flex: 1,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  color: 'var(--dsw-alias-label-tertiary)',
  fontSize: 13,
}
