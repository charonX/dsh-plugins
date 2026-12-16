import { existsSync } from 'node:fs'
import { join, relative } from 'node:path'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { ArticleStore } from './articles.js'
import type { SessionBindingStore } from './sessionBinding.js'
import type { PlatformId } from '../shared/api.js'

export interface MediaStationToolDeps {
  readonly articles: ArticleStore
  readonly bindings: SessionBindingStore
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
        deps.articles.savePlatformOutput(slug, platform, args.content)
        return Promise.resolve(`saved ${platform} output for ${slug}`)
      },
    }),
  ]
}
