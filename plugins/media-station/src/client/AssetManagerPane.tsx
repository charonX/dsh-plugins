import { useEffect, useRef, useState, type CSSProperties, type ReactElement } from 'react'
import type {
  ArticleDetail,
  AspectRatio,
  GeminiImageAspectRatio,
  GeminiImageResolution,
  MediaStationSettingsView,
} from '../shared/api.ts'
import { InlineActionMenu } from './InlineActionMenu.tsx'
import type { Translate } from './locales.ts'

export interface AssetManagerPaneProps {
  readonly article: ArticleDetail | null
  readonly settings: MediaStationSettingsView | null
  readonly busyAction: string | null
  readonly onUploadAsset: (filename: string, dataBase64: string) => Promise<void>
  readonly onImportExtraAsset: (extraId: string) => Promise<void>
  readonly onDeleteAsset: (assetName: string) => Promise<void>
  readonly onGenerateImage: (prompt: string, aspectRatio: AspectRatio) => Promise<void>
  readonly onRequestGeminiImage: (
    prompt: string,
    aspectRatio: GeminiImageAspectRatio,
    resolution: GeminiImageResolution,
  ) => void
  readonly onOpenSettings: () => void
  readonly onNotify: (text: string, type?: 'info' | 'error') => void
  readonly t: Translate
}

