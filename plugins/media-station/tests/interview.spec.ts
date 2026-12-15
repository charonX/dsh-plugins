import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ArticleStore } from '../src/host/articles.js'
import { InterviewService } from '../src/host/interview.js'
import type { TextRunner } from '../src/host/llm.js'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'media-station-interview-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function setup(runner: TextRunner) {
  const root = makeTempDir()
  const draftsDir = join(root, 'drafts')
  const skillDir = join(root, 'skills', 'interview-writing')
  mkdirSync(join(skillDir, 'references'), { recursive: true })
  writeFileSync(join(skillDir, 'SKILL.md'), '# interview-writing\n三条底线与工作流。', 'utf8')
  writeFileSync(join(skillDir, 'references', 'interview.md'), '# 采访与实录\n读者视角清单。', 'utf8')
  writeFileSync(join(skillDir, 'references', 'outline.md'), '# 主心骨、叙事和标题\n叙事线。', 'utf8')
  const articles = new ArticleStore({
    getDraftsDir: () => draftsDir,
    getExtraAssetDirs: () => [],
    routePrefix: '/dsh-media-station',
  })
  return { root, draftsDir, skillDir, articles }
}

function makeService(
  articles: ArticleStore,
  runner: TextRunner,
  skillDir: string,
  options?: { vaultDir?: string; now?: () => Date },
): InterviewService {
  return new InterviewService({
    articles,
    runText: runner,
    getSkillDir: () => skillDir,
    getVaultDir: () => options?.vaultDir,
    now: options?.now ?? (() => new Date(2026, 11, 15, 10, 0, 0)),
  })
}

