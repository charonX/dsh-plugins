// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ArticleDetail } from '../src/shared/api.ts'
import type { StyleSummary } from '../src/shared/styles.ts'
import { PublishWorkspace, type PublishWorkspaceProps } from '../src/client/PublishWorkspace.tsx'
import type { Translate } from '../src/client/locales.ts'

const t: Translate = (key) => key

const style: StyleSummary = {
  id: 'editorial-ink',
  name: 'Warm Paper',
  description: 'Editorial ink style',
  family: 'editorial',
  appearance: 'light',
  scenes: ['essay'],
  defaultPalette: 'ink-classic',
  palettes: [{
    id: 'ink-classic',
    name: 'Ink Classic',
    appearance: 'light',
    paper: '#f5f2eb',
    ink: '#141413',
    accent: '#2e5e4e',
    accentOn: '#f5f2eb',
  }],
  hasWechat: true,
  hasCards: true,
  wechatPreviewUrl: null,
  cardsPreviewUrl: null,
}

const article: ArticleDetail = {
  summary: {
    slug: 'cover-pair-article',
    title: 'Cover pair article',
    kind: 'bundle',
    status: 'draft',
    updatedAt: '2026-12-18T00:00:00.000Z',
    wordCount: 100,
    snapshotCount: 0,
    assetCount: 0,
    aiCheckCount: 0,
    hasWechatHtml: true,
    hasXiaohongshu: false,
    hasWechatTuwen: false,
  },
  content: '# Cover pair article',
  snapshots: [],
  assets: [],
  extraAssets: [],
  latestAiCheck: null,
  latestAigcCheck: null,
  latestSkillRuns: [],
  platforms: {
    wechatHtml: `<section>${'<p>Warm paper layout paragraph.</p>'.repeat(80)}</section>`,
    wechatMeta: null,
    xiaohongshu: '',
    wechatTuwen: '',
  },
  cards: {
    'wechat-cover': { channel: 'wechat-cover', hasHtml: false, meta: null, images: [], pairPreviewUrl: null },
    xiaohongshu: { channel: 'xiaohongshu', hasHtml: false, meta: null, images: [], pairPreviewUrl: null },
    'wechat-tuwen': { channel: 'wechat-tuwen', hasHtml: false, meta: null, images: [], pairPreviewUrl: null },
  },
  publishPrep: {
    wechat: {
      brief: { audience: '读者', goal: '记住', length: '1200 字', constraints: '' },
      plan: {
        claim: '先问再写',
        title: '先确认方案',
        blocks: [{ heading: '开场', detail: '一个具体场景' }],
        styleId: 'editorial-ink',
        paletteId: 'ink-classic',
        styleReason: '深度随笔',
        generatedAt: '2026-12-18T00:00:00.000Z',
        confirmedAt: '2026-12-18T00:01:00.000Z',
      },
    },
    xiaohongshu: { brief: null, plan: null },
    'wechat-tuwen': { brief: null, plan: null },
  },
}

const noop = (): void => {}

const props: PublishWorkspaceProps = {
  articles: [article.summary],
  article,
  articleKey: 1,
  styles: [style],
  busyAction: null,
  onSelectArticle: noop,
  onBackToDraft: noop,
  onGoDrafts: noop,
  onSavePlatform: async () => true,
  onRequestAiPlatform: noop,
  onRequestWechatLayout: noop,
  onRequestWechatFix: noop,
  onValidateWechat: async () => null,
  onRequestCardsGenerate: noop,
  onRethemeCards: async () => {},
  onValidateCards: async () => null,
  onRequestCardsFix: noop,
  onRequestCardRevise: noop,
  onApplyCardAsCover: async () => {},
  onRequestExtractStyle: noop,
  onRefreshStyles: noop,
  onRequestPublishPlan: async () => true,
  onRequestPublishBrief: async () => true,
  onConfirmPublishPlan: async () => true,
  onOpenDock: noop,
  onCloseDock: noop,
  onFocusAssets: noop,
  onNotify: noop,
  t,
}

describe('PublishWorkspace cover pair reveal', () => {
  const scrollIntoView = vi.fn()

  beforeEach(() => {
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: scrollIntoView,
    })
  })

  afterEach(() => {
    cleanup()
    scrollIntoView.mockReset()
  })

  it('scrolls the generated cover pair panel into view instead of revealing it below the fold', () => {
    render(<PublishWorkspace {...props} />)

    expect(screen.queryByText('publishGenerateCoverPair')).toBeNull()
    fireEvent.click(screen.getByText('publishToggleCoverPairShow'))

    const generate = screen.getByText('publishGenerateCoverPair')
    expect(scrollIntoView).toHaveBeenCalledTimes(1)
    expect(scrollIntoView).toHaveBeenCalledWith(expect.objectContaining({ block: 'start' }))
    const target = scrollIntoView.mock.contexts[0] as HTMLElement
    expect(target.contains(generate)).toBe(true)
    expect(target.contains(screen.getByText('publishWechatCoverTitle'))).toBe(true)
  })
})
