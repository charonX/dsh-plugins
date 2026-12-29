import type { PlatformId } from './api.js'

export type AnalyticsPlatformFilter = 'all' | PlatformId
export type AnalyticsRange = '7d' | '30d' | 'all'
export type AnalyticsSyncSource = 'ego-browser' | 'import' | 'official-api'
export type AnalyticsCommentCluster = 'question' | 'challenge' | 'resonance' | 'unclassified'
export type AnalyticsCommentFilter = 'all' | AnalyticsCommentCluster

export interface PlatformCapabilities {
  readonly supportsImpressions?: boolean
  readonly supportsCoverClickRate?: boolean
  readonly supportsCompletionRate: boolean
  readonly supportsAvgReadSeconds: boolean
  readonly supportsReadSources: boolean
  readonly supportsDeliveries: boolean
  readonly supportsFollows: boolean
  readonly supportsComments: boolean
  readonly supportsCommentWrite: boolean
}

export interface ReadSourceMetric {
  readonly label: string
  readonly reads: number
  readonly percentage: number
}

export interface AnalyticsArticleRecord {
  readonly id: string
  readonly platform: PlatformId
  readonly externalId: string
  readonly title: string
  readonly url: string
  readonly publishedAt: string
  readonly articleSlug: string | null
  readonly suggestedSlug: string | null
  readonly wordCount: number | null
  readonly styleId: string | null
  readonly reads: number
  readonly impressions?: number | null
  readonly coverClickRate?: number | null
  readonly readUsers: number | null
  readonly deliveries: number | null
  readonly completionRate: number | null
  readonly avgReadSeconds: number | null
  readonly shares: number
  readonly likes: number
  readonly favorites: number
  readonly commentsCount: number
  readonly netFollows: number
  readonly readSources: readonly ReadSourceMetric[] | null
  readonly capabilities: PlatformCapabilities
  readonly syncSource: AnalyticsSyncSource
  readonly updatedAt: string
}

export interface AnalyticsDailyMetric {
  readonly date: string
  readonly articleId: string
  readonly reads: number
  readonly impressions?: number | null
  readonly coverClickRate?: number | null
  readonly readUsers: number | null
  readonly shares: number
  readonly netFollows: number
}

export interface AnalyticsTrendPoint {
  readonly date: string
  readonly reads: number
  readonly shares: number
  readonly netFollows: number
}

export interface AnalyticsCommentRecord {
  readonly id: string
  readonly articleId: string
  readonly articleTitle: string
  readonly platform: PlatformId
  readonly externalCommentId: string
  readonly author: string
  readonly content: string
  readonly likes: number
  readonly elected: boolean
  readonly replied: boolean
  readonly existingReply: string | null
  readonly cluster: AnalyticsCommentCluster
  readonly aiDraftReply: string | null
  readonly topicId: string | null
  readonly createdAt: string
}

export interface AnalyticsCommentClusterSummary {
  readonly cluster: AnalyticsCommentCluster
  readonly count: number
  readonly topLikes: number
  readonly sampleCommentId: string
  readonly sampleAuthor: string
  readonly sampleExcerpt: string
}

export interface AnalyticsKpiSummary {
  readonly totalArticles: number
  readonly totalReads: number
  readonly totalImpressions?: number | null
  readonly avgCoverClickRate?: number | null
  readonly avgCompletionRate: number | null
  readonly totalShares: number
  readonly totalLikes: number
  readonly totalFavorites: number
  readonly totalNetFollows: number
  readonly totalComments: number
  readonly unlinkedArticles: number
}

export interface AnalyticsDashboardSnapshot {
  readonly platform: AnalyticsPlatformFilter
  readonly range: AnalyticsRange
  readonly lastSyncedAt: string | null
  readonly syncSource: AnalyticsSyncSource | null
  readonly platformCapabilities: Record<PlatformId, PlatformCapabilities | null>
  readonly kpis: AnalyticsKpiSummary
  readonly trend: readonly AnalyticsTrendPoint[]
  readonly articles: readonly AnalyticsArticleRecord[]
  readonly clusterSummaries: readonly AnalyticsCommentClusterSummary[]
}

export interface AnalyticsArticleDetailResponse {
  readonly article: AnalyticsArticleRecord
  readonly daily: readonly AnalyticsDailyMetric[]
  readonly comments: readonly AnalyticsCommentRecord[]
}

