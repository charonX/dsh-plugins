import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactElement,
} from 'react'
import type {
  ArticleDetail,
  AssembleTopicResult,
  InboxTriageResult,
  SearchScope,
  VaultDocumentDetail,
  VaultLayer,
  VaultLintBundle,
  VaultOverviewSnapshot,
  VaultSearchResult,
} from '../shared/api.ts'
import { countDraftWords, normalizeLineEndings } from '../shared/draftBlocks.ts'
import {
  countLayerDocs,
  filterVaultDocs,
  findHeadingRange,
  formatFrontmatterValue,
  resolveDraftIssuePath,
  resolveWikiStemPath,
  toVaultDocPath,
} from '../shared/vaultViewHelpers.ts'
import { mediaApi } from './api.ts'
import { DraftEditor, type FocusTarget } from './DraftEditor.tsx'
import {
  IconArchive,
  IconBook,
  IconFile,
  IconGraph,
  IconLayers,
  IconLink,
  IconPen,
  IconRefresh,
  IconSearch,
  IconShieldCheck,
  IconSidebar,
  IconTarget,
} from './Icons.tsx'
import { KnowledgeGraphCanvas } from './KnowledgeGraphCanvas.tsx'
import type { Translate } from './locales.ts'

export type KnowledgeSubTab = 'overview' | 'reader' | 'health' | 'search'

export interface KnowledgeStudioProps {
  readonly t: Translate
  readonly vaultRefreshKey: number
  readonly activeSubTab?: KnowledgeSubTab
  readonly onSubTabChange?: (tab: KnowledgeSubTab) => void
  readonly onOpenDraftInStudio: (article: ArticleDetail) => void
  readonly onCreateTopicFromDoc?: (title: string, sourcePath: string) => Promise<void> | void
  readonly onNotify: (text: string, type?: 'info' | 'error') => void
}

const LAYER_FILTERS: readonly { id: VaultLayer | 'all'; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'wiki', label: '概念库' },
  { id: 'me', label: '个人观察' },
  { id: 'inbox', label: '收件箱' },
  { id: 'raw', label: '原始资料' },
  { id: 'memory', label: '日志' },
  { id: 'outputs', label: '产出' },
  { id: 'root', label: '根目录' },
]

const SEARCH_SCOPES: readonly { id: SearchScope; label: string }[] = [
  { id: 'all', label: '全库' },
  { id: 'wiki', label: '概念库' },
  { id: 'me', label: '个人观察' },
  { id: 'raw', label: '原始资料' },
  { id: 'inbox', label: '收件箱' },
  { id: 'outputs', label: '产出' },
  { id: 'memory', label: '日志' },
]

const NOOP_ROLLBACK = async () => {}

