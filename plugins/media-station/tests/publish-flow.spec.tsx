// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ArticleDetail, PublishPrep } from '../src/shared/api.ts'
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

const swissStyle: StyleSummary = {
  ...style,
  id: 'swiss-grid',
  name: 'Swiss Grid',
  family: 'swiss',
  scenes: ['data'],
  defaultPalette: 'ikb',
  palettes: [{
    id: 'ikb',
    name: 'IKB Blue',
    appearance: 'light',
    paper: '#f7f7f4',
    ink: '#111111',
    accent: '#2b65ec',
    accentOn: '#ffffff',
  }],
}

const plan = {
  claim: '先问再写',
  title: '让 AI 反过来问我',
  blocks: [{ heading: '开场', detail: '一键生成像会议纪要' }],
  styleId: 'editorial-ink',
  paletteId: 'ink-classic',
  styleReason: '深度随笔',
  generatedAt: '2026-12-21T00:00:00.000Z',
  confirmedAt: null,
}

function makePrep(overrides: Partial<PublishPrep> = {}): Record<'wechat' | 'xiaohongshu' | 'wechat-tuwen', PublishPrep> {
  return {
    wechat: { brief: null, plan: null, ...overrides },
    xiaohongshu: { brief: null, plan: null },
    'wechat-tuwen': { brief: null, plan: null },
  }
}

function makeArticle(overrides: Partial<PublishPrep> = {}): ArticleDetail {
  return {
    summary: {
      slug: 'publish-flow-article',
      title: 'Publish flow article',
      kind: 'bundle',
      status: 'draft',
      updatedAt: '2026-12-21T00:00:00.000Z',
      wordCount: 100,
      snapshotCount: 0,
      assetCount: 0,
      aiCheckCount: 0,
      hasWechatHtml: false,
      hasXiaohongshu: false,
      hasWechatTuwen: false,
    },
    content: '# Publish flow article',
    snapshots: [],
    assets: [],
    extraAssets: [],
    latestAiCheck: null,
    latestAigcCheck: null,
    latestSkillRuns: [],
    platforms: { wechatHtml: '', wechatMeta: null, xiaohongshu: '', wechatTuwen: '' },
    cards: {
      'wechat-cover': { channel: 'wechat-cover', hasHtml: false, meta: null, images: [], pairPreviewUrl: null },
      xiaohongshu: { channel: 'xiaohongshu', hasHtml: false, meta: null, images: [], pairPreviewUrl: null },
      'wechat-tuwen': { channel: 'wechat-tuwen', hasHtml: false, meta: null, images: [], pairPreviewUrl: null },
    },
    publishPrep: makePrep(overrides),
  }
}

const noop = (): void => {}

function makeProps(article: ArticleDetail, overrides: Partial<PublishWorkspaceProps> = {}): PublishWorkspaceProps {
  return {
    articles: [article.summary],
    article,
    articleKey: 1,
    styles: [style, swissStyle],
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
    ...overrides,
  }
}

afterEach(() => cleanup())

