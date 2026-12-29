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
  AnalyticsArticleDetailResponse,
  AnalyticsArticleRecord,
  AnalyticsCommentCluster,
  AnalyticsCommentFilter,
  AnalyticsCommentRecord,
  AnalyticsDashboardSnapshot,
  AnalyticsPlatformFilter,
  AnalyticsRange,
  AnalyticsReviewInfo,
  AnalyticsSyncStateView,
  ArticleSummary,
} from '../shared/api.ts'
import {
  buildAnalyticsArticlePrompt,
  buildAnalyticsCommentTopicsPrompt,
  buildAnalyticsWeeklyReviewPrompt,
} from '../shared/sessionPrompt.ts'
import { mediaApi } from './api.ts'
import type { NotifyOptions } from './FloatingToast.tsx'
import type { Translate } from './locales.ts'

export interface AnalyticsWorkspaceProps {
  readonly active: boolean
  readonly articles: readonly ArticleSummary[]
  readonly onOpenArticle: (slug: string) => Promise<void> | void
  readonly onRefreshArticles: () => Promise<void>
  readonly onTopicsChanged: () => void
  readonly onRequestAiPrompt: (prompt: string) => void
  readonly onNotify: (text: string, type?: 'info' | 'error', options?: NotifyOptions) => void
  readonly t: Translate
}

type AnalyticsSubTab = 'overview' | 'comments' | 'reviews'
type ImportFormat = 'csv-articles' | 'csv-comments' | 'json'

function clusterLabel(cluster: AnalyticsCommentCluster, t: Translate): string {
  if (cluster === 'question') return t('analyticsClusterQuestion')
  if (cluster === 'challenge') return t('analyticsClusterChallenge')
  if (cluster === 'resonance') return t('analyticsClusterResonance')
  return t('analyticsClusterUnclassified')
}

function clusterBadgeStyle(cluster: AnalyticsCommentCluster): CSSProperties {
  if (cluster === 'question') {
    return {
      ...pillBaseStyle,
      color: 'var(--dsw-alias-brand-primary)',
      borderColor: 'color-mix(in srgb, var(--dsw-alias-brand-primary) 30%, transparent)',
      backgroundColor: 'color-mix(in srgb, var(--dsw-alias-brand-primary) 10%, transparent)',
    }
  }
  if (cluster === 'challenge') {
    return {
      ...pillBaseStyle,
      color: 'var(--dsw-alias-state-warn-primary)',
      borderColor: 'color-mix(in srgb, var(--dsw-alias-state-warn-primary) 30%, transparent)',
      backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-warn-primary) 10%, transparent)',
    }
  }
  if (cluster === 'resonance') {
    return {
      ...pillBaseStyle,
      color: 'var(--dsw-alias-state-success-primary)',
      borderColor: 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 30%, transparent)',
      backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, transparent)',
    }
  }
  return pillBaseStyle
}

function formatSyncTime(iso: string | null, t: Translate): string {
  if (!iso) return t('analyticsNotSynced')
  return t('analyticsLastSynced', { time: iso.slice(0, 16).replace('T', ' ') })
}

