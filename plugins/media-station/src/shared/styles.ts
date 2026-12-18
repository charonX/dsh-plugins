export type StyleFamily = 'editorial' | 'swiss' | 'journal' | 'minimal' | 'custom'
export type StyleAppearance = 'light' | 'dark'
export type FontPreference =
  | 'system'
  | 'pingfang'
  | 'microsoft-yahei'
  | 'source-hans-sans'
  | 'source-hans-serif'
  | 'alibaba-puhuiti'
  | 'youshe-titlehei'
  | 'serif'
  | 'monospace'
  | 'kaiti'
  | 'fangsong'
  | 'stzhongsong'
  | 'stfangsong'
  | 'stkaiti'
  | 'yuanti'
  | 'custom'

export type ItalicPolicy = 'latin-only' | 'never' | 'allow'
export type RadiusPreference = 'none' | 'sm' | 'md' | 'lg' | 'pill'
export type ShadowPreference = 'none' | 'soft' | 'hard'
export type StyleDensity = 'airy' | 'balanced' | 'dense'
export type AtmosphereKind = 'none' | 'paper-grain' | 'ink-wash' | 'grid-hairline'
export type CardBoardId = 'xhs' | 'wide' | 'square'
export type CardChannel = 'wechat-cover' | 'xiaohongshu' | 'wechat-tuwen'

export const CARD_BOARD_DIMENSIONS: Record<CardBoardId, readonly [number, number]> = {
  xhs: [1080, 1440],
  wide: [2100, 900],
  square: [1080, 1080],
}

export interface StyleTokens {
  readonly paper: string
  readonly surface: string
  readonly ink: string
  readonly textBody: string
  readonly textSecondary: string
  readonly textMuted: string
  readonly line: string
  readonly lineStrong: string
  readonly lineSubtle: string
  readonly accent: string
  readonly accentSoft: string
  readonly accentInk: string
  readonly accentDisplay: string
  readonly accentOn: string
  readonly highlight: string
  readonly decoration: string
  readonly underline: string
}

export interface StylePalette {
  readonly id: string
  readonly name: string
  readonly appearance: StyleAppearance
  readonly tokens: StyleTokens
  readonly wechatUnderlineCss: string
}

export interface StyleTags {
  readonly designTechnique: readonly string[]
  readonly styleFeature: readonly string[]
  readonly scenes: readonly string[]
}

export interface StyleTypography {
  readonly fontPreference: FontPreference
  readonly displayStack: string
  readonly bodyStack: string
  readonly monoStack: string
  readonly displayWeight: number
  readonly bodyWeight: number
  readonly metaWeight: number
  readonly baseFontSizePx: number
  readonly lineHeight: number
  readonly letterSpacing: string
  readonly italicPolicy: ItalicPolicy
  readonly minFontSizes: {
    readonly body: number
    readonly lead: number
    readonly caption: number
    readonly meta: number
  }
}

export interface StyleGeometry {
  readonly radiusPreference: RadiusPreference
  readonly shadowPreference: ShadowPreference
  readonly density: StyleDensity
  readonly wechatMaxWidthPx: number
}

export interface StyleAtmosphere {
  readonly kind: AtmosphereKind
  readonly grainOpacity: number
  readonly washCss: string
}

export interface StyleBrandDerivation {
  readonly maxChroma: number
  readonly minContrastWcag: number
  readonly minContrastApca: number
}

export interface StyleSourceMeta {
  readonly kind: 'original' | 'screenshot' | 'description' | 'reference'
  readonly references: readonly string[]
  readonly notes: string
}

export interface WechatTargetConfig {
  readonly enabled: boolean
  readonly componentsFile: string
  readonly previewFile: string
  readonly maxHeadingPx: number
  readonly requireSpanLeaf: boolean
}

export interface CardsTargetValidationConfig {
  readonly maxDisplayWeight?: number
  readonly minFillRatio: number
  readonly maxBlankBandPx: number
}

export interface CardsTargetConfig {
  readonly enabled: boolean
  readonly templateFile: string
  readonly recipesFile: string
  readonly previewFile: string
  readonly boards: readonly CardBoardId[]
  readonly validation: CardsTargetValidationConfig
}

