import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { expandHomePath, resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-skill'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-workspace'
import { Config, type Config as ConfigShape } from './config.js'
import { createMediaStationTools } from './host/agentTools.js'
import { AigcDetectionService } from './host/aigc.js'
import { AnalyticsStore } from './host/analyticsStore.js'
import { ArticleStore } from './host/articles.js'
import { runSequentialAutoSyncTicks } from './host/egoBrowserSync.js'
import { createRequestHandler } from './host/http.js'
import { ImageGenService } from './host/images.js'
import { SessionBindingStore } from './host/sessionBinding.js'
import { SettingsStore } from './host/settings.js'
import { registerDbsSkills } from './host/skillRegistration.js'
import { DbsSkillLoader } from './host/skills.js'
import { TopicStore } from './host/topics.js'
import { VaultService } from './host/vaultService.js'
import { WechatSyncService } from './host/wechatMpSync.js'
import { XiaohongshuSyncService } from './host/xiaohongshuSync.js'
import { DEFAULT_ROUTE_PREFIX, LOCALE_NAMESPACE } from './shared/api.js'
import { StyleStore } from './styles/styleStore.js'

export { Config } from './config.js'
export type { Config as MediaStationConfig } from './config.js'
export * from './shared/api.js'
export * from './shared/diff.js'
export * from './shared/styles.js'

export const name = LOCALE_NAMESPACE
export const inject = ['webServer']

function collectWorkspacePaths(ctx: Context): string[] {
  const workspaces = ctx.get('workspaceRegistry')?.list() ?? []
  const paths: string[] = []
  for (const workspace of workspaces) {
    const candidate = (workspace as { readonly path?: unknown } | null | undefined)?.path
    if (typeof candidate === 'string' && candidate.trim() !== '') {
      paths.push(candidate)
    }
  }
  return paths
}

function collectAncestorCandidates(roots: readonly string[], maxDepth: number): string[] {
  const candidates: string[] = []
  for (const root of roots) {
    if (typeof root !== 'string' || root.trim() === '') continue
    let current = resolve(root)
    candidates.push(current)
    for (let depth = 0; depth < maxDepth; depth += 1) {
      const parent = resolve(current, '..')
      if (parent === current) break
      current = parent
      candidates.push(current)
    }
  }
  return candidates
}

export function resolveAgentSessionCwd(ctx: Context, sessionId: string): string | null {
  const agent = ctx.get('agents')?.get(sessionId as SessionId)
  const cwd = agent?.session.header.cwd
  return typeof cwd === 'string' && cwd !== '' ? cwd : null
}

function detectHomeReposRoot(ctx: Context, extraRoots: readonly (string | undefined)[] = []): string | null {
  const workspaceRoots = collectWorkspacePaths(ctx)
  const configuredRoots = extraRoots
    .filter((root): root is string => typeof root === 'string' && root.trim() !== '')
    .map((root) => expandHomePath(root))
  const candidates = [
    ...collectAncestorCandidates(workspaceRoots, 2),
    ...collectAncestorCandidates([process.cwd()], 3),
    ...collectAncestorCandidates(configuredRoots, 4),
  ]
  for (const dir of candidates) {
    if (existsSync(join(dir, 'repos', 'knowledge')) || existsSync(join(dir, 'skills', 'dbs'))) {
      return dir
    }
  }
  return null
}

function deriveVaultFromDraftsDir(draftsDir: string): string | null {
  const candidates = [resolve(draftsDir, '..'), resolve(draftsDir, '../..')]
  for (const dir of candidates) {
    if (existsSync(join(dir, '20_Wiki'))) {
      return dir
    }
  }
  return null
}

export function resolveDefaultPaths(ctx: Context, config: ConfigShape, dshHome: string): {
  vaultDir: string
  draftsDir: string
  dbsSkillsDir: string
  extraAssetDirs: string[]
} {
  const homeRoot = detectHomeReposRoot(ctx, [config.vaultDir, config.draftsDir, config.dbsSkillsDir])
  const explicitDraftsDir = config.draftsDir ? expandHomePath(config.draftsDir) : null
  const derivedFromDrafts = explicitDraftsDir ? deriveVaultFromDraftsDir(explicitDraftsDir) : null
  const homeKnowledgeDir = homeRoot && existsSync(join(homeRoot, 'repos', 'knowledge'))
    ? join(homeRoot, 'repos', 'knowledge')
    : null

  const vaultDir = config.vaultDir
    ? expandHomePath(config.vaultDir)
    : derivedFromDrafts ?? homeKnowledgeDir ?? join(dshHome, 'media-station', 'vault')

  const draftsDir = explicitDraftsDir
    ?? (config.vaultDir || homeKnowledgeDir
      ? join(vaultDir, '30_Outputs', 'drafts')
      : join(dshHome, 'media-station', 'drafts'))

  const dbsSkillsDir = config.dbsSkillsDir
    ? expandHomePath(config.dbsSkillsDir)
    : homeRoot && existsSync(join(homeRoot, 'skills', 'dbs', 'subskills'))
      ? join(homeRoot, 'skills', 'dbs', 'subskills')
      : join(dshHome, 'skills', 'dbs', 'subskills')

  const extraAssetDirs: string[] = []
  const vaultAssets = join(vaultDir, '99_System', 'Assets')
  if (existsSync(vaultAssets)) {
    extraAssetDirs.push(vaultAssets)
  }

  return { vaultDir, draftsDir, dbsSkillsDir, extraAssetDirs }
}

export function apply(ctx: Context, config: ConfigShape = {}): void {
  const dshHome = resolveDshHome()
  const routePrefix = (config.routePrefix || DEFAULT_ROUTE_PREFIX).replace(/\/+$/, '')
  const statePath = config.statePath
    ? expandHomePath(config.statePath)
    : join(dshHome, 'media-station', 'settings.json')
  const defaults = resolveDefaultPaths(ctx, config, dshHome)
  const settings = new SettingsStore(statePath, defaults)
  const getHomeRoot = (): string | null => {
    const current = settings.getRaw()
    return detectHomeReposRoot(ctx, [current.vaultDir, current.draftsDir, current.dbsSkillsDir])
  }
  const articles = new ArticleStore({
    getDraftsDir: () => settings.getRaw().draftsDir,
    getExtraAssetDirs: () => settings.getRaw().extraAssetDirs,
    routePrefix,
  })
  const vault = new VaultService(() => settings.getRaw().vaultDir, articles)
  const styles = new StyleStore(() => settings.getRaw().vaultDir, routePrefix)
  const topics = new TopicStore({
    getTopicsDir: () => join(settings.getRaw().vaultDir, '30_Outputs', 'topics'),
  })
  const analytics = new AnalyticsStore({
    dbPath: join(dirname(statePath), 'analytics.db'),
    articles,
    topics,
    getVaultDir: () => settings.getRaw().vaultDir,
  })
  const xiaohongshuSync = new XiaohongshuSyncService({
    analytics,
    logger: {
      warn: (msg) => ctx.logger.warn(msg),
      info: (msg) => ctx.logger.info(msg),
    },
  })
  const wechatSync = new WechatSyncService({
    analytics,
    autoStartTimer: false,
    logger: {
      warn: (msg) => ctx.logger.warn(msg),
      info: (msg) => ctx.logger.info(msg),
    },
  })
  const autoSyncTimer = setInterval(() => {
    void runSequentialAutoSyncTicks(
      [
        { name: 'wechat', runAutoSyncTickIfDue: (today) => wechatSync.runAutoSyncTickIfDue(today) },
        { name: 'xiaohongshu', runAutoSyncTickIfDue: (today) => xiaohongshuSync.runAutoSyncTickIfDue(today) },
      ],
      {
        onError: (platform, err) => {
          ctx.logger.warn(`media-station: ${platform} auto-sync tick failed: ${err instanceof Error ? err.message : String(err)}`)
        },
      },
    )
  }, 15 * 60 * 1000)
  autoSyncTimer.unref?.()
  ctx.effect(() => () => {
    clearInterval(autoSyncTimer)
    wechatSync.dispose()
    xiaohongshuSync.dispose()
    analytics.close()
  }, 'media-station: analytics db & sync')
  const skills = new DbsSkillLoader(() => settings.getRaw().dbsSkillsDir)
  const imageGen = new ImageGenService(settings)
  const aigc = new AigcDetectionService(settings)
  const bindings = new SessionBindingStore(join(dirname(statePath), 'ai-sessions.json'))

  const resolveSessionCwd = (sessionId: string): string | null => resolveAgentSessionCwd(ctx, sessionId)

  const tools = createMediaStationTools({ articles, topics, analytics, bindings, styles, getHomeRoot })
  ctx.inject(['tools'], (scope) => {
    for (const tool of tools) {
      scope.effect(() => scope.tools.register(tool), `media-station: tool ${tool.name}`)
    }
  })
  ctx.inject(['skills'], (scope) => { registerDbsSkills(scope, skills) })

  const handler = createRequestHandler({
    prefix: routePrefix,
    articles,
    topics,
    analytics,
    aigc,
    wechatSync,
    xiaohongshuSync,
    vault,
    styles,
    settings,
    skills,
    imageGen,
    bindings,
    getHomeRoot,
    resolveSessionCwd,
    trustedHosts: () => config.trustedHosts,
    logger: {
      warn: (msg) => ctx.logger.warn(msg),
      info: (msg) => ctx.logger.info(msg),
    },
  })

  ctx.effect(
    () => ctx.webServer.register({ kind: 'prefix', path: routePrefix, handler }),
    `media-station: route ${routePrefix}`,
  )
}
