import {
  BlockAssembler,
  type FinishReason,
  type GenerateOptions,
  type LlmModelInfo,
  type LlmRuntime,
  type RequestUserInput,
  type TextBlock,
} from '@deepseek-ai/dsh-llm'
import type {
  AiCheckFinding,
  AiCheckReport,
  AiSeverity,
  ModelSelectionView,
  ModelView,
  PlatformId,
  ProviderGroupView,
  SelectionRewriteResponse,
} from '../shared/api.js'
import { computeInlineDiff } from '../shared/diff.js'
import { locateOffsetPosition, normalizeLineEndings } from '../shared/draftBlocks.js'
import { MediaStationError } from './errors.js'
import type { DbsSkillLoader } from './skills.js'

export interface LlmTextRequest {
  readonly prompt: string
  readonly maxTokens?: number
  readonly signal?: AbortSignal
}

export type TextRunner = (req: LlmTextRequest) => Promise<{ text: string; modelLabel: string }>

export async function listLlmCatalog(llm: LlmRuntime, signal?: AbortSignal): Promise<ProviderGroupView[]> {
  const groups: ProviderGroupView[] = []
  for (const provider of llm.listProviders()) {
    signal?.throwIfAborted()
    let models: LlmModelInfo[]
    try {
      models = await llm.listModels(provider.id)
    } catch {
      continue
    }
    const rows: ModelView[] = models.map((m) => ({ id: m.id, name: m.name }))
    if (rows.length > 0) {
      groups.push({ id: provider.id, name: provider.name, models: rows })
    }
  }
  return groups
}