export interface StylePack {
  readonly schemaVersion: 1
  readonly id: string
  readonly name: string
  readonly description: string
  readonly family: StyleFamily
  readonly appearance: StyleAppearance
  readonly tags: StyleTags
  readonly defaultPalette: string
  readonly palettes: readonly [StylePalette, ...StylePalette[]]
  readonly typography: StyleTypography
  readonly geometry: StyleGeometry
  readonly atmosphere: StyleAtmosphere
  readonly brandDerivation: StyleBrandDerivation
  readonly rules: readonly string[]
  readonly antiPatterns: readonly string[]
  readonly source: StyleSourceMeta
  readonly targets: {
    readonly wechat?: WechatTargetConfig
    readonly cards?: CardsTargetConfig
  }
}

export interface StylePaletteSummary {
  readonly id: string
  readonly name: string
  readonly appearance: StyleAppearance
  readonly paper: string
  readonly ink: string
  readonly accent: string
  readonly accentOn: string
}

export interface StyleSummary {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly family: StyleFamily
  readonly appearance: StyleAppearance
  readonly scenes: readonly string[]
  readonly defaultPalette: string
  readonly palettes: readonly StylePaletteSummary[]
  readonly hasWechat: boolean
  readonly hasCards: boolean
  readonly wechatPreviewUrl: string | null
  readonly cardsPreviewUrl: string | null
}

const VALID_FAMILIES = new Set<StyleFamily>(['editorial', 'swiss', 'journal', 'minimal', 'custom'])
const VALID_APPEARANCES = new Set<StyleAppearance>(['light', 'dark'])
const VALID_FONT_PREFERENCES = new Set<FontPreference>([
  'system',
  'pingfang',
  'microsoft-yahei',
  'source-hans-sans',
  'source-hans-serif',
  'alibaba-puhuiti',
  'youshe-titlehei',
  'serif',
  'monospace',
  'kaiti',
  'fangsong',
  'stzhongsong',
  'stfangsong',
  'stkaiti',
  'yuanti',
  'custom',
])
const VALID_ITALIC_POLICIES = new Set<ItalicPolicy>(['latin-only', 'never', 'allow'])
const VALID_RADII = new Set<RadiusPreference>(['none', 'sm', 'md', 'lg', 'pill'])
const VALID_SHADOWS = new Set<ShadowPreference>(['none', 'soft', 'hard'])
const VALID_DENSITIES = new Set<StyleDensity>(['airy', 'balanced', 'dense'])
const VALID_ATMOSPHERES = new Set<AtmosphereKind>(['none', 'paper-grain', 'ink-wash', 'grid-hairline'])
const VALID_BOARDS = new Set<CardBoardId>(['xhs', 'wide', 'square'])
const VALID_SOURCE_KINDS = new Set<StyleSourceMeta['kind']>(['original', 'screenshot', 'description', 'reference'])
const STYLE_ID_RE = /^[a-z0-9][a-z0-9-]{1,48}$/

const REQUIRED_TOKEN_KEYS: readonly (keyof StyleTokens)[] = [
  'paper',
  'surface',
  'ink',
  'textBody',
  'textSecondary',
  'textMuted',
  'line',
  'lineStrong',
  'lineSubtle',
  'accent',
  'accentSoft',
  'accentInk',
  'accentDisplay',
  'accentOn',
  'highlight',
  'decoration',
  'underline',
]

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readNonEmptyString(
  obj: Record<string, unknown>,
  key: string,
  path: string,
  errors: string[],
): string {
  const val = obj[key]
  if (typeof val !== 'string' || val.trim() === '') {
    errors.push(`${path}.${key} must be a non-empty string`)
    return ''
  }
  return val.trim()
}

function readString(
  obj: Record<string, unknown>,
  key: string,
  path: string,
  errors: string[],
): string {
  const val = obj[key]
  if (typeof val !== 'string') {
    errors.push(`${path}.${key} must be a string`)
    return ''
  }
  return val
}

function readFiniteNumber(
  obj: Record<string, unknown>,
  key: string,
  path: string,
  errors: string[],
): number {
  const val = obj[key]
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    errors.push(`${path}.${key} must be a finite number`)
    return 0
  }
  return val
}

function readStringArray(
  obj: Record<string, unknown>,
  key: string,
  path: string,
  errors: string[],
): string[] {
  const val = obj[key]
  if (!Array.isArray(val) || val.some((item) => typeof item !== 'string')) {
    errors.push(`${path}.${key} must be an array of strings`)
    return []
  }
  return val.map((item) => item.trim()).filter(Boolean)
}

