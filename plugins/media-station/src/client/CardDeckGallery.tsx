import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement } from 'react'
import type {
  CardChannel,
  CardDeckState,
  CardValidationResponse,
  StyleSummary,
} from '../shared/api.ts'
import type { Translate } from './locales.ts'
import { StylePickerBar } from './StylePickerBar.tsx'

export interface CardDeckGalleryProps {
  readonly channel: CardChannel
  readonly deck: CardDeckState
  readonly styles: readonly StyleSummary[]
  readonly preferredStyleId?: string
  readonly preferredPaletteId?: string
  readonly preferredPageCount?: number
  readonly busyAction: string | null
  readonly onGenerateCards: (options: {
    channel: CardChannel
    styleId: string
    paletteId: string
    pageCount?: number
    imagePolicy: 'assets-first' | 'search-fallback' | 'ai-gen'
  }) => void
  readonly onRethemeCards: (channel: CardChannel, paletteId: string, styleId?: string) => Promise<void>
  readonly onValidateCards: (channel: CardChannel, styleId?: string) => Promise<CardValidationResponse | null>
  readonly onFixCards: (channel: CardChannel, validation: CardValidationResponse) => void
  readonly onReviseCard: (channel: CardChannel, posterId: string, instruction: string) => void
  readonly onApplyAsCover: (channel: CardChannel, filename: string) => Promise<void>
  readonly onExtractStyle: () => void
  readonly onRefreshStyles: () => void
  readonly t: Translate
}

