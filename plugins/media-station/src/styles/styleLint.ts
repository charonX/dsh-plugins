import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { parseStylePack } from '../shared/styles.js'
import { validateWechatHtml } from './wechatValidate.js'

function resolveSafeStyleFile(absStyleDir: string, relFile: string, fieldName: string, errors: string[]): string | null {
  const candidate = resolve(absStyleDir, relFile)
  const rel = relative(absStyleDir, candidate)
  if (rel === '' || rel.startsWith('..') || rel.includes('../') || rel.includes('..\\')) {
    errors.push(`${fieldName} escapes style directory: ${relFile}`)
    return null
  }
  if (!existsSync(candidate)) {
    return candidate
  }
  try {
    const realRoot = realpathSync(absStyleDir)
    const realTarget = realpathSync(candidate)
    const realRel = relative(realRoot, realTarget)
    if (realRel === '' || realRel.startsWith('..')) {
      errors.push(`${fieldName} resolves outside style directory: ${relFile}`)
      return null
    }
    return realTarget
  } catch {
    return candidate
  }
}

export interface StyleLintEntry {
  readonly id: string
  readonly dir: string
  readonly ok: boolean
  readonly errors: readonly string[]
  readonly warnings: readonly string[]
}

export interface StyleLintResult {
  readonly ok: boolean
  readonly stylesDir: string
  readonly total: number
  readonly passed: number
  readonly failed: number
  readonly styles: readonly StyleLintEntry[]
}

function parseHexColor(hex: string): [number, number, number] | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return null
  let raw = m[1]!
  if (raw.length === 3) raw = raw.split('').map((c) => c + c).join('')
  return [
    Number.parseInt(raw.slice(0, 2), 16) / 255,
    Number.parseInt(raw.slice(2, 4), 16) / 255,
    Number.parseInt(raw.slice(4, 6), 16) / 255,
  ]
}

function relativeLuminance([r, g, b]: readonly [number, number, number]): number {
  const linearize = (c: number): number => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b)
}

function wcagContrast(hexA: string, hexB: string): number | null {
  const rgbA = parseHexColor(hexA)
  const rgbB = parseHexColor(hexB)
  if (!rgbA || !rgbB) return null
  const lumA = relativeLuminance(rgbA)
  const lumB = relativeLuminance(rgbB)
  const lighter = Math.max(lumA, lumB)
  const darker = Math.min(lumA, lumB)
  return (lighter + 0.05) / (darker + 0.05)
}

function extractHtmlFences(markdown: string): string[] {
  const blocks: string[] = []
  const re = /```html\s*\r?\n([\s\S]*?)```/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(markdown)) !== null) {
    const body = m[1]?.trim()
    if (body) blocks.push(body)
  }
  return blocks
}