export function AnalyticsWorkspace(props: AnalyticsWorkspaceProps): ReactElement {
  const [platform, setPlatform] = useState<AnalyticsPlatformFilter>('all')
  const [range, setRange] = useState<AnalyticsRange>('7d')
  const [subTab, setSubTab] = useState<AnalyticsSubTab>('overview')
  const [clusterFilter, setClusterFilter] = useState<AnalyticsCommentFilter>('all')
  const [commentQuery, setCommentQuery] = useState('')
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const loadSeqRef = useRef(0)

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(commentQuery), 200)
    return () => window.clearTimeout(timer)
  }, [commentQuery])

  const [snapshot, setSnapshot] = useState<AnalyticsDashboardSnapshot | null>(null)
  const [comments, setComments] = useState<AnalyticsCommentRecord[]>([])
  const [reviews, setReviews] = useState<AnalyticsReviewInfo[]>([])
  const [syncState, setSyncState] = useState<AnalyticsSyncStateView | null>(null)
  const [syncingWechat, setSyncingWechat] = useState(false)
  const [syncingXhs, setSyncingXhs] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const [selectedDetail, setSelectedDetail] = useState<AnalyticsArticleDetailResponse | null>(null)
  const [drawerLoading, setDrawerLoading] = useState(false)
  const [drawerCluster, setDrawerCluster] = useState<AnalyticsCommentFilter>('all')

  const [showImportModal, setShowImportModal] = useState(false)
  const [importFormat, setImportFormat] = useState<ImportFormat>('csv-articles')
  const [importRawText, setImportRawText] = useState('')
  const [importing, setImporting] = useState(false)

  const [bindingArticle, setBindingArticle] = useState<AnalyticsArticleRecord | null>(null)
  const [draftReplyEditing, setDraftReplyEditing] = useState<{ id: string; text: string } | null>(null)

  const loadData = useCallback(async (): Promise<void> => {
    const seq = ++loadSeqRef.current
    setLoading(true)
    setError(null)
    try {
      const [dash, cmts, revs, syncStatus] = await Promise.all([
        mediaApi.getAnalyticsDashboard(platform, range),
        mediaApi.listAnalyticsComments({ platform, cluster: clusterFilter, query: debouncedQuery }),
        mediaApi.listAnalyticsReviews(),
        mediaApi.getAnalyticsSyncStatus().catch(() => null),
      ])
      if (seq !== loadSeqRef.current) return
      setSnapshot(dash)
      setComments(cmts.comments)
      setReviews(revs.reviews)
      if (syncStatus) setSyncState(syncStatus)
    } catch (err) {
      if (seq !== loadSeqRef.current) return
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (seq === loadSeqRef.current) setLoading(false)
    }
  }, [platform, range, clusterFilter, debouncedQuery])

  useEffect(() => {
    if (!props.active) return
    void loadData()
  }, [props.active, loadData])

  const openArticleDetail = useCallback(async (articleId: string): Promise<void> => {
    setDrawerLoading(true)
    setDrawerCluster('all')
    try {
      const detail = await mediaApi.getAnalyticsArticleDetail(articleId)
      setSelectedDetail(detail)
    } catch (err) {
      props.onNotify(err instanceof Error ? err.message : String(err), 'error')
    } finally {
      setDrawerLoading(false)
    }
  }, [props])

  const handleSyncWechat = async (forceFull = false): Promise<void> => {
    setSyncingWechat(true)
    try {
      const res = await mediaApi.syncWechatAnalytics(forceFull)
      setSyncState((prev) => ({
        ...res.syncState,
        platforms: {
          wechat: {
            status: res.syncState.status,
            lastSyncedAt: res.syncState.lastSyncedAt,
            lastErrorCode: res.syncState.lastErrorCode,
            lastErrorMessage: res.syncState.lastErrorMessage,
            lastSummary: res.syncState.lastSummary,
          },
          xiaohongshu: res.syncState.platforms?.xiaohongshu ?? prev?.platforms?.xiaohongshu ?? {
            status: 'idle',
            lastSyncedAt: null,
            lastErrorCode: null,
            lastErrorMessage: null,
            lastSummary: null,
          },
        },
      }))
      if (res.syncState.status === 'auth_expired') {
        props.onNotify(res.syncState.lastErrorMessage || props.t('analyticsAuthExpiredTitle'), 'error')
        return
      }
      await loadData()
      const s = res.summary
      if (s) {
        props.onNotify(
          `公众号同步完成：更新 ${s.importedArticles} 篇，跳过 ${s.skippedFrozen} 篇冻结历史，新增 ${s.importedComments} 条留言`,
        )
      }
    } catch (err) {
      const st = await mediaApi.getAnalyticsSyncStatus().catch(() => null)
      if (st) setSyncState(st)
      props.onNotify(err instanceof Error ? err.message : String(err), 'error')
    } finally {
      setSyncingWechat(false)
    }
  }

  const handleSyncXhs = async (forceFull = false): Promise<void> => {
    setSyncingXhs(true)
    try {
      const res = await mediaApi.syncXiaohongshuAnalytics(forceFull)
      const xhsSummary = res.syncState
      setSyncState((prev) => ({
        status: prev?.status ?? 'idle',
        lastSyncedAt: prev?.lastSyncedAt ?? null,
        lastErrorCode: prev?.lastErrorCode ?? null,
        lastErrorMessage: prev?.lastErrorMessage ?? null,
        lastSummary: prev?.lastSummary ?? null,
        autoSyncEnabled: xhsSummary.autoSyncEnabled,
        autoSyncHour: xhsSummary.autoSyncHour,
        autoSyncMinute: xhsSummary.autoSyncMinute,
        lastAutoSyncDate: prev?.lastAutoSyncDate ?? null,
        platforms: {
          wechat: prev?.platforms?.wechat ?? {
            status: prev?.status ?? 'idle',
            lastSyncedAt: prev?.lastSyncedAt ?? null,
            lastErrorCode: prev?.lastErrorCode ?? null,
            lastErrorMessage: prev?.lastErrorMessage ?? null,
            lastSummary: prev?.lastSummary ?? null,
          },
          xiaohongshu: {
            status: xhsSummary.status,
            lastSyncedAt: xhsSummary.lastSyncedAt,
            lastErrorCode: xhsSummary.lastErrorCode,
            lastErrorMessage: xhsSummary.lastErrorMessage,
            lastSummary: xhsSummary.lastSummary,
          },
        },
      }))
      if (xhsSummary.status === 'auth_expired') {
        props.onNotify(xhsSummary.lastErrorMessage || props.t('analyticsXhsAuthExpiredTitle'), 'error')
        return
      }
      await loadData()
      const s = res.summary
      if (s) {
        props.onNotify(`小红书同步完成：更新 ${s.importedArticles} 篇笔记，跳过 ${s.skippedFrozen} 篇冻结历史`)
      }
    } catch (err) {
      const st = await mediaApi.getAnalyticsSyncStatus().catch(() => null)
      if (st) setSyncState(st)
      props.onNotify(err instanceof Error ? err.message : String(err), 'error')
    } finally {
      setSyncingXhs(false)
    }
  }

  const handleToggleAutoSync = async (enabled: boolean): Promise<void> => {
    const prev = syncState
    setSyncState((cur) => ({
      status: cur?.status ?? 'idle',
      lastSyncedAt: cur?.lastSyncedAt ?? null,
      lastErrorCode: cur?.lastErrorCode ?? null,
      lastErrorMessage: cur?.lastErrorMessage ?? null,
      lastSummary: cur?.lastSummary ?? null,
      autoSyncEnabled: enabled,
      autoSyncHour: cur?.autoSyncHour ?? 8,
      autoSyncMinute: cur?.autoSyncMinute ?? 30,
      lastAutoSyncDate: cur?.lastAutoSyncDate ?? null,
      platforms: cur?.platforms,
    }))
    try {
      const next = await mediaApi.updateAnalyticsSyncConfig({ autoSyncEnabled: enabled })
      setSyncState(next)
      props.onNotify(enabled ? '已开启每日 08:30 后自动增量同步' : '已关闭每日自动同步')
    } catch (err) {
      setSyncState(prev)
      props.onNotify(err instanceof Error ? err.message : String(err), 'error')
    }
  }

  const handleImportSubmit = async (): Promise<void> => {
    if (!importRawText.trim()) return
    setImporting(true)
    try {
      const res = await mediaApi.importAnalytics({
        format: importFormat,
        platform: platform === 'all' ? 'wechat' : platform,
        syncSource: 'import',
        rawText: importRawText,
      })
      setShowImportModal(false)
      setImportRawText('')
      await loadData()
      props.onNotify(`导入完成：${res.importedArticles} 篇文章，${res.importedComments} 条留言`)
    } catch (err) {
      props.onNotify(err instanceof Error ? err.message : String(err), 'error')
    } finally {
      setImporting(false)
    }
  }

  const handleBindDraft = async (articleId: string, slug: string): Promise<void> => {
    try {
      await mediaApi.bindAnalyticsDraft(articleId, slug)
      setBindingArticle(null)
      await Promise.all([loadData(), props.onRefreshArticles()])
      if (selectedDetail && selectedDetail.article.id === articleId) {
        await openArticleDetail(articleId)
      }
      props.onNotify(`已关联本地底稿：${slug}`)
    } catch (err) {
      props.onNotify(err instanceof Error ? err.message : String(err), 'error')
    }
  }

  const handlePromoteComment = async (comment: AnalyticsCommentRecord): Promise<void> => {
    try {
      const res = await mediaApi.promoteAnalyticsComment(comment.id)
      props.onTopicsChanged()
      await loadData()
      if (selectedDetail && selectedDetail.article.id === comment.articleId) {
        await openArticleDetail(comment.articleId)
      }
      props.onNotify(`已转为选题：${res.topicTitle}`)
    } catch (err) {
      props.onNotify(err instanceof Error ? err.message : String(err), 'error')
    }
  }

  const handleSaveDraftReply = async (commentId: string, text: string): Promise<void> => {
    if (!text.trim()) return
    try {
      await mediaApi.saveCommentDraftReply(commentId, text)
      setDraftReplyEditing(null)
      await loadData()
      if (selectedDetail) {
        await openArticleDetail(selectedDetail.article.id)
      }
      props.onNotify('已保存只读回复草稿')
    } catch (err) {
      props.onNotify(err instanceof Error ? err.message : String(err), 'error')
    }
  }

  const handleCopyText = async (text: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text)
      props.onNotify('已复制回复草稿')
    } catch {
      props.onNotify('复制失败，请手动复制文本', 'error')
    }
  }

  const trendChart = useMemo(() => {
    const pts = snapshot?.trend ?? []
    if (pts.length === 0) return null
    const maxReads = Math.max(1, ...pts.map((p) => p.reads)) * 1.15
    const maxFollows = Math.max(1, ...pts.map((p) => p.netFollows)) * 1.25
    const w = 520
    const h = 150
    const padL = 36
    const padR = 16
    const padT = 14
    const padB = 24
    const innerW = w - padL - padR
    const innerH = h - padT - padB

    const coords = (vals: number[], maxVal: number): string => vals.map((val, idx) => {
      const x = pts.length === 1 ? padL + innerW / 2 : padL + (innerW * idx) / (pts.length - 1)
      const y = padT + innerH - (val / maxVal) * innerH
      return `${x.toFixed(1)},${y.toFixed(1)}`
    }).join(' ')

    const readPts = coords(pts.map((p) => p.reads), maxReads)
    const followPts = coords(pts.map((p) => Math.max(0, p.netFollows)), maxFollows)

    return (
      <svg viewBox={`0 0 ${w} ${h}`} style={{ width: '100%', height: 150, display: 'block' }}>
        <line x1={padL} y1={padT} x2={padL} y2={padT + innerH} stroke="var(--dsw-alias-border-l2)" />
        <line x1={padL} y1={padT + innerH} x2={w - padR} y2={padT + innerH} stroke="var(--dsw-alias-border-l2)" />
        <polyline fill="none" stroke="var(--dsw-alias-brand-primary)" strokeWidth="2.2" points={readPts} />
        <polyline fill="none" stroke="var(--dsw-alias-state-success-primary)" strokeWidth="1.8" strokeDasharray="4 3" points={followPts} />
        {pts.map((p, idx) => {
          const x = pts.length === 1 ? padL + innerW / 2 : padL + (innerW * idx) / (pts.length - 1)
          const y = padT + innerH - (p.reads / maxReads) * innerH
          return (
            <g key={p.date}>
              <circle cx={x} cy={y} r="3" fill="var(--dsw-alias-brand-primary)" />
              <text x={x} y={h - 6} textAnchor="middle" fontSize="10" fill="var(--dsw-alias-label-tertiary)">
                {p.date.slice(5)}
              </text>
            </g>
          )
        })}
        <text x={padL - 5} y={padT + 8} textAnchor="end" fontSize="9.5" fill="var(--dsw-alias-label-tertiary)">
          {Math.round(maxReads)}
        </text>
        <text x={padL - 5} y={padT + innerH} textAnchor="end" fontSize="9.5" fill="var(--dsw-alias-label-tertiary)">
          0
        </text>
      </svg>
    )
  }, [snapshot?.trend])

  const renderCommentList = (list: readonly AnalyticsCommentRecord[]): ReactElement => {
    if (list.length === 0) {
      return <div style={emptySubBoxStyle}>当前筛选条件下暂无留言</div>
    }
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {list.map((c) => (
          <div key={c.id} style={commentCardStyle}>
            <div style={commentHeadStyle}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', minWidth: 0 }}>
                <strong style={{ color: 'var(--dsw-alias-label-primary)' }}>{c.author}</strong>
                <span style={clusterBadgeStyle(c.cluster)}>{clusterLabel(c.cluster, props.t)}</span>
                {c.elected && <span style={pillBaseStyle}>已精选</span>}
                {c.topicId && <span style={successPillStyle}>{props.t('analyticsPromotedBadge')}</span>}
                {c.articleTitle && <span style={{ color: 'var(--dsw-alias-label-tertiary)' }}>· {c.articleTitle}</span>}
              </div>
              <span style={{ whiteSpace: 'nowrap' }}>{c.createdAt} · 赞 {c.likes}</span>
            </div>
            <div style={{ color: 'var(--dsw-alias-label-primary)', wordBreak: 'break-word' }}>{c.content}</div>
            {c.existingReply && (
              <div style={existingReplyBoxStyle}>
                <strong>已回复：</strong>{c.existingReply}
              </div>
            )}
            {c.aiDraftReply && (
              <div style={draftReplyBoxStyle}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <strong style={{ color: 'var(--dsw-alias-brand-primary)' }}>回复草稿（只读模式，复制后去公众号后台贴入）</strong>
                  <button type="button" onClick={() => void handleCopyText(c.aiDraftReply!)} style={miniBtnStyle}>
                    {props.t('analyticsCopyReplyBtn')}
                  </button>
                </div>
                <div>{c.aiDraftReply}</div>
              </div>
            )}
            {draftReplyEditing && draftReplyEditing.id === c.id && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <textarea
                  rows={2}
                  value={draftReplyEditing.text}
                  onChange={(e) => setDraftReplyEditing({ id: c.id, text: e.target.value })}
                  placeholder="输入或编辑回复草稿..."
                  style={textareaStyle}
                />
                <div style={{ display: 'flex', gap: 6 }}>
                  <button type="button" onClick={() => void handleSaveDraftReply(c.id, draftReplyEditing.text)} style={miniBrandBtnStyle}>
                    保存草稿
                  </button>
                  <button type="button" onClick={() => setDraftReplyEditing(null)} style={miniBtnStyle}>
                    {props.t('cancel')}
                  </button>
                </div>
              </div>
            )}
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button
                type="button"
                disabled={Boolean(c.topicId)}
                onClick={() => void handlePromoteComment(c)}
                style={c.topicId ? miniBtnStyle : miniBrandBtnStyle}
              >
                {c.topicId ? props.t('analyticsPromotedBadge') : props.t('analyticsPromoteTopicBtn')}
              </button>
              <button
                type="button"
                onClick={() => setDraftReplyEditing({ id: c.id, text: c.aiDraftReply ?? '' })}
                style={miniBtnStyle}
              >
                {props.t('analyticsDraftReplyBtn')}
              </button>
              <button
                type="button"
                onClick={() => props.onRequestAiPrompt(`请针对《${c.articleTitle}》下读者「${c.author}」的这条留言给出一版简短真诚的回复草稿：\n> ${c.content}`)}
                style={miniBtnStyle}
              >
                发给 AI 助手拟回复
              </button>
            </div>
          </div>
        ))}
      </div>
    )
  }

  const isPlannedPlatform = platform === 'wechat-tuwen'
  const isXhsView = platform === 'xiaohongshu'
  const wechatSyncState = syncState?.platforms?.wechat ?? syncState
  const xhsSyncState = syncState?.platforms?.xiaohongshu ?? null
  const articles = snapshot?.articles ?? []
  const drawerComments = useMemo(() => {
    if (!selectedDetail) return []
    if (drawerCluster === 'all') return selectedDetail.comments
    return selectedDetail.comments.filter((c) => c.cluster === drawerCluster)
  }, [selectedDetail, drawerCluster])

  return (
    <div style={rootStyle}>
      <div style={toolbarStyle}>
        <div style={toolbarGroupStyle}>
          <div style={segWrapStyle}>
            <button type="button" onClick={() => setPlatform('all')} style={segBtn(platform === 'all')}>
              {props.t('analyticsPlatformAll')}
            </button>
            <button type="button" onClick={() => setPlatform('wechat')} style={segBtn(platform === 'wechat')}>
              {props.t('platformWechat')}
            </button>
            <button type="button" onClick={() => setPlatform('xiaohongshu')} style={segBtn(platform === 'xiaohongshu')}>
              {props.t('platformXiaohongshu')}
            </button>
            <button type="button" onClick={() => setPlatform('wechat-tuwen')} style={segBtn(platform === 'wechat-tuwen')}>
              {props.t('analyticsPlatformPlanned', { platform: props.t('platformWechatTuwen') })}
            </button>
          </div>
          <div style={segWrapStyle}>
            <button type="button" onClick={() => setRange('7d')} style={segBtn(range === '7d')}>{props.t('analyticsRange7d')}</button>
            <button type="button" onClick={() => setRange('30d')} style={segBtn(range === '30d')}>{props.t('analyticsRange30d')}</button>
            <button type="button" onClick={() => setRange('all')} style={segBtn(range === 'all')}>{props.t('analyticsRangeAll')}</button>
          </div>
        </div>

        <div style={toolbarGroupStyle}>
          <span style={pillBaseStyle}>{props.t('analyticsModeBadge')}</span>
          <span style={snapshot?.lastSyncedAt ? successPillStyle : pillBaseStyle}>
            {formatSyncTime(snapshot?.lastSyncedAt ?? null, props.t)}
          </span>
          {syncState?.autoSyncEnabled && (
            <span style={brandPillStyle}>
              每日 {String(syncState.autoSyncHour).padStart(2, '0')}:{String(syncState.autoSyncMinute).padStart(2, '0')} 自动同步
            </span>
          )}
          {(platform === 'all' || platform === 'wechat') && (
            <button
              type="button"
              disabled={syncingWechat}
              onClick={() => void handleSyncWechat(false)}
              style={secondaryBtnStyle}
            >
              {syncingWechat ? props.t('analyticsSyncingBtn') : props.t('analyticsSyncWechatBtn')}
            </button>
          )}
          {(platform === 'all' || platform === 'xiaohongshu') && (
            <button
              type="button"
              disabled={syncingXhs}
              onClick={() => void handleSyncXhs(false)}
              style={secondaryBtnStyle}
            >
              {syncingXhs ? props.t('analyticsSyncingBtn') : props.t('analyticsSyncXhsBtn')}
            </button>
          )}
          <button type="button" onClick={() => setShowImportModal(true)} style={secondaryBtnStyle}>
            {props.t('analyticsSyncAction')}
          </button>
          <button
            type="button"
            onClick={() => props.onRequestAiPrompt(buildAnalyticsWeeklyReviewPrompt(range))}
            style={primaryBtnStyle}
          >
            {props.t('analyticsAiReviewBtn')}
          </button>
        </div>
      </div>

      <div style={subTabBarStyle}>
        <div style={segWrapStyle}>
          <button type="button" onClick={() => { setSubTab('overview'); setSelectedDetail(null) }} style={segBtn(subTab === 'overview')}>
            {props.t('analyticsTabOverview')}
          </button>
          <button type="button" onClick={() => { setSubTab('comments'); setSelectedDetail(null) }} style={segBtn(subTab === 'comments')}>
            {props.t('analyticsTabComments')} ({comments.length})
          </button>
          <button type="button" onClick={() => { setSubTab('reviews'); setSelectedDetail(null) }} style={segBtn(subTab === 'reviews')}>
            {props.t('analyticsTabReviews')} ({reviews.length})
          </button>
        </div>
      </div>

      <div style={scrollAreaStyle}>
        <div style={containerMaxStyle}>
          {(platform === 'all' || platform === 'wechat') && wechatSyncState?.status === 'auth_expired' && (
            <div style={errorPanelStyle}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <strong>{props.t('analyticsAuthExpiredTitle')}</strong>
                <span style={pillBaseStyle}>{wechatSyncState.lastErrorCode ?? 'SYNC_AUTH_EXPIRED'}</span>
              </div>
              <span style={{ fontSize: 12, color: 'var(--dsw-alias-label-secondary)' }}>
                {wechatSyncState.lastErrorMessage ?? '请先在 ego-browser 中扫码登录 mp.weixin.qq.com 后点重试，本地历史数据不受影响。'}
              </span>
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="button" disabled={syncingWechat} onClick={() => void handleSyncWechat(false)} style={primaryBtnStyle}>
                  {syncingWechat ? props.t('analyticsSyncingBtn') : props.t('analyticsRetrySyncBtn')}
                </button>
                <button type="button" onClick={() => setShowImportModal(true)} style={secondaryBtnStyle}>
                  {props.t('analyticsSyncAction')}
                </button>
              </div>
            </div>
          )}

          {(platform === 'all' || platform === 'xiaohongshu') && xhsSyncState?.status === 'auth_expired' && (
            <div style={errorPanelStyle}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <strong>{props.t('analyticsXhsAuthExpiredTitle')}</strong>
                <span style={pillBaseStyle}>{xhsSyncState.lastErrorCode ?? 'XHS_AUTH_EXPIRED'}</span>
              </div>
              <span style={{ fontSize: 12, color: 'var(--dsw-alias-label-secondary)' }}>
                {xhsSyncState.lastErrorMessage ?? '请先在 ego-browser 中扫码登录 creator.xiaohongshu.com 后点重试，本地历史数据不受影响。'}
              </span>
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="button" disabled={syncingXhs} onClick={() => void handleSyncXhs(false)} style={primaryBtnStyle}>
                  {syncingXhs ? props.t('analyticsSyncingBtn') : props.t('analyticsRetrySyncBtn')}
                </button>
                <button type="button" onClick={() => setShowImportModal(true)} style={secondaryBtnStyle}>
                  {props.t('analyticsSyncAction')}
                </button>
              </div>
            </div>
          )}

          {error !== null && (
            <div style={errorPanelStyle}>
              <strong>加载复盘数据失败</strong>
              <span>{error}</span>
              <button type="button" onClick={() => void loadData()} style={secondaryBtnStyle}>重试</button>
            </div>
          )}

          {isPlannedPlatform && articles.length === 0 && subTab === 'overview' ? (
            <div style={emptyPanelStyle}>
              <span style={brandPillStyle}>多平台 Adapter 预留槽位</span>
              <strong>{props.t('platformWechatTuwen')}暂未接入</strong>
              <span style={{ color: 'var(--dsw-alias-label-secondary)' }}>
                统一复盘模型与能力声明矩阵已就绪；你也可以先通过「同步 / 导入数据」以 JSON/CSV 方式导入该平台数据验证展示效果。
              </span>
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="button" onClick={() => setPlatform('wechat')} style={primaryBtnStyle}>切回公众号数据</button>
                <button type="button" onClick={() => setShowImportModal(true)} style={secondaryBtnStyle}>导入样本数据</button>
              </div>
            </div>
          ) : loading && snapshot === null ? (
            <div style={emptyPanelStyle}>正在加载复盘数据...</div>
          ) : subTab === 'comments' ? (
            <div style={cardStyle}>
              <div style={cardHeaderStyle}>
                <div>
                  <h3 style={cardTitleStyle}>跨文章读者留言洞察池（只读）</h3>
                  <span style={cardSubStyle}>聚合已同步文章留言，支持关键词检索、回复草稿与一键转为选题</span>
                </div>
                <button
                  type="button"
                  onClick={() => props.onRequestAiPrompt(buildAnalyticsCommentTopicsPrompt())}
                  style={primaryBtnStyle}
                >
                  AI 提炼下周选题
                </button>
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10 }}>
                {(['all', 'question', 'challenge', 'resonance', 'unclassified'] as const).map((cluster) => (
                  <button
                    key={cluster}
                    type="button"
                    onClick={() => setClusterFilter(cluster)}
                    style={clusterBtnStyle(clusterFilter === cluster)}
                  >
                    {cluster === 'all' ? props.t('analyticsClusterAll') : clusterLabel(cluster, props.t)}
                  </button>
                ))}
                <input
                  type="text"
                  value={commentQuery}
                  onChange={(e) => setCommentQuery(e.target.value)}
                  placeholder="搜索留言内容、作者或文章..."
                  style={searchInputStyle}
                />
              </div>
              {renderCommentList(comments)}
            </div>
          ) : subTab === 'reviews' ? (
            <div style={cardStyle}>
              <div style={cardHeaderStyle}>
                <div>
                  <h3 style={cardTitleStyle}>复盘存档（30_Outputs/reviews/）</h3>
                  <span style={cardSubStyle}>由 AI 复盘助手生成的周报与单篇复盘 Markdown，可直接在知识库检索</span>
                </div>
                <button
                  type="button"
                  onClick={() => props.onRequestAiPrompt(buildAnalyticsWeeklyReviewPrompt(range))}
                  style={primaryBtnStyle}
                >
                  生成新复盘报告
                </button>
              </div>
              {reviews.length === 0 ? (
                <div style={emptySubBoxStyle}>还没有已归档的复盘报告，点击右上角「生成新复盘报告」由右侧 AI 助手写入。</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {reviews.map((rev) => (
                    <div key={rev.filename} style={commentCardStyle}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <strong>{rev.title}</strong>
                        <span style={{ fontSize: 11, color: 'var(--dsw-alias-label-tertiary)' }}>{rev.relativePath}</span>
                      </div>
                      <span style={{ fontSize: 12, color: 'var(--dsw-alias-label-secondary)' }}>{rev.excerpt}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : articles.length === 0 ? (
            <div style={emptyPanelStyle}>
              <span style={pillBaseStyle}>首次使用引导</span>
              <strong style={{ fontSize: 15 }}>
                {isXhsView ? props.t('analyticsXhsEmptyTitle') : props.t('analyticsEmptyTitle')}
              </strong>
              <span style={{ color: 'var(--dsw-alias-label-secondary)' }}>
                {isXhsView ? props.t('analyticsXhsEmptyHint') : props.t('analyticsEmptyHint')}
              </span>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {!isXhsView && (
                  <button type="button" disabled={syncingWechat} onClick={() => void handleSyncWechat(false)} style={primaryBtnStyle}>
                    {syncingWechat ? props.t('analyticsSyncingBtn') : props.t('analyticsSyncWechatBtn')}
                  </button>
                )}
                {(isXhsView || platform === 'all') && (
                  <button
                    type="button"
                    disabled={syncingXhs}
                    onClick={() => void handleSyncXhs(false)}
                    style={isXhsView ? primaryBtnStyle : secondaryBtnStyle}
                  >
                    {syncingXhs ? props.t('analyticsSyncingBtn') : props.t('analyticsSyncXhsBtn')}
                  </button>
                )}
                <button type="button" onClick={() => setShowImportModal(true)} style={secondaryBtnStyle}>
                  {props.t('analyticsSyncAction')}
                </button>
              </div>
            </div>
          ) : (
            <>
              <div style={kpiGridStyle}>
                {isXhsView ? (
                  <>
                    <div style={kpiCardStyle}>
                      <span style={kpiLabelStyle}>{props.t('analyticsKpiImpressions')}</span>
                      <span style={kpiValueStyle}>
                        {snapshot!.kpis.totalImpressions !== null && snapshot!.kpis.totalImpressions !== undefined
                          ? snapshot!.kpis.totalImpressions.toLocaleString()
                          : '—'}
                      </span>
                      <span style={kpiSubStyle}>{snapshot!.kpis.totalArticles} 篇笔记统计</span>
                    </div>
                    <div style={kpiCardStyle}>
                      <span style={kpiLabelStyle}>{props.t('analyticsKpiViews')}</span>
                      <span style={kpiValueStyle}>{snapshot!.kpis.totalReads.toLocaleString()}</span>
                      <span style={kpiSubStyle}>
                        收藏 {snapshot!.kpis.totalFavorites} · 点赞 {snapshot!.kpis.totalLikes}
                      </span>
                    </div>
                    <div style={kpiCardStyle}>
                      <span style={kpiLabelStyle}>{props.t('analyticsKpiCoverClickRate')}</span>
                      <span style={kpiValueStyle}>
                        {snapshot!.kpis.avgCoverClickRate !== null && snapshot!.kpis.avgCoverClickRate !== undefined
                          ? `${snapshot!.kpis.avgCoverClickRate}%`
                          : '—'}
                      </span>
                      <span style={kpiSubStyle}>按含封面点击率的可用样本均值</span>
                    </div>
                  </>
                ) : (
                  <>
                    <div style={kpiCardStyle}>
                      <span style={kpiLabelStyle}>{props.t('analyticsKpiReads')}</span>
                      <span style={kpiValueStyle}>{snapshot!.kpis.totalReads.toLocaleString()}</span>
                      <span style={kpiSubStyle}>{snapshot!.kpis.totalArticles} 篇文章统计</span>
                    </div>
                    <div style={kpiCardStyle}>
                      <span style={kpiLabelStyle}>{props.t('analyticsKpiCompletion')}</span>
                      <span style={kpiValueStyle}>
                        {snapshot!.kpis.avgCompletionRate !== null ? `${snapshot!.kpis.avgCompletionRate}%` : '—'}
                      </span>
                      <span style={kpiSubStyle}>按含读完率字段的可用样本均值</span>
                    </div>
                  </>
                )}
                <div style={kpiCardStyle}>
                  <span style={kpiLabelStyle}>{props.t('analyticsKpiFollows')}</span>
                  <span style={{ ...kpiValueStyle, color: 'var(--dsw-alias-state-success-primary)' }}>
                    +{snapshot!.kpis.totalNetFollows}
                  </span>
                  <span style={kpiSubStyle}>{props.t('analyticsKpiShares')} {snapshot!.kpis.totalShares}</span>
                </div>
                <div style={kpiCardStyle}>
                  <span style={kpiLabelStyle}>{props.t('analyticsKpiComments')}</span>
                  <span style={kpiValueStyle}>{snapshot!.kpis.totalComments}</span>
                  <span style={kpiSubStyle}>
                    <button type="button" onClick={() => setSubTab('comments')} style={miniBrandBtnStyle}>
                      打开跨篇留言池
                    </button>
                  </span>
                </div>
              </div>

              <div style={twoColStyle}>
                <div style={cardStyle}>
                  <div style={cardHeaderStyle}>
                    <div>
                      <h3 style={cardTitleStyle}>阅读与净增粉走势</h3>
                      <span style={cardSubStyle}>蓝线：阅读量 · 绿虚线：净增关注</span>
                    </div>
                  </div>
                  {trendChart ?? <div style={emptySubBoxStyle}>暂无趋势明细</div>}
                </div>

                <div style={cardStyle}>
                  <div style={cardHeaderStyle}>
                    <div>
                      <h3 style={cardTitleStyle}>留言主题聚类概览</h3>
                      <span style={cardSubStyle}>跨文章反馈汇总</span>
                    </div>
                    <button type="button" onClick={() => setSubTab('comments')} style={miniBtnStyle}>查看全部</button>
                  </div>
                  {snapshot!.clusterSummaries.length === 0 ? (
                    <div style={emptySubBoxStyle}>暂无已分类留言</div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {snapshot!.clusterSummaries.map((item) => (
                        <div key={item.cluster} style={clusterSummaryItemStyle}>
                          <div style={{ minWidth: 0 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              <span style={clusterBadgeStyle(item.cluster)}>{clusterLabel(item.cluster, props.t)}</span>
                              <span style={{ fontSize: 11.5, color: 'var(--dsw-alias-label-tertiary)' }}>
                                {item.count} 条 · 最高赞 {item.topLikes}
                              </span>
                            </div>
                            <div style={{ fontSize: 12, marginTop: 4, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {item.sampleExcerpt}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setClusterFilter(item.cluster)
                              setSubTab('comments')
                            }}
                            style={miniBrandBtnStyle}
                          >
                            筛选
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              <div style={cardStyle}>
                <div style={cardHeaderStyle}>
                  <div>
                    <h3 style={cardTitleStyle}>文章表现与底稿归因对照</h3>
                    <span style={cardSubStyle}>点击任意行展开单篇深度复盘与留言抽屉；未关联文章可绑定本地底稿</span>
                  </div>
                </div>
                <div style={{ overflowX: 'auto' }}>
                  <table style={tableStyle}>
                    <thead>
                      <tr>
                        <th style={thStyle}>{isXhsView ? '笔记标题与底稿关联' : '文章标题与底稿关联'}</th>
                        <th style={thNumStyle}>发布时间</th>
                        {isXhsView && <th style={thNumStyle}>曝光</th>}
                        <th style={thNumStyle}>{isXhsView ? '观看' : '阅读'}</th>
                        {isXhsView ? (
                          <>
                            <th style={thNumStyle}>封面点击率</th>
                            <th style={thNumStyle}>人均时长</th>
                          </>
                        ) : (
                          <th style={thNumStyle}>读完率</th>
                        )}
                        <th style={thNumStyle}>转发</th>
                        <th style={thNumStyle}>赞/藏</th>
                        <th style={thNumStyle}>{isXhsView ? '评论' : '留言'}</th>
                        <th style={thNumStyle}>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {articles.map((art) => (
                        <tr
                          key={art.id}
                          onClick={() => void openArticleDetail(art.id)}
                          style={{
                            cursor: 'pointer',
                            backgroundColor: selectedDetail?.article.id === art.id
                              ? 'color-mix(in srgb, var(--dsw-alias-brand-primary) 8%, transparent)'
                              : undefined,
                          }}
                        >
                          <td style={tdStyle}>
                            <div style={{ fontWeight: 600, maxWidth: 340, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={art.title}>
                              {art.title}
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 3, fontSize: 11, color: 'var(--dsw-alias-label-tertiary)' }}>
                              {art.articleSlug ? (
                                <>
                                  <span style={successPillStyle}>{props.t('analyticsBoundDraft')}</span>
                                  {art.wordCount !== null && <span>{art.wordCount} 字</span>}
                                  {art.styleId && <span>· {art.styleId}</span>}
                                </>
                              ) : (
                                <>
                                  <span style={warnPillStyle}>{props.t('analyticsUnboundDraft')}</span>
                                  {art.suggestedSlug && <span>{props.t('analyticsSuggestedDraft', { slug: art.suggestedSlug })}</span>}
                                </>
                              )}
                            </div>
                          </td>
                          <td style={tdNumStyle}>{art.publishedAt}</td>
                          {isXhsView && (
                            <td style={tdNumStyle}>{art.impressions !== null && art.impressions !== undefined ? art.impressions : '—'}</td>
                          )}
                          <td style={tdNumStyle}><strong>{art.reads}</strong></td>
                          {isXhsView ? (
                            <>
                              <td style={tdNumStyle}>{art.coverClickRate !== null && art.coverClickRate !== undefined ? `${art.coverClickRate}%` : '—'}</td>
                              <td style={tdNumStyle}>{art.avgReadSeconds !== null ? `${art.avgReadSeconds}s` : '—'}</td>
                            </>
                          ) : (
                            <td style={tdNumStyle}>{art.completionRate !== null ? `${art.completionRate}%` : '—'}</td>
                          )}
                          <td style={tdNumStyle}>{art.shares}</td>
                          <td style={tdNumStyle}>{art.likes} / {art.favorites}</td>
                          <td style={tdNumStyle}><span style={brandPillStyle}>{art.commentsCount}</span></td>
                          <td style={tdNumStyle} onClick={(e) => e.stopPropagation()}>
                            {art.articleSlug ? (
                              <button type="button" onClick={() => void openArticleDetail(art.id)} style={miniBtnStyle}>
                                {props.t('analyticsViewDetailBtn')}
                              </button>
                            ) : (
                              <button type="button" onClick={() => setBindingArticle(art)} style={miniBrandBtnStyle}>
                                {props.t('analyticsBindDraftBtn')}
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {(selectedDetail !== null || drawerLoading) && (
        <div style={drawerStyle} role="dialog" aria-label="Single article analytics">
          <div style={drawerHeaderStyle}>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 11, color: 'var(--dsw-alias-label-tertiary)' }}>
                {selectedDetail?.article.publishedAt ?? ''}
              </div>
              <strong style={{ fontSize: 14.5, display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {drawerLoading ? '正在加载单篇复盘...' : selectedDetail?.article.title}
              </strong>
            </div>
            <button type="button" onClick={() => setSelectedDetail(null)} style={miniBtnStyle}>{props.t('close')}</button>
          </div>
          {selectedDetail && (
            <div style={{ flex: 1, overflowY: 'auto', padding: '14px 18px', display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={attributionBarStyle}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12 }}>
                  {selectedDetail.article.articleSlug ? (
                    <>
                      <span style={successPillStyle}>{props.t('analyticsBoundDraft')}</span>
                      <span>{selectedDetail.article.articleSlug}</span>
                    </>
                  ) : (
                    <span style={warnPillStyle}>{props.t('analyticsUnboundDraft')}</span>
                  )}
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  {selectedDetail.article.articleSlug ? (
                    <button
                      type="button"
                      onClick={() => void props.onOpenArticle(selectedDetail.article.articleSlug!)}
                      style={miniBtnStyle}
                    >
                      {props.t('analyticsOpenDraftBtn')}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setBindingArticle(selectedDetail.article)}
                      style={miniBrandBtnStyle}
                    >
                      {props.t('analyticsBindDraftBtn')}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => props.onRequestAiPrompt(buildAnalyticsArticlePrompt(selectedDetail.article.id, selectedDetail.article.title))}
                    style={miniBrandBtnStyle}
                  >
                    AI 单篇诊断
                  </button>
                </div>
              </div>

              <div style={kpiGridStyle}>
                {selectedDetail.article.platform === 'xiaohongshu' ? (
                  <>
                    <div style={kpiCardStyle}>
                      <span style={kpiLabelStyle}>曝光 / 观看</span>
                      <span style={{ ...kpiValueStyle, fontSize: 16 }}>
                        {selectedDetail.article.impressions ?? '—'} / {selectedDetail.article.reads}
                      </span>
                    </div>
                    <div style={kpiCardStyle}>
                      <span style={kpiLabelStyle}>封面点击率</span>
                      <span style={{ ...kpiValueStyle, fontSize: 16 }}>
                        {selectedDetail.article.coverClickRate !== null && selectedDetail.article.coverClickRate !== undefined
                          ? `${selectedDetail.article.coverClickRate}%`
                          : '—'}
                      </span>
                    </div>
                    <div style={kpiCardStyle}>
                      <span style={kpiLabelStyle}>人均观看时长</span>
                      <span style={{ ...kpiValueStyle, fontSize: 16 }}>
                        {selectedDetail.article.avgReadSeconds !== null ? `${selectedDetail.article.avgReadSeconds}s` : '—'}
                      </span>
                    </div>
                    <div style={kpiCardStyle}>
                      <span style={kpiLabelStyle}>赞 / 藏 / 涨粉</span>
                      <span style={{ ...kpiValueStyle, fontSize: 16, color: 'var(--dsw-alias-state-success-primary)' }}>
                        {selectedDetail.article.likes} / {selectedDetail.article.favorites} / +{selectedDetail.article.netFollows}
                      </span>
                    </div>
                  </>
                ) : (
                  <>
                    <div style={kpiCardStyle}>
                      <span style={kpiLabelStyle}>阅读次数 / 人数</span>
                      <span style={{ ...kpiValueStyle, fontSize: 16 }}>
                        {selectedDetail.article.reads} / {selectedDetail.article.readUsers ?? '—'}
                      </span>
                    </div>
                    <div style={kpiCardStyle}>
                      <span style={kpiLabelStyle}>读完率</span>
                      <span style={{ ...kpiValueStyle, fontSize: 16 }}>
                        {selectedDetail.article.completionRate !== null ? `${selectedDetail.article.completionRate}%` : '—'}
                      </span>
                    </div>
                    <div style={kpiCardStyle}>
                      <span style={kpiLabelStyle}>转发 / 收藏</span>
                      <span style={{ ...kpiValueStyle, fontSize: 16 }}>
                        {selectedDetail.article.shares} / {selectedDetail.article.favorites}
                      </span>
                    </div>
                    <div style={kpiCardStyle}>
                      <span style={kpiLabelStyle}>净增关注</span>
                      <span style={{ ...kpiValueStyle, fontSize: 16, color: 'var(--dsw-alias-state-success-primary)' }}>
                        +{selectedDetail.article.netFollows}
                      </span>
                    </div>
                  </>
                )}
              </div>

              {selectedDetail.article.readSources && selectedDetail.article.readSources.length > 0 ? (
                <div style={cardStyle}>
                  <div style={cardHeaderStyle}>
                    <h4 style={cardTitleStyle}>{props.t('analyticsReadSourcesTitle')}</h4>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                    {selectedDetail.article.readSources.map((src) => (
                      <div key={src.label} style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 12 }}>
                        <span style={{ width: 92, color: 'var(--dsw-alias-label-secondary)' }}>{src.label}</span>
                        <div style={barTrackStyle}>
                          <div style={{ ...barFillStyle, width: `${Math.min(100, Math.max(0, src.percentage))}%` }} />
                        </div>
                        <span style={{ width: 42, textAlign: 'right', fontFamily: 'var(--dsw-font-mono, monospace)' }}>
                          {src.percentage}%
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <div style={degradedBoxStyle}>{props.t('analyticsDegradedNotice')}</div>
              )}

              <div style={cardStyle}>
                <div style={cardHeaderStyle}>
                  <h4 style={cardTitleStyle}>文章留言（只读 {selectedDetail.comments.length} 条）</h4>
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
                  {(['all', 'question', 'challenge', 'resonance'] as const).map((cluster) => (
                    <button
                      key={cluster}
                      type="button"
                      onClick={() => setDrawerCluster(cluster)}
                      style={clusterBtnStyle(drawerCluster === cluster)}
                    >
                      {cluster === 'all' ? props.t('analyticsClusterAll') : clusterLabel(cluster, props.t)}
                    </button>
                  ))}
                </div>
                {renderCommentList(drawerComments)}
              </div>
            </div>
          )}
        </div>
      )}

      {showImportModal && (
        <div
          style={modalMaskStyle}
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowImportModal(false)
          }}
        >
          <div style={modalCardStyle} role="dialog" aria-modal="true" aria-label={props.t('analyticsSyncAction')}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong style={{ fontSize: 15 }}>
                {isXhsView ? '同步 / 导入小红书复盘数据' : '同步 / 导入复盘数据'}
              </strong>
              <button type="button" onClick={() => setShowImportModal(false)} style={miniBtnStyle}>{props.t('close')}</button>
            </div>
            <div style={degradedBoxStyle}>
              {isXhsView
                ? <>自动同步通过本机 <code>ego-browser</code> 只读捕获已登录的 <code>creator.xiaohongshu.com</code> 接口响应（含曝光、观看、封面点击率、人均观看时长、观众来源与涨粉）；也可在此粘贴 CSV / JSON 作为兜底导入。</>
                : <>自动同步默认通过本机 <code>ego-browser</code> 只读抓取已登录的 <code>mp.weixin.qq.com</code> 与 <code>creator.xiaohongshu.com</code> 后台并按 30 天窗口增量更新；也可在此粘贴 CSV / JSON 作为兜底导入。</>}
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={syncState?.autoSyncEnabled ?? false}
                onChange={(e) => void handleToggleAutoSync(e.target.checked)}
              />
              <span>{props.t('analyticsAutoSyncLabel')}</span>
            </label>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              {isXhsView ? (
                <button
                  type="button"
                  disabled={syncingXhs}
                  onClick={() => {
                    setShowImportModal(false)
                    void handleSyncXhs(true)
                  }}
                  style={secondaryBtnStyle}
                >
                  全量刷新小红书（忽略冻结）
                </button>
              ) : (
                <button
                  type="button"
                  disabled={syncingWechat}
                  onClick={() => {
                    setShowImportModal(false)
                    void handleSyncWechat(true)
                  }}
                  style={secondaryBtnStyle}
                >
                  全量刷新公众号（忽略冻结与游标）
                </button>
              )}
              <select
                value={importFormat}
                onChange={(e) => setImportFormat(e.target.value as ImportFormat)}
                style={selectStyle}
              >
                <option value="csv-articles">文章统计 CSV（中文/英文表头）</option>
                <option value="csv-comments">留言导出 CSV</option>
                <option value="json">标准 JSON 导入包</option>
              </select>
            </div>
            <textarea
              rows={8}
              value={importRawText}
              onChange={(e) => setImportRawText(e.target.value)}
              placeholder={importFormat === 'json'
                ? '{"articles":[...],"comments":[...]}'
                : isXhsView
                  ? '笔记标题,笔记首发时间,曝光,观看,封面点击率,点赞,评论,收藏,涨粉,分享,人均观看时长\n"笔记标题","2026-12-24 15:01",262,25,8.80%,1,1,0,0,0,8s'
                  : '标题,发布时间,阅读次数,读完率,转发次数,点赞数,收藏数,留言数,净增关注\n"文章标题","2026-12-21 08:30",645,71.5%,58,39,84,11,21'}
              style={textareaStyle}
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" onClick={() => setShowImportModal(false)} style={secondaryBtnStyle}>{props.t('cancel')}</button>
              <button
                type="button"
                disabled={importing || !importRawText.trim()}
                onClick={() => void handleImportSubmit()}
                style={primaryBtnStyle}
              >
                {importing ? '导入中...' : '确认导入'}
              </button>
            </div>
          </div>
        </div>
      )}

      {bindingArticle && (
        <div
          style={modalMaskStyle}
          onClick={(e) => {
            if (e.target === e.currentTarget) setBindingArticle(null)
          }}
        >
          <div style={modalCardStyle} role="dialog" aria-modal="true" aria-label={props.t('analyticsBindDraftBtn')}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong style={{ fontSize: 14.5 }}>关联本地底稿</strong>
              <button type="button" onClick={() => setBindingArticle(null)} style={miniBtnStyle}>{props.t('close')}</button>
            </div>
            <div style={{ fontSize: 12, color: 'var(--dsw-alias-label-secondary)' }}>
              线上文章：<strong>{bindingArticle.title}</strong>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 280, overflowY: 'auto' }}>
              {props.articles.map((draft) => {
                const isSuggested = bindingArticle.suggestedSlug === draft.slug
                return (
                  <button
                    key={draft.slug}
                    type="button"
                    onClick={() => void handleBindDraft(bindingArticle.id, draft.slug)}
                    style={{
                      ...bindOptionStyle,
                      ...(isSuggested ? { borderColor: 'var(--dsw-alias-brand-primary)' } : {}),
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                      <strong style={{ fontSize: 12.5 }}>{draft.title}</strong>
                      {isSuggested && <span style={brandPillStyle}>推荐匹配</span>}
                    </div>
                    <span style={{ fontSize: 11, color: 'var(--dsw-alias-label-tertiary)' }}>{draft.slug}</span>
                  </button>
                )
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

const rootStyle: CSSProperties = {
  flex: 1,
  display: 'flex',
  flexDirection: 'column',
  minWidth: 0,
  minHeight: 0,
  position: 'relative',
  backgroundColor: 'var(--dsw-alias-bg-base)',
}

const toolbarStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 10,
  padding: '10px 20px',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  borderBottom: '1px solid var(--dsw-alias-border-l1)',
  flexWrap: 'wrap',
  flexShrink: 0,
}

const toolbarGroupStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  flexWrap: 'wrap',
}

const subTabBarStyle: CSSProperties = {
  padding: '8px 20px',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  borderBottom: '1px solid var(--dsw-alias-border-l1)',
  flexShrink: 0,
}

const segWrapStyle: CSSProperties = {
  display: 'inline-flex',
  padding: 2,
  borderRadius: 'var(--dsw-radius-sm)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  border: '1px solid var(--dsw-alias-border-l1)',
  gap: 2,
}

function segBtn(active: boolean): CSSProperties {
  return {
    border: 'none',
    backgroundColor: active ? 'var(--dsw-alias-bg-layer-1)' : 'transparent',
    color: active ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-secondary)',
    fontWeight: active ? 600 : 500,
    fontSize: 12,
    padding: '4px 10px',
    borderRadius: 4,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  }
}

const scrollAreaStyle: CSSProperties = {
  flex: 1,
  overflowY: 'auto',
  padding: '16px 20px 28px',
}

const containerMaxStyle: CSSProperties = {
  maxWidth: 1100,
  margin: '0 auto',
  display: 'flex',
  flexDirection: 'column',
  gap: 14,
}

const kpiGridStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
  gap: 10,
}

const kpiCardStyle: CSSProperties = {
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  border: '1px solid var(--dsw-alias-border-l2)',
  borderRadius: 'var(--dsw-radius-lg)',
  padding: '12px 14px',
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
}

const kpiLabelStyle: CSSProperties = {
  fontSize: 11.5,
  color: 'var(--dsw-alias-label-secondary)',
}

const kpiValueStyle: CSSProperties = {
  fontSize: 21,
  fontWeight: 700,
  fontFamily: 'var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace)',
}

const kpiSubStyle: CSSProperties = {
  fontSize: 11.5,
  color: 'var(--dsw-alias-label-tertiary)',
}

const twoColStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
  gap: 12,
}

const cardStyle: CSSProperties = {
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  border: '1px solid var(--dsw-alias-border-l2)',
  borderRadius: 'var(--dsw-radius-lg)',
  padding: '14px 16px',
}

const cardHeaderStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 10,
  marginBottom: 10,
}

const cardTitleStyle: CSSProperties = {
  margin: 0,
  fontSize: 13.5,
  fontWeight: 600,
  color: 'var(--dsw-alias-label-primary)',
}

const cardSubStyle: CSSProperties = {
  fontSize: 12,
  color: 'var(--dsw-alias-label-tertiary)',
}

const clusterSummaryItemStyle: CSSProperties = {
  padding: '8px 10px',
  borderRadius: 'var(--dsw-radius-md)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  border: '1px solid var(--dsw-alias-border-l1)',
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: 8,
}

const tableStyle: CSSProperties = {
  width: '100%',
  borderCollapse: 'collapse',
  fontSize: 12.5,
}

const thStyle: CSSProperties = {
  textAlign: 'left',
  fontSize: 11.5,
  fontWeight: 600,
  color: 'var(--dsw-alias-label-tertiary)',
  padding: '8px 10px',
  borderBottom: '1px solid var(--dsw-alias-border-l2)',
  whiteSpace: 'nowrap',
}

const thNumStyle: CSSProperties = {
  ...thStyle,
  textAlign: 'right',
}

const tdStyle: CSSProperties = {
  padding: '10px 10px',
  borderBottom: '1px solid var(--dsw-alias-border-l1)',
  verticalAlign: 'middle',
}

const tdNumStyle: CSSProperties = {
  ...tdStyle,
  textAlign: 'right',
  whiteSpace: 'nowrap',
  fontFamily: 'var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace)',
}

const drawerStyle: CSSProperties = {
  position: 'absolute',
  top: 0,
  right: 0,
  bottom: 0,
  width: 'min(620px, 92%)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  borderLeft: '1px solid var(--dsw-alias-border-l2)',
  boxShadow: 'var(--dsw-elevation-overlay)',
  zIndex: 20,
  display: 'flex',
  flexDirection: 'column',
  minHeight: 0,
}

const drawerHeaderStyle: CSSProperties = {
  padding: '12px 18px',
  borderBottom: '1px solid var(--dsw-alias-border-l2)',
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'flex-start',
  gap: 12,
  flexShrink: 0,
}

const attributionBarStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  flexWrap: 'wrap',
  padding: '9px 12px',
  borderRadius: 'var(--dsw-radius-md)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  border: '1px solid var(--dsw-alias-border-l1)',
}

const pillBaseStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  padding: '2px 8px',
  borderRadius: 999,
  fontSize: 11,
  fontWeight: 500,
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-secondary)',
  whiteSpace: 'nowrap',
}

const successPillStyle: CSSProperties = {
  ...pillBaseStyle,
  color: 'var(--dsw-alias-state-success-primary)',
  borderColor: 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 30%, transparent)',
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, transparent)',
}

const warnPillStyle: CSSProperties = {
  ...pillBaseStyle,
  color: 'var(--dsw-alias-state-warn-primary)',
  borderColor: 'color-mix(in srgb, var(--dsw-alias-state-warn-primary) 30%, transparent)',
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-warn-primary) 10%, transparent)',
}

const brandPillStyle: CSSProperties = {
  ...pillBaseStyle,
  color: 'var(--dsw-alias-brand-primary)',
  borderColor: 'color-mix(in srgb, var(--dsw-alias-brand-primary) 30%, transparent)',
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-brand-primary) 10%, transparent)',
}

const commentCardStyle: CSSProperties = {
  padding: '10px 12px',
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid var(--dsw-alias-border-l1)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  fontSize: 12.5,
}

const commentHeadStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: 8,
  fontSize: 11.5,
  color: 'var(--dsw-alias-label-tertiary)',
}

const existingReplyBoxStyle: CSSProperties = {
  padding: '6px 9px',
  borderLeft: '2px solid var(--dsw-alias-brand-primary)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  fontSize: 11.5,
  color: 'var(--dsw-alias-label-secondary)',
}

const draftReplyBoxStyle: CSSProperties = {
  padding: '8px 10px',
  borderRadius: 'var(--dsw-radius-sm)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  border: '1px dashed var(--dsw-alias-border-l2)',
  fontSize: 12,
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
}

const degradedBoxStyle: CSSProperties = {
  padding: '10px 12px',
  borderRadius: 'var(--dsw-radius-md)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  border: '1px solid var(--dsw-alias-border-l1)',
  fontSize: 12,
  color: 'var(--dsw-alias-label-secondary)',
}

const emptyPanelStyle: CSSProperties = {
  maxWidth: 560,
  margin: '32px auto',
  padding: '22px 24px',
  borderRadius: 'var(--dsw-radius-lg)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
}

const errorPanelStyle: CSSProperties = {
  ...emptyPanelStyle,
  borderColor: 'color-mix(in srgb, var(--dsw-alias-state-error-primary) 40%, transparent)',
}

const emptySubBoxStyle: CSSProperties = {
  padding: '16px 12px',
  textAlign: 'center',
  fontSize: 12,
  color: 'var(--dsw-alias-label-tertiary)',
}

const primaryBtnStyle: CSSProperties = {
  border: 'none',
  borderRadius: 'var(--dsw-radius-sm)',
  backgroundColor: 'var(--dsw-alias-brand-primary)',
  color: 'var(--dsw-alias-label-primary-foreground)',
  padding: '6px 12px',
  fontSize: 12,
  fontWeight: 600,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const secondaryBtnStyle: CSSProperties = {
  border: '1px solid var(--dsw-alias-border-l2)',
  borderRadius: 'var(--dsw-radius-sm)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  padding: '5px 11px',
  fontSize: 12,
  fontWeight: 500,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const miniBtnStyle: CSSProperties = {
  border: '1px solid var(--dsw-alias-border-l2)',
  borderRadius: 'var(--dsw-radius-sm)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  padding: '3px 8px',
  fontSize: 11,
  fontWeight: 500,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const miniBrandBtnStyle: CSSProperties = {
  ...miniBtnStyle,
  borderColor: 'color-mix(in srgb, var(--dsw-alias-brand-primary) 35%, transparent)',
  color: 'var(--dsw-alias-brand-primary)',
}

function clusterBtnStyle(active: boolean): CSSProperties {
  return {
    padding: '4px 10px',
    borderRadius: 999,
    border: active ? '1px solid var(--dsw-alias-brand-primary)' : '1px solid var(--dsw-alias-border-l2)',
    backgroundColor: active
      ? 'color-mix(in srgb, var(--dsw-alias-brand-primary) 10%, var(--dsw-alias-bg-layer-1))'
      : 'var(--dsw-alias-bg-layer-2)',
    color: active ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-label-secondary)',
    fontSize: 11.5,
    fontWeight: active ? 600 : 500,
    cursor: 'pointer',
  }
}

const searchInputStyle: CSSProperties = {
  flex: 1,
  minWidth: 180,
  padding: '5px 9px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 12,
  outline: 'none',
}

const textareaStyle: CSSProperties = {
  width: '100%',
  padding: '8px 10px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 12,
  boxSizing: 'border-box',
  resize: 'vertical',
}

const selectStyle: CSSProperties = {
  padding: '5px 8px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 12,
}

const barTrackStyle: CSSProperties = {
  flex: 1,
  height: 7,
  borderRadius: 999,
  backgroundColor: 'var(--dsw-alias-bg-layer-3)',
  overflow: 'hidden',
}

const barFillStyle: CSSProperties = {
  height: '100%',
  borderRadius: 999,
  backgroundColor: 'var(--dsw-alias-brand-primary)',
}

const modalMaskStyle: CSSProperties = {
  position: 'fixed',
  inset: 0,
  backgroundColor: 'var(--dsw-alias-bg-mask-3)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  zIndex: 60,
  padding: 16,
}

const modalCardStyle: CSSProperties = {
  width: 540,
  maxWidth: '100%',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  border: '1px solid var(--dsw-alias-border-l2)',
  borderRadius: 'var(--dsw-radius-lg)',
  boxShadow: 'var(--dsw-elevation-overlay)',
  padding: '18px 20px',
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
}

const bindOptionStyle: CSSProperties = {
  textAlign: 'left',
  padding: '9px 11px',
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-primary)',
  cursor: 'pointer',
  display: 'flex',
  flexDirection: 'column',
  gap: 3,
}
