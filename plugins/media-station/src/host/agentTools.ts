import { existsSync } from 'node:fs'
import { join, relative } from 'node:path'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { AnalyticsCommentFilter, AnalyticsPlatformFilter, AnalyticsRange, PlatformId } from '../shared/api.js'
import type { StyleStore } from '../styles/styleStore.js'
import type { AnalyticsStore } from './analyticsStore.js'
import type { ArticleStore } from './articles.js'
import type { SessionBindingStore } from './sessionBinding.js'
import type { TopicStore } from './topics.js'

export interface MediaStationToolDeps {
  readonly articles: ArticleStore
  readonly topics: TopicStore
  readonly analytics?: AnalyticsStore
  readonly bindings: SessionBindingStore
  readonly styles?: StyleStore
  readonly getHomeRoot: () => string | null
}

const PLATFORMS: readonly PlatformId[] = ['wechat', 'xiaohongshu', 'wechat-tuwen']

function sessionSlug(exec: { agent?: { id: string } }, deps: MediaStationToolDeps): string {
  const sessionId = exec.agent?.id
  if (typeof sessionId !== 'string' || sessionId === '') {
    throw new Error('media-station: this tool needs a media-station article session')
  }
  const slug = deps.bindings.slugForSession(sessionId)
  if (slug === null) {
    throw new Error('media-station: this session is not bound to an article')
  }
  return slug
}

function displayPath(deps: MediaStationToolDeps, absolutePath: string): string {
  const homeRoot = deps.getHomeRoot()
  if (homeRoot !== null && homeRoot !== '') {
    const rel = relative(homeRoot, absolutePath)
    if (rel !== '' && !rel.startsWith('..')) return rel
  }
  return absolutePath
}

