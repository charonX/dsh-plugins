import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseStylePack } from '../src/shared/styles.js'
import { findChromiumExecutable } from '../src/styles/browserPath.js'
import { applyThemeToCardHtml, renderCards } from '../src/styles/cardsRender.js'
import { validateCards } from '../src/styles/cardsValidate.js'
import { lintStylesDir } from '../src/styles/styleLint.js'
import { StyleStore } from '../src/styles/styleStore.js'
import { validateWechatHtml } from '../src/styles/wechatValidate.js'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'media-station-styles-'))
  tempDirs.push(dir)
  return dir
}

function makeValidStyleJson(id = 'editorial-ink'): Record<string, unknown> {
  return {
    schemaVersion: 1,
    id,
    name: '暖纸杂志',
    description: '克制的纸感杂志风格',
    family: 'editorial',
    appearance: 'light',
    tags: {
      designTechnique: ['纸感衬底', '刊头编号'],
      styleFeature: ['克制', '人文'],
      scenes: ['深度随笔', '产品复盘'],
    },
    defaultPalette: 'ink-classic',
    palettes: [
      {
        id: 'ink-classic',
        name: '墨水经典',
        appearance: 'light',
        tokens: {
          paper: '#f5f2eb',
          surface: '#ece7dc',
          ink: '#141413',
          textBody: '#2b2925',
          textSecondary: '#5a554c',
          textMuted: '#787266',
          line: '#d8d1c3',
          lineStrong: '#141413',
          lineSubtle: '#e8e2d6',
          accent: '#2e5e4e',
          accentSoft: '#e3efe9',
          accentInk: '#234a3d',
          accentDisplay: '#2e5e4e',
          accentOn: '#f5f2eb',
          highlight: '#f5e3a3',
          decoration: '#8f7650',
          underline: '#b7d8c9',
        },
        wechatUnderlineCss: 'border-bottom:2px solid #b7d8c9;font-weight:600;',
      },
      {
        id: 'forest-ink',
        name: '森林墨',
        appearance: 'light',
        tokens: {
          paper: '#f2f5f0',
          surface: '#e4ebe0',
          ink: '#142218',
          textBody: '#243529',
          textSecondary: '#4a5f50',
          textMuted: '#687d6d',
          line: '#cbd6c6',
          lineStrong: '#142218',
          lineSubtle: '#e2eadf',
          accent: '#1f5c3e',
          accentSoft: '#dceee4',
          accentInk: '#174730',
          accentDisplay: '#1f5c3e',
          accentOn: '#f2f5f0',
          highlight: '#f0e29a',
          decoration: '#6c8559',
          underline: '#a7d7bc',
        },
        wechatUnderlineCss: 'border-bottom:2px solid #a7d7bc;font-weight:600;',
      },
    ],
    typography: {
      fontPreference: 'source-hans-serif',
      displayStack: "'Songti SC', Georgia, serif",
      bodyStack: "'PingFang SC', sans-serif",
      monoStack: 'Menlo, monospace',
      displayWeight: 500,
      bodyWeight: 400,
      metaWeight: 500,
      baseFontSizePx: 15,
      lineHeight: 1.85,
      letterSpacing: '0.03em',
      italicPolicy: 'latin-only',
      minFontSizes: {
        body: 24,
        lead: 26,
        caption: 18,
        meta: 18,
      },
    },
    geometry: {
      radiusPreference: 'none',
      shadowPreference: 'none',
      density: 'airy',
      wechatMaxWidthPx: 677,
    },
    atmosphere: {
      kind: 'paper-grain',
      grainOpacity: 0.06,
      washCss: '',
    },
    brandDerivation: {
      maxChroma: 0.12,
      minContrastWcag: 4.5,
      minContrastApca: 60,
    },
    rules: ['主色仅作锚点'],
    antiPatterns: ['禁止大面积渐变'],
    source: {
      kind: 'original',
      references: [],
      notes: 'test',
    },
    targets: {
      wechat: {
        enabled: true,
        componentsFile: 'targets/wechat/components.md',
        previewFile: 'targets/wechat/preview.html',
        maxHeadingPx: 24,
        requireSpanLeaf: true,
      },
      cards: {
        enabled: true,
        templateFile: 'targets/cards/template.html',
        recipesFile: 'targets/cards/recipes.md',
        previewFile: 'targets/cards/preview.png',
        boards: ['xhs', 'wide', 'square'],
        validation: {
          maxDisplayWeight: 600,
          minFillRatio: 0.75,
          maxBlankBandPx: 216,
        },
      },
    },
  }
}

