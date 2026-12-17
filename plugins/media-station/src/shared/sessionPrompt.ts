import type { ArticleSessionInfo } from './api.ts'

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
  if (selection !== null && skillId !== 'interview-writing') {
    lines.push('选中内容：')
    lines.push(selection.text.split(/\r?\n/).map((line) => `> ${line}`).join('\n'))
  }
  lines.push('如果本轮拆出多个候选选题，用 media_station_save_topics 存入选题库（source 记当前底稿）。')
  return lines.join('\n')
}
