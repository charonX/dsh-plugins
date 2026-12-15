export const LOCALE_NAMESPACE = 'media-station'
export const DEFAULT_ROUTE_PREFIX = '/dsh-media-station'

export type ArticleKind = 'bundle' | 'legacy-file'
export type SnapshotSource = 'manual' | 'selection-rewrite' | 'skill' | 'rollback' | 'migrate'
export type DbsSkillStage = 'polish' | 'check' | 'package'
export type AiSeverity = 'high' | 'medium' | 'low'
export type PlatformId = 'wechat' | 'xiaohongshu' | 'wechat-tuwen'
export type WechatStyleId = 'warm' | 'minimal' | 'medium' | 'wired' | 'stripe' | 'ft' | 'notion'
export type ImageGenProvider = 'gemini' | 'openai-compatible'
export type AspectRatio = '21:9' | '1:1' | '3:4' | '16:9'

export interface ModelSelectionView {
  provider: string
  model: string
}

export interface ModelView {
  id: string
  name: string
}

export interface ProviderGroupView {
  id: string
  name: string
  models: ModelView[]
}

export interface DiffLine {
  type: 'equal' | 'add' | 'remove'
  text: string
  oldLine?: number
  newLine?: number
}

export interface DiffSegment {
  type: 'equal' | 'add' | 'remove'
  text: string
}

export interface DraftSnapshot {
  id: string
  createdAt: string
  label: string
  source: SnapshotSource
  content: string
}

export interface AiCheckFinding {
  id: string
  index: number
  quote: string
  issue: string
  featureId: string
  featureName: string
  severity: AiSeverity
  start: number | null
  end: number | null
  lineNumber?: number | null
  paragraphIndex?: number | null
}

export interface AiCheckReport {
  id: string
  createdAt: string
  summary: string
  findings: AiCheckFinding[]
  rawMarkdown: string
  model: string
}

export interface SkillRunRecord {
  id: string
  skillId: string
  createdAt: string
  outputMarkdown: string
  model: string
}

export interface DbsSkillInfo {
  id: string
  title: string
  stage: DbsSkillStage
  description: string
  available: boolean
  path: string
}

export interface AssetInfo {
  id: string
  name: string
  source: 'article' | 'extra'
  relativePath: string
  sizeBytes: number
  updatedAt: string
  url: string
}

export interface PlatformOutputs {
  wechatStyleId: WechatStyleId
  wechatHtml: string
  xiaohongshu: string
  wechatTuwen: string
}

export interface ArticleSummary {
  slug: string
  title: string
  kind: ArticleKind
  status: string
  updatedAt: string
  wordCount: number
  snapshotCount: number
  assetCount: number
  aiCheckCount: number
  hasWechatHtml: boolean
  hasXiaohongshu: boolean
  hasWechatTuwen: boolean
}

export interface ArticleDetail {
  summary: ArticleSummary
  content: string
  snapshots: DraftSnapshot[]
  assets: AssetInfo[]
  extraAssets: AssetInfo[]
  latestAiCheck: AiCheckReport | null
  latestSkillRuns: SkillRunRecord[]
  platforms: PlatformOutputs
}

export interface ImageGenSettingsView {
  enabled: boolean
  provider: ImageGenProvider
  baseUrl: string
  model: string
  apiKeyEnv: string
  hasApiKey: boolean
  hasEnvKey: boolean
  defaultAspectRatio: AspectRatio
}

export interface MediaStationSettingsView {
  draftsDir: string
  dbsSkillsDir: string
  extraAssetDirs: string[]
  followDefaultModel: boolean
  modelSelection: ModelSelectionView | null
  effectiveModel: ModelSelectionView | null
  imageGen: ImageGenSettingsView
}

export interface MediaStationSettingsPatch {
  draftsDir?: string
  dbsSkillsDir?: string
  extraAssetDirs?: string[]
  followDefaultModel?: boolean
  modelSelection?: ModelSelectionView | null
  imageGen?: {
    enabled?: boolean
    provider?: ImageGenProvider
    baseUrl?: string
    model?: string
    apiKeyEnv?: string
    apiKey?: string | null
    defaultAspectRatio?: AspectRatio
  }
}

export interface SelectionRewriteRequest {
  start: number
  end: number
  selectedText: string
  instruction: string
  skillId?: string
}

export interface SelectionRewriteResponse {
  originalText: string
  rewrittenText: string
  segments: DiffSegment[]
  model: string
}

export interface WechatStyleOption {
  id: WechatStyleId
  name: string
  description: string
}

export interface WorkbenchBootstrap {
  articles: ArticleSummary[]
  skills: DbsSkillInfo[]
  settings: MediaStationSettingsView
  catalog: ProviderGroupView[]
  wechatStyles: WechatStyleOption[]
}

export interface ApiErrorBody {
  code: string
  message: string
}
