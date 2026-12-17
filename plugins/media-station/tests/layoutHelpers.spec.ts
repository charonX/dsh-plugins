import { describe, expect, it } from 'vitest'
import type { ArticleSummary, TopicSummary } from '../src/shared/api.js'
import {
  DOCK_DEFAULT_WIDTH,
  DOCK_EXPANDED_WIDTH,
  DOCK_MAX_WIDTH,
  DOCK_MIN_WIDTH,
  DOCK_WIDTH_STORAGE_KEY,
  clampDockWidth,
  filterDraftArticles,
  filterTopics,
  formatShortTimestamp,
  getArticlePlatformBadges,
  getNextDockToggleWidth,
  isDockExpandedWidth,
  parseStoredDockWidth,
  resolveArticleStatusKind,
  shortDraftsDirLabel,
} from '../src/shared/layoutHelpers.js'

function makeArticle(overrides: Partial<ArticleSummary> = {}): ArticleSummary {
  return {
    slug: '2026-12-16-agent-workflow',
    title: 'Agent Workflow Design',
    kind: 'bundle',
    status: 'draft',
    updatedAt: '2026-12-16T10:30:00.000Z',
    wordCount: 1200,
    snapshotCount: 3,
    assetCount: 2,
    aiCheckCount: 1,
    hasWechatHtml: false,
    hasXiaohongshu: false,
    hasWechatTuwen: false,
    ...overrides,
  }
}

function makeTopic(overrides: Partial<TopicSummary> = {}): TopicSummary {
  return {
    id: '2026-12-16-topic',
    title: 'Agent Workflow Design',
    status: 'candidate',
    source: 'draft',
    angle: 'workflow angle',
    audience: 'developers',
    tags: ['AI'],
    articleSlug: null,
    excerpt: 'topic excerpt',
    createdAt: '2026-12-16T10:30:00.000Z',
    updatedAt: '2026-12-16T10:30:00.000Z',
    ...overrides,
  }
}

describe('dock width helpers', () => {
  it('uses expected default, expanded, min, max and storage key constants', () => {
    expect(DOCK_DEFAULT_WIDTH).toBe(560)
    expect(DOCK_EXPANDED_WIDTH).toBe(700)
    expect(DOCK_MIN_WIDTH).toBe(420)
    expect(DOCK_MAX_WIDTH).toBe(780)
    expect(DOCK_WIDTH_STORAGE_KEY).toBe('dsh-media-station-dock-width')
  })

  it('clamps dock widths within [420, 780] and guards invalid numbers', () => {
    expect(clampDockWidth(300)).toBe(420)
    expect(clampDockWidth(420)).toBe(420)
    expect(clampDockWidth(615.6)).toBe(616)
    expect(clampDockWidth(900)).toBe(780)
    expect(clampDockWidth(Number.NaN)).toBe(560)
    expect(clampDockWidth(Number.POSITIVE_INFINITY)).toBe(560)
  })

  it('parses stored dock width safely with clamping and fallback', () => {
    expect(parseStoredDockWidth(null)).toBe(560)
    expect(parseStoredDockWidth('')).toBe(560)
    expect(parseStoredDockWidth('not-a-number')).toBe(560)
    expect(parseStoredDockWidth('-100')).toBe(560)
    expect(parseStoredDockWidth('350')).toBe(420)
    expect(parseStoredDockWidth('680')).toBe(680)
    expect(parseStoredDockWidth('999')).toBe(780)
  })

  it('toggles cleanly between standard (560) and expanded (700)', () => {
    expect(isDockExpandedWidth(560)).toBe(false)
    expect(getNextDockToggleWidth(560)).toBe(700)

    expect(isDockExpandedWidth(700)).toBe(true)
    expect(getNextDockToggleWidth(700)).toBe(560)

    expect(isDockExpandedWidth(480)).toBe(false)
    expect(getNextDockToggleWidth(480)).toBe(700)
  })
})

