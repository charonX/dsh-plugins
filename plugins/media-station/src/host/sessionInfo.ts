import { existsSync } from 'node:fs'
import { join, relative } from 'node:path'
import type { ArticleSessionInfo } from '../shared/api.js'
import type { StyleStore } from '../styles/styleStore.js'
import type { ArticleStore } from './articles.js'
import { MediaStationError } from './errors.js'
import type { SessionBindingStore } from './sessionBinding.js'

export interface SessionInfoDeps {
  readonly articles: ArticleStore
  readonly bindings: SessionBindingStore
  readonly styles?: StyleStore
  readonly getHomeRoot: () => string | null
}

function displayPath(homeRoot: string, absolutePath: string): string {
  const rel = relative(homeRoot, absolutePath)
  return rel !== '' && !rel.startsWith('..') ? rel : absolutePath
}

export function getArticleSessionInfo(deps: SessionInfoDeps, slug: string): ArticleSessionInfo {
  const info = deps.articles.getArticle(slug)
  const bundleDir = deps.articles.getBundleDirectory(slug)
  if (bundleDir === null) {
    throw new MediaStationError(409, 'ARTICLE_NOT_BUNDLE', '先把单文件底稿转为文章目录，再使用会话')
  }
  const homeRoot = deps.getHomeRoot()
  if (homeRoot === null || homeRoot === '') {
    throw new MediaStationError(503, 'SESSION_CWD_UNAVAILABLE', '无法定位 home-repos 工作区，会话不可用')
  }
  const interviewPath = join(bundleDir, 'interview.md')
  return {
    slug: info.summary.slug,
    title: info.summary.title,
    sessionId: deps.bindings.get(slug)?.sessionId ?? null,
    cwd: homeRoot,
    draftPath: displayPath(homeRoot, join(bundleDir, 'draft.md')),
    interviewPath: existsSync(interviewPath) ? displayPath(homeRoot, interviewPath) : null,
    assetsPath: displayPath(homeRoot, join(bundleDir, 'assets')),
    cardsPath: displayPath(homeRoot, join(bundleDir, 'cards')),
    ...(deps.styles ? { stylesPath: displayPath(homeRoot, deps.styles.getStylesDir()) } : {}),
  }
}
