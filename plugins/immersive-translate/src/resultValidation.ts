export function normalizeComparable(value: string): string {
  return value
    .normalize('NFKC')
    .replace(/[\u200B-\u200D\uFEFF]/gu, '')
    .replace(/[：:]/gu, ':')
    .replace(/[“”"']/gu, '"')
    .replace(/\s+/gu, ' ')
    .trim()
}

export function hasTranslatableText(text: string): boolean {
  return /\p{L}/u.test(text)
}

/**
 * Compare whether the translation response copied the source text without translating it.
 * Ignores trivial whitespace, case, and boundary punctuation differences.
 *
 * @param source - original source text.
 * @param translation - translation response.
 * @returns true if translation is an unchanged echo of source.
 */
export function isUnchangedTranslationResponse(source: string, translation: string): boolean {
  if (source.trim() === '' || translation.trim() === '') return false
  const src = normalizeComparable(source).toLowerCase()
  const dst = normalizeComparable(translation).toLowerCase()
  if (src === dst) return true

  const stripPunct = (s: string): string => s.replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  const srcWords = stripPunct(src)
  const dstWords = stripPunct(dst)
  return srcWords !== '' && srcWords === dstWords
}

export function isLikelyUntranslatedResponse(
  source: string,
  translation: string,
  targetLanguage: string,
): boolean {
  const src = source.trim()
  const dst = translation.trim()
  if (src === '' || dst === '') return true

  if (isUnchangedTranslationResponse(src, dst)) {
    return true
  }

  const tag = targetLanguage.toLowerCase()
  if (tag.startsWith('zh')) {
    if (/[a-zA-Z]{2,}/u.test(src)) {
      if (!/\p{Script=Han}/u.test(dst)) {
        return true
      }
    }
  }

  return false
}

export function isValidTranslation(
  targetLanguage: string,
  source: string,
  translation: string,
): boolean {
  return !isLikelyUntranslatedResponse(source, translation, targetLanguage)
}

/**
 * Whether a translation stored by the legacy format is plausible.
 *
 * Legacy entries are assumed zh-CN and carry no source text to compare against.
 * @param text - stored translation.
 * @returns false for text with a Latin word and no Han character.
 */
export function isPlausibleLegacyTranslation(text: string): boolean {
  return !(/[a-zA-Z]{3,}/u.test(text) && !/\p{Script=Han}/u.test(text))
}