export function lintSingleStyle(styleDir: string, expectedId?: string): StyleLintEntry {
  const absDir = resolve(styleDir)
  const id = expectedId ?? absDir.split('/').pop() ?? 'unknown'
  const errors: string[] = []
  const warnings: string[] = []

  const jsonPath = join(absDir, 'style.json')
  if (!existsSync(jsonPath) || !statSync(jsonPath).isFile()) {
    return { id, dir: absDir, ok: false, errors: ['Missing style.json'], warnings }
  }

  let parsedRaw: unknown
  try {
    parsedRaw = JSON.parse(readFileSync(jsonPath, 'utf8')) as unknown
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return { id, dir: absDir, ok: false, errors: [`Invalid JSON: ${msg}`], warnings }
  }

  const parsed = parseStylePack(parsedRaw)
  if (!parsed.ok) {
    return { id, dir: absDir, ok: false, errors: parsed.errors, warnings }
  }

  const style = parsed.value
  if (expectedId && style.id !== expectedId) {
    errors.push(`Directory name "${expectedId}" does not match style.id "${style.id}"`)
  }

  for (const palette of style.palettes) {
    const inkContrast = wcagContrast(palette.tokens.paper, palette.tokens.ink)
    if (inkContrast !== null && inkContrast < style.brandDerivation.minContrastWcag) {
      errors.push(
        `Palette "${palette.id}": paper/ink contrast ${inkContrast.toFixed(2)} < ${style.brandDerivation.minContrastWcag}`,
      )
    }
    const bodyContrast = wcagContrast(palette.tokens.paper, palette.tokens.textBody)
    if (bodyContrast !== null && bodyContrast < style.brandDerivation.minContrastWcag) {
      errors.push(
        `Palette "${palette.id}": paper/textBody contrast ${bodyContrast.toFixed(2)} < ${style.brandDerivation.minContrastWcag}`,
      )
    }
    const accentContrast = wcagContrast(palette.tokens.accent, palette.tokens.accentOn)
    if (accentContrast !== null && accentContrast < 3.0) {
      warnings.push(
        `Palette "${palette.id}": accent/accentOn contrast ${accentContrast.toFixed(2)} is low (< 3.0)`,
      )
    }
  }

  if (style.targets.wechat?.enabled) {
    const w = style.targets.wechat
    const compPath = resolveSafeStyleFile(absDir, w.componentsFile, 'targets.wechat.componentsFile', errors)
    const prevPath = resolveSafeStyleFile(absDir, w.previewFile, 'targets.wechat.previewFile', errors)
    if (compPath && !existsSync(compPath)) {
      errors.push(`Missing wechat componentsFile: ${w.componentsFile}`)
    } else if (compPath) {
      const blocks = extractHtmlFences(readFileSync(compPath, 'utf8'))
      if (blocks.length === 0) {
        errors.push(`No \`\`\`html component snippets found in ${w.componentsFile}`)
      }
      blocks.forEach((snippet, idx) => {
        const res = validateWechatHtml(snippet, { requireSpanLeaf: w.requireSpanLeaf })
        for (const f of res.findings) {
          if (f.severity === 'error') {
            errors.push(`${w.componentsFile} snippet #${idx + 1} [${f.code}]: ${f.message}`)
          } else {
            warnings.push(`${w.componentsFile} snippet #${idx + 1} [${f.code}]: ${f.message}`)
          }
        }
      })
    }

    if (prevPath && !existsSync(prevPath)) {
      errors.push(`Missing wechat previewFile: ${w.previewFile}`)
    } else if (prevPath) {
      const prevContent = readFileSync(prevPath, 'utf8')
      const sectionMatch = /<section[\s\S]*<\/section>/i.exec(prevContent)
      const toCheck = sectionMatch ? sectionMatch[0] : prevContent
      const res = validateWechatHtml(toCheck, { requireSpanLeaf: w.requireSpanLeaf })
      for (const f of res.findings) {
        if (f.severity === 'error') {
          errors.push(`${w.previewFile} [${f.code}]: ${f.message}`)
        } else {
          warnings.push(`${w.previewFile} [${f.code}]: ${f.message}`)
        }
      }
    }
  }

  if (style.targets.cards?.enabled) {
    const c = style.targets.cards
    const tplPath = resolveSafeStyleFile(absDir, c.templateFile, 'targets.cards.templateFile', errors)
    const recPath = resolveSafeStyleFile(absDir, c.recipesFile, 'targets.cards.recipesFile', errors)
    const prevPath = resolveSafeStyleFile(absDir, c.previewFile, 'targets.cards.previewFile', errors)

    if (tplPath && !existsSync(tplPath)) {
      errors.push(`Missing cards templateFile: ${c.templateFile}`)
    } else if (tplPath) {
      const tpl = readFileSync(tplPath, 'utf8')
      if (!tpl.includes('<!-- POSTERS_HERE -->')) {
        errors.push(`${c.templateFile} missing <!-- POSTERS_HERE --> placeholder`)
      }
      for (const board of c.boards) {
        if (!tpl.includes(`.poster.${board}`)) {
          errors.push(`${c.templateFile} missing .poster.${board} rule`)
        }
      }
    }

    if (recPath && !existsSync(recPath)) {
      errors.push(`Missing cards recipesFile: ${c.recipesFile}`)
    }
    if (prevPath && !existsSync(prevPath)) {
      errors.push(`Missing cards previewFile: ${c.previewFile}`)
    }
  }

  return {
    id: style.id,
    dir: absDir,
    ok: errors.length === 0,
    errors,
    warnings,
  }
}

export function lintStylesDir(vaultRoot: string, explicitStylesDir?: string): StyleLintResult {
  const stylesDir = explicitStylesDir
    ? resolve(explicitStylesDir)
    : resolve(vaultRoot, '99_System', 'Styles')

  if (!existsSync(stylesDir)) {
    return {
      ok: false,
      stylesDir,
      total: 0,
      passed: 0,
      failed: 0,
      styles: [{ id: 'Styles', dir: stylesDir, ok: false, errors: [`Styles directory not found: ${stylesDir}`], warnings: [] }],
    }
  }

  const entries = readdirSync(stylesDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
    .sort((a, b) => a.name.localeCompare(b.name))

  const results = entries.map((e) => lintSingleStyle(join(stylesDir, e.name), e.name))
  const passed = results.filter((r) => r.ok).length
  const failed = results.length - passed
  return {
    ok: results.length > 0 && failed === 0,
    stylesDir,
    total: results.length,
    passed,
    failed,
    styles: results,
  }
}
