import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { MediaStationError } from '../host/errors.js'
import {
  buildPaletteCssVariables,
  CARD_BOARD_DIMENSIONS,
  findStylePalette,
  isSafeStyleIdentifier,
  type CardBoardId,
  type StylePack,
  type StylePalette,
} from '../shared/styles.js'
import { findChromiumExecutable } from './browserPath.js'

const SAFE_POSTER_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/

function assertSafePosterId(posterId: string): string {
  if (!SAFE_POSTER_ID_RE.test(posterId) || posterId.includes('..') || posterId.includes('/') || posterId.includes('\\')) {
    throw new MediaStationError(400, 'INVALID_POSTER_ID', `Unsafe poster id "${posterId}"`)
  }
  return posterId
}

function assertOutFileInside(outDir: string, outPath: string): string {
  const rel = relative(resolve(outDir), resolve(outPath))
  if (rel === '' || rel.startsWith('..') || rel.includes('../') || rel.includes('..\\')) {
    throw new MediaStationError(400, 'INVALID_OUTPUT_PATH', `Output path escapes output directory: ${outPath}`)
  }
  return outPath
}

export interface RenderedCardImage {
  readonly id: string
  readonly board: CardBoardId | 'unknown'
  readonly fileName: string
  readonly path: string
  readonly width: number
  readonly height: number
}

export interface RenderCardsOptions {
  readonly targetPath: string
  readonly outDir?: string
  readonly only?: readonly string[]
  readonly theme?: string
  readonly stylePack?: StylePack
  readonly updateHtml?: boolean
}

export interface RenderCardsResult {
  readonly ok: boolean
  readonly htmlPath: string
  readonly outDir: string
  readonly themeApplied: string | null
  readonly images: readonly RenderedCardImage[]
  readonly pairPreviewPath: string | null
  readonly problems: readonly string[]
}

export function isCardBoardId(value: string): value is CardBoardId {
  return value === 'xhs' || value === 'wide' || value === 'square'
}

export function resolveHtmlAndDir(targetPath: string): { htmlPath: string; dir: string } {
  const abs = resolve(targetPath)
  if (!existsSync(abs)) {
    throw new MediaStationError(404, 'CARDS_HTML_NOT_FOUND', `Target not found: ${abs}`)
  }
  const htmlPath = statSync(abs).isDirectory() ? join(abs, 'index.html') : abs
  if (!existsSync(htmlPath) || !statSync(htmlPath).isFile()) {
    throw new MediaStationError(404, 'CARDS_HTML_NOT_FOUND', `index.html not found at ${htmlPath}`)
  }
  return { htmlPath, dir: dirname(htmlPath) }
}