export function AssetManagerPane(props: AssetManagerPaneProps): ReactElement {
  const [imagePrompt, setImagePrompt] = useState('')
  const [geminiPrompt, setGeminiPrompt] = useState('')
  const [geminiAspectRatio, setGeminiAspectRatio] = useState<GeminiImageAspectRatio>('3:4')
  const [geminiResolution, setGeminiResolution] = useState<GeminiImageResolution>('2K')
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>(
    props.settings?.imageGen.defaultAspectRatio ?? '21:9',
  )
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    setImagePrompt('')
    setGeminiPrompt('')
    setPreviewUrl(null)
  }, [props.article?.summary.slug])

  useEffect(() => {
    if (props.settings) {
      setAspectRatio(props.settings.imageGen.defaultAspectRatio)
    }
  }, [props.settings])

  useEffect(() => {
    if (previewUrl === null) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setPreviewUrl(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [previewUrl])

  if (props.article === null || props.settings === null) {
    return <div style={emptyPaneStyle}>{props.t('publishEmptyTitle')}</div>
  }

  const { article, settings } = props
  const imageGenReady = settings.imageGen.enabled
    && (settings.imageGen.hasApiKey || settings.imageGen.hasEnvKey)

  const handleFilePick = async (file: File | undefined): Promise<void> => {
    if (!file) return
    try {
      const reader = new FileReader()
      const base64 = await new Promise<string>((resolve, reject) => {
        reader.onload = () => resolve(String(reader.result ?? ''))
        reader.onerror = () => reject(new Error('读取图片失败'))
        reader.readAsDataURL(file)
      })
      await props.onUploadAsset(file.name, base64)
    } catch (error) {
      props.onNotify(error instanceof Error ? error.message : '图片上传失败', 'error')
    }
  }

  const copyRef = async (text: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text)
      props.onNotify(props.t('publishCopied'))
    } catch {
      props.onNotify('复制失败，请检查浏览器剪贴板权限', 'error')
    }
  }

  return (
    <div style={rootStyle}>
      <div style={sectionCardStyle}>
        <div style={rowBetweenStyle}>
          <span style={sectionTitleStyle}>
            {props.t('assetsSectionTitle')} ({article.assets.length})
          </span>
          <div>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              style={{ display: 'none' }}
              onChange={(event) => {
                void handleFilePick(event.target.files?.[0])
                event.target.value = ''
              }}
            />
            <button
              type="button"
              disabled={props.busyAction !== null}
              onClick={() => fileInputRef.current?.click()}
              style={secondaryBtnStyle}
            >
              {props.t('assetsUpload')}
            </button>
          </div>
        </div>

        {article.assets.length === 0 ? (
          <div style={mutedTextStyle}>{props.t('assetsEmpty')}</div>
        ) : (
          <div style={assetGridStyle}>
            {article.assets.map((asset, index) => (
              <div key={asset.id} style={assetCardStyle}>
                <img
                  src={asset.url}
                  alt={asset.name}
                  onClick={() => setPreviewUrl(asset.url)}
                  style={assetImgStyle}
                />
                <div style={rowBetweenStyle}>
                  <span style={assetNameStyle} title={asset.name}>
                    {index === 0 ? props.t('assetsCurrentCover') : asset.name}
                  </span>
                  <InlineActionMenu
                    ariaLabel={asset.name}
                    compact
                    items={[
                      {
                        id: 'copy-ref',
                        label: props.t('assetsCopyRef'),
                        onSelect: () => copyRef(`![${asset.name}](${asset.relativePath})`),
                      },
                      {
                        id: 'delete',
                        label: props.t('assetsDelete'),
                        confirmLabel: props.t('assetsConfirmDelete'),
                        danger: true,
                        disabled: props.busyAction !== null,
                        onSelect: () => props.onDeleteAsset(asset.name),
                      },
                    ]}
                  />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div style={sectionCardStyle}>
        <span style={sectionTitleStyle}>{props.t('assetsSkillTitle')}</span>
        <div style={mutedTextStyle}>{props.t('assetsSkillHint')}</div>
        <textarea
          value={geminiPrompt}
          onChange={(event) => setGeminiPrompt(event.target.value)}
          placeholder={props.t('assetsSkillPromptPlaceholder')}
          style={promptInputStyle}
        />
        <div style={rowBetweenStyle}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flexWrap: 'wrap' }}>
            <select
              aria-label={props.t('assetsSkillAspect')}
              value={geminiAspectRatio}
              onChange={(event) => setGeminiAspectRatio(event.target.value as GeminiImageAspectRatio)}
              style={selectStyle}
            >
              <option value="3:4">3:4</option>
              <option value="4:3">4:3</option>
              <option value="16:9">16:9</option>
              <option value="1:1">1:1</option>
              <option value="9:16">9:16</option>
            </select>
            <select
              aria-label={props.t('assetsSkillResolution')}
              value={geminiResolution}
              onChange={(event) => setGeminiResolution(event.target.value as GeminiImageResolution)}
              style={selectStyle}
            >
              <option value="2K">2K</option>
              <option value="1K">1K</option>
            </select>
          </div>
          <button
            type="button"
            disabled={props.busyAction !== null}
            onClick={() => props.onRequestGeminiImage(geminiPrompt, geminiAspectRatio, geminiResolution)}
            style={primaryBtnStyle}
          >
            {props.t('assetsSkillSubmit')}
          </button>
        </div>
      </div>

      <div style={sectionCardStyle}>
        <div style={rowBetweenStyle}>
          <span style={sectionTitleStyle}>{props.t('assetsGenTitle')}</span>
          <button type="button" onClick={props.onOpenSettings} style={linkBtnStyle}>
            {props.t('assetsGenSetup')}
          </button>
        </div>

        {!imageGenReady ? (
          <div style={mutedTextStyle}>{props.t('assetsGenUnconfigured')}</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <textarea
              value={imagePrompt}
              onChange={(event) => setImagePrompt(event.target.value)}
              placeholder={props.t('assetsGenPromptPlaceholder')}
              style={promptInputStyle}
            />
            <div style={rowBetweenStyle}>
              <select
                value={aspectRatio}
                onChange={(event) => setAspectRatio(event.target.value as AspectRatio)}
                style={selectStyle}
              >
                <option value="21:9">21:9 公众号头图</option>
                <option value="1:1">1:1 方形插图</option>
                <option value="3:4">3:4 小红书／小绿书</option>
                <option value="16:9">16:9 通用横图</option>
              </select>
              <button
                type="button"
                disabled={props.busyAction !== null || !imagePrompt.trim()}
                onClick={() => void props.onGenerateImage(imagePrompt, aspectRatio)}
                style={primaryBtnStyle}
              >
                {props.busyAction === 'generate-image' ? props.t('assetsGenerating') : props.t('assetsGenSubmit')}
              </button>
            </div>
          </div>
        )}
      </div>

      {article.extraAssets.length > 0 && (
        <div style={sectionCardStyle}>
          <span style={sectionTitleStyle}>{props.t('assetsExtraTitle')}</span>
          <div style={assetGridStyle}>
            {article.extraAssets.slice(0, 12).map((asset) => (
              <div key={asset.id} style={assetCardStyle}>
                <img
                  src={asset.url}
                  alt={asset.name}
                  onClick={() => setPreviewUrl(asset.url)}
                  style={assetImgStyle}
                />
                <div style={rowBetweenStyle}>
                  <span style={assetNameStyle} title={asset.relativePath}>{asset.name}</span>
                  <button
                    type="button"
                    disabled={props.busyAction !== null}
                    onClick={() => void props.onImportExtraAsset(asset.id)}
                    style={linkBtnStyle}
                  >
                    {props.t('assetsImport')}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {previewUrl && (
        <div onClick={() => setPreviewUrl(null)} style={lightboxOverlayStyle}>
          <img src={previewUrl} alt="preview" style={lightboxImgStyle} />
        </div>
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

const assetGridStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
  gap: 8,
}

const assetCardStyle: CSSProperties = {
  padding: 7,
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l1)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  minWidth: 0,
}

const assetImgStyle: CSSProperties = {
  width: '100%',
  height: 76,
  objectFit: 'cover',
  borderRadius: 4,
  cursor: 'zoom-in',
  backgroundColor: 'var(--dsw-alias-bg-layer-3)',
}

const assetNameStyle: CSSProperties = {
  fontSize: 11,
  color: 'var(--dsw-alias-label-secondary)',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  minWidth: 0,
}

const promptInputStyle: CSSProperties = {
  width: '100%',
  minHeight: 70,
  resize: 'vertical',
  padding: '8px 10px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 12.5,
  lineHeight: 1.55,
  outline: 'none',
  boxSizing: 'border-box',
}

const selectStyle: CSSProperties = {
  padding: '5px 8px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 12,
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

const secondaryBtnStyle: CSSProperties = {
  padding: '4px 9px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 11.5,
  fontWeight: 500,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const linkBtnStyle: CSSProperties = {
  padding: 0,
  border: 'none',
  backgroundColor: 'transparent',
  color: 'var(--dsw-alias-brand-primary)',
  fontSize: 11.5,
  fontWeight: 500,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const lightboxOverlayStyle: CSSProperties = {
  position: 'fixed',
  inset: 0,
  backgroundColor: 'rgba(10, 14, 22, 0.72)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  zIndex: 70,
  padding: 24,
  cursor: 'zoom-out',
}

const lightboxImgStyle: CSSProperties = {
  maxWidth: '90vw',
  maxHeight: '86vh',
  borderRadius: 'var(--dsw-radius-md)',
  boxShadow: 'var(--dsw-elevation-overlay)',
}
