import { existsSync } from 'node:fs'
import { join, relative } from 'node:path'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { PlatformId } from '../shared/api.js'
import type { StyleStore } from '../styles/styleStore.js'
import type { ArticleStore } from './articles.js'
import type { SessionBindingStore } from './sessionBinding.js'
import type { TopicStore } from './topics.js'

export interface MediaStationToolDeps {
  readonly articles: ArticleStore
  readonly topics: TopicStore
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
      description: 'Save generated platform copy for the article bound to this session into platforms/: wechat (HTML), xiaohongshu (Markdown), or wechat-tuwen (Markdown).',
      parameters: {
        platform: { type: 'string', required: true, description: 'one of: wechat, xiaohongshu, wechat-tuwen' },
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
          throw new Error('media-station: platform must be wechat, xiaohongshu or wechat-tuwen')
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
  ]
}
