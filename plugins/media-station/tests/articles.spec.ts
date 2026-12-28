import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ArticleStore } from '../src/host/articles.js'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'media-station-articles-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('ArticleStore', () => {
  it('creates bundle articles, persists platforms/wechat.html without overwriting on draft edits, and rolls back safely', () => {
    const root = makeTempDir()
    const store = new ArticleStore({
      getDraftsDir: () => root,
      getExtraAssetDirs: () => [],
      routePrefix: '/dsh-media-station',
    })

    const created = store.createArticle('我的第一篇文章', '# 我的第一篇文章\n\n第一版正文。')
    expect(created.summary.kind).toBe('bundle')
    expect(created.summary.title).toBe('我的第一篇文章')
    expect(created.platforms.wechatHtml).toBe('')

    store.savePlatformOutput(
      created.summary.slug,
      'wechat',
      '<section><p><span leaf="">精排公众号正文。</span></p></section>',
      { styleId: 'editorial-ink', paletteId: 'ink-classic' },
    )

    const edited = store.saveDraft(created.summary.slug, '# 我的第一篇文章\n\n第二版正文。', {
      snapshotLabel: '选区改写前',
      snapshotSource: 'selection-rewrite',
    })
    expect(edited.snapshots.length).toBe(1)
    expect(edited.snapshots[0]!.content).toContain('第一版正文')
    expect(edited.content).toContain('第二版正文')
    expect(edited.platforms.wechatHtml).toContain('精排公众号正文')
    expect(edited.platforms.wechatMeta?.styleId).toBe('editorial-ink')
    expect(edited.platforms.wechatMeta?.paletteId).toBe('ink-classic')

    const rolled = store.rollbackSnapshot(created.summary.slug, edited.snapshots[0]!.id)
    expect(rolled.content).toContain('第一版正文')
    expect(rolled.snapshots.length).toBe(2)
    expect(rolled.platforms.wechatHtml).toContain('精排公众号正文')
  })

  it('lists legacy markdown files and migrates them into article bundles', () => {
    const root = makeTempDir()
    writeFileSync(join(root, '2026-12-01-旧草稿.md'), '---\ntitle: "旧草稿标题"\n---\n\n旧正文内容', 'utf8')
    const store = new ArticleStore({
      getDraftsDir: () => root,
      getExtraAssetDirs: () => [],
      routePrefix: '/dsh-media-station',
    })

    const list = store.listArticles()
    expect(list.length).toBe(1)
    expect(list[0]!.kind).toBe('legacy-file')
    expect(list[0]!.title).toBe('旧草稿标题')

    const migrated = store.migrateLegacyFile('2026-12-01-旧草稿.md')
    expect(migrated.summary.kind).toBe('bundle')
    expect(migrated.summary.slug).toBe('2026-12-01-旧草稿')
    expect(migrated.snapshots.length).toBe(1)
    expect(migrated.content).toContain('旧正文内容')
  })

  it('stores article assets, scans extra asset dirs, and returns migrated slug for legacy files', () => {
    const root = makeTempDir()
    const extraDir = makeTempDir()
    mkdirSync(join(extraDir, 'covers'), { recursive: true })
    writeFileSync(join(extraDir, 'covers', 'wechat-cover.png'), Buffer.from([137, 80, 78, 71]))
    writeFileSync(join(root, 'legacy-post.md'), '# 旧文\n\n内容', 'utf8')

    const store = new ArticleStore({
      getDraftsDir: () => root,
      getExtraAssetDirs: () => [extraDir],
      routePrefix: '/dsh-media-station',
    })

    const saved = store.saveAssetBuffer('legacy-post.md', 'banner.png', Buffer.from([137, 80, 78, 71]))
    expect(saved.asset.source).toBe('article')
    expect(saved.slug).toBe('legacy-post')

    const detail = store.getArticle(saved.slug)
    expect(detail.assets.length).toBe(1)
    expect(detail.extraAssets.length).toBe(1)

    const imported = store.importExtraAsset(saved.slug, detail.extraAssets[0]!.id)
    expect(imported.asset.source).toBe('article')
    expect(store.getArticle(imported.slug).assets.length).toBe(2)
  })

  it('blocks path traversal, non-image extra assets, and symlink escapes', () => {
    const root = makeTempDir()
    const extraDir = makeTempDir()
    const outsideDir = makeTempDir()
    writeFileSync(join(extraDir, 'notes.txt'), 'secret-text', 'utf8')
    writeFileSync(join(outsideDir, 'outside.png'), Buffer.from([137, 80, 78, 71]))
    symlinkSync(join(outsideDir, 'outside.png'), join(extraDir, 'escape.png'))

    const store = new ArticleStore({
      getDraftsDir: () => root,
      getExtraAssetDirs: () => [extraDir],
      routePrefix: '/dsh-media-station',
    })
    expect(() => store.getArticle('../etc/passwd')).toThrow()

    const nonImgId = Buffer.from('0:notes.txt', 'utf8').toString('base64url')
    expect(() => store.resolveExtraAssetPath(nonImgId)).toThrow('Unsupported image extension')

    const symlinkId = Buffer.from('0:escape.png', 'utf8').toString('base64url')
    expect(() => store.resolveExtraAssetPath(symlinkId)).toThrow('symlink')

    const emptyIdxId = Buffer.from(':escape.png', 'utf8').toString('base64url')
    expect(() => store.resolveExtraAssetPath(emptyIdxId)).toThrow('Invalid extra asset root index')
  })

  it('keeps legacy wechat-tuwen content, plan, brief and cards visible through the unified xiaohongshu channel', () => {
    const root = makeTempDir()
    const store = new ArticleStore({
      getDraftsDir: () => root,
      getExtraAssetDirs: () => [],
      routePrefix: '/dsh-media-station',
    })
    const created = store.createArticle('合并小红书与小绿书')
    const slug = created.summary.slug
    const dir = store.getBundleDirectory(slug)!
    writeFileSync(join(dir, 'platforms', 'wechat-tuwen.md'), '旧小绿书正文', 'utf8')
    writeFileSync(join(dir, 'publish-prep.json'), JSON.stringify({
      wechat: { brief: null, plan: null },
      xiaohongshu: { brief: null, plan: null },
      'wechat-tuwen': {
        brief: { audience: '小绿书读者', goal: '记住旧方案', length: '6 张', constraints: '' },
        plan: {
          claim: '旧小绿书方案',
          title: '旧小绿书标题',
          blocks: [{ heading: '封面', detail: '封面内容' }],
          styleId: 'editorial-ink',
          paletteId: 'ink-classic',
          styleReason: '旧方案',
          generatedAt: '2026-12-28T09:00:00.000Z',
          confirmedAt: null,
        },
      },
    }), 'utf8')
    mkdirSync(join(dir, 'cards', 'wechat-tuwen', 'output'), { recursive: true })
    writeFileSync(join(dir, 'cards', 'wechat-tuwen', 'index.html'), '<html></html>', 'utf8')
    writeFileSync(join(dir, 'cards', 'wechat-tuwen', 'meta.json'), JSON.stringify({
      styleId: 'editorial-ink',
      paletteId: 'ink-classic',
      updatedAt: '2026-12-28T09:00:00.000Z',
    }), 'utf8')
    writeFileSync(join(dir, 'cards', 'wechat-tuwen', 'output', '01.png'), Buffer.from([137, 80, 78, 71]))

    const article = store.getArticle(slug)
    expect(article.platforms.xiaohongshu).toBe('旧小绿书正文')
    expect(article.publishPrep.xiaohongshu.brief?.audience).toBe('小绿书读者')
    expect(article.publishPrep.xiaohongshu.plan?.title).toBe('旧小绿书标题')
    expect(article.cards.xiaohongshu.channel).toBe('xiaohongshu')
    expect(article.cards.xiaohongshu.images).toHaveLength(1)
    expect(article.cards.xiaohongshu.images[0]?.url).toContain('/cards/wechat-tuwen/output/01.png')
    expect(article.summary.hasXiaohongshu).toBe(true)
    expect(store.getCardDeckDirectory(slug, 'xiaohongshu')).toContain('/cards/wechat-tuwen')
    expect(store.resolveCardOutputImagePath(slug, 'xiaohongshu', '01.png')).toContain('/cards/wechat-tuwen/output/01.png')

    const confirmed = store.confirmPublishPlan(slug, 'xiaohongshu', {
      styleId: 'swiss-grid',
      paletteId: 'ikb',
    })
    expect(confirmed.publishPrep.xiaohongshu.plan?.confirmedAt).toEqual(expect.any(String))
    expect(confirmed.publishPrep.xiaohongshu.plan?.styleId).toBe('swiss-grid')

    const saved = store.savePlatformOutput(slug, 'wechat-tuwen', '新的统一正文')
    expect(saved.platforms.xiaohongshu).toBe('新的统一正文')
    const withBrief = store.savePublishBrief(slug, 'wechat-tuwen', {
      audience: '新读者',
      goal: '新目标',
      length: '',
      constraints: '',
    })
    expect(withBrief.publishPrep.xiaohongshu.brief?.audience).toBe('新读者')
    const withPlan = store.savePublishPlan(slug, 'wechat-tuwen', {
      claim: '新的统一方案',
      title: '新标题',
      blocks: [{ heading: '封面', detail: '新封面' }],
      styleId: 'swiss-grid',
      paletteId: 'ikb',
      styleReason: '新方案',
    })
    expect(withPlan.publishPrep.xiaohongshu.plan?.claim).toBe('新的统一方案')
  })

  it('does not revive legacy content after the unified channel is explicitly cleared', () => {
    const root = makeTempDir()
    const store = new ArticleStore({
      getDraftsDir: () => root,
      getExtraAssetDirs: () => [],
      routePrefix: '/dsh-media-station',
    })
    const created = store.createArticle('清空统一渠道')
    const slug = created.summary.slug
    const dir = store.getBundleDirectory(slug)!
    writeFileSync(join(dir, 'platforms', 'wechat-tuwen.md'), '旧小绿书正文', 'utf8')
    writeFileSync(join(dir, 'publish-prep.json'), JSON.stringify({
      wechat: { brief: null, plan: null },
      xiaohongshu: { brief: null, plan: null },
      'wechat-tuwen': {
        brief: { audience: '旧读者', goal: '旧目标', length: '', constraints: '' },
        plan: {
          claim: '旧方案',
          title: '旧标题',
          blocks: [{ heading: '封面', detail: '旧封面' }],
          styleId: 'editorial-ink',
          paletteId: 'ink-classic',
          styleReason: '旧理由',
          generatedAt: '2026-12-28T09:00:00.000Z',
          confirmedAt: null,
        },
      },
    }), 'utf8')

    expect(store.getArticle(slug).platforms.xiaohongshu).toBe('旧小绿书正文')
    expect(store.getArticle(slug).publishPrep.xiaohongshu.brief?.audience).toBe('旧读者')

    const clearedText = store.savePlatformOutput(slug, 'xiaohongshu', '')
    expect(clearedText.platforms.xiaohongshu).toBe('')
    expect(clearedText.platforms.wechatTuwen).toBe('旧小绿书正文')

    const clearedBrief = store.savePublishBrief(slug, 'xiaohongshu', {
      audience: '',
      goal: '',
      length: '',
      constraints: '',
    })
    expect(clearedBrief.publishPrep.xiaohongshu.brief).toBeNull()
    expect(clearedBrief.publishPrep.xiaohongshu.plan?.claim).toBe('旧方案')

    const reread = new ArticleStore({
      getDraftsDir: () => root,
      getExtraAssetDirs: () => [],
      routePrefix: '/dsh-media-station',
    }).getArticle(slug)
    expect(reread.platforms.xiaohongshu).toBe('')
    expect(reread.publishPrep.xiaohongshu.brief).toBeNull()
    expect(reread.publishPrep.xiaohongshu.plan?.claim).toBe('旧方案')
    expect(reread.platforms.wechatTuwen).toBe('旧小绿书正文')
  })

  it('stores the publish brief, plan and confirmation per channel', () => {
    const root = makeTempDir()
    const store = new ArticleStore({
      getDraftsDir: () => root,
      getExtraAssetDirs: () => [],
      routePrefix: '/dsh-media-station',
    })
    const created = store.createArticle('先澄清再生成')
    const slug = created.summary.slug
    expect(created.publishPrep.wechat).toEqual({ brief: null, plan: null })

    const withBrief = store.savePublishBrief(slug, 'wechat', {
      audience: '被 AI 一键生成折磨过的创作者',
      goal: '记住先问再写',
      length: '约 1200 字',
      constraints: '保留出处',
    })
    expect(withBrief.publishPrep.wechat.brief?.audience).toContain('创作者')
    expect(withBrief.publishPrep.xiaohongshu.brief).toBeNull()

    expect(() => store.confirmPublishPlan(slug, 'wechat')).toThrow()
    const withPlan = store.savePublishPlan(slug, 'wechat', {
      claim: '先问再写',
      title: '让 AI 反过来问我',
      blocks: [{ heading: '开场', detail: '一键生成像会议纪要' }],
      styleId: 'editorial-ink',
      paletteId: 'ink-classic',
      styleReason: '深度随笔',
    })
    expect(withPlan.publishPrep.wechat.plan?.confirmedAt).toBeNull()

    const confirmed = store.confirmPublishPlan(slug, 'wechat', {
      styleId: 'swiss-grid',
      paletteId: 'ikb',
    })
    expect(confirmed.publishPrep.wechat.plan?.styleId).toBe('swiss-grid')
    expect(confirmed.publishPrep.wechat.plan?.paletteId).toBe('ikb')
    expect(confirmed.publishPrep.wechat.plan?.confirmedAt).toEqual(expect.any(String))
    expect(confirmed.publishPrep['wechat-tuwen']).toEqual({ brief: null, plan: null })

    const invalidated = store.savePublishBrief(slug, 'wechat', {
      audience: '换了一批读者',
      goal: '记住先问再写',
      length: '约 1200 字',
      constraints: '保留出处',
    })
    expect(invalidated.publishPrep.wechat.plan?.confirmedAt).toBeNull()

    const reread = new ArticleStore({
      getDraftsDir: () => root,
      getExtraAssetDirs: () => [],
      routePrefix: '/dsh-media-station',
    }).getArticle(slug)
    expect(reread.publishPrep.wechat.plan?.claim).toBe('先问再写')
    expect(reread.publishPrep.wechat.plan?.confirmedAt).toBeNull()
  })
})