function createSampleStyleDir(vaultRoot: string, id = 'editorial-ink'): string {
  const styleDir = join(vaultRoot, '99_System', 'Styles', id)
  mkdirSync(join(styleDir, 'targets', 'wechat'), { recursive: true })
  mkdirSync(join(styleDir, 'targets', 'cards'), { recursive: true })
  writeFileSync(join(styleDir, 'style.json'), JSON.stringify(makeValidStyleJson(id), null, 2), 'utf8')
  writeFileSync(
    join(styleDir, 'targets', 'wechat', 'components.md'),
    [
      '# Components',
      '',
      '```html',
      '<section style="max-width:677px;margin:0 auto;color:#2b2925;">',
      '  <p style="font-size:15px;line-height:1.85;color:#2b2925;"><span leaf="">示例正文，规范标点。</span></p>',
      '</section>',
      '```',
    ].join('\n'),
    'utf8',
  )
  writeFileSync(
    join(styleDir, 'targets', 'wechat', 'preview.html'),
    '<section style="max-width:677px;margin:0 auto;"><p style="font-size:15px;color:#2b2925;"><span leaf="">预览正文。</span></p></section>',
    'utf8',
  )
  writeFileSync(
    join(styleDir, 'targets', 'cards', 'template.html'),
    '<!doctype html><html lang="zh-CN" data-theme="ink-classic"><head><style>.poster.xhs{width:1080px;height:1440px;}.poster.wide{width:2100px;height:900px;}.poster.square{width:1080px;height:1080px;}</style></head><body><!-- POSTERS_HERE --></body></html>',
    'utf8',
  )
  writeFileSync(join(styleDir, 'targets', 'cards', 'recipes.md'), '# Recipes\n\n- M01 Cover\n', 'utf8')
  writeFileSync(join(styleDir, 'targets', 'cards', 'preview.png'), Buffer.from([137, 80, 78, 71]))
  return styleDir
}

