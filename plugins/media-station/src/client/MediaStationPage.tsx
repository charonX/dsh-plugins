import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactElement } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import type {
  AiCheckFinding,
  ArticleDetail,
  ArticleSummary,
  AspectRatio,
  DbsSkillInfo,
  DbsSkillStage,
  MediaStationSettingsPatch,
  MediaStationSettingsView,
  PlatformId,
  ProviderGroupView,
  WechatStyleId,
  WechatStyleOption,
} from '../shared/api.ts'
import { mediaApi } from './api.ts'
import { DraftEditor, type SelectionRange } from './DraftEditor.tsx'
import type { MessageKey } from './locales.ts'
import { RightPanel, type RightTab } from './RightPanel.tsx'
import { SettingsModal } from './SettingsModal.tsx'

export type Translate = (key: string, params?: Record<string, unknown>) => string

const STAGE_KEYS: Record<DbsSkillStage, MessageKey> = {
  polish: 'stagePolish',
  check: 'stageCheck',
  package: 'stagePackage',
}

export function MediaStationPage({ t }: { t: TranslateNS<'media-station'> }): ReactElement {

  const [articles, setArticles] = useState<ArticleSummary[]>([])
  const [skills, setSkills] = useState<DbsSkillInfo[]>([])
  const [settings, setSettings] = useState<MediaStationSettingsView | null>(null)
  const [catalog, setCatalog] = useState<ProviderGroupView[]>([])
  const [wechatStyles, setWechatStyles] = useState<WechatStyleOption[]>([])

  const [activeSlug, setActiveSlug] = useState<string | null>(null)
  const [articleKey, setArticleKey] = useState(0)
  const [article, setArticle] = useState<ArticleDetail | null>(null)
  const [draftText, setDraftText] = useState('')
  const [dirty, setDirty] = useState(false)
  const [diffMode, setDiffMode] = useState(false)
  const [rightTab, setRightTab] = useState<RightTab>('checks')
  const [focusRange, setFocusRange] = useState<{ start: number; end: number; nonce: number } | null>(null)

  const [loading, setLoading] = useState(true)
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ type: 'info' | 'error'; text: string } | null>(null)
  const [showSettings, setShowSettings] = useState(false)
  const [creatingTitle, setCreatingTitle] = useState<string | null>(null)

  const openSeqRef = useRef(0)

  const notify = useCallback((text: string, type: 'info' | 'error' = 'info') => {
    setNotice({ type, text })
  }, [])

  useEffect(() => {
    if (!notice || notice.type === 'error') return
    const timer = window.setTimeout(() => setNotice(null), 3500)
    return () => window.clearTimeout(timer)
  }, [notice])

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
      setActiveSlug(detail.summary.slug)
      setArticle(detail)
      setArticleKey((k) => k + 1)
      setDraftText(detail.content)
      setDirty(false)
      setDiffMode(false)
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
          const detail = await mediaApi.getArticle(boot.articles[0]!.slug)
          if (!alive) return
          setActiveSlug(detail.summary.slug)
          setArticle(detail)
          setArticleKey((k) => k + 1)
          setDraftText(detail.content)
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
    setBusyAction('save')
    try {
      const updated = await mediaApi.saveDraft(article.summary.slug, draftText)
      setArticle(updated)
      setActiveSlug(updated.summary.slug)
      setDraftText(updated.content)
      setDirty(false)
      await refreshArticleList()
      notify('底稿已保存')
      return updated
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
      return null
    } finally {
      setBusyAction(null)
    }
  }

  const handleCreateArticle = async (): Promise<void> => {
    const title = (creatingTitle ?? '').trim()
    if (!title) return
    setBusyAction('create')
    try {
      const created = await mediaApi.createArticle(title)
      setCreatingTitle(null)
      setArticle(created)
      setActiveSlug(created.summary.slug)
      setArticleKey((k) => k + 1)
      setDraftText(created.content)
      setDirty(false)
      setDiffMode(false)
      setFocusRange(null)
      await refreshArticleList()
      notify(`已新建文章：${created.summary.title}`)
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleMigrateLegacy = async (): Promise<void> => {
    if (!article) return
    setBusyAction('migrate')
    try {
      const migrated = await mediaApi.migrateLegacy(article.summary.slug)
      setArticle(migrated)
      setActiveSlug(migrated.summary.slug)
      setDraftText(migrated.content)
      setDirty(false)
      await refreshArticleList()
      notify('已转为独立文章目录，历史快照与配图将自动归集于此')
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleCreateSnapshot = async (): Promise<void> => {
    if (!article) return
    let slug = article.summary.slug
    if (dirty) {
      const saved = await saveCurrentDraft()
      if (!saved) return
      slug = saved.summary.slug
    }
    setBusyAction('snapshot')
    try {
      const updated = await mediaApi.createSnapshot(slug, '手动快照')
      setArticle(updated)
      setActiveSlug(updated.summary.slug)
      await refreshArticleList()
      notify('已创建版本快照')
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleRewriteSelection = async (
    range: SelectionRange,
    instruction: string,
    skillId?: string,
  ) => {
    if (!article) throw new Error('请先选择文章')
    let targetSlug = article.summary.slug
    if (dirty) {
      const saved = await mediaApi.saveDraft(article.summary.slug, draftText)
      setArticle(saved)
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
    const nextContent = `${draftText.slice(0, range.start)}${rewrittenText}${draftText.slice(range.end)}`
    setBusyAction('accept-rewrite')
    try {
      const label = `局部改写：${instruction.slice(0, 24)}`
      const updated = await mediaApi.saveDraft(article.summary.slug, nextContent, {
        snapshotLabel: label,
        snapshotSource: 'selection-rewrite',
      })
      setArticle(updated)
      setActiveSlug(updated.summary.slug)
      setDraftText(updated.content)
      setDirty(false)
      await refreshArticleList()
      notify('已应用局部改写，并自动保留改前快照')
      return true
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
      return false
    } finally {
      setBusyAction(null)
    }
  }

  const handleRollback = async (snapshotId: string): Promise<void> => {
    if (!article) return
    setBusyAction('rollback')
    try {
      const updated = await mediaApi.rollbackSnapshot(article.summary.slug, snapshotId)
      setArticle(updated)
      setActiveSlug(updated.summary.slug)
      setDraftText(updated.content)
      setDirty(false)
      setDiffMode(false)
      await refreshArticleList()
      notify('已回滚到所选快照（回滚前版本已自动备份）')
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleRunAiCheck = async (): Promise<void> => {
    if (!article) return
    setBusyAction('ai-check')
    setRightTab('checks')
    try {
      const res = await mediaApi.runAiCheck(article.summary.slug, draftText)
      setArticle(res.article)
      setActiveSlug(res.article.summary.slug)
      await refreshArticleList()
      notify(`AI 味检测完成：命中 ${res.report.findings.length} 处`)
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleRunSkill = async (skill: DbsSkillInfo): Promise<void> => {
    if (!article) return
    if (skill.id === 'dbs-ai-check') {
      await handleRunAiCheck()
      return
    }
    setBusyAction(`skill-${skill.id}`)
    try {
      const res = await mediaApi.runSkill(article.summary.slug, skill.id, draftText)
      setArticle(res.article)
      setActiveSlug(res.article.summary.slug)
      if (res.mode === 'wechat-html') {
        setRightTab('platforms')
        notify('已按 dbs-wechat-html 生成公众号排版')
      } else {
        setRightTab('checks')
        notify(`${skill.title} 已完成`)
      }
      await refreshArticleList()
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleLocateFinding = (finding: AiCheckFinding): void => {
    if (finding.start !== null && finding.end !== null) {
      setDiffMode(false)
      setFocusRange({ start: finding.start, end: finding.end, nonce: Date.now() })
      return
    }
    void navigator.clipboard.writeText(finding.quote)
    notify('未精确匹配到位置，已复制该原句')
  }

  const handleGeneratePlatform = async (platform: PlatformId, styleId?: WechatStyleId): Promise<void> => {
    if (!article) return
    setBusyAction(`platform-${platform}`)
    try {
      const updated = await mediaApi.generatePlatform(article.summary.slug, platform, {
        styleId,
        draftContent: draftText,
      })
      setArticle(updated)
      setActiveSlug(updated.summary.slug)
      await refreshArticleList()
      notify(platform === 'wechat' ? '已更新公众号排版' : '已生成平台衍生内容')
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleSavePlatform = async (platform: Exclude<PlatformId, 'wechat'>, content: string): Promise<void> => {
    if (!article) return
    setBusyAction(`save-${platform}`)
    try {
      const updated = await mediaApi.savePlatform(article.summary.slug, platform, content)
      setArticle(updated)
      setActiveSlug(updated.summary.slug)
      await refreshArticleList()
      notify('平台版本已保存')
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleUploadAsset = async (filename: string, dataBase64: string): Promise<void> => {
    if (!article) return
    setBusyAction('upload-asset')
    try {
      const res = await mediaApi.uploadAsset(article.summary.slug, filename, dataBase64)
      setArticle(res.article)
      setActiveSlug(res.article.summary.slug)
      await refreshArticleList()
      notify(`已添加图片：${res.asset.name}`)
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleImportExtraAsset = async (extraId: string): Promise<void> => {
    if (!article) return
    setBusyAction('import-asset')
    try {
      const res = await mediaApi.importExtraAsset(article.summary.slug, extraId)
      setArticle(res.article)
      setActiveSlug(res.article.summary.slug)
      await refreshArticleList()
      notify(`已归集到本篇 assets/：${res.asset.name}`)
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleDeleteAsset = async (assetName: string): Promise<void> => {
    if (!article) return
    setBusyAction('delete-asset')
    try {
      const res = await mediaApi.deleteAsset(article.summary.slug, assetName)
      setArticle(res.article)
      await refreshArticleList()
      notify(`已删除图片：${assetName}`)
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleSuggestImagePrompt = async (usage: 'cover' | 'inline' | 'card'): Promise<string> => {
    if (!article) return ''
    setBusyAction('suggest-prompt')
    try {
      const res = await mediaApi.suggestImagePrompt(article.summary.slug, usage)
      return res.prompt
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
      return ''
    } finally {
      setBusyAction(null)
    }
  }

  const handleGenerateImage = async (prompt: string, aspectRatio: AspectRatio): Promise<void> => {
    if (!article) return
    setBusyAction('generate-image')
    try {
      const res = await mediaApi.generateImage(article.summary.slug, prompt, aspectRatio)
      setArticle(res.article)
      setActiveSlug(res.article.summary.slug)
      await refreshArticleList()
      notify(`生图完成并落盘：${res.asset.name}`)
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setBusyAction(null)
    }
  }

  const handleSaveSettings = async (patch: MediaStationSettingsPatch): Promise<void> => {
    const res = await mediaApi.updateSettings(patch)
    setSettings(res.settings)
    setArticles(res.articles)
    setSkills(res.skills)
    if (activeSlug && res.articles.some((a) => a.slug === activeSlug)) {
      const refreshed = await mediaApi.getArticle(activeSlug)
      setArticle(refreshed)
      if (!dirty) {
        setDraftText(refreshed.content)
      }
    } else if (res.articles.length > 0) {
      await openArticle(res.articles[0]!.slug, { skipDirtyPrompt: true })
    } else {
      setActiveSlug(null)
      setArticle(null)
      setDraftText('')
      setDirty(false)
    }
    notify('配置已保存')
  }

  if (loading) {
    return (
      <div style={centerMessageStyle}>{t('loadingWorkbench')}</div>
    )
  }

  return (
    <div style={rootStyle}>
      <aside style={leftSidebarStyle}>
        <div style={leftHeaderStyle}>
          <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--dsw-alias-label-primary)' }}>
            {t('draftLibrary')}
          </span>
          <button
            type="button"
            onClick={() => setCreatingTitle('')}
            style={primaryBtnStyle}
          >
            {t('newArticle')}
          </button>
        </div>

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
              style={inputStyle}
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
              <button type="button" onClick={() => setCreatingTitle(null)} style={ghostBtnStyle}>
                {t('cancel')}
              </button>
              <button type="button" onClick={() => void handleCreateArticle()} style={primaryBtnStyle}>
                {t('create')}
              </button>
            </div>
          </div>
        )}

        <div style={articleListStyle}>
          {articles.length === 0 ? (
            <div style={emptyHintStyle}>{t('emptyListHint')}</div>
          ) : (
            articles.map((item) => {
              const selected = item.slug === activeSlug
              return (
                <button
                  key={item.slug}
                  type="button"
                  onClick={() => void openArticle(item.slug)}
                  style={{
                    ...articleItemStyle,
                    backgroundColor: selected ? 'var(--dsw-alias-bg-layer-3)' : 'transparent',
                    borderColor: selected ? 'var(--dsw-alias-border-l3)' : 'transparent',
                  }}
                >
                  <div style={articleTitleStyle} title={item.title}>{item.title}</div>
                  <div style={articleMetaStyle}>
                    <span>{item.wordCount} {t('words')}</span>
                    <span>{item.kind === 'legacy-file' ? t('legacyTag') : `${item.snapshotCount} ${t('snapshotsUnit')}`}</span>
                  </div>
                </button>
              )
            })
          )}
        </div>

        <div style={skillRailStyle}>
          <div style={skillRailHeaderStyle}>{t('fixedSkillRail')}</div>
          {(['polish', 'check', 'package'] as const).map((stage) => {
            const stageSkills = skills.filter((s) => s.stage === stage)
            return (
              <div key={stage} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div style={stageTitleStyle}>{t(STAGE_KEYS[stage])}</div>
                {stageSkills.map((skill) => {
                  const running = busyAction === `skill-${skill.id}` || (skill.id === 'dbs-ai-check' && busyAction === 'ai-check')
                  return (
                    <button
                      key={skill.id}
                      type="button"
                      disabled={!article || busyAction !== null}
                      onClick={() => void handleRunSkill(skill)}
                      title={`${skill.id}: ${skill.description}`}
                      style={skillBtnStyle}
                    >
                      <span style={{ fontSize: 12, color: 'var(--dsw-alias-label-primary)' }}>
                        {running ? `${skill.title}...` : skill.title}
                      </span>
                      <span
                        style={{
                          fontSize: 10,
                          color: skill.available
                            ? 'var(--dsw-alias-label-tertiary)'
                            : 'var(--dsw-alias-state-warn-primary)',
                        }}
                      >
                        {skill.id.replace(/^dbs-/, '')}
                      </span>
                    </button>
                  )
                })}
              </div>
            )
          })}
        </div>
      </aside>

      <main style={centerColumnStyle}>
        <header style={topBarStyle}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <span style={topTitleStyle}>
              {article ? article.summary.title : t('title')}
            </span>
            {article && (
              <span style={badgeStyle}>
                {dirty ? t('unsaved') : `${article.summary.wordCount} ${t('words')}`}
              </span>
            )}
            {article?.summary.kind === 'legacy-file' && (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleMigrateLegacy()}
                style={secondaryBtnStyle}
              >
                {t('migrateLegacy')}
              </button>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
            {article && (
              <>
                <button
                  type="button"
                  disabled={busyAction !== null || !dirty}
                  onClick={() => void saveCurrentDraft()}
                  style={dirty ? primaryBtnStyle : secondaryBtnStyle}
                >
                  {busyAction === 'save' ? t('saving') : t('save')}
                </button>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleCreateSnapshot()}
                  style={secondaryBtnStyle}
                >
                  {t('snapshot')}
                </button>
                <button
                  type="button"
                  onClick={() => setDiffMode((prev) => !prev)}
                  style={diffMode ? primaryBtnStyle : secondaryBtnStyle}
                >
                  {diffMode ? t('backToEdit') : `${t('historyDiff')} (${article.snapshots.length})`}
                </button>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleRunAiCheck()}
                  style={secondaryBtnStyle}
                >
                  {busyAction === 'ai-check' ? t('checking') : t('aiCheck')}
                </button>
              </>
            )}
            <button type="button" onClick={() => setShowSettings(true)} style={secondaryBtnStyle}>
              {t('settings')}
            </button>
          </div>
        </header>

        {notice && (
          <div
            style={{
              padding: '7px 18px',
              fontSize: 12,
              borderBottom: '1px solid var(--dsw-alias-border-l1)',
              backgroundColor: notice.type === 'error'
                ? 'color-mix(in srgb, var(--dsw-alias-state-error-primary) 12%, transparent)'
                : 'var(--dsw-alias-bg-layer-2)',
              color: notice.type === 'error'
                ? 'var(--dsw-alias-state-error-primary)'
                : 'var(--dsw-alias-label-secondary)',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
            }}
          >
            <span>{notice.text}</span>
            <button type="button" onClick={() => setNotice(null)} style={ghostBtnStyle}>
              {t('close')}
            </button>
          </div>
        )}

        <div style={workspaceBodyStyle}>
          {article && settings ? (
            <>
              <DraftEditor
                articleKey={articleKey}
                content={draftText}
                snapshots={article.snapshots}
                diffMode={diffMode}
                focusRange={focusRange}
                busy={busyAction !== null}
                onChange={(next) => {
                  setDraftText(next)
                  setDirty(next !== article.content)
                }}
                onConsumeFocusRange={() => setFocusRange(null)}
                onRewriteSelection={handleRewriteSelection}
                onAcceptRewrite={handleAcceptRewrite}
                onRollback={handleRollback}
                onExitDiff={() => setDiffMode(false)}
              />
              <RightPanel
                articleKey={articleKey}
                draftText={draftText}
                activeTab={rightTab}
                onTabChange={setRightTab}
                article={article}
                settings={settings}
                wechatStyles={wechatStyles}
                busyAction={busyAction}
                onRunAiCheck={handleRunAiCheck}
                onLocateFinding={handleLocateFinding}
                onGeneratePlatform={handleGeneratePlatform}
                onSavePlatform={handleSavePlatform}
                onUploadAsset={handleUploadAsset}
                onImportExtraAsset={handleImportExtraAsset}
                onDeleteAsset={handleDeleteAsset}
                onSuggestImagePrompt={handleSuggestImagePrompt}
                onGenerateImage={handleGenerateImage}
                onOpenSettings={() => setShowSettings(true)}
                onNotify={(text) => notify(text, 'info')}
              />
            </>
          ) : (
            <div style={centerMessageStyle}>{t('emptyArticleHint')}</div>
          )}
        </div>
      </main>

      {showSettings && settings && (
        <SettingsModal
          settings={settings}
          catalog={catalog}
          onSave={handleSaveSettings}
          onClose={() => setShowSettings(false)}
        />
      )}
    </div>
  )
}

const rootStyle: CSSProperties = {
  display: 'flex',
  width: '100%',
  height: '100%',
  minHeight: 0,
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  overflow: 'hidden',
}

const centerMessageStyle: CSSProperties = {
  flex: 1,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  color: 'var(--dsw-alias-label-tertiary)',
  fontSize: 13,
}

const leftSidebarStyle: CSSProperties = {
  width: 248,
  flexShrink: 0,
  display: 'flex',
  flexDirection: 'column',
  minHeight: 0,
  borderRight: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
}

const leftHeaderStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  padding: '12px 14px',
  borderBottom: '1px solid var(--dsw-alias-border-l1)',
}

const createBoxStyle: CSSProperties = {
  padding: '10px 12px',
  borderBottom: '1px solid var(--dsw-alias-border-l1)',
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
}

const articleListStyle: CSSProperties = {
  flex: 1,
  overflowY: 'auto',
  padding: 8,
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
}

const emptyHintStyle: CSSProperties = {
  padding: 12,
  fontSize: 12,
  color: 'var(--dsw-alias-label-tertiary)',
  lineHeight: 1.5,
}

const articleItemStyle: CSSProperties = {
  width: '100%',
  textAlign: 'left',
  padding: '8px 10px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid transparent',
  cursor: 'pointer',
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
}

const articleTitleStyle: CSSProperties = {
  fontSize: 13,
  fontWeight: 500,
  color: 'var(--dsw-alias-label-primary)',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}

const articleMetaStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  fontSize: 11,
  color: 'var(--dsw-alias-label-tertiary)',
}

const skillRailStyle: CSSProperties = {
  borderTop: '1px solid var(--dsw-alias-border-l2)',
  padding: '10px 10px 12px',
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  maxHeight: '46%',
  overflowY: 'auto',
}

const skillRailHeaderStyle: CSSProperties = {
  fontSize: 12,
  fontWeight: 600,
  color: 'var(--dsw-alias-label-secondary)',
  paddingLeft: 4,
}

const stageTitleStyle: CSSProperties = {
  fontSize: 11,
  color: 'var(--dsw-alias-label-tertiary)',
  paddingLeft: 4,
  marginTop: 2,
}

const skillBtnStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  width: '100%',
  padding: '6px 8px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l1)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  cursor: 'pointer',
  textAlign: 'left',
}

const centerColumnStyle: CSSProperties = {
  flex: 1,
  display: 'flex',
  flexDirection: 'column',
  minWidth: 0,
  minHeight: 0,
}

const topBarStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: 12,
  padding: '10px 18px',
  borderBottom: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
}

const topTitleStyle: CSSProperties = {
  fontSize: 14,
  fontWeight: 600,
  color: 'var(--dsw-alias-label-primary)',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}

const badgeStyle: CSSProperties = {
  fontSize: 11,
  padding: '2px 7px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  color: 'var(--dsw-alias-label-secondary)',
  whiteSpace: 'nowrap',
}

const workspaceBodyStyle: CSSProperties = {
  flex: 1,
  display: 'flex',
  minHeight: 0,
  minWidth: 0,
}

const inputStyle: CSSProperties = {
  padding: '6px 8px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 12,
  outline: 'none',
}

const primaryBtnStyle: CSSProperties = {
  padding: '6px 11px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: 'none',
  backgroundColor: 'var(--dsw-alias-brand-primary)',
  color: 'var(--dsw-alias-label-primary-foreground)',
  fontSize: 12,
  fontWeight: 500,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const secondaryBtnStyle: CSSProperties = {
  padding: '6px 11px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 12,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const ghostBtnStyle: CSSProperties = {
  padding: '4px 8px',
  border: 'none',
  backgroundColor: 'transparent',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 12,
  cursor: 'pointer',
}