export function CardDeckGallery(props: CardDeckGalleryProps): ReactElement {
  const cardStyles = useMemo(() => props.styles.filter((s) => s.hasCards), [props.styles])
  const preferredStyle = cardStyles.find((item) => item.id === props.preferredStyleId) ?? null
  const [selectedStyleId, setSelectedStyleId] = useState<string>(
    props.deck.meta?.styleId || preferredStyle?.id || cardStyles[0]?.id || '',
  )
  const [selectedPaletteId, setSelectedPaletteId] = useState<string>(
    props.deck.meta?.paletteId || props.preferredPaletteId || preferredStyle?.defaultPalette || cardStyles[0]?.defaultPalette || '',
  )
  const [pageCount, setPageCount] = useState<number>(
    props.preferredPageCount !== undefined && props.preferredPageCount > 0 ? props.preferredPageCount : 6,
  )
  const [imagePolicy, setImagePolicy] = useState<'assets-first' | 'search-fallback' | 'ai-gen'>('assets-first')
  const [validation, setValidation] = useState<CardValidationResponse | null>(null)
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null)
  const [reviseTarget, setReviseTarget] = useState<string | null>(null)
  const [reviseNote, setReviseNote] = useState('')

  const lastMetaKeyRef = useRef<string>('')
  const deckMetaKey = `${props.channel}:${props.deck.meta?.styleId ?? ''}:${props.deck.meta?.paletteId ?? ''}:${props.deck.meta?.updatedAt ?? ''}`

  useEffect(() => {
    if (deckMetaKey !== lastMetaKeyRef.current) {
      lastMetaKeyRef.current = deckMetaKey
      if (props.deck.meta?.styleId) {
        setSelectedStyleId(props.deck.meta.styleId)
        if (props.deck.meta.paletteId) setSelectedPaletteId(props.deck.meta.paletteId)
        return
      }
    }
    setSelectedStyleId((prev) => {
      if (cardStyles.some((s) => s.id === prev)) return prev
      const fallback = cardStyles[0]
      if (fallback) setSelectedPaletteId(fallback.defaultPalette)
      return fallback?.id ?? ''
    })
  }, [deckMetaKey, props.deck.meta?.styleId, props.deck.meta?.paletteId, cardStyles])

  useEffect(() => {
    setValidation(null)
    setReviseTarget(null)
    setReviseNote('')
  }, [props.channel, props.deck.meta?.updatedAt])

  useEffect(() => {
    if (lightboxUrl === null) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setLightboxUrl(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [lightboxUrl])

  useEffect(() => {
    if (props.preferredPageCount !== undefined && props.preferredPageCount > 0) {
      setPageCount(props.preferredPageCount)
    }
  }, [props.preferredPageCount])

  const effectiveStyle = cardStyles.find((s) => s.id === selectedStyleId) ?? cardStyles[0] ?? null
  const effectiveStyleId = effectiveStyle?.id ?? ''
  const effectivePaletteId = selectedPaletteId || effectiveStyle?.defaultPalette || ''
  const canQuickRetheme = props.deck.hasHtml
    && effectiveStyle !== null
    && (!props.deck.meta?.styleId || props.deck.meta.styleId === effectiveStyle.id)
    && effectivePaletteId !== ''
    && effectivePaletteId !== props.deck.meta?.paletteId

  const isBusy = props.busyAction !== null
  const isCoverChannel = props.channel === 'wechat-cover'

  const runValidate = async (): Promise<void> => {
    const res = await props.onValidateCards(props.channel, effectiveStyleId || undefined)
    if (res) setValidation(res)
  }

  return (
    <div style={cardBoxStyle}>
      <div style={headerRowStyle}>
        <strong style={titleStyle}>
          {isCoverChannel ? props.t('publishWechatCoverTitle') : props.t('publishCardsSectionTitle')}
        </strong>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          {!isCoverChannel && (
            <select
              aria-label="Card page count"
              value={pageCount}
              onChange={(e) => setPageCount(Number(e.target.value))}
              style={smallSelectStyle}
            >
              {Array.from(new Set([4, 6, 8, pageCount])).sort((a, b) => a - b).map((count) => (
                <option key={count} value={count}>{props.t('publishCardPageCountOption', { count })}</option>
              ))}
            </select>
          )}
          <select
            aria-label="Image source policy"
            value={imagePolicy}
            onChange={(e) => setImagePolicy(e.target.value as 'assets-first' | 'search-fallback' | 'ai-gen')}
            style={smallSelectStyle}
          >
            <option value="assets-first">{props.t('publishImagePolicyAssetsFirst')}</option>
            <option value="search-fallback">{props.t('publishImagePolicySearchFallback')}</option>
            <option value="ai-gen">{props.t('publishImagePolicyAiGen')}</option>
          </select>
          {props.deck.hasHtml && (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => void runValidate()}
              style={secondaryBtnStyle}
            >
              {props.busyAction === `validate-cards-${props.channel}` ? props.t('publishValidating') : props.t('publishValidateCards')}
            </button>
          )}
          {canQuickRetheme && (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => void props.onRethemeCards(props.channel, effectivePaletteId, effectiveStyleId)}
              style={secondaryBtnStyle}
            >
              {props.busyAction === `retheme-${props.channel}` ? props.t('publishRetheming') : props.t('publishRethemeCards')}
            </button>
          )}
          <button
            type="button"
            disabled={isBusy || effectiveStyleId === ''}
            onClick={() => props.onGenerateCards({
              channel: props.channel,
              styleId: effectiveStyleId,
              paletteId: effectivePaletteId,
              ...(isCoverChannel ? {} : { pageCount }),
              imagePolicy,
            })}
            style={primaryBtnStyle}
          >
            {isCoverChannel ? props.t('publishGenerateCoverPair') : props.t('publishGenerateCards')}
          </button>
        </div>
      </div>

      <StylePickerBar
        target="cards"
        styles={props.styles}
        selectedStyleId={effectiveStyleId}
        selectedPaletteId={effectivePaletteId}
        onSelectStyle={(styleId, defaultPalette) => {
          setSelectedStyleId(styleId)
          setSelectedPaletteId(defaultPalette)
        }}
        onSelectPalette={(paletteId) => setSelectedPaletteId(paletteId)}
        onExtractStyle={props.onExtractStyle}
        onRefreshStyles={props.onRefreshStyles}
        t={props.t}
      />

      {validation && (
        <div style={validation.ok ? okBannerStyle : warnBannerStyle}>
          <div style={headerRowStyle}>
            <span>
              {props.t('publishCardsValidationSummary', {
                checked: validation.checkedCount,
                fail: validation.failCount,
                warn: validation.warnCount,
              })}
            </span>
            {!validation.ok && (
              <button
                type="button"
                onClick={() => props.onFixCards(props.channel, validation)}
                style={secondaryBtnStyle}
              >
                {props.t('publishFixWithAi')}
              </button>
            )}
          </div>
          {validation.findings.length > 0 && (
            <div style={findingsListStyle}>
              {validation.findings.slice(0, 5).map((f, idx) => (
                <div key={`${f.posterId}-${f.rule}-${idx}`} style={findingItemStyle}>
                  [{f.severity}] {f.posterId} {f.rule}: {f.message}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {props.deck.images.length === 0 && !(isCoverChannel && props.deck.pairPreviewUrl) ? (
        <div style={emptyGalleryStyle}>
          <span>
            {isCoverChannel
              ? props.t('publishEmptyCoverPairHint')
              : props.t('publishEmptyCardsHint')}
          </span>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {isCoverChannel && props.deck.pairPreviewUrl && (
            <div style={pairBoxStyle}>
              <div style={pairMetaStyle}>{props.t('publishCoverPairPreviewLabel')}</div>
              <img
                src={props.deck.pairPreviewUrl}
                alt="wechat-cover-pair-preview"
                onClick={() => setLightboxUrl(props.deck.pairPreviewUrl)}
                style={pairPreviewImgStyle}
              />
            </div>
          )}
          <div style={isCoverChannel ? coverGridStyle : cardGridStyle}>
            {props.deck.images.map((img) => {
              const posterId = img.name.replace(/\.png$/i, '')
              return (
                <div key={img.id} style={cardTileStyle}>
                  <img
                    src={img.url}
                    alt={img.name}
                    onClick={() => setLightboxUrl(img.url)}
                    style={isCoverChannel ? coverTileImgStyle : cardTileImgStyle}
                  />
                  <div style={tileFooterStyle}>
                    <span style={tileNameStyle} title={img.name}>{img.name}</span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <a href={img.url} download={img.name} style={linkActionStyle}>
                        {props.t('publishDownloadCard')}
                      </a>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void props.onApplyAsCover(props.channel, img.name)}
                        style={linkActionStyle}
                      >
                        {props.t('publishSetAsCover')}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setReviseTarget(posterId)
                          setReviseNote('')
                        }}
                        style={linkActionStyle}
                      >
                        {props.t('publishReviseCard')}
                      </button>
                    </div>
                  </div>
                  {reviseTarget === posterId && (
                    <div style={reviseBoxStyle}>
                      <input
                        value={reviseNote}
                        onChange={(e) => setReviseNote(e.target.value)}
                        placeholder={props.t('publishRevisePlaceholder', { posterId })}
                        style={reviseInputStyle}
                      />
                      <button
                        type="button"
                        onClick={() => {
                          props.onReviseCard(props.channel, posterId, reviseNote)
                          setReviseTarget(null)
                        }}
                        style={primaryBtnStyle}
                      >
                        {props.t('publishSendToAi')}
                      </button>
                      <button type="button" onClick={() => setReviseTarget(null)} style={secondaryBtnStyle}>
                        {props.t('cancel')}
                      </button>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )}

      {lightboxUrl && (
        <div onClick={() => setLightboxUrl(null)} style={lightboxStyle}>
          <img src={lightboxUrl} alt="card preview" style={lightboxImgStyle} />
        </div>
      )}
    </div>
  )
}

const cardBoxStyle: CSSProperties = {
  maxWidth: 740,
  margin: '0 auto',
  padding: '16px 20px',
  borderRadius: 'var(--dsw-radius-lg)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  boxShadow: 'var(--dsw-elevation-panel)',
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
}

const headerRowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  flexWrap: 'wrap',
}

const titleStyle: CSSProperties = {
  fontSize: 13.5,
  fontWeight: 600,
  color: 'var(--dsw-alias-label-primary)',
}

const smallSelectStyle: CSSProperties = {
  padding: '4px 8px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 11.5,
}

const primaryBtnStyle: CSSProperties = {
  padding: '5px 12px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: 'none',
  backgroundColor: 'var(--dsw-alias-brand-primary)',
  color: 'var(--dsw-alias-label-primary-foreground)',
  fontSize: 12,
  fontWeight: 600,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const secondaryBtnStyle: CSSProperties = {
  padding: '4px 10px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 11.5,
  fontWeight: 500,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const okBannerStyle: CSSProperties = {
  padding: '8px 12px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid color-mix(in srgb, var(--dsw-alias-state-success-primary) 35%, transparent)',
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 8%, var(--dsw-alias-bg-layer-2))',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 12,
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
}

const warnBannerStyle: CSSProperties = {
  padding: '8px 12px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 40%, transparent)',
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-warn-primary) 10%, var(--dsw-alias-bg-layer-2))',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 12,
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
}

const findingsListStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 3,
  fontSize: 11.5,
  color: 'var(--dsw-alias-label-secondary)',
}

const findingItemStyle: CSSProperties = {
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  wordBreak: 'break-word',
}

const emptyGalleryStyle: CSSProperties = {
  padding: '22px 16px',
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px dashed var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-tertiary)',
  fontSize: 12,
  textAlign: 'center',
}

const pairBoxStyle: CSSProperties = {
  padding: 10,
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid var(--dsw-alias-border-l1)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
}

const pairMetaStyle: CSSProperties = {
  fontSize: 11.5,
  color: 'var(--dsw-alias-label-secondary)',
}

const pairPreviewImgStyle: CSSProperties = {
  width: '100%',
  maxHeight: 220,
  objectFit: 'contain',
  cursor: 'zoom-in',
  borderRadius: 4,
}

const cardGridStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))',
  gap: 12,
}

const coverGridStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))',
  gap: 12,
}

