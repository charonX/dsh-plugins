import { describe, expect, it } from 'vitest'
import {
  CREATE_STAGES,
  KNOWLEDGE_STAGES,
  filterTopicsByStatus,
  parseStoredWorkspaceRoute,
  serializeWorkspaceRoute,
} from '../src/shared/navigation.js'
import type { TopicSummary } from '../src/shared/api.js'

function topic(partial: Partial<TopicSummary> & { id: string; title: string }): TopicSummary {
  return {
    status: 'candidate',
    source: '',
    angle: '',
    audience: '',
    tags: [],
    articleSlug: null,
    excerpt: '',
    createdAt: '2026-12-17T00:00:00.000Z',
    updatedAt: '2026-12-17T00:00:00.000Z',
    ...partial,
  }
}

describe('navigation registry & helpers', () => {
  it('registers only live create stages without placeholder entries', () => {
    expect(CREATE_STAGES.map((stage) => stage.id)).toEqual(['topics', 'drafts', 'publish', 'analytics'])
    expect(KNOWLEDGE_STAGES.map((stage) => stage.id)).toEqual(['overview', 'reader', 'search', 'health'])
  })

  it('filters topics by status bucket and search query', () => {
    const items: TopicSummary[] = [
      topic({ id: 't1', title: 'AI 疲劳', status: 'candidate', angle: '认知负荷' }),
      topic({ id: 't2', title: '边界文档', status: 'planned', tags: ['工程'] }),
      topic({ id: 't3', title: '已转稿题目', status: 'drafted', articleSlug: 'a1' }),
      topic({ id: 't4', title: '旧想法', status: 'archived' }),
    ]

    expect(filterTopicsByStatus(items, 'active', '').map((t) => t.id)).toEqual(['t1', 't2'])
    expect(filterTopicsByStatus(items, 'drafted', '').map((t) => t.id)).toEqual(['t3'])
    expect(filterTopicsByStatus(items, 'archived', '').map((t) => t.id)).toEqual(['t4'])
    expect(filterTopicsByStatus(items, 'all', '').map((t) => t.id)).toEqual(['t1', 't2', 't3', 't4'])
    expect(filterTopicsByStatus(items, 'active', '认知').map((t) => t.id)).toEqual(['t1'])
  })

  it('serializes and restores valid workspace route with safe fallback', () => {
    const raw = serializeWorkspaceRoute({ domain: 'create', createStage: 'publish', knowledgeStage: 'reader' })
    expect(parseStoredWorkspaceRoute(raw)).toEqual({
      domain: 'create',
      createStage: 'publish',
      knowledgeStage: 'reader',
    })

    expect(parseStoredWorkspaceRoute('invalid-json')).toEqual({
      domain: 'create',
      createStage: 'drafts',
      knowledgeStage: 'overview',
    })

    expect(parseStoredWorkspaceRoute(JSON.stringify({ domain: 'unknown', createStage: 'video' }))).toEqual({
      domain: 'create',
      createStage: 'drafts',
      knowledgeStage: 'overview',
    })
  })
})
