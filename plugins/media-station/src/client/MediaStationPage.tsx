import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import type {
  AiCheckFinding,
  ArticleDetail,
  ArticleSummary,
  AspectRatio,
  DbsSkillInfo,
  DraftSnapshot,
  MediaStationSettingsPatch,
  MediaStationSettingsView,
  PlatformId,
  ProviderGroupView,
  WechatStyleId,
  WechatStyleOption,
} from '../shared/api.ts'
import { countDraftWords, normalizeLineEndings } from '../shared/draftBlocks.ts'
import { mediaApi } from './api.ts'
import { DraftEditor, type FocusTarget, type SelectionRange } from './DraftEditor.tsx'
import {
  IconArchive,
  IconBook,
  IconFile,
  IconFolder,
  IconPen,
  IconPlus,
  IconSearch,
  IconSettings,
} from './Icons.tsx'
import { InterviewPanel } from './InterviewPanel.tsx'
import { KnowledgeStudio } from './KnowledgeStudio.tsx'
import type { MessageKey } from './locales.ts'
import { RightPanel, type RightTab } from './RightPanel.tsx'
import { SettingsModal } from './SettingsModal.tsx'
import { WorkflowColumn, type WorkflowTab } from './WorkflowColumn.tsx'

export type Translate = (key: string, params?: Record<string, unknown>) => string

