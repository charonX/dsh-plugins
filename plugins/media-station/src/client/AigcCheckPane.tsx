import type { CSSProperties, ReactElement } from 'react'
import type {
  AigcDetectionReport,
  AigcLabel,
  AigcSegment,
  ArticleDetail,
  MediaStationSettingsView,
} from '../shared/api.ts'
import {
  getAigcLabelCounts,
  isAigcReportCurrent,
  sortAigcSegmentsByRisk,
} from '../shared/aigc.ts'
import type { Translate } from './locales.ts'

export interface AigcCheckPaneProps {
  readonly article: ArticleDetail | null
  readonly draftText: string
  readonly settings: MediaStationSettingsView | null
  readonly busyAction: string | null
  readonly onRun: () => void | Promise<void>
  readonly onOpenSettings: () => void
  readonly onLocate: (segment: AigcSegment) => void
  readonly t: Translate
}

function percent(value: number): string {
  return `${Math.round(value * 100)}%`
}

function labelKey(label: AigcLabel): string {
  if (label === 1) return 'aigcLabelAi'
  if (label === 2) return 'aigcLabelSuspected'
  return 'aigcLabelHuman'
}

function labelTone(label: AigcLabel): CSSProperties {
  if (label === 1) {
    return {
      color: 'var(--dsw-alias-state-error-primary)',
      backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-error-primary) 12%, transparent)',
      border: '1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 35%, transparent)',
    }
  }
  if (label === 2) {
    return {
      color: 'var(--dsw-alias-state-warn-primary)',
      backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-warn-primary) 12%, transparent)',
      border: '1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 35%, transparent)',
    }
  }
  return {
    color: 'var(--dsw-alias-label-secondary)',
    backgroundColor: 'var(--dsw-alias-bg-layer-2)',
    border: '1px solid var(--dsw-alias-border-l2)',
  }
}

function segmentCardStyle(label: AigcLabel): CSSProperties {
  if (label === 1) {
    return {
      ...segmentCardBaseStyle,
      borderLeft: '3px solid var(--dsw-alias-state-error-primary)',
      backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-error-primary) 6%, var(--dsw-alias-bg-layer-1))',
    }
  }
  if (label === 2) {
    return {
      ...segmentCardBaseStyle,
      borderLeft: '3px solid var(--dsw-alias-state-warn-primary)',
      backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-warn-primary) 6%, var(--dsw-alias-bg-layer-1))',
    }
  }
  return segmentCardBaseStyle
}

function formatDetectedAt(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString()
}

