import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import { expandHomePath, resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-llm'
import { Config, type Config as ConfigShape } from './config.js'
import { ArticleStore } from './host/articles.js'
import { createRequestHandler } from './host/http.js'
import { ImageGenService } from './host/images.js'
import { InterviewService } from './host/interview.js'
import { createHostTextRunner, listLlmCatalog, WritingAssistantService } from './host/llm.js'
import { SettingsStore } from './host/settings.js'
import { DbsSkillLoader } from './host/skills.js'
import { VaultService } from './host/vaultService.js'
import { DEFAULT_ROUTE_PREFIX, LOCALE_NAMESPACE, type ModelSelectionView } from './shared/api.js'

export { Config } from './config.js'
export type { Config as MediaStationConfig } from './config.js'
export * from './shared/api.js'
export * from './shared/diff.js'
export * from './shared/wechatHtml.js'

export const name = LOCALE_NAMESPACE
export const inject = ['webServer']

function collectWorkspacePaths(ctx: Context): string[] {
  const registry = (ctx as unknown as {
    get?: (key: string) => { list?: () => readonly { path?: string; root?: string }[] } | undefined
  }).get?.('workspaceRegistry')
  const listed = registry?.list?.() ?? []
  const dirs: string[] = []
  for (const ws of listed) {
    if (typeof ws.path === 'string' && ws.path) dirs.push(ws.path)
    if (typeof ws.root === 'string' && ws.root) dirs.push(ws.root)
  }
  return dirs
}

function detectHomeReposRoot(ctx: Context): string | null {
  const workspaceRoots = collectWorkspacePaths(ctx)
  const candidates = [
    ...workspaceRoots,
    ...workspaceRoots.map((d) => resolve(d, '..')),
    ...workspaceRoots.map((d) => resolve(d, '../..')),
    process.cwd(),
    resolve(process.cwd(), '..'),
    resolve(process.cwd(), '../..'),
    resolve(process.cwd(), '../../..'),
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
  const homeRoot = detectHomeReposRoot(ctx)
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

function extractSelection(value: unknown): ModelSelectionView | null {
  if (typeof value !== 'object' || value === null) return null
  const record = value as Record<string, unknown>
  if (typeof record.provider === 'string' && typeof record.model === 'string') {
    return { provider: record.provider, model: record.model }
  }
  return null
}

export function apply(ctx: Context, config: ConfigShape = {}): void {
  const dshHome = resolveDshHome()
  const routePrefix = (config.routePrefix || DEFAULT_ROUTE_PREFIX).replace(/\/+$/, '')
  const statePath = config.statePath
    ? expandHomePath(config.statePath)
    : join(dshHome, 'media-station', 'settings.json')
  const defaults = resolveDefaultPaths(ctx, config, dshHome)

  const settings = new SettingsStore(statePath, defaults)
  const articles = new ArticleStore({
    getDraftsDir: () => settings.getRaw().draftsDir,
    getExtraAssetDirs: () => settings.getRaw().extraAssetDirs,
    routePrefix,
  })
  const vault = new VaultService(() => settings.getRaw().vaultDir, articles)
  const skills = new DbsSkillLoader(() => settings.getRaw().dbsSkillsDir)
  const imageGen = new ImageGenService(settings)

  const resolveEffectiveModel = (): ModelSelectionView | null => {
    const raw = settings.getRaw()
    if (!raw.followDefaultModel && raw.modelSelection) {
      return raw.modelSelection
    }
    const defaultModelSvc = ctx.get('agentDefaultModel')
    const current = defaultModelSvc ? extractSelection(defaultModelSvc.currentSelection()) : null
    return current ?? raw.modelSelection
  }

  const runText = createHostTextRunner(() => ctx.get('llm'), resolveEffectiveModel)
  const assistant = new WritingAssistantService(runText, skills)
  const homeRoot = detectHomeReposRoot(ctx)
  const interview = new InterviewService({
    articles,
    runText,
    getSkillDir: () => {
      if (homeRoot) {
        const homeSkillDir = join(homeRoot, 'skills', 'interview-writing')
        if (existsSync(join(homeSkillDir, 'SKILL.md'))) {
          return homeSkillDir
        }
      }
      return resolve(settings.getRaw().dbsSkillsDir, '..', '..', 'interview-writing')
    },
    getVaultDir: () => settings.getRaw().vaultDir,
  })

  const handler = createRequestHandler({
    prefix: routePrefix,
    articles,
    vault,
    interview,
    settings,
    skills,
    assistant,
    imageGen,
    catalog: async (signal) => {
      const llm = ctx.get('llm')
      return llm ? await listLlmCatalog(llm, signal) : []
    },
    resolveEffectiveModel,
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
