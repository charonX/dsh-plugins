import type {
  ArticleSessionInfo,
  CardChannel,
  CardValidationFindingView,
  GeminiImageAspectRatio,
  GeminiImageResolution,
  PlatformId,
  PublishBrief,
  PublishPlan,
  WechatValidationFindingView,
} from './api.js'

export interface PromptSelection {
  readonly text: string
}

function platformLabel(platform: PlatformId): string {
  if (platform === 'wechat') return '公众号精排'
  return platform === 'xiaohongshu' ? '小红书 / 小绿书 3:4 套图' : '小绿书 3:4 套图'
}

function buildPlanSummaryLines(plan: PublishPlan, includeStyle = true): string[] {
  return [
    `方案标题：${plan.title}`,
    `方案主心骨：${plan.claim}`,
    ...plan.blocks.map((block, index) => `方案块 ${index + 1}：${block.heading} — ${block.detail}`),
    ...(includeStyle
      ? [`方案风格：${plan.styleId}${plan.paletteId === '' ? '' : ` / ${plan.paletteId}`}`]
      : []),
  ]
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
  plan?: PublishPlan | null,
): string {
  const platformName = platform === 'xiaohongshu' ? '小红书 / 小绿书' : '小绿书'
  return [
    '/xiaohongshu-note',
    `渠道：${platform}（${platformName}）`,
    `底稿：${info.draftPath}`,
    ...(info.cardsPath ? [`卡片目录：${info.cardsPath}/${platform}`] : []),
    ...(plan ? ['已确认方案：', ...buildPlanSummaryLines(plan, false)] : []),
    `完成后调用 media_station_save_platform_copy（platform: "${platform}"）保存，无需让我手动复制粘贴。`,
  ].join('\n')
}

export function buildPublishPlanPrompt(
  info: ArticleSessionInfo,
  channel: PlatformId,
  brief: PublishBrief,
  options: { readonly revision?: string; readonly previous?: PublishPlan | null } = {},
): string {
  const revision = options.revision?.trim() ?? ''
  return [
    '/publish-plan',
    `渠道：${channel}（${platformLabel(channel)}）`,
    `底稿：${info.draftPath}`,
    ...(info.interviewPath !== null ? [`采访实录：${info.interviewPath}`] : []),
    ...(info.stylesPath ? [`风格库目录：${info.stylesPath}`] : []),
    '发布简报：',
    `- 读者 / 场景：${brief.audience.trim() || '（未填，按底稿给建议）'}`,
    `- 看完记住：${brief.goal.trim() || '（未填，按底稿给建议）'}`,
    `- 篇幅：${brief.length.trim() || '（未填，按底稿给建议）'}`,
    `- 硬约束：${brief.constraints.trim() || '（未填）'}`,
    ...(options.previous ? ['当前方案：', ...buildPlanSummaryLines(options.previous)] : []),
    ...(revision === '' ? [] : [`修改意见：${revision}`]),
    revision === ''
      ? '请读底稿与简报，按 publish-plan Skill 产出可确认的内容方案，并用 media_station_save_publish_plan 按渠道写回。不要开始排版、出图或改底稿。'
      : '请按修改意见调整当前方案，用 media_station_save_publish_plan 按渠道写回；无关的部分不要重写，不要开始排版、出图或改底稿。',
  ].join('\n')
}

export function buildPublishBriefPrompt(
  info: ArticleSessionInfo,
  channel: PlatformId,
): string {
  return [
    '/publish-brief',
    `渠道：${channel}（${platformLabel(channel)}）`,
    `底稿：${info.draftPath}`,
    ...(info.interviewPath !== null ? [`采访实录：${info.interviewPath}`] : []),
    '请读底稿，按 publish-brief Skill 为这条内容拟一份发布简报：读者 / 场景、看完记住什么、建议篇幅、可能的硬约束。',
    `用 media_station_save_publish_brief 写回 channel: "${channel}"。只填简报，不要出方案、不要排版或出图。`,
  ].join('\n')
}

export function buildWechatLayoutPrompt(
  info: ArticleSessionInfo,
  options: { readonly styleId: string; readonly paletteId?: string; readonly plan?: PublishPlan | null },
): string {
  const lines = [
    '/wechat-layout',
    `底稿：${info.draftPath}`,
    `风格：${options.styleId}`,
    ...(options.paletteId ? [`色板：${options.paletteId}`] : []),
    ...(info.stylesPath ? [`风格库目录：${info.stylesPath}`] : []),
    ...(options.plan ? ['已确认方案：', ...buildPlanSummaryLines(options.plan, false)] : []),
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
    readonly plan?: PublishPlan | null
  },
): string {
  const channelLabel =
    options.channel === 'wechat-cover'
      ? '公众号封面对（21:9 主封面 + 1:1 方形封面）'
      : options.channel === 'xiaohongshu'
        ? '小红书 / 小绿书 3:4 图文套图'
        : '小绿书 3:4 图文套图'
  const policyLabel =
    options.imagePolicy === 'search-fallback'
      ? '优先本篇配图，不足时可补公开图库素材'
      : options.imagePolicy === 'ai-gen'
        ? '优先本篇配图；如仍缺图，调用 gemini-image 生成本篇配图后再引用'
        : '优先使用本篇 assets/ 已有配图与截图'

  return [
    '/social-cards',
    `渠道：${options.channel}（${channelLabel}）`,
    `底稿：${info.draftPath}`,
    `配图目录：${info.assetsPath}`,
    `风格：${options.styleId}`,
    ...(options.paletteId ? [`色板：${options.paletteId}`] : []),
    ...(options.pageCount ? [`目标页数：${options.pageCount} 页`] : []),
    `配图策略：${policyLabel}`,
    `输出目录：${info.cardsPath ? `${info.cardsPath}/${options.channel}` : `cards/${options.channel}`}`,
    ...(options.plan ? ['已确认方案：', ...buildPlanSummaryLines(options.plan, false)] : []),
    '完成后请运行 cards-validate 与 cards-render 输出 PNG 到 output/，工作台会自动加载画廊。',
  ].join('\n')
}

