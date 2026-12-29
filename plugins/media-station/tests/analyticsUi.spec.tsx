// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  AnalyticsArticleDetailResponse,
  AnalyticsCommentRecord,
  AnalyticsDashboardSnapshot,
  AnalyticsSessionInfo,
  ArticleSummary,
} from '../src/shared/api.ts'
import { AnalyticsWorkspace } from '../src/client/AnalyticsWorkspace.tsx'
import { SessionPane } from '../src/client/SessionPane.tsx'
import { zh, type Translate } from '../src/client/locales.ts'
import type { MediaStationSessionClient } from '../src/client/sessionClient.ts'

const t: Translate = (key, params) => {
  let msg: string = (zh as Record<string, string>)[key] ?? key
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      msg = msg.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v))
    }
  }
  return msg
}

const originalFetch = globalThis.fetch

afterEach(() => {
  cleanup()
  globalThis.fetch = originalFetch
})

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('AnalyticsWorkspace + SessionPane UI behavior', () => {
  it('AC-1 & AC-3 & AC-5: renders capability-gated metrics, degraded drawer, and comment-to-topic promotion without write buttons', async () => {
    const articles: AnalyticsDashboardSnapshot['articles'] = [
      {
        id: 'aa-1',
        platform: 'wechat',
        externalId: 'ui-art-1',
        title: '带完整来源与读完率的文章',
        url: 'https://mp.weixin.qq.com/s/ui-1',
        publishedAt: '2026-12-20 20:00',
        articleSlug: '2026-12-20-demo',
        suggestedSlug: null,
        wordCount: 3200,
        styleId: 'editorial',
        reads: 1500,
        readUsers: 1300,
        deliveries: 2400,
        completionRate: 67.5,
        avgReadSeconds: 180,
        shares: 90,
        likes: 50,
        favorites: 80,
        commentsCount: 1,
        netFollows: 20,
        readSources: [
          { label: '公众号会话', reads: 900, percentage: 60 },
          { label: '朋友圈转发', reads: 600, percentage: 40 },
        ],
        capabilities: {
          supportsCompletionRate: true,
          supportsAvgReadSeconds: true,
          supportsReadSources: true,
          supportsDeliveries: true,
          supportsFollows: true,
          supportsComments: true,
          supportsCommentWrite: false,
        },
        syncSource: 'ego-browser',
        updatedAt: '2026-12-21T00:00:00.000Z',
      },
      {
        id: 'aa-2',
        platform: 'wechat',
        externalId: 'ui-art-2',
        title: '无读完率与来源的降级文章',
        url: 'https://mp.weixin.qq.com/s/ui-2',
        publishedAt: '2026-12-19 19:00',
        articleSlug: null,
        suggestedSlug: null,
        wordCount: null,
        styleId: null,
        reads: 420,
        readUsers: null,
        deliveries: null,
        completionRate: null,
        avgReadSeconds: null,
        shares: 12,
        likes: 8,
        favorites: 15,
        commentsCount: 1,
        netFollows: 3,
        readSources: null,
        capabilities: {
          supportsCompletionRate: false,
          supportsAvgReadSeconds: false,
          supportsReadSources: false,
          supportsDeliveries: false,
          supportsFollows: true,
          supportsComments: true,
          supportsCommentWrite: false,
        },
        syncSource: 'import',
        updatedAt: '2026-12-21T00:00:00.000Z',
      },
    ]

    let comments: AnalyticsCommentRecord[] = [
      {
        id: 'ac-1',
        articleId: 'aa-1',
        articleTitle: '带完整来源与读完率的文章',
        platform: 'wechat',
        externalCommentId: 'ui-c1',
        author: '读者小王',
        content: '能展开写写工作台是怎么接评论区选题的吗？',
        likes: 15,
        elected: true,
        replied: false,
        existingReply: null,
        cluster: 'question',
        aiDraftReply: null,
        topicId: null,
        createdAt: '2026-12-20 21:00',
      },
      {
        id: 'ac-2',
        articleId: 'aa-2',
        articleTitle: '无读完率与来源的降级文章',
        platform: 'wechat',
        externalCommentId: 'ui-c2',
        author: '读者小李',
        content: '这条测试降级文章的留言。',
        likes: 4,
        elected: false,
        replied: false,
        existingReply: null,
        cluster: 'resonance',
        aiDraftReply: null,
        topicId: null,
        createdAt: '2026-12-19 20:00',
      },
    ]

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('/api/analytics/dashboard')) {
        const snap: AnalyticsDashboardSnapshot = {
          platform: 'all',
          range: '7d',
          lastSyncedAt: '2026-12-21T08:15:00.000Z',
          syncSource: 'ego-browser',
          platformCapabilities: { wechat: articles[0]!.capabilities, xiaohongshu: null, 'wechat-tuwen': null },
          kpis: {
            totalArticles: 2,
            totalReads: 1920,
            avgCompletionRate: 67.5,
            totalShares: 102,
            totalLikes: 58,
            totalFavorites: 95,
            totalNetFollows: 23,
            totalComments: 2,
            unlinkedArticles: 1,
          },
          trend: [{ date: '2026-12-20', reads: 1500, shares: 90, netFollows: 20 }],
          articles,
          clusterSummaries: [{
            cluster: 'question',
            count: 1,
            topLikes: 15,
            sampleCommentId: 'ac-1',
            sampleAuthor: '读者小王',
            sampleExcerpt: '能展开写写工作台是怎么接评论区选题的吗？',
          }],
        }
        return jsonResponse(snap)
      }
      if (url.includes('/api/analytics/articles/aa-2')) {
        const detail: AnalyticsArticleDetailResponse = {
          article: articles[1]!,
          daily: [],
          comments: comments.filter((c) => c.articleId === 'aa-2'),
        }
        return jsonResponse(detail)
      }
      if (url.includes('/api/analytics/comments/ac-1/promote') && init?.method === 'POST') {
        comments = comments.map((c) => (c.id === 'ac-1' ? { ...c, topicId: '2026-12-21-topic-1' } : c))
        return jsonResponse({
          comment: comments[0]!,
          topicId: '2026-12-21-topic-1',
          topicTitle: '工作台接评论区选题实战',
        })
      }
      if (url.includes('/api/analytics/comments')) {
        return jsonResponse({ comments })
      }
      if (url.includes('/api/analytics/reviews')) {
        return jsonResponse({ reviews: [] })
      }
      if (url.includes('/api/analytics/sync/status')) {
        return jsonResponse({
          status: 'idle',
          lastSyncedAt: '2026-12-21T08:15:00.000Z',
          lastErrorCode: null,
          lastErrorMessage: null,
          lastSummary: null,
          autoSyncEnabled: false,
          autoSyncHour: 8,
          autoSyncMinute: 30,
          lastAutoSyncDate: null,
        })
      }
      if (url.includes('/api/analytics/sync/wechat') && init?.method === 'POST') {
        return jsonResponse({
          syncState: {
            status: 'auth_expired',
            lastSyncedAt: '2026-12-21T08:15:00.000Z',
            lastErrorCode: 'SYNC_AUTH_EXPIRED',
            lastErrorMessage: 'mp.weixin.qq.com 登录态已过期',
            lastSummary: null,
            autoSyncEnabled: false,
            autoSyncHour: 8,
            autoSyncMinute: 30,
            lastAutoSyncDate: null,
          },
          summary: null,
        })
      }
      return jsonResponse({ code: 'NOT_FOUND', message: url }, 404)
    }) as typeof fetch

    const draftSummary: ArticleSummary = {
      slug: '2026-12-20-demo',
      title: '带完整来源与读完率的文章',
      kind: 'bundle',
      status: 'published',
      updatedAt: '2026-12-20T20:00:00.000Z',
      wordCount: 3200,
      snapshotCount: 1,
      assetCount: 0,
      aiCheckCount: 0,
      hasWechatHtml: true,
      hasXiaohongshu: false,
      hasWechatTuwen: false,
    }
    const onTopicsChanged = vi.fn()

    render(
      <AnalyticsWorkspace
        active={true}
        articles={[draftSummary]}
        onOpenArticle={vi.fn()}
        onRefreshArticles={async () => {}}
        onTopicsChanged={onTopicsChanged}
        onRequestAiPrompt={vi.fn()}
        onNotify={vi.fn()}
        t={t}
      />,
    )

    await waitFor(() => {
      expect(screen.getByText('带完整来源与读完率的文章')).toBeTruthy()
    })
    expect(screen.getByText('无读完率与来源的降级文章')).toBeTruthy()
    expect(screen.getByText('—')).toBeTruthy()

    fireEvent.click(screen.getByText('无读完率与来源的降级文章'))
    await waitFor(() => {
      expect(screen.getByText(zh.analyticsDegradedNotice)).toBeTruthy()
    })
    fireEvent.click(screen.getByText(zh.close))

    fireEvent.click(screen.getByText(/^跨篇留言池/))
    await waitFor(() => {
      expect(screen.getByText('能展开写写工作台是怎么接评论区选题的吗？')).toBeTruthy()
    })
    expect(screen.queryByText('直接回复到公众号')).toBeNull()

    const promoteBtns = screen.getAllByText(zh.analyticsPromoteTopicBtn)
    fireEvent.click(promoteBtns[0]!)
    await waitFor(() => {
      expect(onTopicsChanged).toHaveBeenCalled()
    })

    // AC-5: Trigger sync button and verify SYNC_AUTH_EXPIRED banner renders without wiping data
    fireEvent.click(screen.getByText(zh.analyticsSyncWechatBtn))
    await waitFor(() => {
      expect(screen.getByText(zh.analyticsAuthExpiredTitle)).toBeTruthy()
    })
  })

  it('AC-6: SessionPane in analytics mode binds /api/analytics/session and renders native conversation slot', async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('/api/analytics/session')) {
        const info: AnalyticsSessionInfo = {
          scope: 'analytics',
          title: zh.analyticsSessionTitle,
          sessionId: 'sess-analytics-live',
          cwd: '/tmp/home-repos',
          reviewsDir: '30_Outputs/reviews',
        }
        return jsonResponse(info)
      }
      return jsonResponse({}, 404)
    }) as typeof fetch

    const mockSession = {
      subscribe: () => () => {},
      getSnapshot: () => ({ running: false }),
      rename: vi.fn().mockResolvedValue(undefined),
    }
    const mockRef = {
      sessionId: 'sess-analytics-live',
      ready: Promise.resolve(),
      release: vi.fn(),
      binding: { session: mockSession },
    }
    const sessionClient: MediaStationSessionClient = {
      retainSession: vi.fn(() => mockRef as never),
      createSession: vi.fn(async () => 'sess-new'),
      fillDraft: vi.fn(async () => {}),
      fillAndSubmitDraft: vi.fn(async () => 'submitted' as const),
      openInMain: vi.fn(),
    }

    render(
      <SessionPane
        t={t}
        slug={null}
        title={zh.analyticsSessionTitle}
        mode="analytics"
        isEmptyDraft={false}
        skills={[]}
        selection={null}
        onClearSelection={vi.fn()}
        pendingRequest={null}
        onPendingConsumed={vi.fn()}
        onArticleSynced={vi.fn()}
        onNotify={vi.fn()}
        sessionClient={sessionClient}
        SessionProvider={({ children }) => <div data-testid="native-session-provider">{children}</div>}
        renderSlot={(slotId) => <div data-testid={`slot-${slotId}`}>native-conversation-mounted</div>}
      />,
    )

    await waitFor(() => {
      expect(screen.getByTestId('slot-media-station.conversation')).toBeTruthy()
    })
    expect(sessionClient.retainSession).toHaveBeenCalledWith('sess-analytics-live')
  })

  it('AC-5 (XHS): switches to Xiaohongshu tab without planned badge, syncs, renders XHS KPIs/drawer, and isolates auth_expired', async () => {
    let xhsSynced = false
    let xhsExpired = false
    const xhsNote: AnalyticsDashboardSnapshot['articles'][number] = {
      id: 'aa-xhs-1',
      platform: 'xiaohongshu',
      externalId: '6b28ea120000000029012b4e',
      title: '试过让 AI 写文章，总感觉差点意思',
      url: 'https://www.xiaohongshu.com/explore/6b28ea120000000029012b4e',
      publishedAt: '2026-12-21 16:57',
      articleSlug: null,
      suggestedSlug: null,
      wordCount: null,
      styleId: null,
      impressions: 1758,
      reads: 256,
      coverClickRate: 14.6,
      readUsers: null,
      deliveries: null,
      completionRate: null,
      avgReadSeconds: 29,
      shares: 3,
      likes: 12,
      favorites: 24,
      commentsCount: 6,
      netFollows: 1,
      readSources: [
        { label: '首页推荐', reads: 218, percentage: 85.8 },
        { label: '搜索', reads: 11, percentage: 4.3 },
      ],
      capabilities: {
        supportsImpressions: true,
        supportsCoverClickRate: true,
        supportsCompletionRate: false,
        supportsAvgReadSeconds: true,
        supportsReadSources: true,
        supportsDeliveries: false,
        supportsFollows: true,
        supportsComments: true,
        supportsCommentWrite: false,
      },
      syncSource: 'ego-browser',
      updatedAt: '2026-12-26T05:00:00.000Z',
    }

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('/api/analytics/sync/xiaohongshu') && init?.method === 'POST') {
        if (xhsExpired) {
          return jsonResponse({
            syncState: {
              status: 'auth_expired',
              lastSyncedAt: '2026-12-26T05:00:00.000Z',
              lastErrorCode: 'XHS_AUTH_EXPIRED',
              lastErrorMessage: 'creator.xiaohongshu.com 登录态已过期',
              lastSummary: null,
              autoSyncEnabled: false,
              autoSyncHour: 8,
              autoSyncMinute: 30,
              lastAutoSyncDate: null,
            },
            summary: null,
          })
        }
        xhsSynced = true
        return jsonResponse({
          syncState: {
            status: 'idle',
            lastSyncedAt: '2026-12-26T05:00:00.000Z',
            lastErrorCode: '',
            lastErrorMessage: '',
            lastSummary: {
              fetchedArticles: 1,
              importedArticles: 1,
              importedComments: 0,
              skippedFrozen: 0,
              skippedUnchangedComments: 0,
              skippedCursorStop: false,
              durationMs: 1200,
            },
            autoSyncEnabled: false,
            autoSyncHour: 8,
            autoSyncMinute: 30,
            lastAutoSyncDate: null,
          },
          summary: {
            fetchedArticles: 1,
            importedArticles: 1,
            importedComments: 0,
            skippedFrozen: 0,
            skippedUnchangedComments: 0,
            skippedCursorStop: false,
            durationMs: 1200,
          },
        })
      }
      if (url.includes('/api/analytics/sync/status')) {
        return jsonResponse({
          status: 'idle',
          lastSyncedAt: null,
          lastErrorCode: '',
          lastErrorMessage: '',
          lastSummary: null,
          autoSyncEnabled: false,
          autoSyncHour: 8,
          autoSyncMinute: 30,
          lastAutoSyncDate: null,
          platforms: {
            wechat: { status: 'idle', lastSyncedAt: null, lastErrorCode: null, lastErrorMessage: null, lastSummary: null },
            xiaohongshu: { status: xhsExpired ? 'auth_expired' : 'idle', lastSyncedAt: null, lastErrorCode: xhsExpired ? 'XHS_AUTH_EXPIRED' : null, lastErrorMessage: null, lastSummary: null },
          },
        })
      }
      if (url.includes('/api/analytics/dashboard')) {
        const isXhs = url.includes('platform=xiaohongshu')
        const list = isXhs && xhsSynced ? [xhsNote] : []
        const snap: AnalyticsDashboardSnapshot = {
          platform: isXhs ? 'xiaohongshu' : 'all',
          range: '7d',
          lastSyncedAt: xhsSynced ? '2026-12-26T05:00:00.000Z' : null,
          syncSource: xhsSynced ? 'ego-browser' : null,
          platformCapabilities: { wechat: null, xiaohongshu: xhsSynced ? xhsNote.capabilities : null, 'wechat-tuwen': null },
          kpis: {
            totalArticles: list.length,
            totalReads: list.reduce((s, a) => s + a.reads, 0),
            totalImpressions: list.length > 0 ? 1758 : null,
            avgCoverClickRate: list.length > 0 ? 14.6 : null,
            avgCompletionRate: null,
            totalShares: list.reduce((s, a) => s + a.shares, 0),
            totalLikes: list.reduce((s, a) => s + a.likes, 0),
            totalFavorites: list.reduce((s, a) => s + a.favorites, 0),
            totalNetFollows: list.reduce((s, a) => s + a.netFollows, 0),
            totalComments: list.reduce((s, a) => s + a.commentsCount, 0),
            unlinkedArticles: list.length,
          },
          trend: list.length > 0 ? [{ date: '2026-12-21', reads: 127, shares: 0, netFollows: 0 }] : [],
          articles: list,
          clusterSummaries: [],
        }
        return jsonResponse(snap)
      }
      if (url.includes('/api/analytics/articles/aa-xhs-1')) {
        const detail: AnalyticsArticleDetailResponse = {
          article: xhsNote,
          daily: [{ date: '2026-12-21', articleId: 'aa-xhs-1', reads: 127, readUsers: null, shares: 0, netFollows: 0 }],
          comments: [],
        }
        return jsonResponse(detail)
      }
      if (url.includes('/api/analytics/comments')) return jsonResponse({ comments: [] })
      if (url.includes('/api/analytics/reviews')) return jsonResponse({ reviews: [] })
      return jsonResponse({}, 404)
    }) as typeof fetch

    render(
      <AnalyticsWorkspace
        active={true}
        articles={[]}
        onOpenArticle={vi.fn()}
        onRefreshArticles={vi.fn()}
        onTopicsChanged={vi.fn()}
        onRequestAiPrompt={vi.fn()}
        onNotify={vi.fn()}
        t={t}
      />,
    )

    const xhsTab = await screen.findByRole('button', { name: zh.platformXiaohongshu })
    expect(xhsTab.textContent).toBe(zh.platformXiaohongshu)
    fireEvent.click(xhsTab)

    await waitFor(() => {
      expect(screen.getByText(zh.analyticsXhsEmptyTitle)).toBeTruthy()
    })

    const syncButtons = screen.getAllByRole('button', { name: zh.analyticsSyncXhsBtn })
    fireEvent.click(syncButtons[0]!)

    await waitFor(() => {
      expect(screen.getByText('1,758')).toBeTruthy()
      expect(screen.getAllByText('14.6%').length).toBeGreaterThanOrEqual(2)
      expect(screen.getByText('29s')).toBeTruthy()
    })

    fireEvent.click(screen.getByText('试过让 AI 写文章，总感觉差点意思'))
    await waitFor(() => {
      expect(screen.getByText('首页推荐')).toBeTruthy()
      expect(screen.getByText('85.8%')).toBeTruthy()
    })

    xhsExpired = true
    fireEvent.click(screen.getByRole('button', { name: zh.analyticsSyncXhsBtn }))
    await waitFor(() => {
      expect(screen.getByText(zh.analyticsXhsAuthExpiredTitle)).toBeTruthy()
    })
  })
})
