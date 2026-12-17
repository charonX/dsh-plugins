import type { ArticleSessionInfo, PlatformId } from './api.js'

export interface PromptSelection {
  readonly text: string
}

export function buildPrompt(
  info: ArticleSessionInfo,
  skillId: string,
  selection: PromptSelection | null,
  topic?: string,
): string {
  const lines = [`/${skillId}`]
  if (topic !== undefined && topic.trim() !== '') lines.push(`选题：${topic.trim()}`)
  lines.push(`底稿：${info.draftPath}`)
  if (info.interviewPath !== null) lines.push(`采访实录：${info.interviewPath}`)
  if (selection !== null && skillId !== 'draft-writing') {
    lines.push('选中内容：')
    lines.push(selection.text.split(/\r?\n/).map((line) => `> ${line}`).join('\n'))
  }
  lines.push('如果本轮拆出多个候选选题，用 media_station_save_topics 存入选题库（source 记当前底稿）。')
  return lines.join('\n')
}

export function buildPlatformPrompt(
  info: ArticleSessionInfo,
  platform: Exclude<PlatformId, 'wechat'>,
): string {
  const platformName = platform === 'xiaohongshu' ? '小红书' : '小绿书'
  return [
    `请根据当前底稿生成适合${platformName}发布的版本。`,
    `底稿：${info.draftPath}`,
    `完成后直接调用 media_station_save_platform_copy（platform: "${platform}"）保存，无需让我手动复制粘贴。`,
  ].join('\n')
}