describe('topic filters', () => {
  it('matches title, source, angle, audience, excerpt, and tags', () => {
    const items = [
      makeTopic({ id: 'a', title: '权限边界' }),
      makeTopic({ id: 'b', title: 'Other', source: '知识库：20_Wiki/ai.md' }),
      makeTopic({ id: 'c', title: 'Third', audience: '独立开发者', tags: ['权限'] }),
    ]
    expect(filterTopics(items, '')).toHaveLength(3)
    expect(filterTopics(items, '权限边界')).toEqual([items[0]])
    expect(filterTopics(items, '20_WIKI')).toEqual([items[1]])
    expect(filterTopics(items, '独立开发')).toEqual([items[2]])
    expect(filterTopics(items, 'missing')).toEqual([])
  })
})

describe('catalog helpers', () => {
  it('filters articles by slug or title case-insensitively', () => {
    const items = [
      makeArticle({ slug: 'alpha-post', title: 'First Principles' }),
      makeArticle({ slug: 'beta-post', title: 'Harness Architecture' }),
      makeArticle({ slug: 'legacy-note.md', title: '旧笔记', kind: 'legacy-file' }),
    ]

    expect(filterDraftArticles(items, '')).toHaveLength(3)
    expect(filterDraftArticles(items, '  HARNESS ')).toEqual([items[1]])
    expect(filterDraftArticles(items, 'alpha')).toEqual([items[0]])
    expect(filterDraftArticles(items, '旧笔记')).toEqual([items[2]])
    expect(filterDraftArticles(items, 'missing')).toEqual([])
  })

  it('collects generated platform badges in display order', () => {
    expect(getArticlePlatformBadges(makeArticle())).toEqual([])
    expect(
      getArticlePlatformBadges(
        makeArticle({ hasWechatHtml: true, hasXiaohongshu: false, hasWechatTuwen: true }),
      ),
    ).toEqual(['wechat', 'wechat-tuwen'])
    expect(
      getArticlePlatformBadges(
        makeArticle({ hasWechatHtml: true, hasXiaohongshu: true, hasWechatTuwen: true }),
      ),
    ).toEqual(['wechat', 'xiaohongshu', 'wechat-tuwen'])
  })

  it('resolves status kind for bundle and legacy articles', () => {
    expect(resolveArticleStatusKind(makeArticle({ kind: 'legacy-file', status: 'draft' }))).toBe('legacy')
    expect(resolveArticleStatusKind(makeArticle({ status: 'published' }))).toBe('published')
    expect(resolveArticleStatusKind(makeArticle({ status: 'REVIEW' }))).toBe('review')
    expect(resolveArticleStatusKind(makeArticle({ status: 'draft' }))).toBe('draft')
    expect(resolveArticleStatusKind(makeArticle({ status: 'unknown' }))).toBe('draft')
  })

  it('formats short drafts directory label for single, multi-segment, and trailing-slash paths', () => {
    expect(shortDraftsDirLabel('drafts')).toBe('drafts/')
    expect(shortDraftsDirLabel('drafts/')).toBe('drafts/')
    expect(shortDraftsDirLabel('/drafts/')).toBe('/drafts/')
    expect(shortDraftsDirLabel('articles/drafts')).toBe('articles/drafts/')
    expect(shortDraftsDirLabel('/Users/zhanglei/Documents/media-drafts')).toBe('Documents/media-drafts/')
    expect(shortDraftsDirLabel('/Users/zhanglei/Documents/media-drafts///')).toBe('Documents/media-drafts/')
  })

  it('formats valid ISO timestamps and returns empty string for invalid dates', () => {
    expect(formatShortTimestamp('2026-03-04T08:09:00')).toBe('03/04 08:09')

    const utcIso = '2026-12-16T10:30:00.000Z'
    const d = new Date(utcIso)
    const expected = `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
    expect(formatShortTimestamp(utcIso)).toBe(expected)

    expect(formatShortTimestamp('')).toBe('')
    expect(formatShortTimestamp('not-a-date')).toBe('')
  })
})