export function KnowledgeStudio(props: KnowledgeStudioProps): ReactElement {
  const { t, onNotify, onOpenDraftInStudio, onCreateTopicFromDoc } = props

  const [localSubTab, setLocalSubTab] = useState<KnowledgeSubTab>(props.activeSubTab ?? 'overview')
  const subTab = props.activeSubTab ?? localSubTab
  const setSubTab = useCallback((next: KnowledgeSubTab): void => {
    setLocalSubTab(next)
    props.onSubTabChange?.(next)
  }, [props.onSubTabChange])
  const [overview, setOverview] = useState<VaultOverviewSnapshot | null>(null)
  const [lintBundle, setLintBundle] = useState<VaultLintBundle | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [busyAction, setBusyAction] = useState<string | null>(null)

  const [layerFilter, setLayerFilter] = useState<VaultLayer | 'all'>('all')
  const [docFilterText, setDocFilterText] = useState('')
  const [activeDoc, setActiveDoc] = useState<VaultDocumentDetail | null>(null)
  const [docKey, setDocKey] = useState(0)
  const [docText, setDocText] = useState('')
  const [docDirty, setDocDirty] = useState(false)
  const [docSourceMode, setDocSourceMode] = useState(false)
  const [docFocusRange, setDocFocusRange] = useState<FocusTarget | null>(null)
  const [readerListOpen, setReaderListOpen] = useState(true)

  const [inboxDest, setInboxDest] = useState<'articles' | 'clips'>('articles')
  const [triageResult, setTriageResult] = useState<InboxTriageResult | null>(null)
  const [latestHealthReport, setLatestHealthReport] = useState<string | null>(null)
  const [wikiIssueSeverity, setWikiIssueSeverity] = useState<'all' | 'error' | 'warning' | 'info'>('all')
  const [rawLedgerFilter, setRawLedgerFilter] = useState<'all' | 'unreferenced' | 'referenced'>('all')

  const [searchMode, setSearchMode] = useState<'hybrid' | 'topic'>('hybrid')
  const [searchQuery, setSearchQuery] = useState('')
  const [searchScope, setSearchScope] = useState<SearchScope>('all')
  const [searchResult, setSearchResult] = useState<VaultSearchResult | null>(null)
  const [assembleResult, setAssembleResult] = useState<AssembleTopicResult | null>(null)

  const [draftModal, setDraftModal] = useState<{ sourcePath: string; title: string } | null>(null)

  const docSeqRef = useRef(0)
  const overviewSeqRef = useRef(0)
  const docSaveTimerRef = useRef<number | null>(null)
  const docSavePromiseRef = useRef<Promise<void> | null>(null)
  const activeDocRef = useRef<VaultDocumentDetail | null>(null)
  const docTextRef = useRef('')
  const docDirtyRef = useRef(false)
  activeDocRef.current = activeDoc
  docTextRef.current = docText
  docDirtyRef.current = docDirty

  const loadOverview = useCallback(async (withLoading = false) => {
    const seq = ++overviewSeqRef.current
    if (withLoading) setLoading(true)
    setLoadError(null)
    try {
      const snap = await mediaApi.getVaultOverview()
      if (seq !== overviewSeqRef.current) return
      setOverview(snap)
      setLintBundle({
        wikiLint: snap.lint,
        draftLint: snap.draftLint,
        rawLedger: snap.rawLedger,
        inboxItems: snap.inboxItems,
      })
    } catch (error) {
      if (seq === overviewSeqRef.current) {
        const msg = error instanceof Error ? error.message : String(error)
        setLoadError(msg)
        onNotify(msg, 'error')
      }
    } finally {
      if (withLoading && seq === overviewSeqRef.current) setLoading(false)
    }
  }, [onNotify])

  useEffect(() => {
    void loadOverview(true)
  }, [loadOverview, props.vaultRefreshKey])

  const handleSaveVaultDoc = useCallback(async (silent = false): Promise<void> => {
    if (docSaveTimerRef.current !== null) {
      window.clearTimeout(docSaveTimerRef.current)
      docSaveTimerRef.current = null
    }
    if (docSavePromiseRef.current !== null) {
      await docSavePromiseRef.current
    }
    const startSeq = docSeqRef.current
    const task = (async (): Promise<void> => {
      for (;;) {
        if (startSeq !== docSeqRef.current) return
        const current = activeDocRef.current
        if (!current || !docDirtyRef.current) return
        const textToSave = docTextRef.current
        setBusyAction('save-doc')
        try {
          const saved = await mediaApi.saveVaultDoc(current.path, textToSave)
          if (startSeq !== docSeqRef.current) return
          const normalized = normalizeLineEndings(saved.raw)
          const nextDoc = { ...saved, raw: normalized }
          activeDocRef.current = nextDoc
          setActiveDoc(nextDoc)
          if (docTextRef.current === textToSave) {
            setDocText(normalized)
            setDocDirty(false)
            docDirtyRef.current = false
            if (saved.wikiIndexSynced) {
              await loadOverview(false)
              if (!silent) onNotify(t('readerSavedWithIndexSync'))
            } else if (!silent) {
              onNotify(t('readerSavedDirect'))
            }
            return
          }
          if (saved.wikiIndexSynced) {
            await loadOverview(false)
          }
        } catch (error) {
          if (startSeq === docSeqRef.current) {
            onNotify(error instanceof Error ? error.message : String(error), 'error')
          }
          return
        } finally {
          if (startSeq === docSeqRef.current) setBusyAction(null)
        }
      }
    })()
    docSavePromiseRef.current = task
    try {
      await task
    } finally {
      if (docSavePromiseRef.current === task) docSavePromiseRef.current = null
    }
  }, [loadOverview, onNotify, t])

  const openVaultDoc = useCallback(async (
    vaultPath: string,
    options?: { switchToReader?: boolean; skipDirtyPrompt?: boolean },
  ) => {
    if (docDirtyRef.current && vaultPath !== activeDocRef.current?.path) {
      await handleSaveVaultDoc(true)
    }
    const seq = ++docSeqRef.current
    setBusyAction('load-doc')
    try {
      const detail = await mediaApi.getVaultDoc(vaultPath)
      if (seq !== docSeqRef.current) return
      const normalized = normalizeLineEndings(detail.raw)
      setActiveDoc({ ...detail, raw: normalized })
      setDocKey((k) => k + 1)
      setDocText(normalized)
      setDocDirty(false)
      setDocFocusRange(null)
      if (options?.switchToReader !== false) {
        setSubTab('reader')
      }
    } catch (error) {
      if (seq === docSeqRef.current) {
        onNotify(error instanceof Error ? error.message : String(error), 'error')
      }
    } finally {
      if (seq === docSeqRef.current) {
        setBusyAction(null)
      }
    }
  }, [handleSaveVaultDoc, onNotify, setSubTab])

  useEffect(() => {
    return () => {
      if (docSaveTimerRef.current !== null) {
        window.clearTimeout(docSaveTimerRef.current)
        docSaveTimerRef.current = null
      }
      const current = activeDocRef.current
      if (current && docDirtyRef.current) {
        void mediaApi.saveVaultDoc(current.path, docTextRef.current).catch(() => {})
      }
    }
  }, [])

  useEffect(() => {
    if (draftModal === null) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setDraftModal(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [draftModal])

  const handleSyncIndex = async (): Promise<void> => {
    setBusyAction('sync-index')
    try {
      const res = await mediaApi.syncVaultIndex()
      await loadOverview(false)
      onNotify(`已同步索引 (${res.syncedFiles.length} 个文件更新)`)
    } catch (error) {
      onNotify(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleWriteHealthReport = async (): Promise<void> => {
    setBusyAction('health-report')
    try {
      const res = await mediaApi.writeVaultHealthReport()
      setLatestHealthReport(res.path)
      await loadOverview(false)
      onNotify(`健康报告已生成：${res.path}`)
    } catch (error) {
      onNotify(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleTriageInbox = async (options: { names?: string[]; dryRun: boolean }): Promise<void> => {
    setBusyAction('triage-inbox')
    try {
      const res = await mediaApi.triageVaultInbox({
        names: options.names,
        destSubdir: inboxDest,
        dryRun: options.dryRun,
      })
      setTriageResult(res)
      if (!res.dryRun) {
        await loadOverview(false)
        onNotify(`收件箱归档完成：已归档 ${res.moved} 篇`)
        const archivedActive = activeDoc
          ? res.actions.find(
              (a) => a.status === 'archived' && activeDoc.path === `00_Inbox/To_Process/${a.name}`,
            )
          : undefined
        if (archivedActive) {
          await openVaultDoc(archivedActive.destRel, { skipDirtyPrompt: true })
        }
      } else {
        onNotify(`预览结果：预计归档 ${res.actions.filter((a) => a.status === 'dry-run').length} 篇`)
      }
    } catch (error) {
      onNotify(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleRunSearch = async (): Promise<void> => {
    const q = searchQuery.trim()
    if (!q) return
    setBusyAction('search')
    try {
      if (searchMode === 'hybrid') {
        const res = await mediaApi.searchVault(q, searchScope, 30)
        setSearchResult(res)
      } else {
        const res = await mediaApi.assembleVaultTopic(q, 24)
        setAssembleResult(res)
      }
    } catch (error) {
      onNotify(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const requestTopicFromDoc = useCallback((sourcePath: string, title?: string) => {
    if (!onCreateTopicFromDoc) return
    const fallbackName = sourcePath.split('/').pop()?.replace(/\.md$/i, '') ?? sourcePath
    void onCreateTopicFromDoc((title ?? '').trim() || fallbackName, sourcePath)
  }, [onCreateTopicFromDoc])

  const requestDraftFromDoc = useCallback((sourcePath: string, title?: string) => {
    const fallbackName = sourcePath.split('/').pop()?.replace(/\.md$/i, '') ?? sourcePath
    setDraftModal({
      sourcePath,
      title: (title ?? '').trim() || fallbackName,
    })
  }, [])

  const confirmDraftFromDoc = async (): Promise<void> => {
    if (!draftModal) return
    const title = draftModal.title.trim()
    setBusyAction('draft-from-doc')
    try {
      const created = await mediaApi.createDraftFromDoc({
        sourcePath: draftModal.sourcePath,
        title: title || undefined,
      })
      setDraftModal(null)
      onNotify(t('createdDraftNotice', { title: created.summary.title }))
      onOpenDraftInStudio(created)
    } catch (error) {
      onNotify(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const layerCounts = useMemo(
    () => (overview ? countLayerDocs(overview.docs) : null),
    [overview],
  )

  const filteredDocs = useMemo(
    () => (overview ? filterVaultDocs(overview.docs, layerFilter, docFilterText) : []),
    [overview, layerFilter, docFilterText],
  )

  const liveDocWords = useMemo(() => countDraftWords(docText), [docText])

  const filteredWikiIssues = useMemo(() => {
    const issues = lintBundle?.wikiLint.issues ?? []
    if (wikiIssueSeverity === 'all') return issues
    return issues.filter((item) => item.severity === wikiIssueSeverity)
  }, [lintBundle?.wikiLint.issues, wikiIssueSeverity])

  const filteredRawRows = useMemo(() => {
    const rows = lintBundle?.rawLedger.rows ?? []
    if (rawLedgerFilter === 'unreferenced') return rows.filter((r) => !r.compiled)
    if (rawLedgerFilter === 'referenced') return rows.filter((r) => r.compiled)
    return rows
  }, [lintBundle?.rawLedger.rows, rawLedgerFilter])

  if (loading && !overview) {
    return <div style={centerMessageStyle}>{t('knowledgeLoading')}</div>
  }

  if (!overview) {
    return (
      <div style={centerMessageStyle}>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
          <span>{loadError || '未能读取知识库目录，请在设置中确认 vaultDir。'}</span>
          <button type="button" onClick={() => void loadOverview(true)} style={primaryBtnStyle}>
            重试加载
          </button>
        </div>
      </div>
    )
  }

  const stats = overview.lint.vaultStats
  const wikiErrorCount = overview.lint.severityCounts.error ?? 0
  const wikiWarnCount = overview.lint.severityCounts.warning ?? 0
  const draftIssueCount = overview.draftLint.issues.length
  const totalHealthCount = overview.lint.issues.length + draftIssueCount

  const layerCards: Array<{
    key: string
    label: string
    count: number
    sub: string
    targetLayer?: VaultLayer
    isHealth?: boolean
    accent: 'brand' | 'success' | 'warn' | 'error'
  }> = [
    {
      key: 'inbox',
      label: '收件箱',
      count: stats.inbox_to_process,
      sub: `待整理 ${stats.inbox_to_process} 篇`,
      targetLayer: 'inbox',
      accent: stats.inbox_to_process > 0 ? 'warn' : 'brand',
    },
    {
      key: 'raw',
      label: '原始资料',
      count: stats.raw_articles + stats.raw_clips + stats.raw_podcasts,
      sub: `文章 ${stats.raw_articles} · 剪藏 ${stats.raw_clips} · 播客 ${stats.raw_podcasts}`,
      targetLayer: 'raw',
      accent: 'brand',
    },
    {
      key: 'wiki',
      label: '概念库',
      count: overview.lint.totalPages,
      sub: `${overview.lint.graph.communities.length} 主题簇 · ${overview.lint.graph.edges.length} 关联`,
      targetLayer: 'wiki',
      accent: 'success',
    },
    {
      key: 'me',
      label: '个人观察',
      count: stats.me_total,
      sub: `${overview.meCards.length} 篇一手记录`,
      targetLayer: 'me',
      accent: 'warn',
    },
    {
      key: 'outputs',
      label: '创作产出',
      count: stats.outputs_daily + stats.outputs_drafts + stats.outputs_qa + stats.outputs_health,
      sub: `日更 ${stats.outputs_daily} · 底稿 ${stats.outputs_drafts}`,
      targetLayer: 'outputs',
      accent: 'success',
    },
    {
      key: 'memory',
      label: '日志记录',
      count: stats.memory_daily,
      sub: `${stats.memory_daily} 篇日常笔记`,
      targetLayer: 'memory',
      accent: 'brand',
    },
    {
      key: 'health',
      label: '整理与体检',
      count: totalHealthCount,
      sub: `待处理 ${totalHealthCount} 项`,
      isHealth: true,
      accent: wikiErrorCount > 0 ? 'error' : totalHealthCount > 0 ? 'warn' : 'success',
    },
  ]

  const isActiveDocInInbox =
    activeDoc !== null
    && activeDoc.path.startsWith('00_Inbox/To_Process/')
    && activeDoc.path.toLowerCase().endsWith('.md')

  const frontmatterEntries = activeDoc
    ? Object.entries(activeDoc.frontmatter).filter(([, v]) => v !== undefined && v !== null && v !== '')
    : []

  return (
    <div style={studioRootStyle}>
      <div style={subTabBarStyle} role="tablist" aria-label="Knowledge sections">
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, height: '100%' }}>
          {([
            { id: 'overview', label: t('knowledgeTabOverview'), icon: <IconGraph size={13} /> },
            { id: 'reader', label: t('knowledgeTabReader'), icon: <IconBook size={13} /> },
            { id: 'search', label: t('knowledgeTabSearch'), icon: <IconSearch size={13} /> },
            { id: 'health', label: t('knowledgeTabHealth'), icon: <IconShieldCheck size={13} /> },
          ] as const).map((tab) => {
            const active = subTab === tab.id
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setSubTab(tab.id)}
                style={{
                  ...subTabBtnStyle,
                  ...(active ? subTabBtnActiveStyle : {}),
                }}
              >
                {tab.icon}
                <span>{tab.label}</span>
              </button>
            )
          })}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={monoMetaStyle}>
            {t('knowledgeDocCount', { count: overview.docs.length })}
          </span>
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => void loadOverview(false)}
            style={ghostBorderBtnStyle}
          >
            <IconRefresh size={12} />
            <span>{t('knowledgeRefresh')}</span>
          </button>
        </div>
      </div>

      {subTab === 'overview' && (
        <div style={scrollPaneStyle}>
          <div style={statsGridStyle}>
            {layerCards.map((card) => (
              <button
                key={card.key}
                type="button"
                onClick={() => {
                  if (card.isHealth) {
                    setSubTab('health')
                  } else if (card.targetLayer) {
                    setLayerFilter(card.targetLayer)
                    setSubTab('reader')
                  }
                }}
                style={statCardBtnStyle}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={statCardLabelStyle}>{card.label}</span>
                  <span style={statDotStyle(card.accent)} />
                </div>
                <div style={statCardCountStyle}>{card.count}</div>
                <div style={statCardSubStyle}>{card.sub}</div>
              </button>
            ))}
          </div>

          <KnowledgeGraphCanvas
            graph={overview.lint.graph}
            meGraph={overview.meGraph}
            onOpenDoc={(vaultPath) => void openVaultDoc(vaultPath)}
            onDraftFromDoc={requestDraftFromDoc}
            onTopicFromDoc={onCreateTopicFromDoc ? requestTopicFromDoc : undefined}
          />

          <div style={overviewBottomGridStyle}>
            <section style={panelCardStyle}>
              <div style={panelCardHeaderStyle}>
                <span style={{ fontSize: 13, fontWeight: 600 }}>最近日更输出</span>
                <button
                  type="button"
                  onClick={() => {
                    setLayerFilter('outputs')
                    setSubTab('reader')
                  }}
                  style={inlineTextBtnStyle}
                >
                  查看全部
                </button>
              </div>
              {overview.dailyOutputs.length === 0 ? (
                <div style={mutedHintStyle}>暂无近期日更输出</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {overview.dailyOutputs.slice(0, 6).map((item) => (
                    <div key={item.path} style={dailyRowStyle}>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <span style={monoMetaStyle}>{item.date}</span>
                          <button
                            type="button"
                            onClick={() => void openVaultDoc(item.path)}
                            style={docLinkTitleBtnStyle}
                          >
                            {item.title}
                          </button>
                        </div>
                        {item.excerpt && <div style={excerptLineStyle}>{item.excerpt}</div>}
                      </div>
                      <button
                        type="button"
                        onClick={() => requestDraftFromDoc(item.path, item.title)}
                        style={miniAccentBtnStyle}
                      >
                        <IconPen size={11} />
                        <span>{t('draftFromDoc')}</span>
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section style={panelCardStyle}>
              <div style={panelCardHeaderStyle}>
                <span style={{ fontSize: 13, fontWeight: 600 }}>知识库宪章与变更入口</span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={quickDocCardStyle}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontSize: 12, fontWeight: 600 }}>知识库定位说明</span>
                    <button
                      type="button"
                      onClick={() => void openVaultDoc('20_Wiki/purpose.md')}
                      style={ghostBorderBtnStyle}
                    >
                      打开
                    </button>
                  </div>
                  <div style={excerptLineStyle}>
                    {overview.purposeMd ? overview.purposeMd.slice(0, 140) : '定位、编译边界与核心受众规范'}
                  </div>
                </div>

                <div style={quickDocCardStyle}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontSize: 12, fontWeight: 600 }}>知识库更新日志</span>
                    <button
                      type="button"
                      onClick={() => void openVaultDoc('20_Wiki/log.md')}
                      style={ghostBorderBtnStyle}
                    >
                      打开
                    </button>
                  </div>
                  <div style={excerptLineStyle}>
                    {overview.logMd ? overview.logMd.slice(0, 140) : '知识库结构演进与编译维护日志'}
                  </div>
                </div>

                {overview.voiceSpecMd && (
                  <div style={quickDocCardStyle}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontSize: 12, fontWeight: 600 }}>个人写作风格说明</span>
                      <button
                        type="button"
                        onClick={() => void openVaultDoc('25_Me/voice/VOICE_SPEC.md')}
                        style={ghostBorderBtnStyle}
                      >
                        打开
                      </button>
                    </div>
                    <div style={excerptLineStyle}>{overview.voiceSpecMd.slice(0, 140)}</div>
                  </div>
                )}
              </div>
            </section>
          </div>
        </div>
      )}

      {subTab === 'reader' && (
        <div style={readerThreeColStyle}>
          {readerListOpen && (
            <aside style={readerLeftColStyle}>
              <div style={layerPillsWrapStyle}>
                {LAYER_FILTERS.map((lf) => {
                  const count = layerCounts ? layerCounts[lf.id] : 0
                  const active = layerFilter === lf.id
                  return (
                    <button
                      key={lf.id}
                      type="button"
                      onClick={() => setLayerFilter(lf.id)}
                      style={{
                        ...layerPillBtnStyle,
                        ...(active ? layerPillBtnActiveStyle : {}),
                      }}
                    >
                      <span>{lf.label}</span>
                      <span style={{ opacity: 0.72 }}>{count}</span>
                    </button>
                  )
                })}
              </div>

              <div style={searchBoxWrapStyle}>
                <span style={{ color: 'var(--dsw-alias-label-tertiary)', display: 'inline-flex' }}>
                  <IconSearch size={12} />
                </span>
                <input
                  type="text"
                  value={docFilterText}
                  onChange={(e) => setDocFilterText(e.target.value)}
                  placeholder={t('readerFilterPlaceholder')}
                  style={searchInputStyle}
                />
              </div>

              <div style={docListScrollStyle}>
                {filteredDocs.length === 0 ? (
                  <div style={mutedHintStyle}>没有匹配的文档</div>
                ) : (
                  filteredDocs.map((doc) => {
                    const selected = doc.path === activeDoc?.path
                    return (
                      <button
                        key={doc.path}
                        type="button"
                        onClick={() => void openVaultDoc(doc.path)}
                        style={{
                          ...docListItemStyle,
                          ...(selected ? docListItemSelectedStyle : {}),
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                          <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--dsw-alias-label-primary)', textAlign: 'left' }}>
                            {doc.title}
                          </span>
                          <span style={layerMiniTagStyle}>{doc.layer}</span>
                        </div>
                        <div style={docPathMetaStyle}>{doc.path}</div>
                        {(doc.backlinkCount > 0 || doc.outlinkCount > 0) && (
                          <div style={monoMetaStyle}>
                            出链 {doc.outlinkCount} · 反链 {doc.backlinkCount}
                          </div>
                        )}
                      </button>
                    )
                  })
                )}
              </div>
            </aside>
          )}

          <main style={readerCenterColStyle}>
            {activeDoc ? (
              <>
                <div style={readerTopBarStyle}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                    <button
                      type="button"
                      onClick={() => setReaderListOpen((prev) => !prev)}
                      style={ghostBorderBtnStyle}
                      title={t('readerToggleList')}
                    >
                      <IconSidebar size={12} />
                      <span>{readerListOpen ? t('readerCollapseList') : t('readerExpandList')}</span>
                    </button>
                    <span style={docPathHeaderStyle} title={activeDoc.path}>
                      {activeDoc.path}
                    </span>
                    <span style={docDirty || busyAction === 'save-doc' ? unsavedBadgeStyle : savedBadgeStyle}>
                      {docDirty || busyAction === 'save-doc' ? t('saving') : t('savedBadge')}
                    </span>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                    <span style={monoMetaStyle}>
                      {liveDocWords.toLocaleString()} {t('words')}
                    </span>
                    <button
                      type="button"
                      onClick={() => setDocSourceMode((prev) => !prev)}
                      style={ghostBorderBtnStyle}
                    >
                      {docSourceMode ? t('readerMode') : t('sourceMode')}
                    </button>
                    {onCreateTopicFromDoc && (
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() => requestTopicFromDoc(activeDoc.path, activeDoc.title)}
                        style={ghostBorderBtnStyle}
                      >
                        <IconTarget size={12} />
                        <span>{t('topicFromDoc')}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => requestDraftFromDoc(activeDoc.path, activeDoc.title)}
                      style={primaryBtnStyle}
                    >
                      <IconPen size={12} />
                      <span>{t('draftFromDoc')}</span>
                    </button>
                  </div>
                </div>

                <DraftEditor
                  articleKey={docKey}
                  content={docText}
                  snapshots={[]}
                  diffMode={false}
                  sourceMode={docSourceMode}
                  activeSnapshotId={null}
                  focusRange={docFocusRange}
                  busy={busyAction !== null}
                  onChange={(next) => {
                    setDocText(next)
                    const isChanged = next !== activeDoc.raw
                    setDocDirty(isChanged)
                    docTextRef.current = next
                    docDirtyRef.current = isChanged
                    if (isChanged) {
                      if (docSaveTimerRef.current !== null) window.clearTimeout(docSaveTimerRef.current)
                      docSaveTimerRef.current = window.setTimeout(() => {
                        void handleSaveVaultDoc(true)
                      }, 800)
                    }
                  }}
                  onBlur={() => {
                    if (docDirtyRef.current) void handleSaveVaultDoc(true)
                  }}
                  onConsumeFocusRange={() => setDocFocusRange(null)}
                  onRequestSourceMode={() => setDocSourceMode(true)}
                  onSelectSnapshotId={() => {}}
                  onRollback={NOOP_ROLLBACK}
                  onExitDiff={() => {}}
                  mode="vault"
                  frontmatterLabel={t('readerFrontmatter')}
                  frontmatter={activeDoc.frontmatter}
                  linkResolution={activeDoc.linkResolution}
                  onOpenWikilink={(targetPath) => void openVaultDoc(targetPath)}
                  assetBaseDir={activeDoc.dirRel}
                />
              </>
            ) : (
              <>
                {!readerListOpen && (
                  <div style={readerTopBarStyle}>
                    <button
                      type="button"
                      onClick={() => setReaderListOpen(true)}
                      style={ghostBorderBtnStyle}
                    >
                      <IconSidebar size={12} />
                      <span>{t('readerExpandList')}</span>
                    </button>
                  </div>
                )}
                <div style={centerMessageStyle}>{t('readerEmptyDoc')}</div>
              </>
            )}
          </main>

          <aside style={readerRightColStyle}>
            {activeDoc ? (
              <div style={readerRightScrollStyle}>
                {isActiveDocInInbox && (
                  <section style={inboxActionBoxStyle}>
                    <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--dsw-alias-state-warn-primary)' }}>
                      Inbox 待处理文档
                    </div>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      <select
                        value={inboxDest}
                        onChange={(e) => setInboxDest(e.target.value as 'articles' | 'clips')}
                        style={selectInputStyle}
                      >
                        <option value="articles">文章资料</option>
                        <option value="clips">网页剪藏</option>
                      </select>
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() => {
                          const fileName = activeDoc.path.split('/').pop() ?? ''
                          if (fileName) {
                            void handleTriageInbox({ names: [fileName], dryRun: false })
                          }
                        }}
                        style={primaryBtnStyle}
                      >
                        <IconArchive size={12} />
                        <span>{t('readerArchiveToRaw')}</span>
                      </button>
                    </div>
                  </section>
                )}

                <section style={sideSectionStyle}>
                  <div style={sideSectionTitleStyle}>{t('readerFrontmatter')}</div>
                  <div style={kvGridStyle}>
                    <span style={kvKeyStyle}>layer</span>
                    <span style={kvValStyle}>{activeDoc.layer}</span>
                    {frontmatterEntries.slice(0, 10).map(([k, v]) => (
                      <div key={k} style={{ display: 'contents' }}>
                        <span style={kvKeyStyle}>{k}</span>
                        <span style={kvValStyle}>{formatFrontmatterValue(v)}</span>
                      </div>
                    ))}
                  </div>
                </section>

                <section style={sideSectionStyle}>
                  <div style={sideSectionTitleStyle}>
                    {t('readerOutlinks')} ({activeDoc.resolvedOutlinks.length})
                  </div>
                  {activeDoc.resolvedOutlinks.length === 0 ? (
                    <div style={mutedHintStyle}>无已解析出链</div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      {activeDoc.resolvedOutlinks.map((link) => (
                        <button
                          key={link.path}
                          type="button"
                          onClick={() => void openVaultDoc(link.path)}
                          style={sideLinkBtnStyle}
                          title={link.path}
                        >
                          <IconLink size={11} />
                          <span>{link.label}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </section>

                {activeDoc.deadLinks.length > 0 && (
                  <section style={sideSectionStyle}>
                    <div style={sideSectionTitleStyle}>
                      {t('readerDeadLinks')} ({activeDoc.deadLinks.length})
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                      {activeDoc.deadLinks.map((dead) => (
                        <span key={dead} style={deadLinkPillStyle}>
                          [[{dead}]]
                        </span>
                      ))}
                    </div>
                  </section>
                )}

                <section style={sideSectionStyle}>
                  <div style={sideSectionTitleStyle}>
                    {t('readerBacklinks')} ({activeDoc.backlinks.length})
                  </div>
                  {activeDoc.backlinks.length === 0 ? (
                    <div style={mutedHintStyle}>暂无反向引用</div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {activeDoc.backlinks.map((bl) => (
                        <button
                          key={bl.path}
                          type="button"
                          onClick={() => void openVaultDoc(bl.path)}
                          style={backlinkCardBtnStyle}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                            <span style={{ fontSize: 12, fontWeight: 600 }}>{bl.title}</span>
                            <span style={layerMiniTagStyle}>{bl.layer}</span>
                          </div>
                          <div style={docPathMetaStyle}>{bl.path}</div>
                          {bl.snippet && <div style={excerptLineStyle}>{bl.snippet}</div>}
                        </button>
                      ))}
                    </div>
                  )}
                </section>

                <section style={sideSectionStyle}>
                  <div style={sideSectionTitleStyle}>
                    {t('readerToc')} ({activeDoc.toc.length})
                  </div>
                  {activeDoc.toc.length === 0 ? (
                    <div style={mutedHintStyle}>暂无标题大纲</div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                      {activeDoc.toc.map((heading, idx) => (
                        <button
                          key={`${heading.level}-${heading.text}-${idx}`}
                          type="button"
                          onClick={() => {
                            const range = findHeadingRange(docText, heading.level, heading.text)
                            if (range) {
                              setDocFocusRange({
                                start: range.start,
                                end: range.end,
                                nonce: Date.now(),
                              })
                            }
                          }}
                          style={{
                            ...tocItemBtnStyle,
                            paddingLeft: 6 + (heading.level - 1) * 10,
                          }}
                        >
                          {heading.text}
                        </button>
                      ))}
                    </div>
                  )}
                </section>
              </div>
            ) : (
              <div style={mutedHintStyle}>打开文档后在此查看元数据、出链、反链与大纲。</div>
            )}
          </aside>
        </div>
      )}

      {subTab === 'health' && lintBundle && (
        <div style={scrollPaneStyle}>
          <div style={healthTopRowStyle}>
            <div style={healthMetricCardStyle}>
              <span style={statCardLabelStyle}>{t('healthWikiIssues')}</span>
              <span style={statCardCountStyle}>{lintBundle.wikiLint.totalPages}</span>
              <span style={statCardSubStyle}>
                Err {lintBundle.wikiLint.severityCounts.error ?? 0} · Warn {lintBundle.wikiLint.severityCounts.warning ?? 0} · Info {lintBundle.wikiLint.severityCounts.info ?? 0}
              </span>
            </div>
            <div style={healthMetricCardStyle}>
              <span style={statCardLabelStyle}>{t('healthDraftIssues')}</span>
              <span style={statCardCountStyle}>{lintBundle.draftLint.articles.length}</span>
              <span style={statCardSubStyle}>{lintBundle.draftLint.issues.length} 条草稿检查提示</span>
            </div>
            <div style={healthMetricCardStyle}>
              <span style={statCardLabelStyle}>Raw 台账</span>
              <span style={statCardCountStyle}>{lintBundle.rawLedger.raw_total}</span>
              <span style={statCardSubStyle}>
                已引用 {lintBundle.rawLedger.referenced} · 未编译 {lintBundle.rawLedger.unreferenced}
              </span>
            </div>
            <div style={healthMetricCardStyle}>
              <span style={statCardLabelStyle}>Inbox 待处理</span>
              <span style={statCardCountStyle}>{lintBundle.inboxItems.length}</span>
              <span style={statCardSubStyle}>收件箱待整理</span>
            </div>
          </div>

          <div style={healthActionBarStyle}>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleSyncIndex()}
              style={primaryBtnStyle}
            >
              <IconLayers size={12} />
              <span>{t('healthSyncIndex')}</span>
            </button>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleWriteHealthReport()}
              style={ghostBorderBtnStyle}
            >
              <IconShieldCheck size={12} />
              <span>{t('healthWriteReport')}</span>
            </button>
            {latestHealthReport && (
              <button
                type="button"
                onClick={() => void openVaultDoc(latestHealthReport)}
                style={miniAccentBtnStyle}
              >
                <IconFile size={12} />
                <span>{t('healthOpenReport')} ({latestHealthReport})</span>
              </button>
            )}
          </div>

          <section style={panelCardStyle}>
            <div style={panelCardHeaderStyle}>
              <span style={{ fontSize: 13, fontWeight: 600 }}>
                {t('healthInboxTitle')} ({lintBundle.inboxItems.length})
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <select
                  value={inboxDest}
                  onChange={(e) => setInboxDest(e.target.value as 'articles' | 'clips')}
                  style={selectInputStyle}
                >
                  <option value="articles">归档至文章资料</option>
                  <option value="clips">归档至网页剪藏</option>
                </select>
                <button
                  type="button"
                  disabled={busyAction !== null || lintBundle.inboxItems.length === 0}
                  onClick={() => void handleTriageInbox({ dryRun: true })}
                  style={ghostBorderBtnStyle}
                >
                  {t('healthDryRun')}
                </button>
                <button
                  type="button"
                  disabled={busyAction !== null || lintBundle.inboxItems.length === 0}
                  onClick={() => void handleTriageInbox({ dryRun: false })}
                  style={primaryBtnStyle}
                >
                  {t('healthArchiveAll')}
                </button>
              </div>
            </div>

            {lintBundle.inboxItems.length === 0 ? (
              <div style={mutedHintStyle}>收件箱当前已清空。</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {lintBundle.inboxItems.map((item) => (
                  <div key={item.name} style={healthRowStyle}>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <button
                        type="button"
                        onClick={() => void openVaultDoc(`00_Inbox/To_Process/${item.name}`)}
                        style={docLinkTitleBtnStyle}
                      >
                        {item.name}
                      </button>
                      <div style={monoMetaStyle}>
                        {item.date || '无日期'} · {item.channel || 'unknown'} · {item.sizeKb} KB
                        {item.assets.length > 0 ? ` · ${item.assets.length} 资源目录` : ''}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() => void handleTriageInbox({ names: [item.name], dryRun: true })}
                        style={ghostBorderBtnStyle}
                      >
                        预览
                      </button>
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() => void handleTriageInbox({ names: [item.name], dryRun: false })}
                        style={miniAccentBtnStyle}
                      >
                        {t('healthArchive')}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {triageResult && (
              <div style={triageResultBoxStyle}>
                <div style={{ fontSize: 12, fontWeight: 600 }}>
                  {triageResult.dryRun ? '整理预览结果' : '归档执行结果'} ({triageResult.actions.length} 项)
                </div>
                {triageResult.actions.map((act) => (
                  <div key={act.name} style={monoMetaStyle}>
                    [{act.status}] {act.name} -&gt; {act.destRel}
                  </div>
                ))}
              </div>
            )}
          </section>

          <div style={overviewBottomGridStyle}>
            <section style={panelCardStyle}>
              <div style={panelCardHeaderStyle}>
                <span style={{ fontSize: 13, fontWeight: 600 }}>
                  {t('healthWikiIssues')} ({filteredWikiIssues.length})
                </span>
                <div style={{ display: 'flex', gap: 4 }}>
                  {(['all', 'error', 'warning', 'info'] as const).map((sev) => (
                    <button
                      key={sev}
                      type="button"
                      onClick={() => setWikiIssueSeverity(sev)}
                      style={{
                        ...layerPillBtnStyle,
                        ...(wikiIssueSeverity === sev ? layerPillBtnActiveStyle : {}),
                      }}
                    >
                      {sev}
                    </button>
                  ))}
                </div>
              </div>
              {filteredWikiIssues.length === 0 ? (
                <div style={mutedHintStyle}>无匹配问题。</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 320, overflowY: 'auto' }}>
                  {filteredWikiIssues.slice(0, 60).map((issue, idx) => (
                    <button
                      key={`${issue.page}-${issue.category}-${idx}`}
                      type="button"
                      onClick={() => void openVaultDoc(toVaultDocPath(issue.page))}
                      style={issueItemBtnStyle}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                        <span style={severityBadgeStyle(issue.severity)}>{issue.severity}</span>
                        <span style={monoMetaStyle}>{issue.page}</span>
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--dsw-alias-label-primary)', textAlign: 'left' }}>
                        {issue.issue}
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </section>

            <section style={panelCardStyle}>
              <div style={panelCardHeaderStyle}>
                <span style={{ fontSize: 13, fontWeight: 600 }}>
                  {t('healthCompilePriority')} ({lintBundle.wikiLint.compilePriority.length})
                </span>
              </div>
              {lintBundle.wikiLint.compilePriority.length === 0 ? (
                <div style={mutedHintStyle}>暂无待编译高频死链概念。</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 320, overflowY: 'auto' }}>
                  {lintBundle.wikiLint.compilePriority.slice(0, 20).map((item) => (
                    <div key={item.concept} style={priorityRowStyle}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <span style={{ fontSize: 12, fontWeight: 600 }}>[[{item.concept}]]</span>
                        <span style={monoMetaStyle}>被引用 {item.refCount} 次</span>
                      </div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                        {item.pages.slice(0, 5).map((page) => (
                          <button
                            key={page}
                            type="button"
                            onClick={() => void openVaultDoc(toVaultDocPath(page))}
                            style={miniChipLinkStyle}
                          >
                            {page}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>

          <div style={overviewBottomGridStyle}>
            <section style={panelCardStyle}>
              <div style={panelCardHeaderStyle}>
                <span style={{ fontSize: 13, fontWeight: 600 }}>
                  {t('healthDraftIssues')} ({lintBundle.draftLint.issues.length})
                </span>
              </div>
              {lintBundle.draftLint.issues.length === 0 ? (
                <div style={mutedHintStyle}>所有底稿结构均符合规范。</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 280, overflowY: 'auto' }}>
                  {lintBundle.draftLint.issues.map((issue, idx) => (
                    <button
                      key={`${issue.slug}-${issue.code}-${idx}`}
                      type="button"
                      onClick={() => void openVaultDoc(resolveDraftIssuePath(issue.slug, overview.docs))}
                      style={issueItemBtnStyle}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                        <span style={severityBadgeStyle(issue.severity)}>{issue.severity}</span>
                        <span style={monoMetaStyle}>{issue.slug}</span>
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--dsw-alias-label-primary)', textAlign: 'left' }}>
                        [{issue.code}] {issue.message}
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </section>

            <section style={panelCardStyle}>
              <div style={panelCardHeaderStyle}>
                <span style={{ fontSize: 13, fontWeight: 600 }}>
                  {t('healthRawLedger')} ({filteredRawRows.length})
                </span>
                <div style={{ display: 'flex', gap: 4 }}>
                  {([
                    { id: 'all', label: '全部' },
                    { id: 'unreferenced', label: '未引用' },
                    { id: 'referenced', label: '已引用' },
                  ] as const).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setRawLedgerFilter(f.id)}
                      style={{
                        ...layerPillBtnStyle,
                        ...(rawLedgerFilter === f.id ? layerPillBtnActiveStyle : {}),
                      }}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>
              {filteredRawRows.length === 0 ? (
                <div style={mutedHintStyle}>暂无匹配的原始资料记录。</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 280, overflowY: 'auto' }}>
                  {filteredRawRows.slice(0, 50).map((row) => (
                    <div key={row.path} style={priorityRowStyle}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                        <button
                          type="button"
                          onClick={() => void openVaultDoc(row.path)}
                          style={docLinkTitleBtnStyle}
                        >
                          {row.path}
                        </button>
                        <span style={row.compiled ? savedBadgeStyle : layerMiniTagStyle}>
                          {row.compiled ? `已引用 (${row.referenced_by.length})` : '按需检索'}
                        </span>
                      </div>
                      {row.referenced_by.length > 0 && (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                          {row.referenced_by.map((stem) => {
                            const resolved = resolveWikiStemPath(stem, overview.docs)
                            return resolved ? (
                              <button
                                key={stem}
                                type="button"
                                onClick={() => void openVaultDoc(resolved)}
                                style={miniChipLinkStyle}
                              >
                                [[{stem}]]
                              </button>
                            ) : (
                              <span key={stem} style={monoMetaStyle}>[[{stem}]]</span>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        </div>
      )}

      {subTab === 'search' && (
        <div style={scrollPaneStyle}>
          <div style={searchControlBarStyle}>
            <div style={segmentedWrapStyle}>
              <button
                type="button"
                onClick={() => setSearchMode('hybrid')}
                style={{
                  ...segmentBtnStyle,
                  ...(searchMode === 'hybrid' ? segmentBtnActiveStyle : {}),
                }}
              >
                {t('searchModeHybrid')}
              </button>
              <button
                type="button"
                onClick={() => setSearchMode('topic')}
                style={{
                  ...segmentBtnStyle,
                  ...(searchMode === 'topic' ? segmentBtnActiveStyle : {}),
                }}
              >
                {t('searchModeTopic')}
              </button>
            </div>

            {searchMode === 'hybrid' && (
              <select
                value={searchScope}
                onChange={(e) => setSearchScope(e.target.value as SearchScope)}
                style={selectInputStyle}
              >
                {SEARCH_SCOPES.map((s) => (
                  <option key={s.id} value={s.id}>{s.label}</option>
                ))}
              </select>
            )}

            <div style={{ ...searchBoxWrapStyle, flex: 1, margin: 0, minWidth: 220 }}>
              <span style={{ color: 'var(--dsw-alias-label-tertiary)', display: 'inline-flex' }}>
                <IconSearch size={13} />
              </span>
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleRunSearch()
                }}
                placeholder={t('searchPlaceholder')}
                style={searchInputStyle}
              />
            </div>

            <button
              type="button"
              disabled={busyAction === 'search' || !searchQuery.trim()}
              onClick={() => void handleRunSearch()}
              style={primaryBtnStyle}
            >
              {busyAction === 'search' ? '检索中...' : t('searchSubmit')}
            </button>
          </div>

          {searchMode === 'hybrid' && searchResult && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={monoMetaStyle}>
                关键词 &ldquo;{searchResult.query}&rdquo; · 命中 {searchResult.totalHits} 条
              </div>
              {searchResult.results.length === 0 ? (
                <div style={panelCardStyle}>
                  <span style={mutedHintStyle}>未找到相关文档，可以试试切换检索范围或使用更短的关键词。</span>
                </div>
              ) : (
                searchResult.results.map((item) => (
                  <div key={item.path} style={searchResultCardStyle}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span style={matchModeBadgeStyle(item.matchMode)}>{item.matchMode}</span>
                        <span style={layerMiniTagStyle}>{item.layer}</span>
                        <button
                          type="button"
                          onClick={() => void openVaultDoc(item.path)}
                          style={docLinkTitleBtnStyle}
                        >
                          {item.title}
                        </button>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span style={monoMetaStyle}>
                          score {item.score.toFixed(2)} (kw {item.keywordScore.toFixed(1)} / graph {item.graphScore.toFixed(1)})
                        </span>
                        <button
                          type="button"
                          onClick={() => void openVaultDoc(item.path)}
                          style={ghostBorderBtnStyle}
                        >
                          {t('searchOpenDoc')}
                        </button>
                        <button
                          type="button"
                          onClick={() => requestDraftFromDoc(item.path, item.title)}
                          style={miniAccentBtnStyle}
                        >
                          <IconPen size={11} />
                          <span>{t('draftFromDoc')}</span>
                        </button>
                      </div>
                    </div>
                    <div style={docPathMetaStyle}>{item.path}</div>
                    {item.snippet && <div style={excerptLineStyle}>{item.snippet}</div>}
                  </div>
                ))
              )}
            </div>
          )}

          {searchMode === 'topic' && assembleResult && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={panelCardStyle}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                  <span style={{ fontSize: 13, fontWeight: 600 }}>
                    盘料评估：{assembleResult.topic}
                  </span>
                  <span style={monoMetaStyle}>
                    个人观察与日更 {assembleResult.assessment.counts.me_and_daily} · 概念库 {assembleResult.assessment.counts.wiki} · 资料与收件箱 {assembleResult.assessment.counts.raw_and_inbox}
                  </span>
                </div>
                <div style={{ fontSize: 13, color: 'var(--dsw-alias-label-primary)' }}>
                  {assembleResult.assessment.verdict}
                </div>
                {assembleResult.assessment.onDemandCompileCandidates.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                    <span style={{ fontSize: 12, color: 'var(--dsw-alias-state-warn-primary)', fontWeight: 600 }}>
                      待按需编译：
                    </span>
                    {assembleResult.assessment.onDemandCompileCandidates.map((cand) => (
                      <button
                        key={cand.path}
                        type="button"
                        onClick={() => void openVaultDoc(cand.path)}
                        style={miniChipLinkStyle}
                      >
                        {cand.title}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {([
                { key: 'me_and_daily', label: '个人观察与日更', items: assembleResult.buckets.me_and_daily },
                { key: 'wiki', label: '概念与实体笔记', items: assembleResult.buckets.wiki },
                { key: 'raw_and_inbox', label: '原始资料与收件箱', items: assembleResult.buckets.raw_and_inbox },
                { key: 'other_outputs', label: '其他输出产物', items: assembleResult.buckets.other_outputs },
              ] as const).map((bucket) => (
                <section key={bucket.key} style={panelCardStyle}>
                  <div style={panelCardHeaderStyle}>
                    <span style={{ fontSize: 13, fontWeight: 600 }}>
                      {bucket.label} ({bucket.items.length})
                    </span>
                  </div>
                  {bucket.items.length === 0 ? (
                    <div style={mutedHintStyle}>本桶暂无命中素材</div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {bucket.items.map((item) => (
                        <div key={item.path} style={dailyRowStyle}>
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              <span style={layerMiniTagStyle}>{item.layer}</span>
                              <button
                                type="button"
                                onClick={() => void openVaultDoc(item.path)}
                                style={docLinkTitleBtnStyle}
                              >
                                {item.title}
                              </button>
                            </div>
                            <div style={docPathMetaStyle}>{item.path}</div>
                            {item.snippet && <div style={excerptLineStyle}>{item.snippet}</div>}
                          </div>
                          <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                            <button
                              type="button"
                              onClick={() => void openVaultDoc(item.path)}
                              style={ghostBorderBtnStyle}
                            >
                              {t('searchOpenDoc')}
                            </button>
                            <button
                              type="button"
                              onClick={() => requestDraftFromDoc(item.path, item.title)}
                              style={miniAccentBtnStyle}
                            >
                              <IconPen size={11} />
                              <span>{t('draftFromDoc')}</span>
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              ))}
            </div>
          )}
        </div>
      )}

      {draftModal && (
        <div style={modalOverlayStyle}>
          <div style={modalBoxStyle}>
            <div style={modalHeaderStyle}>
              <span style={{ fontSize: 14, fontWeight: 600 }}>{t('draftFromDocTitle')}</span>
              <button type="button" onClick={() => setDraftModal(null)} style={ghostBtnStyle}>
                {t('close')}
              </button>
            </div>
            <div style={modalBodyStyle}>
              <div style={{ fontSize: 12, color: 'var(--dsw-alias-label-secondary)' }}>
                {t('draftFromDocSourceLabel')}
              </div>
              <div style={sourcePathPreviewStyle}>{draftModal.sourcePath}</div>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                <span style={{ color: 'var(--dsw-alias-label-secondary)' }}>{t('draftFromDocTitleLabel')}</span>
                <input
                  type="text"
                  autoFocus
                  value={draftModal.title}
                  onChange={(e) => setDraftModal((curr) => (curr ? { ...curr, title: e.target.value } : null))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void confirmDraftFromDoc()
                    if (e.key === 'Escape') setDraftModal(null)
                  }}
                  style={modalInputStyle}
                />
              </label>
            </div>
            <div style={modalFooterStyle}>
              <button type="button" onClick={() => setDraftModal(null)} style={ghostBorderBtnStyle}>
                {t('cancel')}
              </button>
              <button
                type="button"
                disabled={busyAction === 'draft-from-doc'}
                onClick={() => void confirmDraftFromDoc()}
                style={primaryBtnStyle}
              >
                {busyAction === 'draft-from-doc' ? '创建中...' : t('draftFromDocConfirm')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function statDotStyle(accent: 'brand' | 'success' | 'warn' | 'error'): CSSProperties {
  const color =
    accent === 'error'
      ? 'var(--dsw-alias-state-error-primary)'
      : accent === 'warn'
        ? 'var(--dsw-alias-state-warn-primary)'
        : accent === 'success'
          ? 'var(--dsw-alias-state-success-primary)'
          : 'var(--dsw-alias-brand-primary)'
  return {
    width: 8,
    height: 8,
    borderRadius: '50%',
    backgroundColor: color,
  }
}

function severityBadgeStyle(sev: 'error' | 'warning' | 'info'): CSSProperties {
  const color =
    sev === 'error'
      ? 'var(--dsw-alias-state-error-primary)'
      : sev === 'warning'
        ? 'var(--dsw-alias-state-warn-primary)'
        : 'var(--dsw-alias-brand-primary)'
  return {
    padding: '1px 6px',
    borderRadius: 'var(--dsw-radius-sm)',
    backgroundColor: `color-mix(in srgb, ${color} 14%, transparent)`,
    color,
    fontSize: 11,
    fontWeight: 600,
  }
}

function matchModeBadgeStyle(mode: 'both' | 'keyword' | 'graph'): CSSProperties {
  const color =
    mode === 'both'
      ? 'var(--dsw-alias-state-success-primary)'
      : mode === 'graph'
        ? 'var(--dsw-alias-state-warn-primary)'
        : 'var(--dsw-alias-brand-primary)'
  return {
    padding: '1px 6px',
    borderRadius: 'var(--dsw-radius-sm)',
    backgroundColor: `color-mix(in srgb, ${color} 15%, transparent)`,
    color,
    fontSize: 11,
    fontWeight: 600,
  }
}

const studioRootStyle: CSSProperties = {
  flex: 1,
  display: 'flex',
  flexDirection: 'column',
  minHeight: 0,
  minWidth: 0,
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
}

const subTabBarStyle: CSSProperties = {
  height: 40,
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: 10,
  padding: '0 20px',
  borderBottom: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  flexShrink: 0,
}

const subTabBtnStyle: CSSProperties = {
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

const subTabBtnActiveStyle: CSSProperties = {
  borderBottomColor: 'var(--dsw-alias-brand-primary)',
  color: 'var(--dsw-alias-label-primary)',
  fontWeight: 600,
}

const scrollPaneStyle: CSSProperties = {
  flex: 1,
  overflowY: 'auto',
  padding: 16,
  display: 'flex',
  flexDirection: 'column',
  gap: 14,
}

const statsGridStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
  gap: 10,
}

const statCardBtnStyle: CSSProperties = {
  textAlign: 'left',
  padding: '10px 12px',
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  cursor: 'pointer',
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
}

const statCardLabelStyle: CSSProperties = {
  fontSize: 12,
  fontWeight: 600,
  color: 'var(--dsw-alias-label-secondary)',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
}

const statCardCountStyle: CSSProperties = {
  fontSize: 22,
  fontWeight: 700,
  color: 'var(--dsw-alias-label-primary)',
  lineHeight: 1.2,
}

const statCardSubStyle: CSSProperties = {
  fontSize: 11,
  color: 'var(--dsw-alias-label-tertiary)',
}

const overviewBottomGridStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))',
  gap: 12,
}

const panelCardStyle: CSSProperties = {
  padding: 14,
  borderRadius: 'var(--dsw-radius-lg)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
}

const panelCardHeaderStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: 8,
  flexWrap: 'wrap',
}

const dailyRowStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: 10,
  padding: '8px 10px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l1)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
}

const quickDocCardStyle: CSSProperties = {
  padding: '9px 10px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l1)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
}

const docLinkTitleBtnStyle: CSSProperties = {
  padding: 0,
  border: 'none',
  backgroundColor: 'transparent',
  color: 'var(--dsw-alias-brand-primary)',
  fontSize: 13,
  fontWeight: 600,
  cursor: 'pointer',
  textAlign: 'left',
}

const excerptLineStyle: CSSProperties = {
  fontSize: 12,
  color: 'var(--dsw-alias-label-secondary)',
  lineHeight: 1.5,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  display: '-webkit-box',
  WebkitLineClamp: 2,
  WebkitBoxOrient: 'vertical',
}

const readerThreeColStyle: CSSProperties = {
  flex: 1,
  display: 'flex',
  minHeight: 0,
  minWidth: 0,
  overflow: 'hidden',
}

const readerLeftColStyle: CSSProperties = {
  width: 240,
  flexShrink: 0,
  display: 'flex',
  flexDirection: 'column',
  borderRight: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  minHeight: 0,
  minWidth: 0,
}

const layerPillsWrapStyle: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: 4,
  padding: '10px 10px 6px',
}

const layerPillBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  padding: '3px 7px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 11,
  cursor: 'pointer',
}

const layerPillBtnActiveStyle: CSSProperties = {
  borderColor: 'var(--dsw-alias-brand-primary)',
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, var(--dsw-alias-bg-layer-1))',
  color: 'var(--dsw-alias-brand-primary)',
  fontWeight: 600,
}

const searchBoxWrapStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  margin: '4px 10px 8px',
  padding: '6px 8px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
}

const searchInputStyle: CSSProperties = {
  flex: 1,
  minWidth: 0,
  border: 'none',
  outline: 'none',
  backgroundColor: 'transparent',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 12,
}

const docListScrollStyle: CSSProperties = {
  flex: 1,
  overflowY: 'auto',
  padding: '0 10px 12px',
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
}

const docListItemStyle: CSSProperties = {
  width: '100%',
  textAlign: 'left',
  padding: '8px 9px',
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid var(--dsw-alias-border-l1)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  cursor: 'pointer',
  display: 'flex',
  flexDirection: 'column',
  gap: 3,
}

const docListItemSelectedStyle: CSSProperties = {
  borderColor: 'var(--dsw-alias-brand-primary)',
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-brand-primary) 8%, var(--dsw-alias-bg-layer-1))',
}

const layerMiniTagStyle: CSSProperties = {
  padding: '1px 5px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 10,
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
}

const docPathMetaStyle: CSSProperties = {
  fontSize: 11,
  color: 'var(--dsw-alias-label-tertiary)',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}

const readerCenterColStyle: CSSProperties = {
  flex: 1,
  minWidth: 320,
  minHeight: 0,
  overflow: 'hidden',
  display: 'flex',
  flexDirection: 'column',
}

const readerTopBarStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: 10,
  padding: '9px 16px',
  borderBottom: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  flexShrink: 0,
}

const docPathHeaderStyle: CSSProperties = {
  fontSize: 12,
  color: 'var(--dsw-alias-label-secondary)',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}

const readerRightColStyle: CSSProperties = {
  width: 260,
  flexShrink: 0,
  borderLeft: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  display: 'flex',
  flexDirection: 'column',
  minHeight: 0,
  minWidth: 0,
}

const readerRightScrollStyle: CSSProperties = {
  flex: 1,
  overflowY: 'auto',
  padding: 12,
  display: 'flex',
  flexDirection: 'column',
  gap: 14,
}

const inboxActionBoxStyle: CSSProperties = {
  padding: 10,
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 38%, var(--dsw-alias-border-l2))',
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-warn-primary) 10%, var(--dsw-alias-bg-layer-2))',
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
}

const sideSectionStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
}

const sideSectionTitleStyle: CSSProperties = {
  fontSize: 12,
  fontWeight: 600,
  color: 'var(--dsw-alias-label-secondary)',
}

const kvGridStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '76px 1fr',
  gap: '4px 8px',
  padding: 8,
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l1)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  fontSize: 11,
}

const kvKeyStyle: CSSProperties = {
  color: 'var(--dsw-alias-label-tertiary)',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
}

const kvValStyle: CSSProperties = {
  color: 'var(--dsw-alias-label-primary)',
  wordBreak: 'break-word',
}

const sideLinkBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  padding: '5px 8px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l1)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-brand-primary)',
  fontSize: 12,
  cursor: 'pointer',
  textAlign: 'left',
}

const deadLinkPillStyle: CSSProperties = {
  padding: '2px 7px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px dashed var(--dsw-alias-state-warn-primary)',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 11,
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
}

const backlinkCardBtnStyle: CSSProperties = {
  width: '100%',
  textAlign: 'left',
  padding: '7px 9px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l1)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-primary)',
  cursor: 'pointer',
  display: 'flex',
  flexDirection: 'column',
  gap: 3,
}

const tocItemBtnStyle: CSSProperties = {
  width: '100%',
  textAlign: 'left',
  padding: '4px 6px',
  border: 'none',
  borderRadius: 'var(--dsw-radius-sm)',
  backgroundColor: 'transparent',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 12,
  cursor: 'pointer',
}

const healthTopRowStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
  gap: 10,
}

const healthMetricCardStyle: CSSProperties = {
  padding: '12px 14px',
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
}

const healthActionBarStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  flexWrap: 'wrap',
  gap: 8,
}

const healthRowStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: 10,
  padding: '8px 10px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l1)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
}

const triageResultBoxStyle: CSSProperties = {
  padding: 10,
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
}

const issueItemBtnStyle: CSSProperties = {
  width: '100%',
  textAlign: 'left',
  padding: '8px 10px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l1)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  cursor: 'pointer',
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
}

const priorityRowStyle: CSSProperties = {
  padding: '8px 10px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l1)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
}

const miniChipLinkStyle: CSSProperties = {
  padding: '2px 7px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-brand-primary)',
  fontSize: 11,
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  cursor: 'pointer',
}

const searchControlBarStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  flexWrap: 'wrap',
  padding: 12,
  borderRadius: 'var(--dsw-radius-lg)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
}

const segmentedWrapStyle: CSSProperties = {
  display: 'inline-flex',
  padding: 2,
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  gap: 2,
}

const segmentBtnStyle: CSSProperties = {
  padding: '4px 10px',
  border: 'none',
  borderRadius: 'var(--dsw-radius-sm)',
  backgroundColor: 'transparent',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 12,
  cursor: 'pointer',
}

const segmentBtnActiveStyle: CSSProperties = {
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  fontWeight: 600,
}

const searchResultCardStyle: CSSProperties = {
  padding: '10px 12px',
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  display: 'flex',
  flexDirection: 'column',
  gap: 5,
}

const selectInputStyle: CSSProperties = {
  padding: '5px 8px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 12,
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

const saveInlineBtnStyle: CSSProperties = {
  padding: '3px 9px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: 'none',
  backgroundColor: 'var(--dsw-alias-state-success-primary)',
  color: 'var(--dsw-alias-label-primary-foreground)',
  fontSize: 11,
  fontWeight: 600,
  cursor: 'pointer',
}

const primaryBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  padding: '5px 11px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: 'none',
  backgroundColor: 'var(--dsw-alias-state-success-primary)',
  color: 'var(--dsw-alias-label-primary-foreground)',
  fontSize: 12,
  fontWeight: 600,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const ghostBorderBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  padding: '4px 9px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 11,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const miniAccentBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  padding: '4px 8px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid color-mix(in srgb, var(--dsw-alias-state-success-primary) 35%, var(--dsw-alias-border-l2))',
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, var(--dsw-alias-bg-layer-1))',
  color: 'var(--dsw-alias-state-success-primary)',
  fontSize: 11,
  fontWeight: 600,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const inlineTextBtnStyle: CSSProperties = {
  padding: 0,
  border: 'none',
  backgroundColor: 'transparent',
  color: 'var(--dsw-alias-brand-primary)',
  fontSize: 12,
  cursor: 'pointer',
}

const ghostBtnStyle: CSSProperties = {
  padding: '3px 7px',
  border: 'none',
  backgroundColor: 'transparent',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 12,
  cursor: 'pointer',
}

const monoMetaStyle: CSSProperties = {
  fontSize: 11,
  color: 'var(--dsw-alias-label-tertiary)',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
}

const mutedHintStyle: CSSProperties = {
  fontSize: 12,
  color: 'var(--dsw-alias-label-tertiary)',
  lineHeight: 1.5,
}

const centerMessageStyle: CSSProperties = {
  flex: 1,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  color: 'var(--dsw-alias-label-tertiary)',
  fontSize: 13,
}

const modalOverlayStyle: CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: 9100,
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-bg-layer-1) 70%, transparent)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 20,
}

const modalBoxStyle: CSSProperties = {
  width: 'min(460px, 94vw)',
  borderRadius: 'var(--dsw-radius-lg)',
  border: '1px solid var(--dsw-alias-border-l3)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  boxShadow: 'var(--dsw-elevation-overlay)',
  display: 'flex',
  flexDirection: 'column',
}

const modalHeaderStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  padding: '12px 16px',
  borderBottom: '1px solid var(--dsw-alias-border-l2)',
}

const modalBodyStyle: CSSProperties = {
  padding: 16,
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
}

const sourcePathPreviewStyle: CSSProperties = {
  padding: '6px 9px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l1)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 12,
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
}

const modalInputStyle: CSSProperties = {
  padding: '7px 9px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 13,
  outline: 'none',
}

const modalFooterStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'flex-end',
  gap: 8,
  padding: '12px 16px',
  borderTop: '1px solid var(--dsw-alias-border-l2)',
}
