import type {
  ArticleSessionInfo,
  CardChannel,
  CardValidationFindingView,
  PlatformId,
  WechatValidationFindingView,
} from './api.js'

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

export function buildWechatLayoutPrompt(
  info: ArticleSessionInfo,
  options: { readonly styleId: string; readonly paletteId?: string },
): string {
  const lines = [
    '/wechat-layout',
    `底稿：${info.draftPath}`,
    `风格：${options.styleId}`,
    ...(options.paletteId ? [`色板：${options.paletteId}`] : []),
    ...(info.stylesPath ? [`风格库目录：${info.stylesPath}`] : []),
    '请按所选风格规范完成公众号 HTML 精排并运行 wechat-validate 到 0 ERROR；',
    `完成后调用 media_station_save_platform_copy（platform: "wechat", styleId: "${options.styleId}"${options.paletteId ? `, paletteId: "${options.paletteId}"` : ''}）写回，工作台会自动展示。`,
  ]
  return lines.join('\n')
}

export function buildWechatFixPrompt(
  info: ArticleSessionInfo,
  options: {
    readonly styleId?: string
    readonly paletteId?: string
    readonly findings: readonly WechatValidationFindingView[]
  },
): string {
  const summary = options.findings
    .slice(0, 8)
    .map((f) => `- [${f.severity.toUpperCase()}] ${f.code}: ${f.message}${f.snippet ? ` (${f.snippet})` : ''}`)
    .join('\n')
  return [
    '/wechat-layout',
    `请修复当前公众号精排 HTML 的合规检查问题（底稿：${info.draftPath}）：`,
    summary,
    '修完后重新跑 wechat-validate 至 0 ERROR，并调用 media_station_save_platform_copy（platform: "wechat"）保存。',
  ].join('\n')
}

export function buildCardsGeneratePrompt(
  info: ArticleSessionInfo,
  options: {
    readonly channel: CardChannel
    readonly styleId: string
    readonly paletteId?: string
    readonly pageCount?: number
    readonly imagePolicy?: 'assets-first' | 'search-fallback' | 'ai-gen'
  },
): string {
  const channelLabel =
    options.channel === 'wechat-cover'
      ? '公众号封面对（21:9 主封面 + 1:1 方形封面）'
      : options.channel === 'xiaohongshu'
        ? '小红书 3:4 图文套图'
        : '小绿书 3:4 图文套图'
  const policyLabel =
    options.imagePolicy === 'search-fallback'
      ? '优先本篇配图，不足时可补公开图库素材'
      : options.imagePolicy === 'ai-gen'
        ? '优先本篇配图，不足时可提示生成插画'
        : '优先使用本篇 assets/ 已有配图与截图'

  return [
    '/social-cards',
    `渠道：${options.channel}（${channelLabel}）`,
    `底稿：${info.draftPath}`,
    `风格：${options.styleId}`,
    ...(options.paletteId ? [`色板：${options.paletteId}`] : []),
    ...(options.pageCount ? [`目标页数：${options.pageCount} 页`] : []),
    `配图策略：${policyLabel}`,
    `输出目录：${info.cardsPath ? `${info.cardsPath}/${options.channel}` : `cards/${options.channel}`}`,
    '完成后请运行 cards-validate 与 cards-render 输出 PNG 到 output/，工作台会自动加载画廊。',
  ].join('\n')
}

export function buildCardRevisePrompt(
  info: ArticleSessionInfo,
  options: {
    readonly channel: CardChannel
    readonly posterId: string
    readonly instruction?: string
  },
): string {
  return [
    '/social-cards',
    `渠道：${options.channel}`,
    `目标卡片：${options.posterId}`,
    `输出目录：${info.cardsPath ? `${info.cardsPath}/${options.channel}` : `cards/${options.channel}`}`,
    options.instruction?.trim()
      ? `修改要求：${options.instruction.trim()}`
      : `请优化卡片 ${options.posterId} 的文案密度、标题换行或主体构图，改完后只重渲该张并跑 cards-validate。`,
  ].join('\n')
}

export function buildCardsFixPrompt(
  info: ArticleSessionInfo,
  options: {
    readonly channel: CardChannel
    readonly findings: readonly CardValidationFindingView[]
  },
): string {
  const summary = options.findings
    .slice(0, 8)
    .map((f) => `- [${f.severity}] ${f.posterId} ${f.rule}: ${f.message}`)
    .join('\n')
  return [
    '/social-cards',
    `请修复 ${options.channel} 卡片的排版校验问题（输出目录：${info.cardsPath ? `${info.cardsPath}/${options.channel}` : `cards/${options.channel}`}）：`,
    summary,
    '修完后请重跑 cards-validate 与 cards-render。',
  ].join('\n')
}

export function buildStyleExtractPrompt(stylesPath?: string): string {
  return [
    '/style-extract',
    ...(stylesPath ? [`风格库目录：${stylesPath}`] : []),
    '请把下面提供的参考图/样文或描述萃取出统一设计语言 style.json，并生成预览与双媒介目标后运行 style-lint 验绿入库：',
  ].join('\n')
}