function buildTestCardHtml(options: { overflow?: boolean; sparse?: boolean } = {}): string {
  const fillerBody = options.overflow
    ? '<p style="font-size:42px;line-height:1.5;margin:0;">'.concat('超出画布的高度内容。'.repeat(80), '</p>')
    : options.sparse
      ? '<p style="font-size:32px;margin:0;">只有上面一行</p>'
      : [
          '<div style="display:flex;flex-direction:column;justify-content:space-between;height:100%;">',
          '  <div>',
          '    <div class="meta" style="font-size:20px;font-weight:500;color:var(--accent-ink);margin-bottom:20px;">ISSUE 01</div>',
          '    <h1 class="h-xl" style="font-size:76px;font-weight:400;line-height:1.15;margin:0 0 36px 0;">把写作变成系统</h1>',
          '    <p class="body" style="font-size:30px;line-height:1.7;margin:0 0 28px 0;">好的风格系统不绑定单一媒介，公众号长文与社交卡片共享同一套色彩、字体和密度原则。</p>',
          '    <div style="height:420px;background:var(--surface);border:1px solid var(--line);padding:32px;box-sizing:border-box;">',
          '      <p class="lead" style="font-size:28px;line-height:1.6;margin:0;">第一部分：设计语言先行，渲染引擎分开。</p>',
          '    </div>',
          '  </div>',
          '  <div class="foot" style="font-size:18px;color:var(--muted);padding-top:24px;border-top:1px solid var(--line);">01 / 04 · TEST DECK</div>',
          '</div>',
        ].join('\n')

  return `<!doctype html>
<html lang="zh-CN" data-theme="ink-classic">
<head>
  <meta charset="utf-8">
  <style>
    :root {
      --paper: #f5f2eb;
      --surface: #ece7dc;
      --ink: #141413;
      --text-body: #2b2925;
      --muted: #787266;
      --line: #d8d1c3;
      --accent: #2e5e4e;
      --accent-ink: #234a3d;
    }
    html[data-theme="forest-ink"] {
      --paper: #f2f5f0;
      --surface: #e4ebe0;
      --accent: #1f5c3e;
      --accent-ink: #174730;
    }
    * { box-sizing: border-box; }
    body { margin: 0; background: #ccc; font-family: -apple-system, 'PingFang SC', sans-serif; }
    .poster {
      background: var(--paper);
      color: var(--ink);
      overflow: hidden;
      padding: 84px;
      display: flex;
      flex-direction: column;
    }
    .poster.xhs { width: 1080px; height: 1440px; }
    .poster.wide { width: 2100px; height: 900px; }
    .poster.square { width: 1080px; height: 1080px; }
    .pair-preview { display: flex; gap: 24px; padding: 24px; background: #eee; width: max-content; }
  </style>
</head>
<body>
  <section id="xhs-01-cover" class="poster xhs">
    ${fillerBody}
  </section>
  <section id="wechat-21x9-cover" class="poster wide">
    <div style="display:flex;flex-direction:column;justify-content:space-between;height:100%;">
      <div>
        <div class="meta" style="font-size:22px;margin-bottom:24px;color:var(--accent-ink);">WEEKLY ESSAY</div>
        <h1 class="h-xl" style="font-size:84px;font-weight:400;margin:0 0 32px 0;">跨媒介设计语言</h1>
        <p class="body" style="font-size:32px;margin:0;">一次萃取，多平台复用。</p>
      </div>
      <div class="foot" style="font-size:20px;color:var(--muted);">CHARON STUDIO</div>
    </div>
  </section>
  <section id="wechat-1x1-cover" class="poster square">
    <div style="display:flex;flex-direction:column;justify-content:space-between;height:100%;">
      <div class="meta" style="font-size:20px;color:var(--accent-ink);">CARD</div>
      <h1 class="h-xl" style="font-size:96px;font-weight:400;text-align:center;margin:0;">设计语言</h1>
      <div class="foot" style="font-size:18px;color:var(--muted);text-align:center;">01</div>
    </div>
  </section>
  <div class="pair-preview">
    <section class="poster wide" style="transform:scale(0.5);transform-origin:top left;"></section>
    <section class="poster square" style="transform:scale(0.5);transform-origin:top left;"></section>
  </div>
</body>
</html>`
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('style schema and store', () => {
  it('validates complete style.json schema and rejects missing fields', () => {
    const valid = parseStylePack(makeValidStyleJson())
    expect(valid.ok).toBe(true)

    const broken = makeValidStyleJson()
    delete broken.defaultPalette
    const invalid = parseStylePack(broken)
    expect(invalid.ok).toBe(false)
    if (!invalid.ok) {
      expect(invalid.errors.some((e) => e.includes('defaultPalette'))).toBe(true)
    }
  })

  it('scans 99_System/Styles dynamically', () => {
    const vault = makeTempDir()
    createSampleStyleDir(vault, 'editorial-ink')
    createSampleStyleDir(vault, 'swiss-grid')
    const store = new StyleStore(() => vault, '/dsh-media-station')
    const list = store.listStyles()
    expect(list.map((s) => s.id)).toEqual(['editorial-ink', 'swiss-grid'])
    expect(list[0]?.hasWechat).toBe(true)
    expect(list[0]?.hasCards).toBe(true)
  })
})

describe('wechat validator', () => {
  it('passes valid wechat section html and flags forbidden tags, missing leaf, and half-width punct', () => {
    const good = '<section style="max-width:677px;margin:0 auto;"><p style="font-size:15px;"><span leaf="">你好，世界。</span></p></section>'
    const goodRes = validateWechatHtml(good)
    expect(goodRes.ok).toBe(true)
    expect(goodRes.errors).toBe(0)
    expect(goodRes.warnings).toBe(0)

    const bad = '<style>.a{}</style><div><p style="font-size:15px;">漏了leaf,半角</p></div>'
    const badRes = validateWechatHtml(bad)
    expect(badRes.ok).toBe(false)
    expect(badRes.errors).toBeGreaterThan(0)
    expect(badRes.warnings).toBeGreaterThan(0)
  })
})

describe('style-lint', () => {
  it('passes valid styles and fails on invalid wechat component rules', () => {
    const vault = makeTempDir()
    createSampleStyleDir(vault, 'editorial-ink')
    const okRes = lintStylesDir(vault)
    expect(okRes.ok).toBe(true)

    const badStyleDir = createSampleStyleDir(vault, 'bad-style')
    writeFileSync(
      join(badStyleDir, 'targets', 'wechat', 'components.md'),
      '```html\n<style>.x{}</style><div><p>no leaf</p></div>\n```',
      'utf8',
    )
    const badRes = lintStylesDir(vault)
    expect(badRes.ok).toBe(false)
    expect(badRes.styles.find((s) => s.id === 'bad-style')?.errors.length).toBeGreaterThan(0)

    const escapeDir = createSampleStyleDir(vault, 'escape-style')
    const escapeJson = makeValidStyleJson('escape-style') as Record<string, any>
    escapeJson.targets.wechat.componentsFile = '../../../secret.md'
    escapeJson.targets.cards.previewFile = '../../../secret.png'
    writeFileSync(join(escapeDir, 'style.json'), JSON.stringify(escapeJson, null, 2), 'utf8')
    const escapeRes = lintStylesDir(vault)
    expect(escapeRes.styles.find((s) => s.id === 'escape-style')?.ok).toBe(false)

    const store = new StyleStore(() => vault, '/dsh-media-station')
    const mismatchDir = createSampleStyleDir(vault, 'dir-name')
    const mismatchJson = makeValidStyleJson('different-id')
    writeFileSync(join(mismatchDir, 'style.json'), JSON.stringify(mismatchJson, null, 2), 'utf8')
    expect(() => store.getStylePack('dir-name')).toThrow(/does not match/)
  })

  it('allows escaped code blocks in wechatValidate and blocks CSS/HTML token injection', () => {
    const codeHtml =
      '<section><p><span leaf="">示例：</span></p><pre style="font-family:monospace;"><code>&lt;span class="btn" id="x" style="display:grid;position:fixed;"&gt;code&lt;/span&gt;</code></pre></section>'
    const codeRes = validateWechatHtml(codeHtml)
    expect(codeRes.ok).toBe(true)
    expect(codeRes.errors).toBe(0)

    const xssStyle = makeValidStyleJson('xss-style') as Record<string, any>
    xssStyle.palettes[0].tokens.paper = '#fff}</style><script>alert(1)</script>'
    expect(parseStylePack(xssStyle).ok).toBe(false)

    const disabledTargets = makeValidStyleJson('disabled-style') as Record<string, any>
    disabledTargets.targets.wechat.enabled = false
    disabledTargets.targets.cards.enabled = false
    expect(parseStylePack(disabledTargets).ok).toBe(false)

    expect(() =>
      applyThemeToCardHtml('<html><head></head><body></body></html>', 'bad"><script>1</script>'),
    ).toThrow(/Unsafe theme id/)

    const parsedValid = parseStylePack(makeValidStyleJson('valid-style'))
    expect(parsedValid.ok).toBe(true)
    if (parsedValid.ok) {
      expect(() =>
        applyThemeToCardHtml('<html><head></head><body></body></html>', 'nonexistent-palette', parsedValid.value),
      ).toThrow(/not found/)
    }
  })
})

const hasBrowser = findChromiumExecutable() !== null

describe.skipIf(!hasBrowser)('cards render and validate via local chromium', () => {
  it('renders exact PNG dimensions and supports zero-LLM theme switching', async () => {
    const dir = makeTempDir()
    writeFileSync(join(dir, 'index.html'), buildTestCardHtml(), 'utf8')

    const first = await renderCards({ targetPath: dir })
    expect(first.ok).toBe(true)
    expect(first.images.map((i) => [i.id, i.width, i.height])).toEqual([
      ['xhs-01-cover', 1080, 1440],
      ['wechat-21x9-cover', 2100, 900],
      ['wechat-1x1-cover', 1080, 1080],
    ])
    expect(first.pairPreviewPath).toContain('wechat-cover-pair-preview.png')

    const hashBefore = createHash('sha256')
      .update(readFileSync(join(dir, 'output', 'xhs-01-cover.png')))
      .digest('hex')

    const rethemed = await renderCards({ targetPath: dir, theme: 'forest-ink', updateHtml: true })
    expect(rethemed.ok).toBe(true)
    const hashAfter = createHash('sha256')
      .update(readFileSync(join(dir, 'output', 'xhs-01-cover.png')))
      .digest('hex')
    expect(hashAfter).not.toBe(hashBefore)
    expect(readFileSync(join(dir, 'index.html'), 'utf8')).toContain('data-theme="forest-ink"')
  }, 30_000)

  it('validates clean decks and catches R1 overflow and R5 under-fill', async () => {
    const goodDir = makeTempDir()
    writeFileSync(join(goodDir, 'index.html'), buildTestCardHtml(), 'utf8')
    const goodRes = await validateCards({ targetPath: goodDir })
    expect(goodRes.ok).toBe(true)

    const overflowDir = makeTempDir()
    writeFileSync(join(overflowDir, 'index.html'), buildTestCardHtml({ overflow: true }), 'utf8')
    const overflowRes = await validateCards({ targetPath: overflowDir })
    expect(overflowRes.ok).toBe(false)
    expect(overflowRes.findings.some((f) => f.rule === 'R1')).toBe(true)

    const sparseDir = makeTempDir()
    writeFileSync(join(sparseDir, 'index.html'), buildTestCardHtml({ sparse: true }), 'utf8')
    const sparseRes = await validateCards({ targetPath: sparseDir })
    expect(sparseRes.ok).toBe(false)
    expect(sparseRes.findings.some((f) => f.rule === 'R5')).toBe(true)
  }, 30_000)

  it('blocks poster id path traversal, reports empty poster decks, and prunes stale PNGs', async () => {
    const travDir = makeTempDir()
    writeFileSync(
      join(travDir, 'index.html'),
      '<!doctype html><html><head><style>.poster.xhs{width:1080px;height:1440px;}</style></head><body><section id="../../escaped-pwn" class="poster xhs"><p>x</p></section></body></html>',
      'utf8',
    )
    await expect(renderCards({ targetPath: travDir })).rejects.toThrow(/Unsafe poster id/)
    expect(existsSync(join(travDir, 'escaped-pwn.png'))).toBe(false)

    const emptyDir = makeTempDir()
    writeFileSync(join(emptyDir, 'index.html'), '<!doctype html><html><body><p>no posters</p></body></html>', 'utf8')
    const emptyRes = await renderCards({ targetPath: emptyDir })
    expect(emptyRes.ok).toBe(false)
    expect(emptyRes.problems.length).toBeGreaterThan(0)

    const staleDir = makeTempDir()
    mkdirSync(join(staleDir, 'output'), { recursive: true })
    writeFileSync(join(staleDir, 'output', 'stale-card.png'), Buffer.from([137, 80, 78, 71]))
    writeFileSync(join(staleDir, 'index.html'), buildTestCardHtml(), 'utf8')
    const fullRes = await renderCards({ targetPath: staleDir })
    expect(fullRes.ok).toBe(true)
    expect(existsSync(join(staleDir, 'output', 'stale-card.png'))).toBe(false)
  }, 30_000)
})