function formatShortDate(iso: string): string {
  const d = new Date(iso)
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${mm}/${dd}`
}

function shortDraftsLabel(draftsDir: string): string {
  const clean = draftsDir.replace(/\/+$/, '')
  const parts = clean.split('/')
  if (parts.length >= 2) {
    return `${parts[parts.length - 2]}/${parts[parts.length - 1]}/`
  }
  return `${clean}/`
}

export function MediaStationPage({ t }: { t: TranslateNS<'media-station'> }): ReactElement {
  const [articles, setArticles] = useState<ArticleSummary[]>([])
  const [skills, setSkills] = useState<DbsSkillInfo[]>([])
  const [settings, setSettings] = useState<MediaStationSettingsView | null>(null)
  const [catalog, setCatalog] = useState<ProviderGroupView[]>([])
  const [wechatStyles, setWechatStyles] = useState<WechatStyleOption[]>([])

  const [filterText, setFilterText] = useState('')
  const [activeSlug, setActiveSlug] = useState<string | null>(null)
  const [articleKey, setArticleKey] = useState(0)
  const [article, setArticle] = useState<ArticleDetail | null>(null)
  const [draftText, setDraftText] = useState('')
  const [dirty, setDirty] = useState(false)

  const [workflowTab, setWorkflowTab] = useState<WorkflowTab>('rail')
  const [diffMode, setDiffMode] = useState(false)
  const [sourceMode, setSourceMode] = useState(false)
  const [activeSnapshotId, setActiveSnapshotId] = useState<string | null>(null)
  const [rightTab, setRightTab] = useState<RightTab>('platforms')
  const [focusRange, setFocusRange] = useState<FocusTarget | null>(null)

  const [activeView, setActiveView] = useState<'studio' | 'knowledge'>('studio')
  const [knowledgeMounted, setKnowledgeMounted] = useState(false)
  const [vaultRefreshKey, setVaultRefreshKey] = useState(0)

  const [loading, setLoading] = useState(true)
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ type: 'info' | 'error'; text: string } | null>(null)
  const [showSettings, setShowSettings] = useState(false)
  const [creatingTitle, setCreatingTitle] = useState<string | null>(null)
  const [interviewTarget, setInterviewTarget] = useState<
    | { mode: 'new' }
    | { mode: 'article'; slug: string; title: string }
    | null
  >(null)

  const openSeqRef = useRef(0)
  const tr: Translate = (key, params) => t(key as MessageKey, params)

  const notify = useCallback((text: string, type: 'info' | 'error' = 'info') => {
    setNotice({ type, text })
  }, [])

  useEffect(() => {
    if (!notice || notice.type === 'error') return
    const timer = window.setTimeout(() => setNotice(null), 3500)
    return () => window.clearTimeout(timer)
  }, [notice])

  const filteredArticles = useMemo(() => {
    const q = filterText.trim().toLowerCase()
    if (!q) return articles
    return articles.filter(
      (item) => item.slug.toLowerCase().includes(q) || item.title.toLowerCase().includes(q),
    )
  }, [articles, filterText])

  const liveWordCount = useMemo(() => countDraftWords(draftText), [draftText])

  const refreshArticleList = useCallback(async () => {
    const res = await mediaApi.listArticles()
    setArticles(res.articles)
  }, [])

  const openArticle = useCallback(async (slug: string, options?: { skipDirtyPrompt?: boolean }) => {
    if (!options?.skipDirtyPrompt && dirty && slug !== activeSlug) {
      const ok = window.confirm('当前底稿有未保存改动，切换文章将丢弃未保存内容，是否继续？')
      if (!ok) return
    }
    const seq = ++openSeqRef.current
    setBusyAction('load')
    try {
      const detail = await mediaApi.getArticle(slug)
      if (seq !== openSeqRef.current) return
      const normalized = normalizeLineEndings(detail.content)
      setActiveSlug(detail.summary.slug)
      setArticle({ ...detail, content: normalized })
      setArticleKey((k) => k + 1)
      setDraftText(normalized)
      setDirty(false)
      setDiffMode(false)
      setActiveSnapshotId(detail.snapshots[0]?.id ?? null)
      setFocusRange(null)
    } catch (error) {
      if (seq === openSeqRef.current) {
        notify(error instanceof Error ? error.message : String(error), 'error')
      }
    } finally {
      if (seq === openSeqRef.current) {
        setBusyAction(null)
      }
    }
  }, [activeSlug, dirty, notify])

  useEffect(() => {
    let alive = true
    void (async () => {
      try {
        const boot = await mediaApi.bootstrap()
        if (!alive) return
        setArticles(boot.articles)
        setSkills(boot.skills)
        setSettings(boot.settings)
        setCatalog(boot.catalog)
        setWechatStyles(boot.wechatStyles)
        if (boot.articles.length > 0) {
          const seq = ++openSeqRef.current
          const detail = await mediaApi.getArticle(boot.articles[0]!.slug)
          if (!alive || seq !== openSeqRef.current) return
          const normalized = normalizeLineEndings(detail.content)
          setActiveSlug(detail.summary.slug)
          setArticle({ ...detail, content: normalized })
          setArticleKey((k) => k + 1)
          setDraftText(normalized)
          setActiveSnapshotId(detail.snapshots[0]?.id ?? null)
          setDirty(false)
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

  const saveCurrentDraft = async (): Promise<ArticleDetail | null> => {
    if (!article) return null
    const reqSeq = openSeqRef.current
    setBusyAction('save')
    try {
      const updated = await mediaApi.saveDraft(article.summary.slug, draftText)
      if (reqSeq !== openSeqRef.current) return null
      const normalized = normalizeLineEndings(updated.content)
      const nextArticle = { ...updated, content: normalized }
      setArticle(nextArticle)
      setActiveSlug(nextArticle.summary.slug)
      setDraftText(normalized)
      setDirty(false)
      await refreshArticleList()
      notify('底稿已落盘')
      return nextArticle
    } catch (error) {
      if (reqSeq === openSeqRef.current) {
        notify(error instanceof Error ? error.message : String(error), 'error')
      }
      return null
    } finally {
      if (reqSeq === openSeqRef.current) setBusyAction(null)
    }
  }

  const handleCreateArticle = async (): Promise<void> => {
    const title = (creatingTitle ?? '').trim()
    if (!title) return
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
      setDiffMode(false)
      setFocusRange(null)
      setActiveSnapshotId(null)
      await refreshArticleList()
      notify(`已新建底稿：${created.summary.title}`)
    } catch (error) {
      if (reqSeq === openSeqRef.current) {
        notify(error instanceof Error ? error.message : String(error), 'error')
      }
    } finally {
      if (reqSeq === openSeqRef.current) setBusyAction(null)
    }
  }

  const handleMigrateLegacy = async (targetSlug: string): Promise<void> => {
    const reqSeq = openSeqRef.current
    setBusyAction(`migrate-${targetSlug}`)
    try {
      const migrated = await mediaApi.migrateLegacy(targetSlug)
      if (reqSeq === openSeqRef.current && (activeSlug === targetSlug || !activeSlug)) {
        const normalized = normalizeLineEndings(migrated.content)
        setArticle({ ...migrated, content: normalized })
        setActiveSlug(migrated.summary.slug)
        setArticleKey((k) => k + 1)
        setDraftText(normalized)
        setDirty(false)
        setActiveSnapshotId(migrated.snapshots[0]?.id ?? null)
      }
      await refreshArticleList()
      notify(`已转为独立文章目录：${migrated.summary.slug}/`)
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      if (reqSeq === openSeqRef.current) setBusyAction(null)
    }
  }

  const handleInterviewArticleReady = async (detail: ArticleDetail): Promise<void> => {
    const normalized = normalizeLineEndings(detail.content)
    setArticle({ ...detail, content: normalized })
    setActiveSlug(detail.summary.slug)
    setArticleKey((k) => k + 1)
    setDraftText(normalized)
    setDirty(false)
    setDiffMode(false)
    setFocusRange(null)
    setActiveSnapshotId(detail.snapshots[0]?.id ?? null)
    await refreshArticleList()
  }

  const openInterview = async (mode: 'new' | 'article'): Promise<void> => {
    if (dirty) {
      const saved = await saveCurrentDraft()
      if (!saved) return
    }
    if (mode === 'new' || !article) {
      setInterviewTarget({ mode: 'new' })
      return
    }
    setInterviewTarget({ mode: 'article', slug: article.summary.slug, title: article.summary.title })
  }

  const handleCreateSnapshot = async (): Promise<void> => {
    if (!article) return
    const reqSeq = openSeqRef.current
    let slug = article.summary.slug
    if (dirty) {
      const saved = await saveCurrentDraft()
      if (!saved || reqSeq !== openSeqRef.current) return
      slug = saved.summary.slug
    }
    setBusyAction('snapshot')
    try {
      const updated = await mediaApi.createSnapshot(slug, '手动存档')
      if (reqSeq !== openSeqRef.current) return
      setArticle(updated)
      setActiveSlug(updated.summary.slug)
      setActiveSnapshotId(updated.snapshots[0]?.id ?? null)
      await refreshArticleList()
      notify('已保存版本快照')
    } catch (error) {
      if (reqSeq === openSeqRef.current) {
        notify(error instanceof Error ? error.message : String(error), 'error')
      }
    } finally {
      if (reqSeq === openSeqRef.current) setBusyAction(null)
    }
  }

  const handleRewriteSelection = async (
    range: SelectionRange,
    instruction: string,
    skillId?: string,
  ) => {
    if (!article) throw new Error('请先选择文章')
    const reqSeq = openSeqRef.current
    let targetSlug = article.summary.slug
    if (dirty) {
      const saved = await mediaApi.saveDraft(article.summary.slug, draftText)
      if (reqSeq !== openSeqRef.current) throw new Error('已切换文章')
      const normalized = normalizeLineEndings(saved.content)
      setArticle({ ...saved, content: normalized })
      setActiveSlug(saved.summary.slug)
      setDirty(false)
      targetSlug = saved.summary.slug
    }
    return await mediaApi.rewriteSelection(targetSlug, {
      start: range.start,
      end: range.end,
      selectedText: range.text,
      instruction,
      skillId,
    })
  }

  const handleAcceptRewrite = async (
    range: SelectionRange,
    rewrittenText: string,
    instruction: string,
  ): Promise<boolean> => {
    if (!article) return false
    const reqSeq = openSeqRef.current
    const normalized = normalizeLineEndings(draftText)
    const nextContent = `${normalized.slice(0, range.start)}${rewrittenText}${normalized.slice(range.end)}`
    setBusyAction('accept-rewrite')
    try {
      const label = `选区改写：${instruction.slice(0, 24)}`
      const updated = await mediaApi.saveDraft(article.summary.slug, nextContent, {
        snapshotLabel: label,
        snapshotSource: 'selection-rewrite',
      })
      if (reqSeq !== openSeqRef.current) return false
      const nextNormalized = normalizeLineEndings(updated.content)
      setArticle({ ...updated, content: nextNormalized })
      setActiveSlug(updated.summary.slug)
      setDraftText(nextNormalized)
      setActiveSnapshotId(updated.snapshots[0]?.id ?? null)
      setDirty(false)
      await refreshArticleList()
      notify('已接受局部改写并自动存档改前快照')
      return true
    } catch (error) {
      if (reqSeq === openSeqRef.current) {
        notify(error instanceof Error ? error.message : String(error), 'error')
      }
      return false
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
      setDiffMode(false)
      await refreshArticleList()
      notify('已回滚到所选快照（回滚前版本已自动备份）')
    } catch (error) {
      if (reqSeq === openSeqRef.current) {
        notify(error instanceof Error ? error.message : String(error), 'error')
      }
    } finally {
      if (reqSeq === openSeqRef.current) setBusyAction(null)
    }
  }

  const handleRunAiCheck = async (): Promise<void> => {
    if (!article) return
    const reqSeq = openSeqRef.current
    setBusyAction('ai-check')
    setWorkflowTab('rail')
    try {
      const res = await mediaApi.runAiCheck(article.summary.slug, draftText)
      if (reqSeq !== openSeqRef.current) return
      setArticle(res.article)
      setActiveSlug(res.article.summary.slug)
      await refreshArticleList()
      notify(`AI 味检测完成：命中 ${res.report.findings.length} 处`)
    } catch (error) {
      if (reqSeq === openSeqRef.current) {
        notify(error instanceof Error ? error.message : String(error), 'error')
      }
    } finally {
      if (reqSeq === openSeqRef.current) setBusyAction(null)
    }
  }

  const handleRunSkill = async (skill: DbsSkillInfo): Promise<void> => {
    if (!article) return
    if (skill.id === 'dbs-ai-check') {
      await handleRunAiCheck()
      return
    }
    const reqSeq = openSeqRef.current
    setBusyAction(`skill-${skill.id}`)
    try {
      const res = await mediaApi.runSkill(article.summary.slug, skill.id, draftText)
      if (reqSeq !== openSeqRef.current) return
      setArticle(res.article)
      setActiveSlug(res.article.summary.slug)
      if (res.mode === 'wechat-html') {
        setRightTab('platforms')
        notify('已按 dbs-wechat-html 更新公众号排版')
      } else {
        notify(`${skill.title} 已完成`)
      }
      await refreshArticleList()
    } catch (error) {
      if (reqSeq === openSeqRef.current) {
        notify(error instanceof Error ? error.message : String(error), 'error')
      }
    } finally {
      if (reqSeq === openSeqRef.current) setBusyAction(null)
    }
  }

  const handleLocateFinding = (finding: AiCheckFinding): void => {
    if (finding.start !== null && finding.end !== null) {
      setDiffMode(false)
      setFocusRange({
        start: finding.start,
        end: finding.end,
        hint: finding.issue,
        nonce: Date.now(),
      })
      return
    }
    void navigator.clipboard
      .writeText(finding.quote)
      .then(() => notify('未精确匹配到位置，已复制该原句'))
      .catch(() => notify('未精确匹配到位置且复制失败', 'error'))
  }

  const handleSelectSnapshot = (snapshot: DraftSnapshot): void => {
    setActiveSnapshotId(snapshot.id)
    setDiffMode(true)
  }

  const handleGeneratePlatform = async (platform: PlatformId, styleId?: WechatStyleId): Promise<boolean> => {
    if (!article) return false
    const reqSeq = openSeqRef.current
    setBusyAction(`platform-${platform}`)
    try {
      const updated = await mediaApi.generatePlatform(article.summary.slug, platform, {
        styleId,
        draftContent: draftText,
      })
      if (reqSeq !== openSeqRef.current) return false
      setArticle(updated)
      setActiveSlug(updated.summary.slug)
      await refreshArticleList()
      notify(platform === 'wechat' ? '已切换公众号排版风格' : '已生成平台衍生内容')
      return true
    } catch (error) {
      if (reqSeq === openSeqRef.current) {
        notify(error instanceof Error ? error.message : String(error), 'error')
      }
      return false
    } finally {
      if (reqSeq === openSeqRef.current) setBusyAction(null)
    }
  }

  const handleSavePlatform = async (platform: Exclude<PlatformId, 'wechat'>, content: string): Promise<boolean> => {
    if (!article) return false
    const reqSeq = openSeqRef.current
    setBusyAction(`save-${platform}`)
    try {
      const updated = await mediaApi.savePlatform(article.summary.slug, platform, content)
      if (reqSeq !== openSeqRef.current) return false
      setArticle(updated)
      setActiveSlug(updated.summary.slug)
      await refreshArticleList()
      notify('平台版本已保存')
      return true
    } catch (error) {
      if (reqSeq === openSeqRef.current) {
        notify(error instanceof Error ? error.message : String(error), 'error')
      }
      return false
    } finally {
      if (reqSeq === openSeqRef.current) setBusyAction(null)
    }
  }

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
      notify(`已归集到本篇 assets/：${res.asset.name}`)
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

  const handleSuggestImagePrompt = async (usage: 'cover' | 'inline' | 'card'): Promise<string | null> => {
    if (!article) return null
    const reqSeq = openSeqRef.current
    setBusyAction('suggest-prompt')
    try {
      const res = await mediaApi.suggestImagePrompt(article.summary.slug, usage)
      if (reqSeq !== openSeqRef.current) return null
      return res.prompt
    } catch (error) {
      if (reqSeq === openSeqRef.current) {
        notify(error instanceof Error ? error.message : String(error), 'error')
      }
      return null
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
      notify(`生图完成并落盘：${res.asset.name}`)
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
    if (activeSlug && res.articles.some((a) => a.slug === activeSlug)) {
      const refreshed = await mediaApi.getArticle(activeSlug)
      const normalized = normalizeLineEndings(refreshed.content)
      setArticle({ ...refreshed, content: normalized })
      if (!dirty) {
        setDraftText(normalized)
      }
    } else if (res.articles.length > 0) {
      await openArticle(res.articles[0]!.slug, { skipDirtyPrompt: true })
    } else {
      setActiveSlug(null)
      setArticle(null)
      setDraftText('')
      setDirty(false)
    }
    setVaultRefreshKey((k) => k + 1)
    notify('配置已保存')
  }

  const handleOpenDraftFromKnowledge = useCallback(async (created: ArticleDetail): Promise<void> => {
    await refreshArticleList()
    if (dirty) {
      const ok = window.confirm('创作台当前有未保存改动，打开新草稿将丢弃未保存内容，是否继续？')
      if (!ok) return
    }
    const normalized = normalizeLineEndings(created.content)
    setArticle({ ...created, content: normalized })
    setActiveSlug(created.summary.slug)
    setArticleKey((k) => k + 1)
    setDraftText(normalized)
    setDirty(false)
    setDiffMode(false)
    setFocusRange(null)
    setActiveSnapshotId(created.snapshots[0]?.id ?? null)
    setActiveView('studio')
  }, [dirty, refreshArticleList])

  if (loading) {
    return <div style={centerMessageStyle}>{t('loadingWorkbench')}</div>
  }

  const modelName = settings?.effectiveModel?.model ?? '未选择模型'

  return (
    <div style={pageShellStyle}>
      <header style={globalHeaderStyle}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
          <span style={pluginPillStyle}>plugins/media-station</span>
          <span style={headerSubtitleStyle}>{t('headerSubtitle')}</span>
        </div>
        <div style={viewSwitcherWrapStyle} role="tablist" aria-label="Workspace view">
          <button
            type="button"
            role="tab"
            aria-selected={activeView === 'studio'}
            onClick={() => setActiveView('studio')}
            style={{
              ...viewSwitcherBtnStyle,
              ...(activeView === 'studio' ? viewSwitcherBtnActiveStyle : {}),
            }}
          >
            <IconPen size={12} />
            <span>{t('viewStudio')}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeView === 'knowledge'}
            onClick={() => {
              setKnowledgeMounted(true)
              setActiveView('knowledge')
            }}
            style={{
              ...viewSwitcherBtnStyle,
              ...(activeView === 'knowledge' ? viewSwitcherBtnActiveStyle : {}),
            }}
          >
            <IconBook size={12} />
            <span>{t('viewKnowledge')}</span>
          </button>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
          <button
            type="button"
            onClick={() => setShowSettings(true)}
            style={modelPillBtnStyle}
            title="点击配置写作模型与生图参数"
          >
            <span style={modelDotStyle} />
            <span>{modelName}</span>
          </button>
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

      {notice && (
        <div
          style={{
            ...noticeBarStyle,
            backgroundColor: notice.type === 'error'
              ? 'color-mix(in srgb, var(--dsw-alias-state-error-primary) 12%, var(--dsw-alias-bg-layer-2))'
              : 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, var(--dsw-alias-bg-layer-2))',
            color: notice.type === 'error'
              ? 'var(--dsw-alias-state-error-primary)'
              : 'var(--dsw-alias-state-success-primary)',
          }}
        >
          <span>{notice.text}</span>
          <button type="button" onClick={() => setNotice(null)} style={ghostBtnStyle}>
            {t('close')}
          </button>
        </div>
      )}

      <div style={{ ...fourColGridStyle, display: activeView === 'studio' ? 'flex' : 'none' }}>
        <aside style={col1Style}>
          <div style={col1HeaderStyle}>
            <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--dsw-alias-label-primary)' }}>
              {t('draftLibrary')}
            </span>
            <button
              type="button"
              onClick={() => setCreatingTitle('')}
              style={newBtnStyle}
            >
              <IconPlus size={12} />
              <span>{t('newArticle')}</span>
            </button>
          </div>

          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => void openInterview('new')}
            style={writeDraftBtnStyle}
          >
            <IconPen size={12} />
            <span>{tr('writeDraft')}</span>
          </button>

          <div style={searchWrapStyle}>
            <span style={{ color: 'var(--dsw-alias-label-tertiary)', display: 'inline-flex' }}>
              <IconSearch size={12} />
            </span>
            <input
              type="text"
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              placeholder={t('filterPlaceholder')}
              style={searchInputStyle}
            />
          </div>

          {settings && (
            <div style={draftsPathHintStyle} title={settings.draftsDir}>
              {shortDraftsLabel(settings.draftsDir)}
            </div>
          )}

          {creatingTitle !== null && (
            <div style={createBoxStyle}>
              <input
                type="text"
                autoFocus
                value={creatingTitle}
                onChange={(e) => setCreatingTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleCreateArticle()
                  if (e.key === 'Escape') setCreatingTitle(null)
                }}
                placeholder={t('createPlaceholder')}
                style={createInputStyle}
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                <button type="button" onClick={() => setCreatingTitle(null)} style={ghostBtnStyle}>
                  {t('cancel')}
                </button>
                <button type="button" onClick={() => void handleCreateArticle()} style={newBtnStyle}>
                  {t('create')}
                </button>
              </div>
            </div>
          )}

          <div style={articleListStyle}>
            {filteredArticles.length === 0 ? (
              <div style={emptyListStyle}>{t('emptyListHint')}</div>
            ) : (
              filteredArticles.map((item) => {
                const selected = item.slug === activeSlug
                const isLegacy = item.kind === 'legacy-file'
                return (
                  <div
                    key={item.slug}
                    onClick={() => void openArticle(item.slug)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void openArticle(item.slug)
                    }}
                    style={{
                      ...articleCardStyle,
                      ...(selected ? articleCardSelectedStyle : {}),
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                      <span
                        style={{
                          color: isLegacy
                            ? 'var(--dsw-alias-state-warn-primary)'
                            : selected
                              ? 'var(--dsw-alias-state-success-primary)'
                              : 'var(--dsw-alias-label-secondary)',
                          display: 'inline-flex',
                          flexShrink: 0,
                        }}
                      >
                        {isLegacy ? <IconFile size={13} /> : <IconFolder size={13} />}
                      </span>
                      <span style={articleSlugStyle} title={item.slug}>
                        {item.slug}
                      </span>
                    </div>

                    <div style={articleSubStyle} title={item.title}>
                      {isLegacy ? t('legacyHint') : item.title}
                    </div>

                    <div style={articleFooterRowStyle}>
                      {isLegacy ? (
                        <>
                          <span style={{ fontSize: 11, color: 'var(--dsw-alias-state-warn-primary)' }}>
                            {t('legacyTag')}
                          </span>
                          <button
                            type="button"
                            disabled={busyAction !== null}
                            onClick={(e) => {
                              e.stopPropagation()
                              void handleMigrateLegacy(item.slug)
                            }}
                            style={migratePillBtnStyle}
                          >
                            {busyAction === `migrate-${item.slug}` ? '转换中...' : t('migrateLegacy')}
                          </button>
                        </>
                      ) : (
                        <>
                          <span style={monoMetaStyle}>draft.md</span>
                          <span style={monoMetaStyle}>{formatShortDate(item.updatedAt)}</span>
                        </>
                      )}
                    </div>
                  </div>
                )
              })
            )}
          </div>
        </aside>

        <WorkflowColumn
          t={tr}
          activeTab={workflowTab}
          onTabChange={(tab) => {
            setWorkflowTab(tab)
            if (tab === 'rail' && diffMode) setDiffMode(false)
          }}
          article={article}
          skills={skills}
          busyAction={busyAction}
          activeSnapshotId={activeSnapshotId}
          onRunAiCheck={handleRunAiCheck}
          onRunSkill={handleRunSkill}
          onLocateFinding={handleLocateFinding}
          onSelectSnapshot={handleSelectSnapshot}
          onRollbackSnapshot={handleRollback}
          onOpenInterview={(mode) => void openInterview(mode)}
          onNotify={notify}
        />

        <main style={col3Style}>
          {article && settings ? (
            <>
              <div style={docTopBarStyle}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                  <span style={docPathStyle} title={article.summary.slug}>
                    {article.summary.kind === 'bundle'
                      ? `${article.summary.slug}/draft.md`
                      : article.summary.slug}
                  </span>
                  <span style={dirty ? unsavedBadgeStyle : savedBadgeStyle}>
                    {dirty ? t('unsavedBadge') : t('savedBadge')}
                  </span>
                  {dirty && (
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => void saveCurrentDraft()}
                      style={saveInlineBtnStyle}
                    >
                      {busyAction === 'save' ? t('saving') : t('save')}
                    </button>
                  )}
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
                  <span style={monoMetaStyle}>
                    {liveWordCount.toLocaleString()} {t('words')}
                  </span>
                  <button
                    type="button"
                    onClick={() => setSourceMode((prev) => !prev)}
                    style={docBarBtnStyle}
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
                onChange={(next) => {
                  setDraftText(next)
                  setDirty(next !== article.content)
                }}
                onConsumeFocusRange={() => setFocusRange(null)}
                onRequestSourceMode={() => setSourceMode(true)}
                onSelectSnapshotId={setActiveSnapshotId}
                onRewriteSelection={handleRewriteSelection}
                onAcceptRewrite={handleAcceptRewrite}
                onRollback={handleRollback}
                onExitDiff={() => setDiffMode(false)}
              />
            </>
          ) : (
            <div style={centerMessageStyle}>{t('emptyArticleHint')}</div>
          )}
        </main>

        {article && settings && (
          <RightPanel
            articleKey={articleKey}
            draftText={draftText}
            activeTab={rightTab}
            onTabChange={setRightTab}
            article={article}
            settings={settings}
            wechatStyles={wechatStyles}
            busyAction={busyAction}
            onGeneratePlatform={handleGeneratePlatform}
            onSavePlatform={handleSavePlatform}
            onUploadAsset={handleUploadAsset}
            onImportExtraAsset={handleImportExtraAsset}
            onDeleteAsset={handleDeleteAsset}
            onSuggestImagePrompt={handleSuggestImagePrompt}
            onGenerateImage={handleGenerateImage}
            onOpenSettings={() => setShowSettings(true)}
            onNotify={notify}
          />
        )}
      </div>

      {knowledgeMounted && (
        <div
          style={{
            flex: 1,
            minHeight: 0,
            minWidth: 0,
            display: activeView === 'knowledge' ? 'flex' : 'none',
          }}
        >
          <KnowledgeStudio
            t={tr}
            vaultRefreshKey={vaultRefreshKey}
            onOpenDraftInStudio={(created) => void handleOpenDraftFromKnowledge(created)}
            onNotify={notify}
          />
        </div>
      )}

      {showSettings && settings && (
        <SettingsModal
          settings={settings}
          catalog={catalog}
          onSave={handleSaveSettings}
          onClose={() => setShowSettings(false)}
        />
      )}

      {interviewTarget && (
        <InterviewPanel
          key={interviewTarget.mode === 'new' ? 'new' : interviewTarget.slug}
          t={tr}
          mode={interviewTarget.mode}
          slug={interviewTarget.mode === 'article' ? interviewTarget.slug : null}
          initialTitle={interviewTarget.mode === 'article' ? interviewTarget.title : undefined}
          onClose={() => setInterviewTarget(null)}
          onArticleReady={handleInterviewArticleReady}
          onNotify={notify}
        />
      )}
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
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  padding: '8px 16px',
  borderBottom: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  flexShrink: 0,
}

const pluginPillStyle: CSSProperties = {
  padding: '3px 9px',
  borderRadius: 'var(--dsw-radius-sm)',
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 12%, var(--dsw-alias-bg-layer-2))',
  color: 'var(--dsw-alias-state-success-primary)',
  fontSize: 12,
  fontWeight: 600,
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
}

const headerSubtitleStyle: CSSProperties = {
  fontSize: 12,
  color: 'var(--dsw-alias-label-secondary)',
}

const viewSwitcherWrapStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  padding: 2,
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  gap: 2,
}

const viewSwitcherBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  padding: '4px 12px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: 'none',
  backgroundColor: 'transparent',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 12,
  fontWeight: 500,
  cursor: 'pointer',
}

const viewSwitcherBtnActiveStyle: CSSProperties = {
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  fontWeight: 600,
  boxShadow: 'var(--dsw-elevation-panel)',
}

const modelPillBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  padding: '4px 10px',
  borderRadius: 999,
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 12,
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  cursor: 'pointer',
}

const modelDotStyle: CSSProperties = {
  width: 7,
  height: 7,
  borderRadius: '50%',
  backgroundColor: 'var(--dsw-alias-state-success-primary)',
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

const noticeBarStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  padding: '6px 16px',
  fontSize: 12,
  borderBottom: '1px solid var(--dsw-alias-border-l1)',
  flexShrink: 0,
}

const fourColGridStyle: CSSProperties = {
  flex: 1,
  display: 'flex',
  minHeight: 0,
  minWidth: 0,
  overflowX: 'auto',
  overflowY: 'hidden',
}

const col1Style: CSSProperties = {
  width: 210,
  flexShrink: 0,
  display: 'flex',
  flexDirection: 'column',
  minHeight: 0,
  borderRight: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
}

const col1HeaderStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  padding: '10px 12px',
}

const newBtnStyle: CSSProperties = {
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
}

const writeDraftBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 6,
  margin: '0 12px 10px',
  padding: '7px 10px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid color-mix(in srgb, var(--dsw-alias-state-success-primary) 35%, var(--dsw-alias-border-l2))',
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, var(--dsw-alias-bg-layer-1))',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 12,
  fontWeight: 600,
  cursor: 'pointer',
}

const searchWrapStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  margin: '0 10px 8px',
  padding: '6px 8px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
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

const draftsPathHintStyle: CSSProperties = {
  padding: '0 12px 6px',
  fontSize: 11,
  color: 'var(--dsw-alias-label-tertiary)',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}

const createBoxStyle: CSSProperties = {
  margin: '0 10px 8px',
  padding: 8,
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
}

const createInputStyle: CSSProperties = {
  padding: '6px 8px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 12,
  outline: 'none',
}

const articleListStyle: CSSProperties = {
  flex: 1,
  overflowY: 'auto',
  padding: '0 10px 12px',
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
}

const emptyListStyle: CSSProperties = {
  padding: 12,
  fontSize: 12,
  color: 'var(--dsw-alias-label-tertiary)',
  lineHeight: 1.5,
}

const articleCardStyle: CSSProperties = {
  padding: '9px 10px',
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid var(--dsw-alias-border-l1)',
  borderLeftWidth: 3,
  borderLeftColor: 'transparent',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  cursor: 'pointer',
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
}

const articleCardSelectedStyle: CSSProperties = {
  borderColor: 'var(--dsw-alias-border-l2)',
  borderLeftColor: 'var(--dsw-alias-state-success-primary)',
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 7%, var(--dsw-alias-bg-layer-1))',
}

const articleSlugStyle: CSSProperties = {
  fontSize: 12,
  fontWeight: 600,
  color: 'var(--dsw-alias-label-primary)',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}

const articleSubStyle: CSSProperties = {
  fontSize: 11,
  color: 'var(--dsw-alias-label-secondary)',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}

const articleFooterRowStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  marginTop: 2,
}

const migratePillBtnStyle: CSSProperties = {
  padding: '2px 7px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 40%, transparent)',
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-warn-primary) 14%, transparent)',
  color: 'var(--dsw-alias-state-warn-primary)',
  fontSize: 10,
  fontWeight: 600,
  cursor: 'pointer',
}

const col3Style: CSSProperties = {
  flex: 1,
  display: 'flex',
  flexDirection: 'column',
  minWidth: 420,
  minHeight: 0,
}

const docTopBarStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: 10,
  padding: '9px 18px',
  borderBottom: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  flexShrink: 0,
}

const docPathStyle: CSSProperties = {
  fontSize: 12,
  color: 'var(--dsw-alias-label-secondary)',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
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

const docBarBtnStyle: CSSProperties = {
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

const monoMetaStyle: CSSProperties = {
  fontSize: 11,
  color: 'var(--dsw-alias-label-tertiary)',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
}

const ghostBtnStyle: CSSProperties = {
  padding: '3px 7px',
  border: 'none',
  backgroundColor: 'transparent',
  color: 'inherit',
  fontSize: 12,
  cursor: 'pointer',
}

const centerMessageStyle: CSSProperties = {
  flex: 1,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  color: 'var(--dsw-alias-label-tertiary)',
  fontSize: 13,
}