const SAFE_CSS_TOKEN_DISALLOWED_RE = /[<>{};`\r\n]|expression\s*\(|javascript:/i
const SAFE_WECHAT_CSS_DISALLOWED_RE = /[<>{}`\r\n]|expression\s*\(|javascript:/i

export function isSafeStyleIdentifier(value: string): boolean {
  return STYLE_ID_RE.test(value)
}

function isSafeCssValue(value: string, allowSemicolon = false): boolean {
  if (value === '') return false
  return allowSemicolon
    ? !SAFE_WECHAT_CSS_DISALLOWED_RE.test(value)
    : !SAFE_CSS_TOKEN_DISALLOWED_RE.test(value)
}

function parsePalette(raw: unknown, index: number, errors: string[]): StylePalette | null {
  const path = `palettes[${index}]`
  if (!isRecord(raw)) {
    errors.push(`${path} must be an object`)
    return null
  }
  const id = readNonEmptyString(raw, 'id', path, errors)
  if (id !== '' && !STYLE_ID_RE.test(id)) {
    errors.push(`${path}.id "${id}" must match ${STYLE_ID_RE.source}`)
  }
  const name = readNonEmptyString(raw, 'name', path, errors)
  const appearanceRaw = raw.appearance
  const appearance: StyleAppearance =
    typeof appearanceRaw === 'string' && VALID_APPEARANCES.has(appearanceRaw as StyleAppearance)
      ? (appearanceRaw as StyleAppearance)
      : 'light'
  if (!VALID_APPEARANCES.has(appearanceRaw as StyleAppearance)) {
    errors.push(`${path}.appearance must be "light" or "dark"`)
  }
  const rawTokens = raw.tokens
  if (!isRecord(rawTokens)) {
    errors.push(`${path}.tokens must be an object`)
    return null
  }
  const tokens: Record<string, string> = {}
  for (const tokenKey of REQUIRED_TOKEN_KEYS) {
    const val = readNonEmptyString(rawTokens, tokenKey, `${path}.tokens`, errors)
    if (val !== '' && !isSafeCssValue(val, false)) {
      errors.push(`${path}.tokens.${tokenKey} contains unsafe CSS or HTML characters`)
    }
    tokens[tokenKey] = val
  }
  const wechatUnderlineCss = readNonEmptyString(raw, 'wechatUnderlineCss', path, errors)
  if (wechatUnderlineCss !== '' && !isSafeCssValue(wechatUnderlineCss, true)) {
    errors.push(`${path}.wechatUnderlineCss contains unsafe CSS or HTML characters`)
  }

  return {
    id,
    name,
    appearance,
    tokens: tokens as unknown as StyleTokens,
    wechatUnderlineCss,
  }
}

export type ParseStyleResult =
  | { readonly ok: true; readonly value: StylePack }
  | { readonly ok: false; readonly errors: readonly string[] }

export function parseStylePack(raw: unknown): ParseStyleResult {
  const errors: string[] = []
  if (!isRecord(raw)) {
    return { ok: false, errors: ['style.json root must be a JSON object'] }
  }

  if (raw.schemaVersion !== 1) {
    errors.push('schemaVersion must be 1')
  }
  const id = readNonEmptyString(raw, 'id', 'style', errors)
  if (id !== '' && !STYLE_ID_RE.test(id)) {
    errors.push(`style.id "${id}" must match ${STYLE_ID_RE.source}`)
  }
  const name = readNonEmptyString(raw, 'name', 'style', errors)
  const description = readNonEmptyString(raw, 'description', 'style', errors)

  const familyRaw = raw.family
  if (typeof familyRaw !== 'string' || !VALID_FAMILIES.has(familyRaw as StyleFamily)) {
    errors.push('style.family must be editorial | swiss | journal | minimal | custom')
  }
  const appearanceRaw = raw.appearance
  if (typeof appearanceRaw !== 'string' || !VALID_APPEARANCES.has(appearanceRaw as StyleAppearance)) {
    errors.push('style.appearance must be light | dark')
  }

  if (!isRecord(raw.tags)) {
    errors.push('style.tags must be an object')
  }
  const tagsObj = isRecord(raw.tags) ? raw.tags : {}
  const tags: StyleTags = {
    designTechnique: readStringArray(tagsObj, 'designTechnique', 'style.tags', errors),
    styleFeature: readStringArray(tagsObj, 'styleFeature', 'style.tags', errors),
    scenes: readStringArray(tagsObj, 'scenes', 'style.tags', errors),
  }

  const defaultPalette = readNonEmptyString(raw, 'defaultPalette', 'style', errors)
  const palettes: StylePalette[] = []
  if (!Array.isArray(raw.palettes) || raw.palettes.length === 0) {
    errors.push('style.palettes must be a non-empty array')
  } else {
    const seenPaletteIds = new Set<string>()
    raw.palettes.forEach((item, index) => {
      const parsed = parsePalette(item, index, errors)
      if (parsed !== null) {
        if (seenPaletteIds.has(parsed.id)) {
          errors.push(`duplicate palette id "${parsed.id}"`)
        }
        seenPaletteIds.add(parsed.id)
        palettes.push(parsed)
      }
    })
    if (defaultPalette !== '' && !seenPaletteIds.has(defaultPalette)) {
      errors.push(`defaultPalette "${defaultPalette}" not found in palettes`)
    }
  }

  const typoObj = isRecord(raw.typography) ? raw.typography : null
  if (!typoObj) errors.push('style.typography must be an object')
  const minFontObj = typoObj && isRecord(typoObj.minFontSizes) ? typoObj.minFontSizes : null
  if (!minFontObj) errors.push('style.typography.minFontSizes must be an object')
  const fontPref = typoObj?.fontPreference
  if (typeof fontPref !== 'string' || !VALID_FONT_PREFERENCES.has(fontPref as FontPreference)) {
    errors.push('style.typography.fontPreference is invalid')
  }
  const italicPolicy = typoObj?.italicPolicy
  if (typeof italicPolicy !== 'string' || !VALID_ITALIC_POLICIES.has(italicPolicy as ItalicPolicy)) {
    errors.push('style.typography.italicPolicy must be latin-only | never | allow')
  }

  const typography: StyleTypography = {
    fontPreference: (fontPref as FontPreference) ?? 'source-hans-sans',
    displayStack: typoObj ? readNonEmptyString(typoObj, 'displayStack', 'style.typography', errors) : '',
    bodyStack: typoObj ? readNonEmptyString(typoObj, 'bodyStack', 'style.typography', errors) : '',
    monoStack: typoObj ? readNonEmptyString(typoObj, 'monoStack', 'style.typography', errors) : '',
    displayWeight: typoObj ? readFiniteNumber(typoObj, 'displayWeight', 'style.typography', errors) : 400,
    bodyWeight: typoObj ? readFiniteNumber(typoObj, 'bodyWeight', 'style.typography', errors) : 400,
    metaWeight: typoObj ? readFiniteNumber(typoObj, 'metaWeight', 'style.typography', errors) : 500,
    baseFontSizePx: typoObj ? readFiniteNumber(typoObj, 'baseFontSizePx', 'style.typography', errors) : 15,
    lineHeight: typoObj ? readFiniteNumber(typoObj, 'lineHeight', 'style.typography', errors) : 1.8,
    letterSpacing: typoObj ? readString(typoObj, 'letterSpacing', 'style.typography', errors) : '0',
    italicPolicy: (italicPolicy as ItalicPolicy) ?? 'latin-only',
    minFontSizes: {
      body: minFontObj ? readFiniteNumber(minFontObj, 'body', 'style.typography.minFontSizes', errors) : 24,
      lead: minFontObj ? readFiniteNumber(minFontObj, 'lead', 'style.typography.minFontSizes', errors) : 26,
      caption: minFontObj ? readFiniteNumber(minFontObj, 'caption', 'style.typography.minFontSizes', errors) : 18,
      meta: minFontObj ? readFiniteNumber(minFontObj, 'meta', 'style.typography.minFontSizes', errors) : 18,
    },
  }

  const geomObj = isRecord(raw.geometry) ? raw.geometry : null
  if (!geomObj) errors.push('style.geometry must be an object')
  if (geomObj && (typeof geomObj.radiusPreference !== 'string' || !VALID_RADII.has(geomObj.radiusPreference as RadiusPreference))) {
    errors.push('style.geometry.radiusPreference is invalid')
  }
  if (geomObj && (typeof geomObj.shadowPreference !== 'string' || !VALID_SHADOWS.has(geomObj.shadowPreference as ShadowPreference))) {
    errors.push('style.geometry.shadowPreference is invalid')
  }
  if (geomObj && (typeof geomObj.density !== 'string' || !VALID_DENSITIES.has(geomObj.density as StyleDensity))) {
    errors.push('style.geometry.density is invalid')
  }
  const geometry: StyleGeometry = {
    radiusPreference: (geomObj?.radiusPreference as RadiusPreference) ?? 'none',
    shadowPreference: (geomObj?.shadowPreference as ShadowPreference) ?? 'none',
    density: (geomObj?.density as StyleDensity) ?? 'balanced',
    wechatMaxWidthPx: geomObj ? readFiniteNumber(geomObj, 'wechatMaxWidthPx', 'style.geometry', errors) : 677,
  }

  const atmoObj = isRecord(raw.atmosphere) ? raw.atmosphere : null
  if (!atmoObj) errors.push('style.atmosphere must be an object')
  if (atmoObj && (typeof atmoObj.kind !== 'string' || !VALID_ATMOSPHERES.has(atmoObj.kind as AtmosphereKind))) {
    errors.push('style.atmosphere.kind is invalid')
  }
  const atmosphere: StyleAtmosphere = {
    kind: (atmoObj?.kind as AtmosphereKind) ?? 'none',
    grainOpacity: atmoObj ? readFiniteNumber(atmoObj, 'grainOpacity', 'style.atmosphere', errors) : 0,
    washCss: atmoObj ? readString(atmoObj, 'washCss', 'style.atmosphere', errors) : '',
  }

  const brandObj = isRecord(raw.brandDerivation) ? raw.brandDerivation : null
  if (!brandObj) errors.push('style.brandDerivation must be an object')
  const brandDerivation: StyleBrandDerivation = {
    maxChroma: brandObj ? readFiniteNumber(brandObj, 'maxChroma', 'style.brandDerivation', errors) : 0.12,
    minContrastWcag: brandObj ? readFiniteNumber(brandObj, 'minContrastWcag', 'style.brandDerivation', errors) : 4.5,
    minContrastApca: brandObj ? readFiniteNumber(brandObj, 'minContrastApca', 'style.brandDerivation', errors) : 60,
  }

  const rules = readStringArray(raw, 'rules', 'style', errors)
  const antiPatterns = readStringArray(raw, 'antiPatterns', 'style', errors)

  const srcObj = isRecord(raw.source) ? raw.source : null
  if (!srcObj) errors.push('style.source must be an object')
  if (srcObj && (typeof srcObj.kind !== 'string' || !VALID_SOURCE_KINDS.has(srcObj.kind as StyleSourceMeta['kind']))) {
    errors.push('style.source.kind is invalid')
  }
  const source: StyleSourceMeta = {
    kind: (srcObj?.kind as StyleSourceMeta['kind']) ?? 'original',
    references: srcObj ? readStringArray(srcObj, 'references', 'style.source', errors) : [],
    notes: srcObj ? readString(srcObj, 'notes', 'style.source', errors) : '',
  }

  const targetsObj = isRecord(raw.targets) ? raw.targets : null
  if (!targetsObj) errors.push('style.targets must be an object')
  let wechatTarget: WechatTargetConfig | undefined
  let cardsTarget: CardsTargetConfig | undefined

  if (targetsObj?.wechat !== undefined) {
    if (!isRecord(targetsObj.wechat)) {
      errors.push('style.targets.wechat must be an object')
    } else {
      const w = targetsObj.wechat
      if (typeof w.enabled !== 'boolean') errors.push('style.targets.wechat.enabled must be boolean')
      if (typeof w.requireSpanLeaf !== 'boolean') errors.push('style.targets.wechat.requireSpanLeaf must be boolean')
      wechatTarget = {
        enabled: Boolean(w.enabled),
        componentsFile: readNonEmptyString(w, 'componentsFile', 'style.targets.wechat', errors),
        previewFile: readNonEmptyString(w, 'previewFile', 'style.targets.wechat', errors),
        maxHeadingPx: readFiniteNumber(w, 'maxHeadingPx', 'style.targets.wechat', errors),
        requireSpanLeaf: Boolean(w.requireSpanLeaf),
      }
    }
  }

  if (targetsObj?.cards !== undefined) {
    if (!isRecord(targetsObj.cards)) {
      errors.push('style.targets.cards must be an object')
    } else {
      const c = targetsObj.cards
      if (typeof c.enabled !== 'boolean') errors.push('style.targets.cards.enabled must be boolean')
      const boardsRaw = readStringArray(c, 'boards', 'style.targets.cards', errors)
      for (const b of boardsRaw) {
        if (!VALID_BOARDS.has(b as CardBoardId)) {
          errors.push(`style.targets.cards.boards contains invalid board "${b}"`)
        }
      }
      const valObj = isRecord(c.validation) ? c.validation : null
      if (!valObj) errors.push('style.targets.cards.validation must be an object')
      const maxDisplayWeight = valObj?.maxDisplayWeight
      if (maxDisplayWeight !== undefined && (typeof maxDisplayWeight !== 'number' || !Number.isFinite(maxDisplayWeight))) {
        errors.push('style.targets.cards.validation.maxDisplayWeight must be a finite number')
      }
      cardsTarget = {
        enabled: Boolean(c.enabled),
        templateFile: readNonEmptyString(c, 'templateFile', 'style.targets.cards', errors),
        recipesFile: readNonEmptyString(c, 'recipesFile', 'style.targets.cards', errors),
        previewFile: readNonEmptyString(c, 'previewFile', 'style.targets.cards', errors),
        boards: boardsRaw as CardBoardId[],
        validation: {
          ...(typeof maxDisplayWeight === 'number' ? { maxDisplayWeight } : {}),
          minFillRatio: valObj ? readFiniteNumber(valObj, 'minFillRatio', 'style.targets.cards.validation', errors) : 0.75,
          maxBlankBandPx: valObj ? readFiniteNumber(valObj, 'maxBlankBandPx', 'style.targets.cards.validation', errors) : 216,
        },
      }
    }
  }

  if (!wechatTarget && !cardsTarget) {
    errors.push('style.targets must define at least one of wechat or cards')
  } else if (!wechatTarget?.enabled && !cardsTarget?.enabled) {
    errors.push('style.targets must enable at least one of wechat or cards')
  }

  if (errors.length > 0 || palettes.length === 0) {
    return { ok: false, errors }
  }

  return {
    ok: true,
    value: {
      schemaVersion: 1,
      id,
      name,
      description,
      family: familyRaw as StyleFamily,
      appearance: appearanceRaw as StyleAppearance,
      tags,
      defaultPalette,
      palettes: palettes as [StylePalette, ...StylePalette[]],
      typography,
      geometry,
      atmosphere,
      brandDerivation,
      rules,
      antiPatterns,
      source,
      targets: {
        ...(wechatTarget ? { wechat: wechatTarget } : {}),
        ...(cardsTarget ? { cards: cardsTarget } : {}),
      },
    },
  }
}

export function findStylePalette(style: StylePack, paletteId: string): StylePalette | null {
  return style.palettes.find((item) => item.id === paletteId) ?? null
}

export function resolveStylePalette(style: StylePack, paletteId?: string | null): StylePalette {
  if (paletteId) {
    const matched = findStylePalette(style, paletteId)
    if (matched) return matched
  }
  const fallback = style.palettes.find((item) => item.id === style.defaultPalette)
  return fallback ?? style.palettes[0]
}

export function buildPaletteCssVariables(palette: StylePalette): string {
  const t = palette.tokens
  return [
    `--paper:${t.paper};`,
    `--paper-2:${t.surface};`,
    `--surface:${t.surface};`,
    `--ink:${t.ink};`,
    `--text-body:${t.textBody};`,
    `--text-secondary:${t.textSecondary};`,
    `--text-helper:${t.textMuted};`,
    `--muted:${t.textMuted};`,
    `--line:${t.line};`,
    `--line-strong:${t.lineStrong};`,
    `--line-subtle:${t.lineSubtle};`,
    `--accent:${t.accent};`,
    `--accent-soft:${t.accentSoft};`,
    `--accent-ink:${t.accentInk};`,
    `--accent-display:${t.accentDisplay};`,
    `--accent-on:${t.accentOn};`,
    `--highlight:${t.highlight};`,
    `--decoration:${t.decoration};`,
    `--underline:${t.underline};`,
  ].join('')
}

export function toStyleSummary(style: StylePack, routePrefix: string): StyleSummary {
  const cleanPrefix = routePrefix.replace(/\/+$/, '')
  const hasWechat = Boolean(style.targets.wechat?.enabled)
  const hasCards = Boolean(style.targets.cards?.enabled)
  return {
    id: style.id,
    name: style.name,
    description: style.description,
    family: style.family,
    appearance: style.appearance,
    scenes: style.tags.scenes,
    defaultPalette: style.defaultPalette,
    palettes: style.palettes.map((p) => ({
      id: p.id,
      name: p.name,
      appearance: p.appearance,
      paper: p.tokens.paper,
      ink: p.tokens.ink,
      accent: p.tokens.accent,
      accentOn: p.tokens.accentOn,
    })),
    hasWechat,
    hasCards,
    wechatPreviewUrl: hasWechat ? `${cleanPrefix}/api/styles/${encodeURIComponent(style.id)}/preview/wechat` : null,
    cardsPreviewUrl: hasCards ? `${cleanPrefix}/api/styles/${encodeURIComponent(style.id)}/preview/cards` : null,
  }
}
