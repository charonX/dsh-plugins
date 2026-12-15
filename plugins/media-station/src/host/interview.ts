import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type {
  InterviewDraftResponse,
  InterviewMessage,
  InterviewSession,
  InterviewStartResponse,
  InterviewStatus,
} from '../shared/api.js'
import type { ArticleStore } from './articles.js'
import { MediaStationError } from './errors.js'
import type { TextRunner } from './llm.js'

export interface InterviewServiceOptions {
  readonly articles: ArticleStore
  readonly runText: TextRunner
  readonly getSkillDir: () => string
  readonly getVaultDir?: () => string | undefined
  readonly now?: () => Date
}

const INTERVIEW_FILE = 'interview.json'
const TRANSCRIPT_FILE = 'interview.md'
const INTERVIEW_SKILL_FILES = ['SKILL.md', 'references/interview.md', 'references/outline.md'] as const

function formatLocalDate(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function createMessage(
  role: InterviewMessage['role'],
  content: string,
  createdAt: string,
  round: number | null,
  model: string | null,
): InterviewMessage {
  return { id: randomUUID(), role, content, createdAt, round, model }
}

function readSkill(skillDir: string): string {
  const parts: string[] = []
  for (const relative of INTERVIEW_SKILL_FILES) {
    const filePath = join(skillDir, relative)
    if (!existsSync(filePath)) {
      if (relative === 'SKILL.md') {
        throw new MediaStationError(503, 'INTERVIEW_SKILL_MISSING', `未找到 interview-writing Skill：${filePath}`)
      }
      continue
    }
    parts.push(readFileSync(filePath, 'utf8'))
  }
  return parts.join('\n\n---\n\n')
}

function readVoiceSpec(vaultDir: string | undefined): string | null {
  if (!vaultDir) return null
  try {
    const filePath = join(vaultDir, '25_Me', 'voice', 'VOICE_SPEC.md')
    return existsSync(filePath) ? readFileSync(filePath, 'utf8') : null
  } catch {
    return null
  }
}

function readWritingConstraints(vaultDir: string | undefined): string | null {
  if (!vaultDir) return null
  try {
    const filePath = join(vaultDir, 'AGENTS.md')
    if (!existsSync(filePath)) return null
    const markdown = readFileSync(filePath, 'utf8')
    const heading = /^##\s+Writing Constraints\s*$/m.exec(markdown)
    if (!heading) return null
    const rest = markdown.slice(heading.index + heading[0].length)
    const next = /^##\s+/m.exec(rest)
    return rest.slice(0, next?.index ?? rest.length).trim() || null
  } catch {
    return null
  }
}

function readAntiSlop(skillDir: string): string | null {
  try {
    const filePath = join(skillDir, '..', 'personal-writing', 'references', 'anti-slop.md')
    return existsSync(filePath) ? readFileSync(filePath, 'utf8') : null
  } catch {
    return null
  }
}

function formatTranscript(messages: readonly InterviewMessage[]): string {
  const parts: string[] = []
  for (const message of messages) {
    if (message.role === 'user') {
      parts.push(`【作者 R${message.round ?? '?'}】\n${message.content}`)
    } else {
      parts.push(`【采访者】\n${message.content}`)
    }
  }
  return parts.join('\n\n')
}

function buildTurnPrompt(skill: string, title: string, messages: readonly InterviewMessage[]): string {
  return [
    '你是媒体创作工作台里的采访者，严格按下面的 interview-writing Skill 规范与作者对话。',
    '',
    '硬要求：',
    '1. 只输出本轮给作者看的内容，不复述规范，不解释内部步骤。',
    '2. 事实和观点只来自作者原话或可附一手来源的外部事实；不替作者编经历、观点、读者痛点和误区。',
    '3. 作者已经说过的不要重复问；采访阶段每轮最多问 1–2 个关键问题，顺着上一轮回答追问。',
    '4. 按 Skill 的工作流推进：采访 → 主心骨与大纲 → 参考说法与复述 → 成文；作者没有确认前不跳到下一步。作者跳过确认时按 Skill 的方式处理（缺关键原话先补问，或标出待补）。',
    '5. 不要输出 YAML frontmatter。',
    '',
    '【Skill 规范】',
    skill,
    '',
    '【文章标题】',
    title,
    '',
    '【采访对话记录】',
    formatTranscript(messages),
    '',
    '请以采访者身份给出下一轮回复。',
  ].join('\n')
}

function buildDraftPrompt(
  skill: string,
  voiceSpec: string | null,
  writingConstraints: string | null,
  antiSlop: string | null,
  title: string,
  messages: readonly InterviewMessage[],
): string {
  return [
    '你是媒体创作工作台里的成稿执行者。请严格按 interview-writing Skill 第 4 步「成文」，把下面的采访对话写成文章正文。',
    '',
    '硬要求：',
    '1. 观点、经历、例子、数字只来自作者在采访对话里的原话；采访者提出的参考说法，只有作者后续复述或明确确认过才能写进正文，未确认的不要用。',
    '2. 用作者的说法和顺序，只删口头重复（语气词、叠用连接词、说了一半重说的话）、改错字和语病；不按采访轮次切成问答，不编读者痛点。',
    '3. 允许补充的客观说明只有两类：新概念首次出现时的一两句日常解释；教程或工具类文章中可核对的一手客观步骤或机制（源码或官方文档）。不夹带观点。',
    '4. 只输出文章正文 Markdown：不要 YAML frontmatter，不要用一级标题重复文章标题，不要解释或代码围栏。',
    '5. 写作约束：不使用空泛修饰词（核心能力、关键、彰显、赋能、驱动等），不使用「不是……而是……」对比句式，除非作者原话如此。',
    '',
    '【Skill 规范】',
    skill,
    ...(voiceSpec ? ['', '【作者声音规范（VOICE_SPEC）】', voiceSpec] : []),
    ...(writingConstraints ? ['', '【知识库写作约束（AGENTS.md Writing Constraints）】', writingConstraints] : []),
    ...(antiSlop ? ['', '【去 AI 腔清单】', antiSlop] : []),
    '',
    '【文章标题】',
    title,
    '',
    '【采访对话记录】',
    formatTranscript(messages),
    '',
    '请输出完整的文章正文。',
  ].join('\n')
}

function parseMessages(value: unknown): InterviewMessage[] {
  if (!Array.isArray(value)) throw new Error('messages must be an array')
  return value.map((raw) => {
    if (typeof raw !== 'object' || raw === null) throw new Error('invalid message')
    const record = raw as Record<string, unknown>
    if (record.role !== 'user' && record.role !== 'assistant') throw new Error('invalid message role')
    if (typeof record.id !== 'string' || typeof record.content !== 'string' || typeof record.createdAt !== 'string') {
      throw new Error('invalid message fields')
    }
    return {
      id: record.id,
      role: record.role,
      content: record.content,
      createdAt: record.createdAt,
      round: typeof record.round === 'number' ? record.round : null,
      model: typeof record.model === 'string' ? record.model : null,
    }
  })
}

function renderTranscript(session: InterviewSession): string {
  const lines = [
    `# 采访实录：${session.title}`,
    '',
    `- 日期：${formatLocalDate(new Date(session.createdAt))}`,
    `- 文章：${session.slug}`,
    '',
  ]
  for (const message of session.messages) {
    if (message.role === 'user') {
      lines.push(
        `## R${message.round ?? '?'}（${formatLocalDate(new Date(message.createdAt))}）`,
        '',
        message.content,
        '',
      )
    } else {
      lines.push('### 采访者', '', message.content, '')
    }
  }
  return `${lines.join('\n').trimEnd()}\n`
}

function stripOuterFence(raw: string): string {
  const match = /^```[a-zA-Z]*\s*\n([\s\S]*?)\n```\s*$/.exec(raw.trim())
  return match?.[1]?.trim() ?? raw.trim()
}

function stripLeadingFrontmatter(text: string): string {
  const match = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(text)
  return match ? text.slice(match[0].length) : text
}

function stripLeadingTitleHeading(text: string, title: string): string {
  const trimmed = text.trim()
  const match = /^#\s+([^\n]+)\n?/.exec(trimmed)
  if (!match) return trimmed
  const heading = match[1]!.trim().replace(/^['"]|['"]$/g, '')
  if (heading !== title.trim()) return trimmed
  return trimmed.slice(match[0].length).replace(/^\n+/, '')
}

function cleanGeneratedBody(raw: string, title: string): string {
  const fenced = stripOuterFence(raw)
  const withoutFrontmatter = stripLeadingFrontmatter(fenced).trim()
  return stripLeadingTitleHeading(withoutFrontmatter, title)
}

function splitLeadingFrontmatter(content: string): string | null {
  if (!content.startsWith('---\n')) return null
  const close = content.indexOf('\n---', 4)
  if (close === -1) return null
  const after = content.slice(close + 4)
  if (after !== '' && !after.startsWith('\n')) return null
  return content.slice(4, close)
}

function mergeDraftDocument(current: string, title: string, body: string, today: string): string {
  const normalized = current.replace(/\r\n/g, '\n')
  const block = splitLeadingFrontmatter(normalized)
  if (block !== null) {
    const lines = block.split('\n')
    const updatedIndex = lines.findIndex((line) => /^updated\s*:/.test(line))
    if (updatedIndex >= 0) {
      lines[updatedIndex] = `updated: ${today}`
    } else {
      lines.push(`updated: ${today}`)
    }
    return `---\n${lines.join('\n')}\n---\n\n${body.trim()}\n`
  }
  const escaped = title.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
  return [
    '---',
    `title: "${escaped}"`,
    `date: ${today}`,
    `updated: ${today}`,
    'status: draft',
    '---',
    '',
    body.trim(),
    '',
  ].join('\n')
}

export class InterviewService {
  private readonly articles: ArticleStore
  private readonly runText: TextRunner
  private readonly getSkillDir: () => string
  private readonly getVaultDir: (() => string | undefined) | undefined
  private readonly now: () => Date
  private readonly queues = new Map<string, Promise<void>>()

  constructor(options: InterviewServiceOptions) {
    this.articles = options.articles
    this.runText = options.runText
    this.getSkillDir = options.getSkillDir
    this.getVaultDir = options.getVaultDir
    this.now = options.now ?? (() => new Date())
  }

  getSession(slug: string): InterviewSession | null {
    this.articles.getArticle(slug)
    const dirPath = this.articles.getBundleDirectory(slug)
    if (!dirPath) return null
    return this.readSession(dirPath, slug)
  }

  async startNew(topic: string, signal?: AbortSignal): Promise<InterviewStartResponse> {
    const trimmed = topic.trim()
    if (!trimmed) {
      throw new MediaStationError(400, 'EMPTY_TOPIC', '选题不能为空')
    }
    const createdAt = this.now().toISOString()
    const firstUser = createMessage('user', trimmed, createdAt, 1, null)
    const reply = await this.runInterviewTurn(trimmed, [firstUser], signal)
    const assistant = createMessage('assistant', reply.text, createdAt, null, reply.model)
    const article = this.articles.createArticle(trimmed)
    const bundle = this.articles.ensureBundleDirectory(article.summary.slug)
    const session: InterviewSession = {
      slug: bundle.slug,
      title: article.summary.title,
      status: 'open',
      createdAt,
      updatedAt: createdAt,
      draftGeneratedAt: null,
      messages: [firstUser, assistant],
    }
    this.writeSession(bundle.dirPath, session)
    return { article, interview: session }
  }

  async startForArticle(
    slug: string,
    topic: string | undefined,
    signal?: AbortSignal,
  ): Promise<InterviewStartResponse> {
    return this.runExclusive(slug, async () => {
      const sourceArticle = this.articles.getArticle(slug)
      const existingDir = this.articles.getBundleDirectory(slug)
      if (existingDir) {
        const existing = this.readSession(existingDir, slug)
        if (existing) {
          return { article: sourceArticle, interview: existing }
        }
      }
      const initial = (topic ?? '').trim() || sourceArticle.summary.title
      const createdAt = this.now().toISOString()
      const firstUser = createMessage('user', initial, createdAt, 1, null)
      const reply = await this.runInterviewTurn(sourceArticle.summary.title, [firstUser], signal)
      const assistant = createMessage('assistant', reply.text, createdAt, null, reply.model)
      const bundle = this.articles.ensureBundleDirectory(slug)
      const article = this.articles.getArticle(bundle.slug)
      const session: InterviewSession = {
        slug: bundle.slug,
        title: article.summary.title,
        status: 'open',
        createdAt,
        updatedAt: createdAt,
        draftGeneratedAt: null,
        messages: [firstUser, assistant],
      }
      this.writeSession(bundle.dirPath, session)
      return { article, interview: session }
    })
  }

  async addMessage(slug: string, content: string, signal?: AbortSignal): Promise<InterviewSession> {
    const trimmed = content.trim()
    if (!trimmed) {
      throw new MediaStationError(400, 'EMPTY_MESSAGE', '回答不能为空')
    }
    return this.runExclusive(slug, async () => {
      const article = this.articles.getArticle(slug)
      const dirPath = this.articles.getBundleDirectory(slug)
      if (!dirPath) {
        throw new MediaStationError(409, 'ARTICLE_NOT_BUNDLE', '请先把单文件底稿转为文章目录')
      }
      const session = this.readSession(dirPath, slug)
      if (!session) {
        throw new MediaStationError(404, 'INTERVIEW_NOT_FOUND', '这篇底稿还没有采访记录')
      }
      const createdAt = this.now().toISOString()
      const round = session.messages.filter((message) => message.role === 'user').length + 1
      const userMessage = createMessage('user', trimmed, createdAt, round, null)
      const transcript = [...session.messages, userMessage]
      const reply = await this.runInterviewTurn(article.summary.title, transcript, signal)
      const assistant = createMessage('assistant', reply.text, createdAt, null, reply.model)
      const updated: InterviewSession = {
        ...session,
        title: article.summary.title,
        status: 'open',
        updatedAt: createdAt,
        messages: [...transcript, assistant],
      }
      this.writeSession(dirPath, updated)
      return updated
    })
  }

  async generateDraft(slug: string, signal?: AbortSignal): Promise<InterviewDraftResponse> {
    return this.runExclusive(slug, async () => {
      const article = this.articles.getArticle(slug)
      const dirPath = this.articles.getBundleDirectory(slug)
      if (!dirPath) {
        throw new MediaStationError(409, 'ARTICLE_NOT_BUNDLE', '请先把单文件底稿转为文章目录')
      }
      const session = this.readSession(dirPath, slug)
      if (!session) {
        throw new MediaStationError(404, 'INTERVIEW_NOT_FOUND', '这篇底稿还没有采访记录')
      }
      if (!session.messages.some((message) => message.role === 'user')) {
        throw new MediaStationError(400, 'INTERVIEW_EMPTY', '还没有可成稿的采访内容')
      }
      const now = this.now()
      const reply = await this.runDraft(article.summary.title, session.messages, signal)
      const body = cleanGeneratedBody(reply.text, article.summary.title)
      if (!body) {
        throw new MediaStationError(502, 'INTERVIEW_EMPTY_DRAFT', '模型没有返回可用的底稿正文')
      }
      const content = mergeDraftDocument(article.content, article.summary.title, body, formatLocalDate(now))
      const updatedArticle = this.articles.saveDraft(slug, content, {
        snapshotLabel: '采访成稿',
        snapshotSource: 'skill',
      })
      const updatedSession: InterviewSession = {
        ...session,
        title: updatedArticle.summary.title,
        status: 'drafted',
        updatedAt: now.toISOString(),
        draftGeneratedAt: now.toISOString(),
      }
      this.writeSession(dirPath, updatedSession)
      return { article: updatedArticle, interview: updatedSession }
    })
  }

  private async runInterviewTurn(
    title: string,
    messages: readonly InterviewMessage[],
    signal?: AbortSignal,
  ): Promise<{ text: string; model: string }> {
    const skill = readSkill(this.getSkillDir())
    const { text, modelLabel } = await this.runText({
      prompt: buildTurnPrompt(skill, title, messages),
      maxTokens: 2048,
      signal,
    })
    return { text, model: modelLabel }
  }

  private async runDraft(
    title: string,
    messages: readonly InterviewMessage[],
    signal?: AbortSignal,
  ): Promise<{ text: string; model: string }> {
    const skillDir = this.getSkillDir()
    const skill = readSkill(skillDir)
    const vaultDir = this.getVaultDir?.()
    const voiceSpec = readVoiceSpec(vaultDir)
    if (vaultDir && voiceSpec === null) {
      throw new MediaStationError(
        503,
        'VOICE_SPEC_MISSING',
        `未找到或无法读取 ${join(vaultDir, '25_Me', 'voice', 'VOICE_SPEC.md')}`,
      )
    }
    const writingConstraints = readWritingConstraints(vaultDir)
    const antiSlop = readAntiSlop(skillDir)
    const { text, modelLabel } = await this.runText({
      prompt: buildDraftPrompt(skill, voiceSpec, writingConstraints, antiSlop, title, messages),
      maxTokens: 8192,
      signal,
    })
    return { text, model: modelLabel }
  }

  private readSession(dirPath: string, slug: string): InterviewSession | null {
    const filePath = join(dirPath, INTERVIEW_FILE)
    if (!existsSync(filePath)) return null
    try {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Record<string, unknown>
      if (typeof parsed.createdAt !== 'string' || typeof parsed.updatedAt !== 'string') {
        throw new Error('invalid session timestamps')
      }
      const status: InterviewStatus = parsed.status === 'drafted' ? 'drafted' : 'open'
      return {
        slug,
        title: typeof parsed.title === 'string' ? parsed.title : slug,
        status,
        createdAt: parsed.createdAt,
        updatedAt: parsed.updatedAt,
        draftGeneratedAt: typeof parsed.draftGeneratedAt === 'string' ? parsed.draftGeneratedAt : null,
        messages: parseMessages(parsed.messages),
      }
    } catch {
      throw new MediaStationError(500, 'INTERVIEW_CORRUPT', `采访记录无法解析：${filePath}`)
    }
  }

  private writeSession(dirPath: string, session: InterviewSession): void {
    const jsonPath = join(dirPath, INTERVIEW_FILE)
    const mdPath = join(dirPath, TRANSCRIPT_FILE)
    const suffix = `${process.pid}.${randomUUID()}`
    const jsonTmp = `${jsonPath}.${suffix}.tmp`
    const mdTmp = `${mdPath}.${suffix}.tmp`
    try {
      writeFileSync(jsonTmp, `${JSON.stringify(session, null, 2)}\n`, 'utf8')
      writeFileSync(mdTmp, renderTranscript(session), 'utf8')
      renameSync(mdTmp, mdPath)
      renameSync(jsonTmp, jsonPath)
    } catch (error) {
      for (const tmpPath of [jsonTmp, mdTmp]) {
        try {
          if (existsSync(tmpPath)) unlinkSync(tmpPath)
        } catch {
        }
      }
      throw error
    }
  }

  private async runExclusive<T>(slug: string, task: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(slug) ?? Promise.resolve()
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const queued = previous.then(() => gate, () => gate)
    this.queues.set(slug, queued)
    try {
      await previous.catch(() => undefined)
      return await task()
    } finally {
      release()
      if (this.queues.get(slug) === queued) {
        this.queues.delete(slug)
      }
    }
  }
}
