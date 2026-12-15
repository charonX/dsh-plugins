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

export type InterviewMessageRole = 'user' | 'assistant'
export type InterviewStatus = 'open' | 'drafted'

export interface InterviewMessage {
  id: string
  role: InterviewMessageRole
  content: string
  createdAt: string
  round: number | null
  model: string | null
}

export interface InterviewSession {
  slug: string
  title: string
  status: InterviewStatus
  createdAt: string
  updatedAt: string
  draftGeneratedAt: string | null
  messages: InterviewMessage[]
}

export interface InterviewSessionResponse {
  interview: InterviewSession | null
}

export interface InterviewStartRequest {
  topic: string
}

export interface InterviewStartResponse {
  article: ArticleDetail
  interview: InterviewSession
}

export interface InterviewTurnRequest {
  content: string
}

export interface InterviewTurnResponse {
  interview: InterviewSession
}

export interface InterviewDraftResponse {
  article: ArticleDetail
  interview: InterviewSession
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
  vaultDir: string
  draftsDir: string
  dbsSkillsDir: string
  extraAssetDirs: string[]
  followDefaultModel: boolean
  modelSelection: ModelSelectionView | null
  effectiveModel: ModelSelectionView | null
  imageGen: ImageGenSettingsView
}

export interface MediaStationSettingsPatch {
  vaultDir?: string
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

export type VaultLayer = 'root' | 'wiki' | 'me' | 'raw' | 'inbox' | 'outputs' | 'system' | 'memory' | 'other'
export type SearchScope = 'all' | 'wiki' | 'me' | 'raw' | 'outputs' | 'inbox' | 'memory'

export interface VaultDocSummary {
  path: string
  stem: string
  layer: VaultLayer
  folder: string
  title: string
  description: string
  type: string
  date: string
  status: string
  tags: string[]
  backlinkCount: number
  outlinkCount: number
}

export interface MeCardSummary {
  path: string
  category: string
  title: string
  description: string
  date: string
  status: string
  tags: string[]
  commodityIdea: string
  excerpt: string
}

export interface DailyOutputSummary {
  path: string
  title: string
  date: string
  excerpt: string
}

export interface MeGraphNode {
  id: string
  stem: string
  title: string
  type: string
  community: number
  inDegree: number
  outDegree: number
  degree: number
  tags: string[]
  isMe: true
}

export interface MeGraphEdge {
  source: string
  target: string
  direct: boolean
  weight: number
  crossLayer: true
}

export interface VaultTagCount {
  tag: string
  count: number
}

export interface LintIssue {
  page: string
  issue: string
  severity: 'error' | 'warning' | 'info'
  category: string
  target?: string
  suggestedTarget?: string | null
  suggestedSource?: string | null
}

export interface CompilePriorityItem {
  concept: string
  refCount: number
  pages: string[]
}

export interface GraphNode {
  id: string
  stem: string
  title: string
  type: string
  community: number
  inDegree: number
  outDegree: number
  degree: number
  tags: string[]
}

export interface GraphEdge {
  source: string
  target: string
  direct: boolean
  sharedSources: number
  commonNeighbors: number
  weight: number
}

export interface GraphCommunity {
  id: number
  size: number
  intraEdges: number
  meanIntraDegree: number
  cohesion: number
  topNodes: string[]
  members: string[]
}

export interface BridgeNode {
  relPath: string
  title: string
  communities: number
  degree: number
}

export interface SurprisingConnection {
  source: string
  sourceTitle: string
  target: string
  targetTitle: string
  score: number
  reasons: string[]
}

export interface GraphAnalysis {
  nodes: GraphNode[]
  edges: GraphEdge[]
  communities: GraphCommunity[]
  bridgeNodes: BridgeNode[]
  sparseCommunities: GraphCommunity[]
  surprisingConnections: SurprisingConnection[]
}

export type WikiGraphData = GraphAnalysis

export interface MeGraphData {
  nodes: MeGraphNode[]
  edges: MeGraphEdge[]
}

export interface VaultStats {
  inbox_to_process: number
  inbox_topics: number
  raw_articles: number
  raw_clips: number
  raw_podcasts: number
  me_total: number
  me_categories: Record<string, number>
  me_status: Record<string, number>
  outputs_daily: number
  outputs_drafts: number
  outputs_qa: number
  outputs_health: number
  memory_daily: number
}

export interface WikiLintResult {
  generatedAt: string
  wikiDir: string
  totalPages: number
  typeCounts: Record<string, number>
  severityCounts: Record<string, number>
  categoryCounts: Record<string, number>
  issues: LintIssue[]
  compilePriority: CompilePriorityItem[]
  graph: GraphAnalysis
  vaultStats: VaultStats
  syncedFiles: string[]
}

export interface DraftLintIssue {
  severity: 'error' | 'warning'
  code: string
  slug: string
  message: string
}

export interface DraftLintArticle {
  slug: string
  kind: 'bundle' | 'legacy-file'
}

export interface DraftLintResult {
  drafts_dir: string
  articles: DraftLintArticle[]
  issues: DraftLintIssue[]
}

export interface RawLedgerRow {
  path: string
  referenced_by: string[]
  compiled: boolean
}

export interface RawLedgerResult {
  raw_total: number
  referenced: number
  unreferenced: number
  inbox_to_process: number
  rows: RawLedgerRow[]
}

export interface InboxItem {
  name: string
  date: string
  channel: string
  sizeBytes: number
  sizeKb: number
  assets: string[]
}

export interface InboxArchiveAction {
  name: string
  status: 'archived' | 'dry-run' | 'skipped'
  destRel: string
  assets: string[]
}

export interface InboxTriageResult {
  dryRun: boolean
  destSubdir: 'articles' | 'clips'
  moved: number
  synced: boolean
  actions: InboxArchiveAction[]
}

export interface ResolvedOutlink {
  label: string
  path: string
}

export interface BacklinkEntry {
  path: string
  title: string
  layer: VaultLayer
  snippet: string
}

export interface TocHeading {
  level: number
  text: string
}

export interface VaultDocumentDetail {
  path: string
  absPath: string
  dirRel: string
  stem: string
  layer: VaultLayer
  title: string
  frontmatter: Record<string, unknown>
  body: string
  raw: string
  linkResolution: Record<string, string | null>
  resolvedOutlinks: ResolvedOutlink[]
  deadLinks: string[]
  backlinks: BacklinkEntry[]
  toc: TocHeading[]
  charCount: number
}

export interface VaultSaveDocResponse extends VaultDocumentDetail {
  wikiIndexSynced: boolean
}

export interface SearchResultItem {
  path: string
  layer: string
  stem: string
  title: string
  description: string
  type: string
  tags: string[]
  titleMatch: boolean
  snippet: string
  keywordScore: number
  graphScore: number
  score: number
  matchMode: 'both' | 'keyword' | 'graph'
}

export interface VaultSearchResult {
  query: string
  scope: SearchScope
  totalHits: number
  results: SearchResultItem[]
}

export interface AssembleBuckets {
  me_and_daily: SearchResultItem[]
  wiki: SearchResultItem[]
  raw_and_inbox: SearchResultItem[]
  other_outputs: SearchResultItem[]
}

export interface AssembleAssessment {
  verdict: string
  counts: {
    me_and_daily: number
    wiki: number
    raw_and_inbox: number
  }
  onDemandCompileCandidates: SearchResultItem[]
}

export interface AssembleTopicResult {
  topic: string
  assessment: AssembleAssessment
  buckets: AssembleBuckets
}

export interface VaultOverviewSnapshot {
  vaultRoot: string
  lint: WikiLintResult
  docs: VaultDocSummary[]
  tags: VaultTagCount[]
  meCards: MeCardSummary[]
  dailyOutputs: DailyOutputSummary[]
  meGraph: MeGraphData
  purposeMd: string
  logMd: string
  voiceSpecMd: string
  draftLint: DraftLintResult
  rawLedger: RawLedgerResult
  inboxItems: InboxItem[]
}

export interface VaultLintBundle {
  wikiLint: WikiLintResult
  draftLint: DraftLintResult
  rawLedger: RawLedgerResult
  inboxItems: InboxItem[]
}

export interface DraftFromDocRequest {
  sourcePath: string
  title?: string
}

export interface TriageInboxRequest {
  names?: string[]
  archiveBefore?: string
  excludeChannels?: string[]
  channels?: string[]
  destSubdir?: 'articles' | 'clips'
  dryRun?: boolean
}

export interface SyncVaultIndexResult {
  syncedFiles: string[]
  lint: WikiLintResult
}

export interface WriteHealthReportResult {
  path: string
  generatedAt: string
}