export function AigcCheckPane(props: AigcCheckPaneProps): ReactElement {
  const { t } = props
  if (props.article === null) {
    return <div style={emptyPaneStyle}>{t('aigcNoArticle')}</div>
  }

  const report: AigcDetectionReport | null = props.article.latestAigcCheck
  const configured = Boolean(
    props.settings?.aigc
    && (props.settings.aigc.hasApiKey || props.settings.aigc.hasEnvKey),
  )
  const current = report !== null && isAigcReportCurrent(props.draftText, report)
  const counts = getAigcLabelCounts(report?.segments ?? [])
  const orderedSegments = sortAigcSegmentsByRisk(report?.segments ?? [])
  const running = props.busyAction === 'aigc-check'
  const otherBusy = props.busyAction !== null && !running
  const blocked = !configured || running || otherBusy || props.draftText.trim() === ''

  return (
    <div style={rootStyle}>
      <div style={sectionCardStyle}>
        <div style={rowBetweenStyle}>
          <span style={sectionTitleStyle}>{t('dockAigc')}</span>
          <span style={providerBadgeStyle}>zhuque-text</span>
        </div>
        <div style={mutedTextStyle}>{t('aigcProviderNote')}</div>
        {!configured && (
          <div style={noticeStyle}>
            <span>{t('aigcUnconfigured')}</span>
            <button type="button" onClick={props.onOpenSettings} style={linkBtnStyle}>
              {t('aigcOpenSettings')}
            </button>
          </div>
        )}
        <div style={actionRowStyle}>
          <button
            type="button"
            disabled={blocked}
            onClick={() => void props.onRun()}
            style={{
              ...primaryBtnStyle,
              ...(blocked ? disabledBtnStyle : {}),
            }}
          >
            {running ? t('aigcRunning') : report ? t('aigcRerun') : t('aigcStart')}
          </button>
          {report && (
            <span style={mutedTextStyle}>
              {t('aigcDetectedAt', { time: formatDetectedAt(report.createdAt) })}
            </span>
          )}
        </div>
        {!configured && (
          <div style={mutedTextStyle}>{t('aigcConfigHint')}</div>
        )}
        {configured && report === null && (
          <div style={mutedTextStyle}>{t('aigcEmptyHint')}</div>
        )}
      </div>

      {report && (
        <>
          {!current && (
            <div role="status" style={noticeWarnStyle}>{t('aigcStale')}</div>
          )}
          <div style={sectionCardStyle}>
            <div style={rowBetweenStyle}>
              <span style={sectionTitleStyle}>{t('aigcOverall')}</span>
              <span style={bigPercentStyle}>{percent(report.softmaxConfidence)}</span>
            </div>
            <div style={ratioGridStyle}>
              <div style={ratioCellStyle}>
                <span style={ratioValueStyle}>{percent(report.labelsRatio.human)}</span>
                <span style={ratioLabelStyle}>{t('aigcLabelHuman')}</span>
              </div>
              <div style={ratioCellStyle}>
                <span style={{ ...ratioValueStyle, color: 'var(--dsw-alias-state-error-primary)' }}>
                  {percent(report.labelsRatio.ai)}
                </span>
                <span style={ratioLabelStyle}>{t('aigcLabelAi')}</span>
              </div>
              <div style={ratioCellStyle}>
                <span style={{ ...ratioValueStyle, color: 'var(--dsw-alias-state-warn-primary)' }}>
                  {percent(report.labelsRatio.suspectedAi)}
                </span>
                <span style={ratioLabelStyle}>{t('aigcLabelSuspected')}</span>
              </div>
            </div>
            <div style={countLineStyle}>
              {t('aigcCount', {
                total: counts.total,
                ai: counts.ai,
                suspected: counts.suspectedAi,
                human: counts.human,
              })}
            </div>
          </div>

          <div style={sectionCardStyle}>
            <span style={sectionTitleStyle}>
              {t('aigcSegmentsTitle')} ({counts.total})
            </span>
            {orderedSegments.length === 0 && (
              <div style={mutedTextStyle}>{t('aigcNoSegments')}</div>
            )}
            {orderedSegments.map((segment) => {
              const label = t(labelKey(segment.label))
              const canLocate = current
                && segment.start !== null
                && segment.end !== null
                && segment.end > segment.start
              return (
                <div
                  key={`${segment.order}-${segment.start ?? 'none'}-${segment.label}`}
                  data-aigc-segment-order={segment.order}
                  style={segmentCardStyle(segment.label)}
                >
                  <div style={rowBetweenStyle}>
                    <span data-aigc-label={segment.label} style={{ ...badgeStyle, ...labelTone(segment.label) }}>
                      {label}
                    </span>
                    <span style={confidenceStyle}>{percent(segment.confidence)}</span>
                  </div>
                  <div style={segmentTextStyle}>
                    {segment.text || ' '}
                  </div>
                  <div style={rowBetweenStyle}>
                    <span style={mutedTextStyle}>#{segment.order}</span>
                    <button
                      type="button"
                      disabled={!canLocate}
                      onClick={() => props.onLocate(segment)}
                      style={{ ...linkBtnStyle, ...(canLocate ? {} : disabledBtnStyle) }}
                      title={canLocate ? undefined : t('aigcNoPosition')}
                    >
                      {t('aigcLocate')}
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        </>
      )}
    </div>
  )
}

const rootStyle: CSSProperties = {
  flex: 1,
  minHeight: 0,
  overflowY: 'auto',
  padding: 12,
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
}

const emptyPaneStyle: CSSProperties = {
  flex: 1,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 20,
  fontSize: 12.5,
  color: 'var(--dsw-alias-label-tertiary)',
  textAlign: 'center',
}

const sectionCardStyle: CSSProperties = {
  padding: 12,
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
}

const sectionTitleStyle: CSSProperties = {
  fontSize: 12.5,
  fontWeight: 600,
  color: 'var(--dsw-alias-label-primary)',
}

const rowBetweenStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  minWidth: 0,
}

const mutedTextStyle: CSSProperties = {
  fontSize: 12,
  lineHeight: 1.55,
  color: 'var(--dsw-alias-label-tertiary)',
}

const noticeStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  padding: '8px 10px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 12,
  lineHeight: 1.5,
}

const noticeWarnStyle: CSSProperties = {
  ...noticeStyle,
  border: '1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 35%, transparent)',
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-warn-primary) 8%, transparent)',
  color: 'var(--dsw-alias-state-warn-primary)',
}

const actionRowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 10,
  flexWrap: 'wrap',
}

const providerBadgeStyle: CSSProperties = {
  padding: '2px 6px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-tertiary)',
  fontSize: 10.5,
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
}

const primaryBtnStyle: CSSProperties = {
  padding: '5px 11px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: 'none',
  backgroundColor: 'var(--dsw-alias-brand-primary)',
  color: 'var(--dsw-alias-label-primary-foreground)',
  fontSize: 12,
  fontWeight: 600,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const disabledBtnStyle: CSSProperties = {
  opacity: 0.45,
  cursor: 'not-allowed',
}

const linkBtnStyle: CSSProperties = {
  padding: 0,
  border: 'none',
  backgroundColor: 'transparent',
  color: 'var(--dsw-alias-brand-primary)',
  fontSize: 11.5,
  fontWeight: 500,
  cursor: 'pointer',
}

const bigPercentStyle: CSSProperties = {
  fontSize: 22,
  lineHeight: 1.1,
  fontWeight: 700,
  color: 'var(--dsw-alias-label-primary)',
  fontVariantNumeric: 'tabular-nums',
}

const ratioGridStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
  gap: 6,
}

const ratioCellStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 2,
  padding: '7px 8px',
  borderRadius: 'var(--dsw-radius-sm)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  minWidth: 0,
}

const ratioValueStyle: CSSProperties = {
  fontSize: 14,
  fontWeight: 600,
  color: 'var(--dsw-alias-label-primary)',
  fontVariantNumeric: 'tabular-nums',
}

const ratioLabelStyle: CSSProperties = {
  fontSize: 10.5,
  color: 'var(--dsw-alias-label-tertiary)',
}

const countLineStyle: CSSProperties = {
  fontSize: 12,
  lineHeight: 1.55,
  color: 'var(--dsw-alias-label-secondary)',
}

const segmentCardBaseStyle: CSSProperties = {
  padding: '8px 10px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l1)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  minWidth: 0,
}

const badgeStyle: CSSProperties = {
  padding: '1px 6px',
  borderRadius: 'var(--dsw-radius-sm)',
  fontSize: 10.5,
  fontWeight: 600,
  whiteSpace: 'nowrap',
}

const confidenceStyle: CSSProperties = {
  fontSize: 11.5,
  color: 'var(--dsw-alias-label-secondary)',
  fontVariantNumeric: 'tabular-nums',
}

const segmentTextStyle: CSSProperties = {
  fontSize: 12,
  lineHeight: 1.6,
  color: 'var(--dsw-alias-label-primary)',
  whiteSpace: 'pre-wrap',
  overflowWrap: 'anywhere',
}