export function createMediaStationTools(deps: MediaStationToolDeps): ToolDefinition[] {
  return [
    defineTool({
      name: 'media_station_current_article',
      host: 'independent',
      description: 'Return the media-station article bound to this session: title, slug, draft path, interview path, platforms and assets directories. Call this before reading or editing the draft.',
      parameters: {},
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      isConcurrencySafe: () => true,
      execute: (_args, exec) => {
        const slug = sessionSlug(exec, deps)
        const article = deps.articles.getArticle(slug)
        const bundleDir = deps.articles.getBundleDirectory(slug)
        if (bundleDir === null) {
          throw new Error('media-station: the article is not a bundle directory')
        }
        const draftPath = join(bundleDir, 'draft.md')
        const interviewPath = join(bundleDir, 'interview.md')
        const lines = [
          `title: ${article.summary.title}`,
          `slug: ${article.summary.slug}`,
          `draft: ${displayPath(deps, draftPath)}`,
          ...(existsSync(interviewPath) ? [`interview: ${displayPath(deps, interviewPath)}`] : []),
          `platforms: ${displayPath(deps, join(bundleDir, 'platforms'))}`,
          `assets: ${displayPath(deps, join(bundleDir, 'assets'))}`,
          `cards: ${displayPath(deps, join(bundleDir, 'cards'))}`,
          ...(article.assets.length > 0 ? [`assetFiles: ${article.assets.map((a) => a.name).join(', ')}`] : []),
          ...(deps.styles ? [`styles: ${displayPath(deps, deps.styles.getStylesDir())}`] : []),
        ]
        return Promise.resolve(lines.join('\n'))
      },
    }),
    defineTool({
      name: 'media_station_save_draft',
      host: 'independent',
      description: 'Save the complete draft Markdown for the article bound to this session. Use this instead of writing draft.md directly when you want the media-station workbench to record a history snapshot.',
      parameters: {
        content: { type: 'string', required: true, description: 'The complete new draft.md content.' },
        label: { type: 'string', description: 'Optional snapshot label shown in the article history.' },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      execute: (args, exec) => {
        const slug = sessionSlug(exec, deps)
        const label = args.label?.trim() || 'AI 会话保存'
        const article = deps.articles.saveDraft(slug, args.content, {
          snapshotLabel: label,
          snapshotSource: 'agent',
        })
        return Promise.resolve(`saved ${article.summary.slug} (${article.summary.wordCount} words, snapshot: ${label})`)
      },
    }),
    defineTool({
      name: 'media_station_save_platform_copy',
      host: 'independent',
      description: 'Save generated platform copy for the article bound to this session into platforms/: wechat (HTML) or xiaohongshu (Markdown, shared by 小红书 / 小绿书). wechat-tuwen is accepted as a legacy alias of xiaohongshu.',
      parameters: {
        platform: { type: 'string', required: true, description: 'one of: wechat, xiaohongshu (shared 小红书 / 小绿书); wechat-tuwen is a legacy alias of xiaohongshu' },
        content: { type: 'string', required: true, description: 'The complete platform output content.' },
        styleId: { type: 'string', description: 'Optional style id used for wechat HTML formatting.' },
        paletteId: { type: 'string', description: 'Optional palette id used for wechat HTML formatting.' },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      execute: (args, exec) => {
        const slug = sessionSlug(exec, deps)
        if (!PLATFORMS.includes(args.platform as PlatformId)) {
          throw new Error('media-station: platform must be wechat or xiaohongshu (wechat-tuwen is a legacy alias)')
        }
        const platform = args.platform as PlatformId
        deps.articles.savePlatformOutput(
          slug,
          platform,
          args.content,
          args.styleId ? { styleId: args.styleId, paletteId: args.paletteId } : undefined,
        )
        return Promise.resolve(`saved ${platform} output for ${slug}`)
      },
    }),
    defineTool({
      name: 'media_station_save_publish_plan',
      host: 'independent',
      description: 'Save the publish content plan for the article bound to this session: the one-sentence claim, title, outline or 3:4 page sequence, and recommended visual style. Used by the publish-plan skill before the user confirms generation.',
      parameters: {
        channel: { type: 'string', required: true, description: 'one of: wechat, xiaohongshu (shared 小红书 / 小绿书); wechat-tuwen is a legacy alias of xiaohongshu' },
        claim: { type: 'string', required: true, description: 'The one-sentence main point, using the draft author’s own words.' },
        title: { type: 'string', required: true, description: 'Recommended title for this channel.' },
        blocks: {
          type: 'array',
          required: true,
          description: 'Outline blocks (3–6 for WeChat) or 3:4 page sequence (first page is the cover hook). Each block has a heading and one-line detail.',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              heading: { type: 'string', required: true, description: 'Block heading or page role.' },
              detail: { type: 'string', required: true, description: 'One-line description of what this block says.' },
            },
          },
        },
        styleId: { type: 'string', required: true, description: 'Recommended style id from media_station_list_styles.' },
        paletteId: { type: 'string', description: 'Optional palette id from the chosen style.' },
        styleReason: { type: 'string', required: true, description: 'One sentence on why this style suits the content.' },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      execute: (args, exec) => {
        const slug = sessionSlug(exec, deps)
        if (!PLATFORMS.includes(args.channel as PlatformId)) {
          throw new Error('media-station: channel must be wechat or xiaohongshu (wechat-tuwen is a legacy alias)')
        }
        const blocks = args.blocks
          .map((block) => ({ heading: block.heading.trim(), detail: block.detail.trim() }))
          .filter((block) => block.heading !== '')
        if (blocks.length === 0) throw new Error('media-station: blocks must have at least one heading')
        if (args.claim.trim() === '' || args.title.trim() === '' || args.styleId.trim() === '') {
          throw new Error('media-station: claim, title and styleId are required')
        }
        deps.articles.savePublishPlan(slug, args.channel as PlatformId, {
          claim: args.claim,
          title: args.title,
          blocks,
          styleId: args.styleId,
          paletteId: args.paletteId ?? '',
          styleReason: args.styleReason,
        })
        return Promise.resolve(
          `saved publish plan for ${args.channel} (${blocks.length} blocks, style: ${args.styleId.trim()})`,
        )
      },
    }),
    defineTool({
      name: 'media_station_save_publish_brief',
      host: 'independent',
      description: 'Save the suggested publish brief (audience, goal, length, constraints) for the article bound to this session. Used by the publish-brief skill before the user edits and confirms the brief.',
      parameters: {
        channel: { type: 'string', required: true, description: 'one of: wechat, xiaohongshu (shared 小红书 / 小绿书); wechat-tuwen is a legacy alias of xiaohongshu' },
        audience: { type: 'string', required: true, description: 'Who reads it and in what setting.' },
        goal: { type: 'string', required: true, description: 'What the reader should remember after reading.' },
        length: { type: 'string', description: 'Suggested length: words for WeChat, 3:4 page count for cards.' },
        constraints: { type: 'string', description: 'Hard constraints the content must respect.' },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      execute: (args, exec) => {
        const slug = sessionSlug(exec, deps)
        if (!PLATFORMS.includes(args.channel as PlatformId)) {
          throw new Error('media-station: channel must be wechat or xiaohongshu (wechat-tuwen is a legacy alias)')
        }
        if (args.audience.trim() === '' || args.goal.trim() === '') {
          throw new Error('media-station: audience and goal are required')
        }
        deps.articles.savePublishBrief(slug, args.channel as PlatformId, {
          audience: args.audience,
          goal: args.goal,
          length: args.length ?? '',
          constraints: args.constraints ?? '',
        })
        return Promise.resolve(`saved publish brief for ${args.channel}`)
      },
    }),
    defineTool({
      name: 'media_station_list_styles',
      host: 'independent',
      description: 'List available visual design style packs from 99_System/Styles/ with supported targets (wechat, cards), palettes, and directory paths.',
      parameters: {},
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      isConcurrencySafe: () => true,
      execute: () => {
        if (!deps.styles) {
          return Promise.resolve('styles store not configured')
        }
        const packs = deps.styles.listStylePacks()
        if (packs.length === 0) {
          return Promise.resolve(`no styles in ${displayPath(deps, deps.styles.getStylesDir())}`)
        }
        const dirDisplay = displayPath(deps, deps.styles.getStylesDir())
        const lines = packs.map((pack) => [
          `style: ${pack.id} (${pack.name})`,
          `family: ${pack.family}`,
          `dir: ${dirDisplay}/${pack.id}`,
          `palettes: ${pack.palettes.map((p) => `${p.id}[${p.name}]`).join(', ')} (default: ${pack.defaultPalette})`,
          `targets: ${[pack.targets.wechat?.enabled ? 'wechat' : null, pack.targets.cards?.enabled ? 'cards' : null].filter(Boolean).join(', ')}`,
          `scenes: ${pack.tags.scenes.join(', ')}`,
        ].join('\n'))
        return Promise.resolve(lines.join('\n---\n'))
      },
    }),
    defineTool({
      name: 'media_station_list_topics',
      host: 'independent',
      description: 'List media-station topics from the workbench topic library. Use before saving topics or when choosing what to write next. Topics may come from drafts, the knowledge base, links, or the user’s own ideas.',
      parameters: {
        status: {
          type: 'string',
          enum: ['candidate', 'planned', 'drafted', 'archived'],
          description: 'Optional status filter.',
        },
        query: {
          type: 'string',
          description: 'Optional case-insensitive title, angle, source or tag filter.',
        },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      isConcurrencySafe: () => true,
      execute: (args) => {
        const query = args.query?.trim().toLowerCase() ?? ''
        const topics = deps.topics.listTopics().filter((topic) => {
          if (args.status !== undefined && topic.status !== args.status) return false
          if (query === '') return true
          return [topic.title, topic.angle, topic.audience, topic.source, topic.tags.join(' ')]
            .some((field) => field.toLowerCase().includes(query))
        })
        if (topics.length === 0) {
          return Promise.resolve('no topics')
        }
        const lines = topics.map((topic) => [
          `topic: ${topic.id}`,
          `title: ${topic.title}`,
          `status: ${topic.status}`,
          ...(topic.source === '' ? [] : [`source: ${topic.source}`]),
          ...(topic.angle === '' ? [] : [`angle: ${topic.angle}`]),
          ...(topic.audience === '' ? [] : [`audience: ${topic.audience}`]),
          ...(topic.tags.length === 0 ? [] : [`tags: ${topic.tags.join(', ')}`]),
        ].join('\n'))
        return Promise.resolve(lines.join('\n---\n'))
      },
    }),
    defineTool({
      name: 'media_station_save_topics',
      host: 'independent',
      description: 'Save one or more writing topics into the media-station topic library. Use when a skill splits material into several candidate topics. Topics are independent of drafts; record where each one came from in `source` (a draft slug, a knowledge-base path, a link, or a conversation). Saving the same title with the same source updates the existing topic instead of duplicating it.',
      parameters: {
        topics: {
          type: 'array',
          required: true,
          description: 'Topics to save.',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              title: { type: 'string', required: true, description: 'Topic title.' },
              angle: { type: 'string', description: 'The core angle or hook of this topic.' },
              audience: { type: 'string', description: 'Target audience.' },
              source: { type: 'string', description: 'Where this topic came from.' },
              tags: { type: 'array', items: { type: 'string' }, description: 'Optional tags.' },
              body: { type: 'string', description: 'Optional markdown notes, outline, or material slots.' },
            },
          },
        },
        source: {
          type: 'string',
          description: 'Default source for topics whose own source is omitted. When the calling session is bound to an article and both are empty, the article slug is used.',
        },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      execute: (args, exec) => {
        let source = args.source?.trim() ?? ''
        if (source === '') {
          const sessionId = exec.agent?.id
          if (typeof sessionId === 'string' && sessionId !== '') {
            source = deps.bindings.slugForSession(sessionId) ?? ''
          }
        }
        const result = deps.topics.saveTopics(args.topics, { source })
        const parts: string[] = []
        if (result.created.length > 0) {
          parts.push(`created: ${result.created.map((topic) => topic.id).join(', ')}`)
        }
        if (result.updated.length > 0) {
          parts.push(`updated: ${result.updated.map((topic) => topic.id).join(', ')}`)
        }
        return Promise.resolve(parts.length === 0 ? 'saved 0 topics' : parts.join('\n'))
      },
    }),
    defineTool({
      name: 'media_station_get_analytics',
      host: 'independent',
      description: 'Query published article analytics and performance summary from the media-station workbench (KPIs, trend, article metrics, and optional single-article detail).',
      parameters: {
        platform: {
          type: 'string',
          enum: ['all', 'wechat', 'xiaohongshu', 'wechat-tuwen'],
          description: 'Optional platform filter (default all).',
        },
        range: {
          type: 'string',
          enum: ['7d', '30d', 'all'],
          description: 'Optional time window (default 7d).',
        },
        articleId: {
          type: 'string',
          description: 'Optional analytics article id to return detailed daily metrics and read sources.',
        },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      isConcurrencySafe: () => true,
      execute: (args) => {
        if (!deps.analytics) {
          return Promise.resolve('analytics store not configured')
        }
        if (args.articleId && args.articleId.trim() !== '') {
          const detail = deps.analytics.getArticleDetail(args.articleId.trim())
          const a = detail.article
          const lines = [
            `article: ${a.id} | ${a.title}`,
            `platform: ${a.platform} | published: ${a.publishedAt} | draftSlug: ${a.articleSlug ?? 'unlinked'}`,
            `reads: ${a.reads} | readUsers: ${a.readUsers ?? 'N/A'} | completionRate: ${a.completionRate ?? 'N/A'} | shares: ${a.shares} | likes: ${a.likes} | favorites: ${a.favorites} | comments: ${a.commentsCount} | netFollows: ${a.netFollows}`,
            ...(a.readSources ? [`readSources: ${a.readSources.map((s) => `${s.label}:${s.percentage}%`).join(', ')}`] : []),
          ]
          return Promise.resolve(lines.join('\n'))
        }
        const snap = deps.analytics.getDashboard({
          platform: (args.platform ?? 'all') as AnalyticsPlatformFilter,
          range: (args.range ?? '7d') as AnalyticsRange,
        })
        const header = [
          `range: ${snap.range} | platform: ${snap.platform} | lastSyncedAt: ${snap.lastSyncedAt ?? 'never'}`,
          `kpis: articles=${snap.kpis.totalArticles}, reads=${snap.kpis.totalReads}, avgCompletionRate=${snap.kpis.avgCompletionRate ?? 'N/A'}, shares=${snap.kpis.totalShares}, netFollows=${snap.kpis.totalNetFollows}, comments=${snap.kpis.totalComments}`,
        ]
        const rows = snap.articles.map((a) =>
          `- [${a.id}] ${a.title} (${a.publishedAt}) reads=${a.reads}, completion=${a.completionRate ?? 'N/A'}, shares=${a.shares}, comments=${a.commentsCount}, draft=${a.articleSlug ?? 'unlinked'}`
        )
        return Promise.resolve([...header, ...rows].join('\n'))
      },
    }),
    defineTool({
      name: 'media_station_list_comments',
      host: 'independent',
      description: 'List reader comments synchronized into the media-station analytics store, filtered by articleId, AI cluster, or keyword.',
      parameters: {
        articleId: { type: 'string', description: 'Optional analytics article id.' },
        cluster: {
          type: 'string',
          enum: ['all', 'question', 'challenge', 'resonance', 'unclassified'],
          description: 'Optional comment cluster filter.',
        },
        query: { type: 'string', description: 'Optional keyword filter.' },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      isConcurrencySafe: () => true,
      execute: (args) => {
        if (!deps.analytics) {
          return Promise.resolve('analytics store not configured')
        }
        const comments = deps.analytics.listComments({
          articleId: args.articleId?.trim() || undefined,
          cluster: (args.cluster ?? 'all') as AnalyticsCommentFilter,
          query: args.query?.trim() || undefined,
        })
        if (comments.length === 0) {
          return Promise.resolve('no comments')
        }
        return Promise.resolve(comments.map((c) => [
          `comment: ${c.id} [${c.cluster}] (${c.createdAt}, likes=${c.likes}, replied=${c.replied})`,
          `article: ${c.articleTitle}`,
          `author: ${c.author}`,
          `content: ${c.content}`,
          ...(c.topicId ? [`promotedTopic: ${c.topicId}`] : []),
        ].join('\n')).join('\n---\n'))
      },
    }),
    defineTool({
      name: 'media_station_save_review',
      host: 'independent',
      description: 'Save a data review report or weekly retrospective Markdown file into 30_Outputs/reviews/ inside the knowledge vault.',
      parameters: {
        title: { type: 'string', required: true, description: 'Review report title.' },
        content: { type: 'string', required: true, description: 'Markdown body of the review report.' },
        filename: { type: 'string', description: 'Optional target filename (without directory).' },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      execute: (args) => {
        if (!deps.analytics) {
          return Promise.resolve('analytics store not configured')
        }
        const saved = deps.analytics.saveReviewMarkdown({
          title: args.title,
          content: args.content,
          filename: args.filename,
        })
        return Promise.resolve(`saved review ${saved.relativePath}`)
      },
    }),
    defineTool({
      name: 'media_station_import_analytics',
      host: 'independent',
      description: 'Import normalized article performance metrics and reader comments into the media-station analytics database (e.g. extracted via ego-browser from mp.weixin.qq.com or parsed from exported files).',
      parameters: {
        platform: {
          type: 'string',
          enum: ['wechat', 'xiaohongshu', 'wechat-tuwen'],
          description: 'Target platform (default wechat).',
        },
        syncSource: {
          type: 'string',
          enum: ['ego-browser', 'import', 'official-api'],
          description: 'Where the data came from (default ego-browser).',
        },
        payloadJson: {
          type: 'string',
          required: true,
          description: 'JSON string containing { articles?: [...], comments?: [...], accountDaily?: [...] }.',
        },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      execute: (args) => {
        if (!deps.analytics) {
          return Promise.resolve('analytics store not configured')
        }
        const result = deps.analytics.importData({
          format: 'json',
          platform: (args.platform ?? 'wechat') as PlatformId,
          syncSource: (args.syncSource ?? 'ego-browser') as 'ego-browser' | 'import' | 'official-api',
          rawText: args.payloadJson,
        })
        return Promise.resolve(
          `imported ${result.importedArticles} articles, ${result.importedComments} comments, ${result.importedDaily} daily rows (syncedAt: ${result.lastSyncedAt})`,
        )
      },
    }),
  ]
}