describe('PublishWorkspace clarification flow', () => {
  it('opens on the brief step, hides style packs and gates the plan request on audience and goal', async () => {
    const onRequestPublishPlan = vi.fn(async () => true)
    const onOpenDock = vi.fn()
    render(<PublishWorkspace {...makeProps(makeArticle(), { onRequestPublishPlan, onOpenDock })} />)

    expect(screen.getByText('publishFlowBriefTitle')).toBeTruthy()
    expect(screen.getAllByRole('tab')).toHaveLength(2)
    expect(screen.queryByText('platformWechatTuwen')).toBeNull()
    expect(screen.queryByRole('radiogroup', { name: 'Style packs' })).toBeNull()

    const generate = screen.getByRole('button', { name: 'publishFlowGeneratePlan' })
    expect((generate as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'dockAssets' }))
    expect(onOpenDock).toHaveBeenCalledWith('assets')

    fireEvent.change(document.getElementById('publish-flow-audience')!, { target: { value: '被 AI 一键生成折磨过的创作者' } })
    fireEvent.change(document.getElementById('publish-flow-goal')!, { target: { value: '记住先问再写' } })
    expect((generate as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(generate)

    await waitFor(() => expect(onRequestPublishPlan).toHaveBeenCalledTimes(1))
    const planCall = (onRequestPublishPlan.mock.calls as unknown[][])[0]
    expect(planCall?.[0]).toBe('wechat')
    expect(planCall?.[1]).toMatchObject({
      audience: '被 AI 一键生成折磨过的创作者',
      goal: '记住先问再写',
    })
    expect(await screen.findByText('publishFlowGeneratingPlan')).toBeTruthy()
  })

  it('shows the plan before confirmation and sends generation only after confirming', async () => {
    const onConfirmPublishPlan = vi.fn(async (..._args: unknown[]) => true)
    const onRequestWechatLayout = vi.fn()
    const brief = { audience: '创作者', goal: '先问再写', length: '1200 字', constraints: '' }
    const article = makeArticle({
      brief,
      plan,
    })
    function Harness() {
      const [current, setCurrent] = useState(article)
      return (
        <PublishWorkspace
          {...makeProps(current, {
            onRequestWechatLayout,
            onConfirmPublishPlan: async (channel, selection) => {
              const result = await onConfirmPublishPlan(channel, selection)
              if (result) {
                setCurrent(makeArticle({
                  brief,
                  plan: { ...plan, confirmedAt: '2026-12-21T00:02:00.000Z' },
                }))
              }
              return result
            },
          })}
        />
      )
    }
    render(<Harness />)

    expect(screen.getByText('publishFlowPlanTitle')).toBeTruthy()
    expect(screen.getByText('先问再写')).toBeTruthy()
    expect(screen.queryByRole('radiogroup', { name: 'Style packs' })).toBeNull()
    expect(onRequestWechatLayout).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'publishFlowConfirmWechat' }))
    await waitFor(() => expect(onConfirmPublishPlan).toHaveBeenCalledWith('wechat', undefined))
    expect(await screen.findByText('publishWechatEmptyTitle')).toBeTruthy()
    expect(screen.getByText('publishFlowOutputGenerating')).toBeTruthy()
  })

  it('locks the publish workspace while the plan is being generated', async () => {
    const onRequestPublishPlan = vi.fn(async () => true)
    const { container } = render(
      <PublishWorkspace
        {...makeProps(makeArticle(), { onRequestPublishPlan })}
      />,
    )
    fireEvent.change(document.getElementById('publish-flow-audience')!, { target: { value: '创作者' } })
    fireEvent.change(document.getElementById('publish-flow-goal')!, { target: { value: '先问再写' } })
    fireEvent.click(screen.getByRole('button', { name: 'publishFlowGeneratePlan' }))

    const banner = await screen.findByRole('status')
    expect(banner.textContent).toContain('publishFlowPlanBusyTitle')
    expect(banner.textContent).toContain('publishFlowPlanBusyDetail')
    expect(banner.closest('[inert]')).toBeNull()
    expect(screen.getByText('publishFlowPlanBusyTitle').style.fontSize).toBe('15px')
    expect(screen.getByLabelText('Select draft for publish').closest('[inert]')).not.toBeNull()
    expect(screen.getAllByRole('tab')[0]!.closest('[inert]')).not.toBeNull()
    expect(container.querySelectorAll('[inert]')).toHaveLength(2)
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull()
  })

  it('locks remaining actions while confirmed output is generating, then unlocks when output arrives', async () => {
    const onConfirmPublishPlan = vi.fn(async () => true)
    const brief = { audience: '创作者', goal: '先问再写', length: '1200 字', constraints: '' }
    const article = makeArticle({ brief, plan })
    const { rerender, container } = render(
      <PublishWorkspace {...makeProps(article, { onConfirmPublishPlan })} />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'publishFlowConfirmWechat' }))
    const banner = await screen.findByRole('status')
    expect(banner.textContent).toContain('publishFlowOutputBusyTitle')
    expect(banner.textContent).toContain('publishFlowOutputGenerating')
    expect(banner.closest('[inert]')).toBeNull()
    expect(screen.getByText('publishFlowOutputBusyTitle').style.fontSize).toBe('15px')
    expect(screen.getByLabelText('Select draft for publish').closest('[inert]')).not.toBeNull()
    expect(screen.getAllByText('publishGenerateWechatLayout')[0]!.closest('[inert]')).not.toBeNull()
    expect(container.querySelectorAll('[inert]')).toHaveLength(2)

    const completed = makeArticle({ brief, plan: { ...plan, confirmedAt: '2026-12-21T00:02:00.000Z' } })
    completed.platforms.wechatHtml = '<section><p><span leaf="">生成完成。</span></p></section>'
    rerender(<PublishWorkspace {...makeProps(completed, { onConfirmPublishPlan })} />)

    await waitFor(() => {
      expect(screen.queryByText('publishFlowOutputBusyTitle')).toBeNull()
    })
    expect(container.querySelectorAll('[inert]')).toHaveLength(0)
  })

  it('lets the user swap the recommended style before confirming', async () => {
    const onConfirmPublishPlan = vi.fn(async () => true)
    const article = makeArticle({
      brief: { audience: '创作者', goal: '先问再写', length: '1200 字', constraints: '' },
      plan,
    })
    render(<PublishWorkspace {...makeProps(article, { onConfirmPublishPlan })} />)

    fireEvent.click(screen.getByRole('button', { name: 'publishFlowChangeStyle' }))
    expect(screen.getByRole('radiogroup', { name: 'Style packs' })).toBeTruthy()
    fireEvent.click(screen.getByRole('radio', { name: /Swiss Grid/ }))
    fireEvent.click(screen.getByRole('button', { name: 'publishFlowConfirmWechat' }))
    await waitFor(() => expect(onConfirmPublishPlan).toHaveBeenCalledWith('wechat', {
      styleId: 'swiss-grid',
      paletteId: 'ikb',
    }))
  })

  it('falls back to the plan step when a confirmed plan is saved again without confirmation', async () => {
    const brief = { audience: '创作者', goal: '先问再写', length: '1200 字', constraints: '' }
    const confirmed = { ...plan, confirmedAt: '2026-12-21T00:01:00.000Z' }
    const { rerender } = render(<PublishWorkspace {...makeProps(makeArticle({ brief, plan: confirmed }))} />)
    expect(screen.getByText('publishWechatLayoutTitle')).toBeTruthy()

    rerender(<PublishWorkspace {...makeProps(makeArticle({ brief, plan }))} />)
    expect(await screen.findByText('publishFlowPlanTitle')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'publishFlowConfirmWechat' })).toBeTruthy()
  })

  it('can return to a confirmed plan after going back to the brief', async () => {
    const brief = { audience: '创作者', goal: '先问再写', length: '1200 字', constraints: '' }
    const confirmed = { ...plan, confirmedAt: '2026-12-21T00:01:00.000Z' }
    render(<PublishWorkspace {...makeProps(makeArticle({ brief, plan: confirmed }))} />)
    expect(screen.getByText('publishWechatLayoutTitle')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /publishFlowStep1/ }))
    expect(await screen.findByText('publishFlowBriefTitle')).toBeTruthy()
    const planStep = screen.getByRole('button', { name: /publishFlowStep2/ })
    expect((planStep as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(planStep)
    expect(await screen.findByText('publishFlowPlanTitle')).toBeTruthy()
  })

  it('carries the brief to a new channel while keeping later per-channel edits', async () => {
    render(<PublishWorkspace {...makeProps(makeArticle())} />)
    const input = document.getElementById('publish-flow-audience') as HTMLInputElement
    fireEvent.change(input, { target: { value: '我填的读者' } })
    fireEvent.change(document.getElementById('publish-flow-goal')!, { target: { value: '我填的目标' } })
    fireEvent.click(screen.getAllByRole('tab')[1]!)
    await waitFor(() => {
      expect((document.getElementById('publish-flow-audience') as HTMLInputElement).value).toBe('我填的读者')
    })
    expect((document.getElementById('publish-flow-goal') as HTMLInputElement).value).toBe('我填的目标')
    fireEvent.change(document.getElementById('publish-flow-audience')!, { target: { value: '小红书的读者' } })
    fireEvent.click(screen.getAllByRole('tab')[0]!)
    await waitFor(() => {
      expect((document.getElementById('publish-flow-audience') as HTMLInputElement).value).toBe('我填的读者')
    })
    fireEvent.click(screen.getAllByRole('tab')[1]!)
    await waitFor(() => {
      expect((document.getElementById('publish-flow-audience') as HTMLInputElement).value).toBe('小红书的读者')
    })
  })

  it('offers the other channels after a layout is done and carries the brief over', async () => {
    const article = makeArticle({
      brief: { audience: '公众号读者', goal: '先问再写', length: '1200 字', constraints: '保留出处' },
      plan: { ...plan, confirmedAt: '2026-12-21T00:01:00.000Z' },
    })
    article.platforms.wechatHtml = '<section><p><span leaf="">旧排版。</span></p></section>'
    render(<PublishWorkspace {...makeProps(article)} />)
    expect(screen.getByText('publishWechatLayoutTitle')).toBeTruthy()
    expect(screen.getByText('publishFlowMoreChannels')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /platformXiaohongshuTuwen/ }))
    await waitFor(() => {
      expect(screen.getByText('publishFlowBriefTitle')).toBeTruthy()
    })
    expect((document.getElementById('publish-flow-audience') as HTMLInputElement).value).toBe('公众号读者')
    expect((document.getElementById('publish-flow-goal') as HTMLInputElement).value).toBe('先问再写')
    expect((document.getElementById('publish-flow-constraints') as HTMLTextAreaElement).value).toBe('保留出处')
  })

  it('does not allow a second plan request while the first is still in flight', async () => {
    let resolvePlan: (value: boolean) => void = () => {}
    const onRequestPublishPlan = vi.fn(() => new Promise<boolean>((resolve) => { resolvePlan = resolve }))
    render(<PublishWorkspace {...makeProps(makeArticle(), { onRequestPublishPlan })} />)
    fireEvent.change(document.getElementById('publish-flow-audience')!, { target: { value: '读者' } })
    fireEvent.change(document.getElementById('publish-flow-goal')!, { target: { value: '记住' } })
    fireEvent.click(screen.getByRole('button', { name: 'publishFlowGeneratePlan' }))
    await waitFor(() => expect(onRequestPublishPlan).toHaveBeenCalledTimes(1))
    resolvePlan(true)
    const retry = await screen.findByRole('button', { name: 'publishFlowRetryPlan' })
    expect((retry as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(retry)
    expect(onRequestPublishPlan).toHaveBeenCalledTimes(1)
  })

  it('uses the confirmed xiaohongshu page sequence as the card page count', async () => {
    const article = makeArticle()
    article.publishPrep.xiaohongshu = {
      brief: { audience: '创作者', goal: '先问再写', length: '6 张', constraints: '' },
      plan: {
        ...plan,
        blocks: [
          { heading: '封面', detail: 'Hook' },
          { heading: '三步', detail: '分工' },
          { heading: '结果', detail: '首周两篇' },
        ],
        confirmedAt: '2026-12-21T00:01:00.000Z',
      },
    }
    render(<PublishWorkspace {...makeProps(article)} />)
    fireEvent.click(screen.getByRole('button', { name: /platformXiaohongshuTuwen/ }))
    await waitFor(() => {
      expect(document.querySelector('select[aria-label="Card page count"]')).not.toBeNull()
    })
    const select = document.querySelector('select[aria-label="Card page count"]') as HTMLSelectElement | null
    expect(select).not.toBeNull()
    expect(select?.value).toBe('3')
  })

  it('lets AI prefill the brief and fills the fields when the article brief changes', async () => {
    const onRequestPublishBrief = vi.fn(async () => true)
    const { rerender } = render(<PublishWorkspace {...makeProps(makeArticle(), { onRequestPublishBrief })} />)
    fireEvent.click(screen.getByRole('button', { name: 'publishFlowPrefillBrief' }))
    await waitFor(() => expect(onRequestPublishBrief).toHaveBeenCalledWith('wechat'))
    expect(screen.getByRole('button', { name: 'publishFlowPrefillingBrief' })).toBeTruthy()

    rerender(<PublishWorkspace {...makeProps(makeArticle({
      brief: { audience: 'AI 建议的读者', goal: 'AI 建议目标', length: '约 1000 字', constraints: '保留出处' },
    }), { onRequestPublishBrief })} />)
    await waitFor(() => {
      expect((document.getElementById('publish-flow-audience') as HTMLInputElement).value).toBe('AI 建议的读者')
    })
    expect((document.getElementById('publish-flow-goal') as HTMLInputElement).value).toBe('AI 建议目标')
    expect(screen.getByRole('button', { name: 'publishFlowPrefillBrief' })).toBeTruthy()
  })

  it('keeps a pending brief prefill and edited fields across a same-content article refresh', async () => {
    const brief = { audience: '旧读者', goal: '旧目标', length: '约 1000 字', constraints: '' }
    const onRequestPublishBrief = vi.fn(async () => true)
    const { rerender } = render(<PublishWorkspace {...makeProps(makeArticle({ brief }), { onRequestPublishBrief })} />)
    fireEvent.change(document.getElementById('publish-flow-audience')!, { target: { value: '我改过的读者' } })
    fireEvent.click(screen.getByRole('button', { name: 'publishFlowPrefillBrief' }))
    await waitFor(() => expect(onRequestPublishBrief).toHaveBeenCalledWith('wechat'))
    expect(screen.getByRole('button', { name: 'publishFlowPrefillingBrief' })).toBeTruthy()

    rerender(<PublishWorkspace {...makeProps(makeArticle({ brief: { ...brief } }), { onRequestPublishBrief })} />)
    expect((document.getElementById('publish-flow-audience') as HTMLInputElement).value).toBe('我改过的读者')
    expect(screen.getByRole('button', { name: 'publishFlowPrefillingBrief' })).toBeTruthy()
  })

  it('shows a recoverable failure state after the plan request is rejected', async () => {
    const onRequestPublishPlan = vi.fn(async () => false)
    render(<PublishWorkspace {...makeProps(makeArticle(), { onRequestPublishPlan })} />)
    fireEvent.change(document.getElementById('publish-flow-audience')!, { target: { value: '读者' } })
    fireEvent.change(document.getElementById('publish-flow-goal')!, { target: { value: '记住' } })
    fireEvent.click(screen.getByRole('button', { name: 'publishFlowGeneratePlan' }))
    expect(await screen.findByText('publishFlowPlanFailedTitle')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'publishFlowRetryPlan' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('does not start a second plan request after going back to the brief while one is in flight', async () => {
    let resolvePlan: (value: boolean) => void = () => {}
    const onRequestPublishPlan = vi.fn(() => new Promise<boolean>((resolve) => { resolvePlan = resolve }))
    render(<PublishWorkspace {...makeProps(makeArticle(), { onRequestPublishPlan })} />)
    fireEvent.change(document.getElementById('publish-flow-audience')!, { target: { value: '读者' } })
    fireEvent.change(document.getElementById('publish-flow-goal')!, { target: { value: '记住' } })
    fireEvent.click(screen.getByRole('button', { name: 'publishFlowGeneratePlan' }))
    await waitFor(() => expect(onRequestPublishPlan).toHaveBeenCalledTimes(1))
    resolvePlan(true)
    await screen.findByRole('button', { name: 'publishFlowRetryPlan' })
    fireEvent.click(screen.getByRole('button', { name: 'publishFlowBackBrief' }))
    expect(await screen.findByText('publishFlowBriefTitle')).toBeTruthy()
    const generate = screen.getByRole('button', { name: 'publishFlowGeneratingPlan' })
    expect((generate as HTMLButtonElement).disabled).toBe(true)
    expect(onRequestPublishPlan).toHaveBeenCalledTimes(1)
  })

  it('opens on the existing output for legacy layouts without a stored plan', () => {
    const article = makeArticle()
    article.platforms.wechatHtml = '<section><p><span leaf="">之前排好的正文。</span></p></section>'
    render(<PublishWorkspace {...makeProps(article)} />)

    expect(screen.getByText('publishWechatLayoutTitle')).toBeTruthy()
    expect(screen.queryByText('publishFlowBriefTitle')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /publishFlowStep1/ }))
    expect(screen.getByText('publishFlowBriefTitle')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /publishFlowStep3/ }))
    expect(screen.getByText('publishWechatLayoutTitle')).toBeTruthy()
  })
})