export function buildPublishCardsAddendum(
  info: ArticleSessionInfo,
  channel: Exclude<PlatformId, 'wechat'>,
  plan: PublishPlan,
): string {
  const cardsPrompt = buildCardsGeneratePrompt(info, {
    channel,
    styleId: plan.styleId,
    paletteId: plan.paletteId,
    pageCount: plan.blocks.length,
    imagePolicy: 'assets-first',
    plan,
  })
  return [
    '',
    '同一轮还要按已确认方案完成 3:4 套图：先读 skills/social-cards/SKILL.md 并按其流程执行，下面是对应的卡片生成指令（不要只做文案）。',
    cardsPrompt.replace(/^\/social-cards\r?\n/, ''),
  ].join('\n')
}

export function buildGeminiImagePrompt(
  info: ArticleSessionInfo,
  options: {
    readonly prompt: string
    readonly aspectRatio: GeminiImageAspectRatio
    readonly resolution?: GeminiImageResolution
  },
): string {
  const requirement = options.prompt.trim()
  return [
    '/gemini-image',
    `底稿：${info.draftPath}`,
    `输出目录：${info.assetsPath}`,
    `画幅：${options.aspectRatio}`,
    `分辨率：${options.resolution ?? '2K'}`,
    requirement === ''
      ? '图片需求：先读底稿与现有配图，自行提炼一张与文章主旨相符且区别于现有配图的插图。'
      : `图片需求：${requirement}`,
    '请直接按 gemini-image Skill 执行并写入输出目录；完成后看图验收，返回文件名与像素尺寸。不要改正文，不要覆盖已有图片。',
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

export function buildAnalyticsWeeklyReviewPrompt(range: '7d' | '30d' | 'all' = '7d'): string {
  return [
    `请先调用 media_station_get_analytics（range="${range}"）和 media_station_list_comments，基于工作台里已同步的真实文章指标、底稿归因与读者留言：`,
    '1. 对比不同文章的阅读量、读完率（若有）、转发与净增关注，分析标题、字数与排版风格差异；',
    '2. 总结评论区的高频提问、争议点和共鸣点；',
    '3. 提炼 2–3 个可执行下周选题（若需要可直接调用 media_station_save_topics 存入选题库）；',
    '4. 将完整复盘简报调用 media_station_save_review 写入 30_Outputs/reviews/。',
  ].join('\n')
}

export function buildAnalyticsCommentTopicsPrompt(): string {
  return [
    '请先调用 media_station_list_comments 读取全部已同步留言：',
    '1. 按「高频提问 / 争议质疑 / 正向共鸣」聚类读者反馈；',
    '2. 找出最值得展开写成下一篇文章的 2–3 个问题；',
    '3. 调用 media_station_save_topics 直接写入选题库，并在回复中附上每条选题对应的原始留言依据。',
  ].join('\n')
}

export function buildAnalyticsArticlePrompt(articleId: string, title: string): string {
  return [
    `请调用 media_station_get_analytics（articleId="${articleId}"）和 media_station_list_comments（articleId="${articleId}"），针对《${title}》做单篇深度复盘：`,
    '1. 诊断阅读来源分布、读完率（若有）与分享转化表现；',
    '2. 逐条给出高赞/未回复留言的回复草稿建议（只读模式，不直接向公众号后台写入）；',
    '3. 指出可拆分成后续新文章的读者追问。',
  ].join('\n')
}

export function buildAnalyticsSyncViaBrowserPrompt(): string {
  return [
    '请读取 ego-browser 技能说明并使用我本机已登录的 mp.weixin.qq.com 公众号后台会话（只读采集，严禁绕过登录墙或验证码）：',
    '1. 若未登录或出现验证码，立刻停下提示我手动扫码；',
    '2. 从「内容分析 / 图文统计」与「留言管理」只读提取近期已发文章指标（标题、链接、发布时间、阅读、读完率、阅读来源、转发、赞藏、净增关注）及评论列表；',
    '3. 整理为标准 JSON 后调用 media_station_import_analytics（syncSource="ego-browser"）写入工作台复盘库。',
  ].join('\n')
}
