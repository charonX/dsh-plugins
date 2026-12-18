import { useEffect, useMemo, useState, type CSSProperties, type ReactElement } from 'react'
import type { StyleSummary } from '../shared/api.ts'
import type { Translate } from './locales.ts'

export interface StylePickerBarProps {
  readonly target: 'wechat' | 'cards'
  readonly styles: readonly StyleSummary[]
  readonly selectedStyleId: string
  readonly selectedPaletteId: string
  readonly onSelectStyle: (styleId: string, defaultPaletteId: string) => void
  readonly onSelectPalette: (paletteId: string) => void
  readonly onExtractStyle: () => void
  readonly onRefreshStyles: () => void
  readonly t: Translate
}

export function StylePickerBar(props: StylePickerBarProps): ReactElement {
  const [previewStyle, setPreviewStyle] = useState<StyleSummary | null>(null)

  const filteredStyles = useMemo(
    () => props.styles.filter((s) => (props.target === 'wechat' ? s.hasWechat : s.hasCards)),
    [props.styles, props.target],
  )

  const activeStyle = useMemo(
    () => filteredStyles.find((s) => s.id === props.selectedStyleId) ?? filteredStyles[0] ?? null,
    [filteredStyles, props.selectedStyleId],
  )

  useEffect(() => {
    if (previewStyle === null) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setPreviewStyle(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [previewStyle])

  const activePreviewUrl = previewStyle
    ? (props.target === 'wechat' ? previewStyle.wechatPreviewUrl : previewStyle.cardsPreviewUrl)
    : null

  return (
    <div style={wrapStyle}>
      <div style={rowStyle}>
        {filteredStyles.length === 0 ? (
          <span style={mutedStyle}>{props.t('publishNoStylesHint')}</span>
        ) : (
          <div style={pillGroupStyle} role="radiogroup" aria-label="Style packs">
            {filteredStyles.map((style) => {
              const selected = activeStyle?.id === style.id
              const swatch = style.palettes.find((p) => p.id === style.defaultPalette) ?? style.palettes[0]
              return (
                <button
                  key={style.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  title={`${style.description}${style.scenes.length ? `${props.t('publishStyleScenesLabel')}${style.scenes.join(' / ')}` : ''}`}
                  onClick={() => props.onSelectStyle(style.id, style.defaultPalette)}
                  style={{ ...styleBtnStyle, ...(selected ? styleBtnActiveStyle : {}) }}
                >
                  {swatch && (
                    <span style={swatchWrapStyle} aria-hidden="true">
                      <span style={{ ...swatchDotStyle, backgroundColor: swatch.paper }} />
                      <span style={{ ...swatchDotStyle, backgroundColor: swatch.accent }} />
                    </span>
                  )}
                  <span>{style.name}</span>
                </button>
              )
            })}
          </div>
        )}

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          {activeStyle && (props.target === 'wechat' ? activeStyle.wechatPreviewUrl : activeStyle.cardsPreviewUrl) && (
            <button
              type="button"
              onClick={() => setPreviewStyle(activeStyle)}
              style={ghostBtnStyle}
            >
              {props.t('publishPreviewStyle')}
            </button>
          )}
          <button type="button" onClick={props.onRefreshStyles} style={ghostBtnStyle}>
            {props.t('publishRefreshStyles')}
          </button>
          <button type="button" onClick={props.onExtractStyle} style={ghostBtnStyle}>
            {props.t('publishExtractStyle')}
          </button>
        </div>
      </div>

      {activeStyle && activeStyle.palettes.length > 0 && (
        <div style={paletteRowStyle}>
          <span style={paletteLabelStyle}>{props.t('publishPaletteLabel')}</span>
          {activeStyle.palettes.map((palette) => {
            const active = (props.selectedPaletteId || activeStyle.defaultPalette) === palette.id
            return (
              <button
                key={palette.id}
                type="button"
                onClick={() => props.onSelectPalette(palette.id)}
                style={{ ...paletteChipStyle, ...(active ? paletteChipActiveStyle : {}) }}
              >
                <span style={{ ...paletteDotStyle, backgroundColor: palette.accent }} />
                <span>{palette.name}</span>
              </button>
            )
          })}
          {activeStyle.scenes.length > 0 && (
            <span style={sceneHintStyle}>{activeStyle.scenes.slice(0, 3).join(' · ')}</span>
          )}
        </div>
      )}

      {previewStyle && activePreviewUrl && (
        <div onClick={() => setPreviewStyle(null)} style={overlayStyle}>
          <div onClick={(e) => e.stopPropagation()} style={modalStyle}>
            <div style={modalHeaderStyle}>
              <strong style={{ fontSize: 13.5, color: 'var(--dsw-alias-label-primary)' }}>
                {previewStyle.name} · {props.target === 'wechat' ? props.t('publishPreviewWechatTitle') : props.t('publishPreviewCardsTitle')}
              </strong>
              <button type="button" onClick={() => setPreviewStyle(null)} style={ghostBtnStyle}>
                {props.t('close')}
              </button>
            </div>
            <div style={modalBodyStyle}>
              {props.target === 'wechat' ? (
                <iframe
                  title={`style-preview-${previewStyle.id}`}
                  sandbox=""
                  src={activePreviewUrl}
                  style={previewIframeStyle}
                />
              ) : (
                <img src={activePreviewUrl} alt={previewStyle.name} style={previewImgStyle} />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

const wrapStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
}

const rowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  flexWrap: 'wrap',
}

const mutedStyle: CSSProperties = {
  fontSize: 12,
  color: 'var(--dsw-alias-label-tertiary)',
}

const pillGroupStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  padding: 2,
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  flexWrap: 'wrap',
}

const styleBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  padding: '4px 10px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: 'none',
  backgroundColor: 'transparent',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 12,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const styleBtnActiveStyle: CSSProperties = {
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  fontWeight: 600,
  boxShadow: 'var(--dsw-elevation-panel)',
}

const swatchWrapStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 2,
  padding: 2,
  borderRadius: 4,
  border: '1px solid var(--dsw-alias-border-l2)',
}

const swatchDotStyle: CSSProperties = {
  width: 8,
  height: 8,
  borderRadius: 2,
  display: 'inline-block',
}

const paletteRowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  flexWrap: 'wrap',
}

const paletteLabelStyle: CSSProperties = {
  fontSize: 11.5,
  color: 'var(--dsw-alias-label-tertiary)',
}

const paletteChipStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  padding: '2px 8px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 11.5,
  cursor: 'pointer',
}

const paletteChipActiveStyle: CSSProperties = {
  borderColor: 'var(--dsw-alias-brand-primary)',
  color: 'var(--dsw-alias-label-primary)',
  fontWeight: 600,
}

const paletteDotStyle: CSSProperties = {
  width: 8,
  height: 8,
  borderRadius: '50%',
  display: 'inline-block',
  border: '1px solid var(--dsw-alias-border-l3)',
}

const sceneHintStyle: CSSProperties = {
  fontSize: 11,
  color: 'var(--dsw-alias-label-tertiary)',
  marginLeft: 'auto',
}

const ghostBtnStyle: CSSProperties = {
  padding: '3px 8px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 11.5,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const overlayStyle: CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: 80,
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-bg-layer-1) 75%, transparent)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 24,
}

const modalStyle: CSSProperties = {
  width: 'min(760px, 92vw)',
  maxHeight: '86vh',
  display: 'flex',
  flexDirection: 'column',
  borderRadius: 'var(--dsw-radius-lg)',
  border: '1px solid var(--dsw-alias-border-l3)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  boxShadow: 'var(--dsw-elevation-overlay)',
  overflow: 'hidden',
}

const modalHeaderStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  padding: '12px 16px',
  borderBottom: '1px solid var(--dsw-alias-border-l1)',
}

const modalBodyStyle: CSSProperties = {
  padding: 16,
  overflowY: 'auto',
  display: 'flex',
  justifyContent: 'center',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
}

const previewIframeStyle: CSSProperties = {
  width: '100%',
  minHeight: 520,
  border: 'none',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  borderRadius: 'var(--dsw-radius-md)',
}

const previewImgStyle: CSSProperties = {
  maxWidth: '100%',
  maxHeight: '72vh',
  borderRadius: 'var(--dsw-radius-md)',
  boxShadow: 'var(--dsw-elevation-panel)',
}