export function applyThemeToCardHtml(
  html: string,
  themeId: string,
  stylePack?: StylePack,
): { html: string; appliedTheme: string } {
  const trimmedTheme = themeId.trim()
  if (!isSafeStyleIdentifier(trimmedTheme)) {
    throw new MediaStationError(400, 'INVALID_THEME_ID', `Unsafe theme id "${themeId}"`)
  }

  let palette: StylePalette | null = null
  if (stylePack) {
    palette = findStylePalette(stylePack, trimmedTheme)
    if (!palette) {
      throw new MediaStationError(400, 'PALETTE_NOT_FOUND', `Palette "${trimmedTheme}" not found in style "${stylePack.id}"`)
    }
  }
  const effectiveTheme = palette?.id ?? trimmedTheme
  let nextHtml = html

  if (/<html\b[^>]*\bdata-theme\s*=\s*["'][^"']*["']/i.test(nextHtml)) {
    nextHtml = nextHtml.replace(
      /(<html\b[^>]*\bdata-theme\s*=\s*["'])[^"']*(["'])/i,
      `$1${effectiveTheme}$2`,
    )
  } else {
    nextHtml = nextHtml.replace(/<html\b/i, `<html data-theme="${effectiveTheme}"`)
  }

  if (palette) {
    const vars = buildPaletteCssVariables(palette)
    if (/[<>{}`\r\n]/.test(vars)) {
      throw new MediaStationError(400, 'UNSAFE_PALETTE_TOKENS', `Palette "${palette.id}" contains unsafe CSS characters`)
    }
    const block = `<!-- MS:THEME-OVERRIDE:START -->\n<style id="ms-theme-override">:root,[data-theme="${palette.id}"]{${vars}}</style>\n<!-- MS:THEME-OVERRIDE:END -->`
    const overrideRe = /<!-- MS:THEME-OVERRIDE:START -->[\s\S]*?<!-- MS:THEME-OVERRIDE:END -->/
    if (overrideRe.test(nextHtml)) {
      nextHtml = nextHtml.replace(overrideRe, block)
    } else if (/<\/head>/i.test(nextHtml)) {
      nextHtml = nextHtml.replace(/<\/head>/i, `${block}\n</head>`)
    }
  }

  return { html: nextHtml, appliedTheme: effectiveTheme }
}

export async function renderCards(options: RenderCardsOptions): Promise<RenderCardsResult> {
  const executablePath = findChromiumExecutable()
  if (!executablePath) {
    throw new MediaStationError(
      503,
      'CHROMIUM_NOT_FOUND',
      'Local Chromium executable not found. Set MEDIA_STATION_CHROMIUM_PATH or PLAYWRIGHT_EXECUTABLE_PATH.',
    )
  }

  const { htmlPath, dir } = resolveHtmlAndDir(options.targetPath)
  const outDir = resolve(dir, options.outDir ?? 'output')
  const onlySet = new Set((options.only ?? []).map((s) => s.trim()).filter(Boolean))

  let html = readFileSync(htmlPath, 'utf8')
  let appliedTheme: string | null = null
  if (options.theme && options.theme.trim() !== '') {
    const themed = applyThemeToCardHtml(html, options.theme.trim(), options.stylePack)
    html = themed.html
    appliedTheme = themed.appliedTheme
    if (options.updateHtml) {
      writeFileSync(htmlPath, html, 'utf8')
    }
  }

  const tempHtml = join(dir, `.ms-render-${process.pid}-${Date.now()}.html`)
  writeFileSync(tempHtml, html, 'utf8')
  mkdirSync(outDir, { recursive: true })

  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
  })

  try {
    const page = await browser.newPage({ viewport: { width: 2400, height: 1600 }, deviceScaleFactor: 1 })
    await page.goto(pathToFileURL(tempHtml).href, { waitUntil: 'networkidle' })
    await page.evaluate(`(async () => { await document.fonts.ready })()`)
    await page.waitForTimeout(300)

    const neededWidth = await page.evaluate<number>(`Math.ceil(document.documentElement.scrollWidth)`)
    if (neededWidth > 2400) {
      await page.setViewportSize({ width: neededWidth, height: 1600 })
      await page.waitForTimeout(150)
    }

    const posterMeta = await page.evaluate<Array<{ id: string; board: string }>>(`
      [...document.querySelectorAll('.poster')]
        .filter((el) => !el.closest('.pair-preview'))
        .map((el, index) => ({
          id: el.id || 'poster-' + (index + 1),
          board: ['xhs', 'wide', 'square'].find((cls) => el.classList.contains(cls)) || 'unknown',
        }))
    `)

    const allPosters = await page.$$('.poster')
    const outsidePosters: typeof allPosters = []
    for (const handle of allPosters) {
      const insidePair = await handle.evaluate((el) => Boolean((el as { closest: (s: string) => unknown }).closest('.pair-preview')))
      if (!insidePair) outsidePosters.push(handle)
    }

    const images: RenderedCardImage[] = []
    const problems: string[] = []

    if (onlySet.size === 0 && existsSync(outDir)) {
      for (const existing of readdirSync(outDir, { withFileTypes: true })) {
        if (existing.isFile() && existing.name.toLowerCase().endsWith('.png')) {
          rmSync(join(outDir, existing.name), { force: true })
        }
      }
    }

    if (outsidePosters.length === 0) {
      problems.push('No matching .poster elements found in HTML')
    }

    for (let i = 0; i < outsidePosters.length; i += 1) {
      const handle = outsidePosters[i]!
      const meta = posterMeta[i]!
      if (onlySet.size > 0 && !onlySet.has(meta.id)) continue

      const safePosterId = assertSafePosterId(meta.id)
      const box = await handle.boundingBox()
      if (!box) {
        problems.push(`${safePosterId}: unable to measure boundingBox`)
        continue
      }
      const fileName = `${safePosterId}.png`
      const outPath = assertOutFileInside(outDir, join(outDir, fileName))
      await handle.screenshot({ path: outPath })

      const width = Math.round(box.width)
      const height = Math.round(box.height)
      const board: CardBoardId | 'unknown' = isCardBoardId(meta.board) ? meta.board : 'unknown'
      if (board !== 'unknown') {
        const expected = CARD_BOARD_DIMENSIONS[board]
        if (width !== expected[0] || height !== expected[1]) {
          problems.push(`${safePosterId}: rendered ${width}x${height}, expected ${expected[0]}x${expected[1]}`)
        }
      }

      images.push({
        id: safePosterId,
        board,
        fileName,
        path: outPath,
        width,
        height,
      })
    }

    let pairPreviewPath: string | null = null
    const pairHandle = await page.$('.pair-preview')
    if (pairHandle && onlySet.size === 0) {
      const previewOut = join(outDir, 'wechat-cover-pair-preview.png')
      await pairHandle.screenshot({ path: previewOut })
      pairPreviewPath = previewOut
    }

    return {
      ok: problems.length === 0 && images.length > 0,
      htmlPath,
      outDir,
      themeApplied: appliedTheme,
      images,
      pairPreviewPath,
      problems,
    }
  } finally {
    await browser.close()
    rmSync(tempHtml, { force: true })
  }
}