export interface AnalyticsAccountDailyInput {
  readonly date: string
  readonly platform?: PlatformId
  readonly newFollows?: number
  readonly unfollows?: number
  readonly netFollows?: number
  readonly cumulateFollows?: number | null
}

export interface AnalyticsArticleImportInput {
  readonly externalId?: string
  readonly platform?: PlatformId
  readonly title: string
  readonly url?: string
  readonly publishedAt: string
  readonly reads: number
  readonly impressions?: number | null
  readonly coverClickRate?: number | null
  readonly readUsers?: number | null
  readonly deliveries?: number | null
  readonly completionRate?: number | null
  readonly avgReadSeconds?: number | null
  readonly shares?: number
  readonly likes?: number
  readonly favorites?: number
  readonly commentsCount?: number
  readonly netFollows?: number
  readonly readSources?: readonly ReadSourceMetric[] | null
  readonly daily?: readonly {
    readonly date: string
    readonly reads: number
    readonly readUsers?: number | null
    readonly shares?: number
    readonly netFollows?: number
  }[]
}

export interface AnalyticsCommentImportInput {
  readonly externalCommentId?: string
  readonly externalArticleId?: string
  readonly articleTitle?: string
  readonly platform?: PlatformId
  readonly author: string
  readonly content: string
  readonly likes?: number
  readonly elected?: boolean
  readonly replied?: boolean
  readonly existingReply?: string | null
  readonly cluster?: AnalyticsCommentCluster
  readonly createdAt: string
}

export interface AnalyticsImportRequest {
  readonly format?: 'json' | 'csv-articles' | 'csv-comments'
  readonly platform?: PlatformId
  readonly syncSource?: AnalyticsSyncSource
  readonly rawText?: string
  readonly articles?: readonly AnalyticsArticleImportInput[]
  readonly comments?: readonly AnalyticsCommentImportInput[]
  readonly accountDaily?: readonly AnalyticsAccountDailyInput[]
}

export interface AnalyticsImportResponse {
  readonly importedArticles: number
  readonly importedComments: number
  readonly importedDaily: number
  readonly lastSyncedAt: string
}

export interface AnalyticsBindDraftResponse {
  readonly article: AnalyticsArticleRecord
  readonly draftSlug: string
}

export interface AnalyticsPromoteCommentResponse {
  readonly comment: AnalyticsCommentRecord
  readonly topicId: string
  readonly topicTitle: string
}

export interface AnalyticsSessionInfo {
  readonly scope: 'analytics'
  readonly title: string
  readonly sessionId: string | null
  readonly cwd: string
  readonly reviewsDir: string
}

export interface AnalyticsReviewInfo {
  readonly filename: string
  readonly relativePath: string
  readonly title: string
  readonly updatedAt: string
  readonly excerpt: string
}

export type AnalyticsSyncStatus = 'idle' | 'running' | 'auth_expired' | 'error'

export interface AnalyticsSyncSummary {
  readonly fetchedArticles: number
  readonly importedArticles: number
  readonly importedComments: number
  readonly skippedFrozen: number
  readonly skippedUnchangedComments: number
  readonly skippedCursorStop: boolean
  readonly durationMs: number
}

export interface AnalyticsSyncPlatformStateView {
  readonly status: AnalyticsSyncStatus
  readonly lastSyncedAt: string | null
  readonly lastErrorCode: string | null
  readonly lastErrorMessage: string | null
  readonly lastSummary: AnalyticsSyncSummary | null
}

export interface AnalyticsSyncStateView extends AnalyticsSyncPlatformStateView {
  readonly autoSyncEnabled: boolean
  readonly autoSyncHour: number
  readonly autoSyncMinute: number
  readonly lastAutoSyncDate: string | null
  readonly platforms?: {
    readonly wechat: AnalyticsSyncPlatformStateView
    readonly xiaohongshu: AnalyticsSyncPlatformStateView
  }
}

export interface AnalyticsSyncConfigPatch {
  readonly autoSyncEnabled?: boolean
  readonly autoSyncHour?: number
  readonly autoSyncMinute?: number
}

export interface AnalyticsSyncRunResponse {
  readonly syncState: AnalyticsSyncStateView
  readonly summary: AnalyticsSyncSummary | null
}