describe('InterviewService', () => {
  it('starts an interview, appends rounds, and persists structured and readable transcripts', async () => {
    const prompts: string[] = []
    const runner: TextRunner = async ({ prompt }) => {
      prompts.push(prompt)
      return { text: `问题 ${prompts.length}`, modelLabel: 'deepseek/deepseek-chat' }
    }
    const { articles, skillDir, draftsDir } = setup(runner)
    const service = makeService(articles, runner, skillDir)

    const started = await service.startNew('我是怎么做独立开发的')
    expect(started.article.summary.kind).toBe('bundle')
    expect(started.interview.title).toBe('我是怎么做独立开发的')
    expect(started.interview.messages.map((m) => m.role)).toEqual(['user', 'assistant'])
    expect(started.interview.messages[0]!.round).toBe(1)
    expect(prompts[0]).toContain('三条底线与工作流')
    expect(prompts[0]).toContain('读者视角清单')
    expect(prompts[0]).toContain('叙事线')
    expect(prompts[0]).toContain('我是怎么做独立开发的')

    const slug = started.interview.slug
    const dirPath = join(draftsDir, slug)
    expect(existsSync(join(dirPath, 'interview.json'))).toBe(true)
    expect(readFileSync(join(dirPath, 'interview.md'), 'utf8')).toContain('## R1')

    const updated = await service.addMessage(slug, '我先写了一个小工具给朋友用')
    expect(updated.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant'])
    expect(updated.messages[2]!.round).toBe(2)
    expect(prompts[1]).toContain('我先写了一个小工具给朋友用')
    expect(prompts[1]).toContain('问题 1')
    expect(readFileSync(join(dirPath, 'interview.md'), 'utf8')).toContain('## R2')

    const reloaded = service.getSession(slug)
    expect(reloaded?.messages.length).toBe(4)
  })

  it('generates a draft from the interview, preserves frontmatter, and snapshots the previous version', async () => {
    const prompts: string[] = []
    const runner: TextRunner = async ({ prompt }) => {
      prompts.push(prompt)
      if (prompt.includes('请输出完整的文章正文')) {
        return {
          text: '```markdown\n---\ntitle: "模型编的标题"\n---\n# 我的采访选题\n\n作者原话第一段。\n\n作者原话第二段。\n```',
          modelLabel: 'deepseek/deepseek-chat',
        }
      }
      return { text: '说说当时具体发生了什么？', modelLabel: 'deepseek/deepseek-chat' }
    }
    const { articles, skillDir, root } = setup(runner)
    const vaultDir = join(root, 'vault')
    mkdirSync(join(vaultDir, '25_Me', 'voice'), { recursive: true })
    writeFileSync(join(vaultDir, '25_Me', 'voice', 'VOICE_SPEC.md'), '# 声音规范\n用中长句，有自嘲。', 'utf8')
    writeFileSync(
      join(vaultDir, 'AGENTS.md'),
      '# Rules\n\n## Writing Constraints\n- 不使用空泛修饰词\n\n## Other\n- 不应进入 prompt 的其他规则',
      'utf8',
    )
    mkdirSync(join(root, 'skills', 'personal-writing', 'references'), { recursive: true })
    writeFileSync(
      join(root, 'skills', 'personal-writing', 'references', 'anti-slop.md'),
      '# 去 AI 腔\n删掉模板过渡与空泛修饰。',
      'utf8',
    )
    const service = makeService(articles, runner, skillDir, { vaultDir })

    const started = await service.startNew('我的采访选题')
    const slug = started.interview.slug
    const dateLine = /^date: .+$/m.exec(started.article.content)?.[0]
    await service.addMessage(slug, '去年我做了个小工具')

    const generated = await service.generateDraft(slug)
    expect(generated.article.content).toContain('title: "我的采访选题"')
    expect(generated.article.content).toContain('status: draft')
    expect(generated.article.content).toContain('updated: 2026-12-15')
    expect(generated.article.content).toContain(dateLine!)
    expect(generated.article.content).toContain('作者原话第一段。')
    expect(generated.article.content).not.toContain('模型编的标题')
    expect(generated.article.content).not.toMatch(/^# 我的采访选题$/m)
    expect(generated.article.snapshots.length).toBe(1)
    expect(generated.article.snapshots[0]!.label).toBe('采访成稿')
    expect(generated.article.snapshots[0]!.source).toBe('skill')
    expect(generated.interview.status).toBe('drafted')
    expect(generated.interview.draftGeneratedAt).toBe(new Date(2026, 11, 15, 10, 0, 0).toISOString())

    const draftPrompt = prompts[2]!
    expect(draftPrompt).toContain('去年我做了个小工具')
    expect(draftPrompt).toContain('用中长句，有自嘲')
    expect(draftPrompt).toContain('interview-writing')
    expect(draftPrompt).toContain('不使用空泛修饰词')
    expect(draftPrompt).not.toContain('不应进入 prompt 的其他规则')
    expect(draftPrompt).toContain('删掉模板过渡与空泛修饰。')
  })

  it('does not persist a partial round when the model call fails', async () => {
    let mode: 'ok' | 'fail' = 'ok'
    const runner: TextRunner = async () => {
      if (mode === 'fail') throw new Error('model offline')
      return { text: '请具体说说？', modelLabel: 'deepseek/deepseek-chat' }
    }
    const { articles, skillDir, draftsDir } = setup(runner)
    const service = makeService(articles, runner, skillDir)
    const started = await service.startNew('失败回滚测试')
    const slug = started.interview.slug
    const before = readFileSync(join(draftsDir, slug, 'interview.json'), 'utf8')

    mode = 'fail'
    await expect(service.addMessage(slug, '这条回答不应该落盘')).rejects.toThrow('model offline')
    expect(readFileSync(join(draftsDir, slug, 'interview.json'), 'utf8')).toBe(before)
    expect(service.getSession(slug)?.messages.length).toBe(2)
  })

  it('rejects missing skill, empty input, missing session, and legacy-only session reads', async () => {
    const runner: TextRunner = async () => ({ text: 'reply', modelLabel: 'deepseek/deepseek-chat' })
    const { articles } = setup(runner)
    const missingSkill = makeService(articles, runner, join(makeTempDir(), 'missing'))
    await expect(missingSkill.startNew('没有 Skill')).rejects.toMatchObject({ code: 'INTERVIEW_SKILL_MISSING' })
    expect(articles.listArticles()).toEqual([])

    const { articles: articles2, skillDir, draftsDir: draftsDir2 } = setup(runner)
    const service = makeService(articles2, runner, skillDir)
    await expect(service.startNew('   ')).rejects.toMatchObject({ code: 'EMPTY_TOPIC' })
    const created = articles2.createArticle('已有文章', '---\ntitle: "已有文章"\n---\n\n正文')
    await expect(service.addMessage(created.summary.slug, '还没开始采访')).rejects.toMatchObject({
      code: 'INTERVIEW_NOT_FOUND',
    })

    writeFileSync(join(draftsDir2, 'legacy.md'), '# 旧稿\n\n正文', 'utf8')
    expect(service.getSession('legacy.md')).toBeNull()

    const started = await service.startForArticle(created.summary.slug, undefined)
    expect(started.interview.messages[0]!.content).toBe('已有文章')
    const again = await service.startForArticle(created.summary.slug, '另一个选题')
    expect(again.interview.messages.length).toBe(2)
  })

  it('serializes concurrent interview writes so both author rounds persist', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let shouldGate = false
    const runner: TextRunner = async () => {
      if (shouldGate) await gate
      return { text: 'reply', modelLabel: 'deepseek/deepseek-chat' }
    }
    const { articles, skillDir, draftsDir } = setup(runner)
    const service = makeService(articles, runner, skillDir)
    const started = await service.startNew('并发测试')
    const slug = started.interview.slug

    shouldGate = true
    const first = service.addMessage(slug, '作者回答一')
    const second = service.addMessage(slug, '作者回答二')
    release()
    await Promise.all([first, second])

    const session = service.getSession(slug)
    expect(session?.messages.length).toBe(6)
    const transcript = readFileSync(join(draftsDir, slug, 'interview.md'), 'utf8')
    expect(transcript).toContain('作者回答一')
    expect(transcript).toContain('作者回答二')
  })

  it('does not migrate a legacy article when the first interview turn fails', async () => {
    const runner: TextRunner = async () => {
      throw new Error('model offline')
    }
    const { articles, skillDir, draftsDir } = setup(runner)
    const service = makeService(articles, runner, skillDir)
    mkdirSync(draftsDir, { recursive: true })
    writeFileSync(join(draftsDir, 'legacy-old.md'), '---\ntitle: "旧稿"\n---\n\n正文', 'utf8')

    await expect(service.startForArticle('legacy-old.md', undefined)).rejects.toThrow('model offline')
    expect(existsSync(join(draftsDir, 'legacy-old.md'))).toBe(true)
    expect(existsSync(join(draftsDir, 'legacy-old'))).toBe(false)
  })

  it('serializes draft generation with a concurrent author message', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let gateDraft = false
    const runner: TextRunner = async ({ prompt }) => {
      if (prompt.includes('请输出完整的文章正文')) {
        if (gateDraft) await gate
        return { text: '成稿正文。', modelLabel: 'deepseek/deepseek-chat' }
      }
      return { text: 'reply', modelLabel: 'deepseek/deepseek-chat' }
    }
    const { articles, skillDir, draftsDir, root } = setup(runner)
    const vaultDir = join(root, 'vault')
    mkdirSync(join(vaultDir, '25_Me', 'voice'), { recursive: true })
    writeFileSync(join(vaultDir, '25_Me', 'voice', 'VOICE_SPEC.md'), '# 声音规范\n用中长句。', 'utf8')
    const service = makeService(articles, runner, skillDir, { vaultDir })
    const started = await service.startNew('并发成稿测试')
    const slug = started.interview.slug

    gateDraft = true
    const draftPromise = service.generateDraft(slug)
    const messagePromise = service.addMessage(slug, '成文期间补充的回答')
    release()
    await Promise.all([draftPromise, messagePromise])

    const session = service.getSession(slug)
    expect(session?.messages.length).toBe(4)
    expect(session?.messages.some((message) => message.content === '成文期间补充的回答')).toBe(true)
    expect(session?.status).toBe('open')
    expect(readFileSync(join(draftsDir, slug, 'draft.md'), 'utf8')).toContain('成稿正文。')
  })

  it('keeps interview.json unchanged when the transcript write fails', async () => {
    const runner: TextRunner = async () => ({ text: 'reply', modelLabel: 'deepseek/deepseek-chat' })
    const { articles, skillDir, draftsDir } = setup(runner)
    const service = makeService(articles, runner, skillDir)
    const started = await service.startNew('写入失败测试')
    const slug = started.interview.slug
    const dirPath = join(draftsDir, slug)
    rmSync(join(dirPath, 'interview.md'))
    mkdirSync(join(dirPath, 'interview.md'))

    await expect(service.addMessage(slug, '这条回答不应进入 JSON')).rejects.toThrow()
    const onDisk = JSON.parse(readFileSync(join(dirPath, 'interview.json'), 'utf8')) as {
      messages: unknown[]
    }
    expect(onDisk.messages.length).toBe(2)
  })

  it('reports corrupt interview state instead of overwriting it', async () => {
    const runner: TextRunner = async () => ({ text: 'reply', modelLabel: 'deepseek/deepseek-chat' })
    const { articles, skillDir, draftsDir } = setup(runner)
    const service = makeService(articles, runner, skillDir)
    const started = await service.startNew('损坏记录测试')
    const slug = started.interview.slug
    writeFileSync(join(draftsDir, slug, 'interview.json'), '{not-json', 'utf8')

    await expect(service.addMessage(slug, '不要覆盖损坏记录')).rejects.toMatchObject({
      code: 'INTERVIEW_CORRUPT',
    })
    expect(readFileSync(join(draftsDir, slug, 'interview.json'), 'utf8')).toBe('{not-json')
  })

  it('fails explicitly when VOICE_SPEC is missing or draft generation fails', async () => {
    let failDraft = false
    const runner: TextRunner = async ({ prompt }) => {
      if (failDraft && prompt.includes('请输出完整的文章正文')) {
        throw new Error('draft offline')
      }
      return { text: 'reply', modelLabel: 'deepseek/deepseek-chat' }
    }
    const { articles, skillDir, draftsDir, root } = setup(runner)
    const vaultDir = join(root, 'vault')
    mkdirSync(vaultDir, { recursive: true })
    const service = makeService(articles, runner, skillDir, { vaultDir })
    const started = await service.startNew('缺声音规范')
    const slug = started.interview.slug
    const before = readFileSync(join(draftsDir, slug, 'draft.md'), 'utf8')

    await expect(service.generateDraft(slug)).rejects.toMatchObject({ code: 'VOICE_SPEC_MISSING' })
    expect(service.getSession(slug)?.status).toBe('open')
    expect(readFileSync(join(draftsDir, slug, 'draft.md'), 'utf8')).toBe(before)

    mkdirSync(join(vaultDir, '25_Me', 'voice'), { recursive: true })
    writeFileSync(join(vaultDir, '25_Me', 'voice', 'VOICE_SPEC.md'), '# 声音规范\n用中长句。', 'utf8')
    failDraft = true
    await expect(service.generateDraft(slug)).rejects.toThrow('draft offline')
    expect(service.getSession(slug)?.status).toBe('open')
    expect(readFileSync(join(draftsDir, slug, 'draft.md'), 'utf8')).toBe(before)
  })
})