export function createHostTextRunner(
  getLlm: () => LlmRuntime | undefined,
  resolveSelection: () => ModelSelectionView | null,
): TextRunner {
  return async ({ prompt, maxTokens = 4096, signal }) => {
    const llm = getLlm()
    if (!llm) {
      throw new MediaStationError(503, 'LLM_UNAVAILABLE', 'Host LLM runtime is not available')
    }
    const selection = resolveSelection()
    if (!selection) {
      throw new MediaStationError(400, 'NO_MODEL_SELECTED', 'No model selected in DSH or media-station settings')
    }
    const deadline = AbortSignal.timeout(120_000)
    const combined = signal ? AbortSignal.any([signal, deadline]) : deadline
    const prepared = await llm.prepareCall(
      { provider: selection.provider, model: selection.model, maxTokens },
      combined,
    )
    const messages: RequestUserInput[] = [
      { role: 'user', content: [{ type: 'text', text: prompt }] },
    ]
    const options: GenerateOptions = { ...prepared.config, messages, signal: combined }
    const assembler = new BlockAssembler()
    let terminal: FinishReason | undefined
    for await (const chunk of prepared.stream(options)) {
      assembler.push(chunk)
      if (chunk.type === 'finish') terminal = chunk.reason
    }
    if (!terminal || terminal.kind === 'error' || terminal.kind === 'aborted') {
      throw new MediaStationError(502, 'LLM_CALL_FAILED', 'Model call failed or was aborted')
    }
    const text = assembler
      .blocks()
      .filter((b): b is TextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('')
      .trim()
    if (!text) {
      throw new MediaStationError(502, 'LLM_EMPTY_OUTPUT', 'Model returned empty text')
    }
    return {
      text,
      modelLabel: `${selection.provider}/${selection.model}`,
    }
  }
}

function stripCodeFence(raw: string): string {
  const trimmed = raw.trim()
  const match = /^```(?:json|markdown|md|html)?\s*\n([\s\S]*?)\n```\s*$/i.exec(trimmed)
  return match?.[1]?.trim() ?? trimmed
}

export function locateQuoteRange(draft: string, quote: string): { start: number | null; end: number | null } {
  const normalizedDraftRaw = normalizeLineEndings(draft)
  const q = normalizeLineEndings(quote).trim()
  if (!q) return { start: null, end: null }
  const exact = normalizedDraftRaw.indexOf(q)
  if (exact !== -1) {
    return { start: exact, end: exact + q.length }
  }
  const compact = q.replace(/\s+/g, '')
  if (compact.length < 4) return { start: null, end: null }
  const probe = compact.slice(0, Math.min(18, compact.length))
  let normalizedDraft = ''
  const indexMap: number[] = []
  for (let i = 0; i < normalizedDraftRaw.length; i += 1) {
    const ch = normalizedDraftRaw[i]!
    if (!/\s/.test(ch)) {
      normalizedDraft += ch
      indexMap.push(i)
    }
  }
  const hit = normalizedDraft.indexOf(compact)
  if (hit !== -1) {
    const start = indexMap[hit] ?? null
    const endIdx = indexMap[hit + compact.length - 1]
    return { start, end: endIdx !== undefined ? endIdx + 1 : null }
  }
  const partial = normalizedDraft.indexOf(probe)
  if (partial !== -1) {
    const start = indexMap[partial] ?? null
    const endIdx = indexMap[Math.min(indexMap.length - 1, partial + compact.length - 1)]
    return { start, end: endIdx !== undefined ? endIdx + 1 : null }
  }
  return { start: null, end: null }
}

function normalizeSeverity(raw: unknown): AiSeverity {
  if (typeof raw !== 'string') return 'medium'
  const lower = raw.toLowerCase()
  if (lower.includes('high') || lower.includes('强')) return 'high'
  if (lower.includes('low') || lower.includes('弱')) return 'low'
  return 'medium'
}

export class WritingAssistantService {
  private readonly runText: TextRunner
  private readonly skills: DbsSkillLoader

  constructor(runText: TextRunner, skills: DbsSkillLoader) {
    this.runText = runText
    this.skills = skills
  }

  async rewriteSelection(params: {
    draft: string
    start: number
    end: number
    selectedText: string
    instruction: string
    skillId?: string
    signal?: AbortSignal
  }): Promise<SelectionRewriteResponse> {
    const selected = params.selectedText
    if (!selected.trim()) {
      throw new MediaStationError(400, 'EMPTY_SELECTION', 'Selected text cannot be empty')
    }
    const before = params.draft.slice(Math.max(0, params.start - 400), params.start)
    const after = params.draft.slice(params.end, Math.min(params.draft.length, params.end + 400))
    const skillContext = params.skillId ? this.skills.readSkillBody(params.skillId) : null

    const promptParts = [
      '你是用户的中文写作编辑助手。请严格只改写用户选中的文本片段，使其自然衔接上下文，并忠实满足修改意见。',
      '规则：',
      '1. 只输出改写后的替换文本本身，不要添加任何前后解释、引号、Markdown 代码块围栏或前缀。',
      '2. 保留事实与原意，不使用空泛修饰词（如赋能、抓手、彰显、核心能力）。',
      '3. 不要改写选区之外的上下文。',
    ]
    if (skillContext) {
      promptParts.push(`\n参考写作方法（${skillContext.info.id}）：\n${skillContext.body.slice(0, 6000)}`)
    }
    promptParts.push(
      `\n【上文参考】\n${before || '（无）'}`,
      `\n【需要改写的选中原文】\n${selected}`,
      `\n【下文参考】\n${after || '（无）'}`,
      `\n【修改意见】\n${params.instruction.trim() || '优化这段表达，使其更自然直接。'}`,
    )

    const { text, modelLabel } = await this.runText({
      prompt: promptParts.join('\n'),
      maxTokens: Math.max(1024, selected.length * 3),
      signal: params.signal,
    })
    const rewrittenText = stripCodeFence(text)
    return {
      originalText: selected,
      rewrittenText,
      segments: computeInlineDiff(selected, rewrittenText),
      model: modelLabel,
    }
  }

  async runAiCheck(draft: string, signal?: AbortSignal): Promise<AiCheckReport> {
    const skill = this.skills.readSkillBody('dbs-ai-check')
    const prompt = [
      '请严格按照以下 dbs-ai-check 规范扫描用户文稿中的 AI 写作特征。',
      '你必须仅返回一个合法 JSON 对象（不要包含 Markdown 围栏或多余说明），格式如下：',
      '{"summary":"一两句总结","findings":[{"quote":"逐字精确引用原文片段","issue":"具体直接的问题说明","featureId":"#N","featureName":"特征名称","severity":"high|medium|low"}]}',
      '要求：',
      '- findings 按原文出现顺序排列；',
      '- quote 必须逐字复制自原文，确保能在原文中精确匹配定位；',
      '- 如果没有明显 AI 味，findings 返回空数组 []，并在 summary 中如实说明。',
      `\n【dbs-ai-check 规范】\n${skill?.body.slice(0, 12000) ?? '扫描中文文案中的 AI 写作特征，按原句指出问题。'}`,
      `\n【待检测文稿】\n${draft}`,
    ].join('\n')

    const { text, modelLabel } = await this.runText({
      prompt,
      maxTokens: 4096,
      signal,
    })

    const cleaned = stripCodeFence(text)
    let summary = ''
    let rawFindings: Array<Record<string, unknown>> = []
    try {
      const parsed = JSON.parse(cleaned) as { summary?: unknown; findings?: unknown }
      summary = typeof parsed.summary === 'string' ? parsed.summary : ''
      if (Array.isArray(parsed.findings)) {
        rawFindings = parsed.findings.filter((x): x is Record<string, unknown> => typeof x === 'object' && x !== null)
      }
    } catch {
      summary = '模型未按 JSON 返回，以下为原始检测文本。'
    }

    const findings: AiCheckFinding[] = rawFindings.map((item, idx) => {
      const quote = typeof item.quote === 'string' ? item.quote.trim() : ''
      const range = locateQuoteRange(draft, quote)
      const pos = locateOffsetPosition(draft, range.start)
      return {
        id: `finding-${idx + 1}`,
        index: idx + 1,
        quote,
        issue: typeof item.issue === 'string' ? item.issue.trim() : '',
        featureId: typeof item.featureId === 'string' ? item.featureId.trim() : `#${idx + 1}`,
        featureName: typeof item.featureName === 'string' ? item.featureName.trim() : 'AI 写作特征',
        severity: normalizeSeverity(item.severity),
        start: range.start,
        end: range.end,
        lineNumber: pos.lineNumber,
        paragraphIndex: pos.paragraphIndex,
      }
    })

    const now = new Date()
    return {
      id: `ai-check-${now.getTime()}`,
      createdAt: now.toISOString(),
      summary: summary || (findings.length === 0 ? '未检测到明显 AI 写作特征。' : `共命中 ${findings.length} 处 AI 写作特征。`),
      findings,
      rawMarkdown: text,
      model: modelLabel,
    }
  }

  async runDbsSkill(params: {
    skillId: string
    draft: string
    extraInstruction?: string
    signal?: AbortSignal
  }): Promise<{ outputMarkdown: string; model: string }> {
    const skill = this.skills.readSkillBody(params.skillId)
    if (!skill) {
      throw new MediaStationError(404, 'SKILL_NOT_FOUND', `Unknown writing skill "${params.skillId}"`)
    }
    const prompt = [
      `请严格遵循以下 Skill 规范处理用户的中文底稿，直接输出清晰、可执行的 Markdown 结果（不要在结尾提示输入 /dbs）。`,
      `\n【Skill 规范：${skill.info.id}】\n${skill.body.slice(0, 14000)}`,
      params.extraInstruction?.trim() ? `\n【补充要求】\n${params.extraInstruction.trim()}` : '',
      `\n【当前底稿】\n${params.draft}`,
    ].filter(Boolean).join('\n')

    const { text, modelLabel } = await this.runText({
      prompt,
      maxTokens: 4096,
      signal: params.signal,
    })
    return { outputMarkdown: text, model: modelLabel }
  }

  async generatePlatformCopy(params: {
    platform: Exclude<PlatformId, 'wechat'>
    draft: string
    signal?: AbortSignal
  }): Promise<{ content: string; model: string }> {
    const titleSkill = this.skills.readSkillBody('dbs-title-cover-intro')
    const platformSpec = params.platform === 'xiaohongshu'
      ? [
          '目标平台：小红书。',
          '交付结构（Markdown）：',
          '1. ## 备选标题（给 3 个，20 字以内，真实克制不标题党）',
          '2. ## 封面文字建议（主标题 + 副标题，适合 3:4 竖图）',
          '3. ## 正文（适合手机竖屏阅读：短段、留白、口语真实、可直接复制粘贴，不使用 Emoji 堆砌）',
          '4. ## 标签（5～8 个精准 #标签）',
        ].join('\n')
      : [
          '目标平台：微信公众号图文消息（小绿书，多图卡片 + 短文案形态）。',
          '交付结构（Markdown）：',
          '1. ## 备选标题（给 3 个，简短有信息量）',
          '2. ## 图片卡片大纲（4～6 张卡片，每张写清「卡片标题」和「卡片正文（60～100 字以内）」）',
          '3. ## 配文正文（300～500 字可直接粘贴的图文配文，承接底稿核心观点）',
          '4. ## 话题标签（3～5 个 #话题）',
        ].join('\n')

    const prompt = [
      '请基于用户的公众号底稿，改写生成目标平台的本地发布成品。',
      '硬要求：忠实底稿事实与个人口吻，不编造案例，不使用空泛营销词，可直接复制发布。',
      platformSpec,
      titleSkill ? `\n参考标题与开头规范（dbs-title-cover-intro）：\n${titleSkill.body.slice(0, 5000)}` : '',
      `\n【公众号底稿】\n${params.draft}`,
    ].filter(Boolean).join('\n')

    const { text, modelLabel } = await this.runText({
      prompt,
      maxTokens: 3072,
      signal: params.signal,
    })
    return { content: text, model: modelLabel }
  }

  async suggestImagePrompt(params: {
    draft: string
    usage: 'cover' | 'inline' | 'card'
    signal?: AbortSignal
  }): Promise<{ prompt: string; model: string }> {
    const usageLabel = params.usage === 'cover'
      ? '公众号文章封面图（画面干净克制、有主题隐喻、无乱码文字）'
      : params.usage === 'card'
        ? '小红书／公众号图文配图（构图简洁、主视觉突出、留白舒适）'
        : '文章正文插图（极简编辑插画风格、贴合文章核心意象）'

    const prompt = [
      `请根据下面这篇中文底稿，提炼 1 段可直接用于 Gemini 图像生成的英文/中文视觉提示词（用途：${usageLabel}）。`,
      '只输出提示词正文，不超过 120 字，不要解释，不要包含画面中的复杂中文大段文字。',
      `\n【底稿】\n${params.draft.slice(0, 4000)}`,
    ].join('\n')

    const { text, modelLabel } = await this.runText({
      prompt,
      maxTokens: 512,
      signal: params.signal,
    })
    return { prompt: stripCodeFence(text), model: modelLabel }
  }
}
