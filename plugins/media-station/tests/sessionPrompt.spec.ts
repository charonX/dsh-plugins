import { describe, expect, it } from 'vitest'
import type { ArticleSessionInfo } from '../src/shared/api.js'
import {
  buildCardsGeneratePrompt,
  buildGeminiImagePrompt,
  buildPlatformPrompt,
  buildPublishBriefPrompt,
  buildPublishCardsAddendum,
  buildPublishPlanPrompt,
  buildPrompt,
  buildWechatLayoutPrompt,
} from '../src/shared/sessionPrompt.js'

const info: ArticleSessionInfo = {
  slug: '2026-12-16-测试',
  title: '测试',
  sessionId: 'sess-1',
  cwd: '/tmp/home-repos',
  draftPath: 'repos/knowledge/30_Outputs/drafts/2026-12-16-测试/draft.md',
  interviewPath: 'repos/knowledge/30_Outputs/drafts/2026-12-16-测试/interview.md',
  assetsPath: 'repos/knowledge/30_Outputs/drafts/2026-12-16-测试/assets',
}

describe('session quick prompt', () => {
  it('puts the skill first and includes the draft and interview paths', () => {
    expect(buildPrompt(info, 'draft-writing', null)).toBe([
      '/draft-writing',
      `底稿：${info.draftPath}`,
      `采访实录：${info.interviewPath}`,
      '如果本轮拆出多个候选选题，用 media_station_save_topics 存入选题库（source 记当前底稿）。',
    ].join('\n'))
  })

  it('quotes the selected text for dbs skills and includes the topic', () => {
    const prompt = buildPrompt(
      info,
      'dbs-content',
      { text: '第一行\n第二行' },
      '选题一',
    )
    expect(prompt).toContain('/dbs-content\n选题：选题一')
    expect(prompt).toContain('选中内容：\n> 第一行\n> 第二行')
  })

  it('does not attach a selection to the draft-writing skill', () => {
    const prompt = buildPrompt(info, 'draft-writing', { text: '选区' })
    expect(prompt).not.toContain('选中内容')
  })

  it('starts platform prompts with xiaohongshu-note and passes the channel, draft and cards path', () => {
    const withCards = { ...info, cardsPath: 'repos/knowledge/30_Outputs/drafts/2026-12-16-测试/cards' }
    const xhs = buildPlatformPrompt(withCards, 'xiaohongshu')
    expect(xhs.split('\n')[0]).toBe('/xiaohongshu-note')
    expect(xhs).toContain('渠道：xiaohongshu（小红书 / 小绿书）')
    expect(xhs).toContain(info.draftPath)
    expect(xhs).toContain(`${withCards.cardsPath}/xiaohongshu`)
    expect(xhs).toContain('media_station_save_platform_copy')
    expect(xhs).toContain('platform: "xiaohongshu"')

    const tuwen = buildPlatformPrompt(withCards, 'wechat-tuwen')
    expect(tuwen.split('\n')[0]).toBe('/xiaohongshu-note')
    expect(tuwen).toContain('渠道：wechat-tuwen（小绿书）')
    expect(tuwen).toContain(`${withCards.cardsPath}/wechat-tuwen`)
    expect(tuwen).toContain('wechat-tuwen')
  })

  it('omits the cards path when the session info has none', () => {
    expect(buildPlatformPrompt(info, 'xiaohongshu')).not.toContain('卡片目录：')
  })

  it('builds wechat layout and cards generation prompts with style and palette', () => {
    const wechat = buildWechatLayoutPrompt(info, { styleId: 'editorial-ink', paletteId: 'forest-ink' })
    expect(wechat).toContain('/wechat-layout')
    expect(wechat).toContain('editorial-ink')
    expect(wechat).toContain('forest-ink')
    expect(wechat).toContain('wechat-validate')

    const cards = buildCardsGeneratePrompt(info, {
      channel: 'xiaohongshu',
      styleId: 'swiss-grid',
      paletteId: 'ikb',
      pageCount: 6,
      imagePolicy: 'assets-first',
    })
    expect(cards).toContain('/social-cards')
    expect(cards).toContain('xiaohongshu')
    expect(cards).toContain('swiss-grid')
    expect(cards).toContain('ikb')
    expect(cards).toContain('6 页')
    expect(cards).toContain(info.assetsPath)
  })

  it('builds a context-rich gemini-image prompt for the bound article', () => {
    const prompt = buildGeminiImagePrompt(info, {
      prompt: '画一张工作台前的编辑插图',
      aspectRatio: '4:3',
      resolution: '1K',
    })
    expect(prompt.startsWith('/gemini-image\n')).toBe(true)
    expect(prompt).toContain(info.draftPath)
    expect(prompt).toContain(info.assetsPath)
    expect(prompt).toContain('画幅：4:3')
    expect(prompt).toContain('分辨率：1K')
    expect(prompt).toContain('图片需求：画一张工作台前的编辑插图')
    expect(prompt).toContain('不要覆盖已有图片')
  })

  it('lets gemini-image infer a missing requirement and marks ai-gen in card prompts', () => {
    const prompt = buildGeminiImagePrompt(info, { prompt: '   ', aspectRatio: '3:4' })
    expect(prompt).toContain('分辨率：2K')
    expect(prompt).toContain('自行提炼')

    const cards = buildCardsGeneratePrompt(info, {
      channel: 'xiaohongshu',
      styleId: 'swiss-grid',
      pageCount: 4,
      imagePolicy: 'ai-gen',
    })
    expect(cards).toContain('gemini-image')
    expect(cards).toContain(info.assetsPath)
  })

  it('builds a publish plan prompt from the brief, previous plan and revision notes', () => {
    const prompt = buildPublishPlanPrompt(info, 'xiaohongshu', {
      audience: '被 AI 一键生成折磨过的创作者',
      goal: '记住先问再写',
      length: '6 张 3:4',
      constraints: '保留 oil-write 出处',
    }, {
      revision: '把封面 Hook 压短',
      previous: {
        claim: '先问再写',
        title: '写出来像会议纪要',
        blocks: [{ heading: '封面', detail: '反过来问我' }],
        styleId: 'editorial-ink',
        paletteId: 'ink-classic',
        styleReason: '深度随笔',
        generatedAt: '2026-12-21T00:00:00.000Z',
        confirmedAt: null,
      },
    })
    expect(prompt.startsWith('/publish-plan\n')).toBe(true)
    expect(prompt).toContain('渠道：xiaohongshu')
    expect(prompt).toContain('被 AI 一键生成折磨过的创作者')
    expect(prompt).toContain('记住先问再写')
    expect(prompt).toContain('保留 oil-write 出处')
    expect(prompt).toContain('当前方案：')
    expect(prompt).toContain('修改意见：把封面 Hook 压短')
    expect(prompt).toContain('media_station_save_publish_plan')
    expect(prompt).not.toContain('media_station_save_platform_copy')
  })

  it('passes the confirmed outline to generators without overriding their chosen style', () => {
    const plan = {
      claim: '先问再写',
      title: '让 AI 反过来问我',
      blocks: [{ heading: '开场', detail: '像会议纪要' }],
      styleId: 'editorial-ink',
      paletteId: 'ink-classic',
      styleReason: '深度随笔',
      generatedAt: '2026-12-21T00:00:00.000Z',
      confirmedAt: '2026-12-21T00:01:00.000Z',
    }
    const wechat = buildWechatLayoutPrompt(info, {
      styleId: 'swiss-grid',
      paletteId: 'ikb',
      plan,
    })
    expect(wechat).toContain('已确认方案：')
    expect(wechat).toContain('方案块 1：开场 — 像会议纪要')
    expect(wechat).toContain('风格：swiss-grid')
    expect(wechat).not.toContain('方案风格：editorial-ink')

    const cards = buildCardsGeneratePrompt(info, {
      channel: 'xiaohongshu',
      styleId: 'swiss-grid',
      paletteId: 'ikb',
      pageCount: 6,
      imagePolicy: 'assets-first',
      plan,
    })
    expect(cards).toContain('已确认方案：')
    expect(cards).not.toContain('方案风格：editorial-ink')

    const copy = buildPlatformPrompt(info, 'xiaohongshu', plan)
    expect(copy).toContain('已确认方案：')
    expect(copy).not.toContain('方案风格：editorial-ink')
  })

  it('packages xiaohongshu copy and 3:4 cards into one confirmed prompt', () => {
    const plan = {
      claim: '先问再写',
      title: '让 AI 反过来问我',
      blocks: [
        { heading: '封面', detail: 'Hook' },
        { heading: '三步', detail: '分工' },
        { heading: '结果', detail: '首周两篇' },
      ],
      styleId: 'swiss-grid',
      paletteId: 'ikb',
      styleReason: '步骤清楚',
      generatedAt: '2026-12-21T00:00:00.000Z',
      confirmedAt: '2026-12-21T00:01:00.000Z',
    }
    const addendum = buildPublishCardsAddendum(info, 'xiaohongshu', plan)
    expect(addendum).toContain('skills/social-cards/SKILL.md')
    expect(addendum).toContain('渠道：xiaohongshu')
    expect(addendum).toContain('目标页数：3 页')
    expect(addendum).toContain('已确认方案：')
    expect(addendum).not.toContain('/social-cards\n')
  })

  it('builds a brief-only prompt for the AI prefill button', () => {
    const prompt = buildPublishBriefPrompt(info, 'xiaohongshu')
    expect(prompt.startsWith('/publish-brief\n')).toBe(true)
    expect(prompt).toContain('渠道：xiaohongshu')
    expect(prompt).toContain('media_station_save_publish_brief')
    expect(prompt).not.toContain('media_station_save_publish_plan')
  })
})
