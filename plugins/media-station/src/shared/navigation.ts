import type { TopicSummary } from './api.js'
import { filterTopics } from './layoutHelpers.js'

export type TopDomain = 'create' | 'knowledge'
export type CreateStageId = 'topics' | 'drafts' | 'publish' | 'analytics'
export type KnowledgeStageId = 'overview' | 'reader' | 'search' | 'health'
export type TopicStatusFilter = 'active' | 'drafted' | 'archived' | 'all'

export interface StageDescriptor<T extends string> {
  readonly id: T
  readonly labelKey: string
}

export const WORKSPACE_ROUTE_STORAGE_KEY = 'dsh-media-station-workspace-route'

export const CREATE_STAGES: readonly StageDescriptor<CreateStageId>[] = [
  { id: 'topics', labelKey: 'stageTopics' },
  { id: 'drafts', labelKey: 'stageDrafts' },
  { id: 'publish', labelKey: 'stagePublish' },
  { id: 'analytics', labelKey: 'stageAnalytics' },
]

export const KNOWLEDGE_STAGES: readonly StageDescriptor<KnowledgeStageId>[] = [
  { id: 'overview', labelKey: 'knowledgeTabOverview' },
  { id: 'reader', labelKey: 'knowledgeTabReader' },
  { id: 'search', labelKey: 'knowledgeTabSearch' },
  { id: 'health', labelKey: 'knowledgeTabHealth' },
]

export interface WorkspaceRoute {
  readonly domain: TopDomain
  readonly createStage: CreateStageId
  readonly knowledgeStage: KnowledgeStageId
}

export const DEFAULT_WORKSPACE_ROUTE: WorkspaceRoute = {
  domain: 'create',
  createStage: 'drafts',
  knowledgeStage: 'overview',
}

const VALID_DOMAINS = new Set<string>(['create', 'knowledge'])
const VALID_CREATE_STAGES = new Set<string>(CREATE_STAGES.map((stage) => stage.id))
const VALID_KNOWLEDGE_STAGES = new Set<string>(KNOWLEDGE_STAGES.map((stage) => stage.id))

export function parseStoredWorkspaceRoute(raw: string | null | undefined): WorkspaceRoute {
  if (!raw) return DEFAULT_WORKSPACE_ROUTE
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown> | null
    if (!parsed || typeof parsed !== 'object') return DEFAULT_WORKSPACE_ROUTE
    const domain = typeof parsed.domain === 'string' && VALID_DOMAINS.has(parsed.domain)
      ? (parsed.domain as TopDomain)
      : DEFAULT_WORKSPACE_ROUTE.domain
    const createStage = typeof parsed.createStage === 'string' && VALID_CREATE_STAGES.has(parsed.createStage)
      ? (parsed.createStage as CreateStageId)
      : DEFAULT_WORKSPACE_ROUTE.createStage
    const knowledgeStage = typeof parsed.knowledgeStage === 'string' && VALID_KNOWLEDGE_STAGES.has(parsed.knowledgeStage)
      ? (parsed.knowledgeStage as KnowledgeStageId)
      : DEFAULT_WORKSPACE_ROUTE.knowledgeStage
    return { domain, createStage, knowledgeStage }
  } catch {
    return DEFAULT_WORKSPACE_ROUTE
  }
}

export function serializeWorkspaceRoute(route: WorkspaceRoute): string {
  return JSON.stringify(route)
}

export function filterTopicsByStatus(
  topics: readonly TopicSummary[],
  statusFilter: TopicStatusFilter,
  query: string,
): TopicSummary[] {
  const bucketed = topics.filter((item) => {
    if (statusFilter === 'active') return item.status === 'candidate' || item.status === 'planned'
    if (statusFilter === 'drafted') return item.status === 'drafted'
    if (statusFilter === 'archived') return item.status === 'archived'
    return true
  })
  return filterTopics(bucketed, query)
}