const cardTileStyle: CSSProperties = {
  padding: 8,
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid var(--dsw-alias-border-l1)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  minWidth: 0,
}

const cardTileImgStyle: CSSProperties = {
  width: '100%',
  aspectRatio: '3 / 4',
  objectFit: 'cover',
  borderRadius: 'var(--dsw-radius-sm)',
  cursor: 'zoom-in',
  backgroundColor: 'var(--dsw-alias-bg-layer-3)',
}

const coverTileImgStyle: CSSProperties = {
  width: '100%',
  height: 132,
  objectFit: 'contain',
  borderRadius: 'var(--dsw-radius-sm)',
  cursor: 'zoom-in',
  backgroundColor: 'var(--dsw-alias-bg-layer-3)',
}

const tileFooterStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  minWidth: 0,
}

const tileNameStyle: CSSProperties = {
  fontSize: 11.5,
  fontWeight: 600,
  color: 'var(--dsw-alias-label-primary)',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}

const linkActionStyle: CSSProperties = {
  padding: 0,
  border: 'none',
  backgroundColor: 'transparent',
  color: 'var(--dsw-alias-brand-primary)',
  fontSize: 11,
  cursor: 'pointer',
  textDecoration: 'none',
}

const reviseBoxStyle: CSSProperties = {
  display: 'flex',
  gap: 6,
  flexWrap: 'wrap',
}

const reviseInputStyle: CSSProperties = {
  flex: '1 1 120px',
  minWidth: 0,
  padding: '4px 8px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 11.5,
  outline: 'none',
}

const lightboxStyle: CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: 85,
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-bg-layer-1) 78%, transparent)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 24,
  cursor: 'zoom-out',
}

const lightboxImgStyle: CSSProperties = {
  maxWidth: '90vw',
  maxHeight: '88vh',
  borderRadius: 'var(--dsw-radius-md)',
  boxShadow: 'var(--dsw-elevation-overlay)',
}
