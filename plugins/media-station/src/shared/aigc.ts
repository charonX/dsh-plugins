import type {
  AigcDetectionReport,
  AigcLabel,
  AigcSegment,
  ArticleDetail,
} from './api.js'
import { normalizeLineEndings, parseDraftDocument } from './draftBlocks.js'

export interface AigcBlockMark {
  readonly blockIndex: number
  readonly label: Exclude<AigcLabel, 0>
  readonly confidence: number
  readonly start: number
  readonly end: number
}

export interface AigcLabelCounts {
  readonly total: number
  readonly human: number
  readonly ai: number
  readonly suspectedAi: number
}

export function aigcContentFingerprint(content: string): string {
  const normalized = normalizeLineEndings(content)
  let hash = 0x811c9dc5
  for (let index = 0; index < normalized.length; index += 1) {
    hash ^= normalized.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return `${(hash >>> 0).toString(16).padStart(8, '0')}-${normalized.length}`
}

export function isAigcReportCurrent(
  content: string,
  report: AigcDetectionReport | null | undefined,
): boolean {
  return Boolean(report && report.contentFingerprint === aigcContentFingerprint(content))
}

export function pickNewerAigcReport(
  current: AigcDetectionReport | null,
  incoming: AigcDetectionReport | null,
): AigcDetectionReport | null {
  if (incoming === null) return current
  if (current === null) return incoming
  const currentTime = Date.parse(current.createdAt)
  const incomingTime = Date.parse(incoming.createdAt)
  if (Number.isNaN(currentTime) || Number.isNaN(incomingTime)) return incoming
  return incomingTime >= currentTime ? incoming : current
}

export function mergeIncomingArticleAigc(
  local: ArticleDetail | null,
  incoming: ArticleDetail,
): ArticleDetail {
  if (local === null || local.summary.slug !== incoming.summary.slug) return incoming
  const latestAigcCheck = pickNewerAigcReport(local.latestAigcCheck, incoming.latestAigcCheck)
  if (latestAigcCheck === incoming.latestAigcCheck) return incoming
  return { ...incoming, latestAigcCheck }
}

export function mergeAigcReportIntoArticle(
  current: ArticleDetail,
  slug: string,
  report: AigcDetectionReport | null,
): ArticleDetail {
  if (current.summary.slug !== slug || report === null) return current
  const latestAigcCheck = pickNewerAigcReport(current.latestAigcCheck, report)
  if (latestAigcCheck === current.latestAigcCheck) return current
  return { ...current, latestAigcCheck }
}

export function getAigcLabelCounts(segments: readonly AigcSegment[]): AigcLabelCounts {
  let human = 0
  let ai = 0
  let suspectedAi = 0
  for (const segment of segments) {
    if (segment.label === 0) human += 1
    else if (segment.label === 1) ai += 1
    else suspectedAi += 1
  }
  return { total: segments.length, human, ai, suspectedAi }
}

function severityRank(label: AigcLabel): number {
  if (label === 1) return 0
  if (label === 2) return 1
  return 2
}

export function sortAigcSegmentsByRisk(segments: readonly AigcSegment[]): AigcSegment[] {
  return [...segments].sort((left, right) => {
    const rankDelta = severityRank(left.label) - severityRank(right.label)
    if (rankDelta !== 0) return rankDelta
    if (left.label !== 0 && right.label !== 0) {
      const confidenceDelta = right.confidence - left.confidence
      if (confidenceDelta !== 0) return confidenceDelta
    }
    return left.order - right.order
  })
}

function overlapsBlock(
  segment: AigcSegment,
  blockStart: number,
  blockEnd: number,
): boolean {
  return segment.start !== null
    && segment.end !== null
    && segment.end > segment.start
    && segment.start < blockEnd
    && segment.end > blockStart
}

export function buildAigcBlockMarks(
  content: string,
  report: AigcDetectionReport | null | undefined,
): AigcBlockMark[] {
  if (!report || !isAigcReportCurrent(content, report)) return []
  const normalized = normalizeLineEndings(content)
  const parsed = parseDraftDocument(normalized)
  const marks: AigcBlockMark[] = []

  for (const block of parsed.blocks) {
    let best: AigcBlockMark | null = null
    for (const segment of report.segments) {
      if (segment.label === 0) continue
      if (!overlapsBlock(segment, block.start, block.end)) continue
      if (segment.start === null || segment.end === null) continue
      if (best === null) {
        best = {
          blockIndex: block.index,
          label: segment.label,
          confidence: segment.confidence,
          start: segment.start,
          end: segment.end,
        }
        continue
      }
      const nextRank = severityRank(segment.label)
      const currentRank = severityRank(best.label)
      if (nextRank < currentRank || (nextRank === currentRank && segment.confidence > best.confidence)) {
        best = {
          blockIndex: block.index,
          label: segment.label,
          confidence: segment.confidence,
          start: segment.start,
          end: segment.end,
        }
      }
    }
    if (best !== null) marks.push(best)
  }

  return marks
}
