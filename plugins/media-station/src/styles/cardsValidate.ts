import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { MediaStationError } from '../host/errors.js'
import type { StylePack } from '../shared/styles.js'
import { findChromiumExecutable } from './browserPath.js'
import { resolveHtmlAndDir } from './cardsRender.js'

export interface CardValidationFinding {
  readonly posterId: string
  readonly severity: 'FAIL' | 'WARN'
  readonly rule: 'R1' | 'R2' | 'R3' | 'R4' | 'R5' | 'R7' | 'R8' | 'R9'
  readonly message: string
}

export interface ValidateCardsOptions {
  readonly targetPath: string
  readonly stylePack?: StylePack
}

export interface ValidateCardsResult {
  readonly ok: boolean
  readonly htmlPath: string
  readonly checkedCount: number
  readonly failCount: number
  readonly warnCount: number
  readonly findings: readonly CardValidationFinding[]
}

const EVALUATE_CHECKER_FN = `(cfg) => {
  const findings = [];
  const posters = [...document.querySelectorAll('section.poster')]
    .filter((el) => !el.closest('.pair-preview'));

  posters.forEach((poster, idx) => {
    const posterId = poster.id || ('poster-' + (idx + 1));
    const pRect = poster.getBoundingClientRect();
    const isXhs = poster.classList.contains('xhs');

    if (poster.scrollHeight > poster.clientHeight + 2 || poster.scrollWidth > poster.clientWidth + 2) {
      findings.push({
        posterId,
        severity: 'FAIL',
        rule: 'R1',
        message: 'Content overflows board (' + poster.scrollWidth + 'x' + poster.scrollHeight + ' > ' + poster.clientWidth + 'x' + poster.clientHeight + ')',
      });
    }

    const foot = poster.querySelector('.foot');
    if (foot) {
      const footStyle = getComputedStyle(foot);
      if (footStyle.position === 'absolute') {
        findings.push({
          posterId,
          severity: 'FAIL',
          rule: 'R2',
          message: '.foot uses position:absolute; pin footer with margin-top:auto in flex column',
        });
      }
    }

    if (typeof cfg.maxDisplayWeight === 'number') {
      poster.querySelectorAll('.h-hero, .h-statement, .h-xl, .num-mega').forEach((el) => {
        const weight = Number.parseFloat(getComputedStyle(el).fontWeight);
        if (Number.isFinite(weight) && weight > cfg.maxDisplayWeight) {
          findings.push({
            posterId,
            severity: 'FAIL',
            rule: 'R3',
            message: 'Display heading font-weight ' + weight + ' exceeds maxDisplayWeight ' + cfg.maxDisplayWeight,
          });
        }
      });
    }

    const checkMinFont = (selector, floor, warnOnly) => {
      poster.querySelectorAll(selector).forEach((el) => {
        const text = (el.textContent || '').trim();
        if (text === '') return;
        const size = Number.parseFloat(getComputedStyle(el).fontSize);
        if (Number.isFinite(size) && size < floor) {
          findings.push({
            posterId,
            severity: warnOnly ? 'WARN' : 'FAIL',
            rule: 'R4',
            message: selector + ' font-size ' + size + 'px is below ' + floor + 'px',
          });
        }
      });
    };
    checkMinFont('.body', cfg.minFonts.body, false);
    checkMinFont('.lead', cfg.minFonts.lead, true);
    checkMinFont('.caption', cfg.minFonts.caption, false);
    checkMinFont('.meta, .t-meta, .label, .foot', cfg.minFonts.meta, false);

    poster.querySelectorAll('figure').forEach((fig) => {
      const st = getComputedStyle(fig);
      const mt = Number.parseFloat(st.marginTop);
      const ml = Number.parseFloat(st.marginLeft);
      if (mt >= 12 || ml >= 20) {
        findings.push({
          posterId,
          severity: 'WARN',
          rule: 'R7',
          message: '<figure> has browser default margin (' + mt + 'px/' + ml + 'px); reset margin:0',
        });
      }
    });

    const headings = [...poster.querySelectorAll('.h-hero, .h-statement, .h-xl, h1')];
    for (const h of headings) {
      const hRect = h.getBoundingClientRect();
      const next = h.nextElementSibling;
      if (next) {
        const nRect = next.getBoundingClientRect();
        const gap = nRect.top - hRect.bottom;
        if (gap < 16 && nRect.height > 0 && hRect.height > 0) {
          findings.push({
            posterId,
            severity: 'WARN',
            rule: 'R9',
            message: 'Display title gap to next block is ' + Math.round(gap) + 'px (< 16px)',
          });
        }
      }
    }

    if (isXhs && pRect.height > 0) {
      const bandCount = 4;
      const bandH = pRect.height / bandCount;
      const covered = [false, false, false, false];
      let maxContentBottom = pRect.top;

      const leaves = [...poster.querySelectorAll('*')].filter((el) => {
        if (el === poster || el.classList.contains('grain') || el.classList.contains('paper-wash')) return false;
        if (el.tagName === 'CANVAS' || el.tagName === 'STYLE' || el.tagName === 'SCRIPT') return false;
        const st = getComputedStyle(el);
        if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') return false;
        const hasDirectText = [...el.childNodes].some((n) => n.nodeType === 3 && (n.textContent || '').trim().length > 0);
        const isVisualBlock = el.tagName === 'IMG' || el.tagName === 'VIDEO' || el.tagName === 'SVG' || st.backgroundColor !== 'rgba(0, 0, 0, 0)';
        return hasDirectText || isVisualBlock;
      });

      for (const el of leaves) {
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        const relTop = Math.max(0, r.top - pRect.top);
        const relBot = Math.min(pRect.height, r.bottom - pRect.top);
        if (relBot <= relTop) continue;
        if (r.bottom > maxContentBottom) maxContentBottom = r.bottom;
        for (let b = 0; b < bandCount; b += 1) {
          const bTop = b * bandH;
          const bBot = (b + 1) * bandH;
          if (relBot > bTop + 12 && relTop < bBot - 12) {
            covered[b] = true;
          }
        }
      }

      const coveredBands = covered.filter(Boolean).length;
      const fillRatio = coveredBands / bandCount;
      const bottomBlank = pRect.bottom - maxContentBottom;

      if (fillRatio < cfg.minFillRatio) {
        findings.push({
          posterId,
          severity: 'FAIL',
          rule: 'R5',
          message: '3:4 vertical coverage is ' + Math.round(fillRatio * 100) + '% (< ' + Math.round(cfg.minFillRatio * 100) + '%)',
        });
      }
      if (bottomBlank > cfg.maxBlankBandPx) {
        findings.push({
          posterId,
          severity: 'WARN',
          rule: 'R8',
          message: 'Bottom blank band is ' + Math.round(bottomBlank) + 'px (> ' + cfg.maxBlankBandPx + 'px)',
        });
      }
    }
  });

  return { checkedCount: posters.length, findings };
}`

