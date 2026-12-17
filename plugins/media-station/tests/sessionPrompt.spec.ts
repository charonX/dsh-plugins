import { describe, expect, it } from 'vitest'
import type { ArticleSessionInfo } from '../src/shared/api.js'
import { buildPlatformPrompt, buildPrompt } from '../src/shared/sessionPrompt.js'

const info: ArticleSessionInfo = {
  slug: '2026-12-16-测试',
  title: '测试',
  sessionId: 'sess-1',
  cwd: '/tmp/home-repos',
  draftPath: 'repos/knowledge/30_Outputs/drafts/2026-12-16-测试/draft.md',
  interviewPath: 'repos/knowledge/30_Outputs/drafts/2026-12-16-测试/interview.md',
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

  it('builds platform generation prompt that instructs saving via media_station_save_platform_copy', () => {
    const xhs = buildPlatformPrompt(info, 'xiaohongshu')
    expect(xhs).toContain('小红书')
    expect(xhs).toContain(info.draftPath)
    expect(xhs).toContain('media_station_save_platform_copy')
    expect(xhs).toContain('xiaohongshu')

    const tuwen = buildPlatformPrompt(info, 'wechat-tuwen')
    expect(tuwen).toContain('小绿书')
    expect(tuwen).toContain('wechat-tuwen')
  })
})