export async function validateCards(options: ValidateCardsOptions): Promise<ValidateCardsResult> {
  const executablePath = findChromiumExecutable()
  if (!executablePath) {
    throw new MediaStationError(
      503,
      'CHROMIUM_NOT_FOUND',
      'Local Chromium executable not found. Set MEDIA_STATION_CHROMIUM_PATH or PLAYWRIGHT_EXECUTABLE_PATH.',
    )
  }

  const { htmlPath } = resolveHtmlAndDir(options.targetPath)
  const minFonts = options.stylePack?.typography.minFontSizes ?? {
    body: 24,
    lead: 26,
    caption: 18,
    meta: 18,
  }
  const cardsVal = options.stylePack?.targets.cards?.validation ?? {
    minFillRatio: 0.75,
    maxBlankBandPx: 216,
  }

  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
  })

  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 1700 }, deviceScaleFactor: 1 })
    await page.goto(pathToFileURL(htmlPath).href, { waitUntil: 'networkidle' })
    await page.evaluate(`(async () => { await document.fonts.ready })()`)
    await page.waitForTimeout(300)

    const cfgPayload = {
      minFonts,
      maxDisplayWeight: cardsVal.maxDisplayWeight ?? null,
      minFillRatio: cardsVal.minFillRatio,
      maxBlankBandPx: cardsVal.maxBlankBandPx,
    }

    const rawFindings = await page.evaluate<{
      checkedCount: number
      findings: CardValidationFinding[]
    }>(`(${EVALUATE_CHECKER_FN})(${JSON.stringify(cfgPayload)})`)

    if (rawFindings.checkedCount === 0) {
      return {
        ok: false,
        htmlPath,
        checkedCount: 0,
        failCount: 1,
        warnCount: 0,
        findings: [{
          posterId: 'document',
          severity: 'FAIL',
          rule: 'R1',
          message: 'No <section class="poster"> found outside .pair-preview',
        }],
      }
    }

    const failCount = rawFindings.findings.filter((f) => f.severity === 'FAIL').length
    const warnCount = rawFindings.findings.filter((f) => f.severity === 'WARN').length
    return {
      ok: failCount === 0,
      htmlPath,
      checkedCount: rawFindings.checkedCount,
      failCount,
      warnCount,
      findings: rawFindings.findings,
    }
  } finally {
    await browser.close()
  }
}
