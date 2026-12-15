import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement } from 'react'
import type {
  ArticleDetail,
  AspectRatio,
  MediaStationSettingsView,
  PlatformId,
  WechatStyleId,
  WechatStyleOption,
} from '../shared/api.ts'
import { renderWechatHtml } from '../shared/wechatHtml.ts'
import { IconCopy, IconImage, IconLayouts } from './Icons.tsx'

export type RightTab = 'platforms' | 'assets'

export interface RightPanelProps {
  readonly articleKey: number
  readonly draftText: string
  readonly activeTab: RightTab
  readonly onTabChange: (tab: RightTab) => void
  readonly article: ArticleDetail
  readonly settings: MediaStationSettingsView
  readonly wechatStyles: readonly WechatStyleOption[]
  readonly busyAction: string | null
  readonly onGeneratePlatform: (platform: PlatformId, styleId?: WechatStyleId) => Promise<boolean>
  readonly onSavePlatform: (platform: Exclude<PlatformId, 'wechat'>, content: string) => Promise<boolean>
  readonly onUploadAsset: (filename: string, dataBase64: string) => Promise<void>
  readonly onImportExtraAsset: (extraId: string) => Promise<void>
  readonly onDeleteAsset: (assetName: string) => Promise<void>
  readonly onSuggestImagePrompt: (usage: 'cover' | 'inline' | 'card') => Promise<string | null>
  readonly onGenerateImage: (prompt: string, aspectRatio: AspectRatio) => Promise<void>
  readonly onOpenSettings: () => void
  readonly onNotify: (message: string, type?: 'info' | 'error') => void
}

async function copyRichHtml(html: string): Promise<void> {
  const parser = new DOMParser()
  const doc = parser.parseFromString(html, 'text/html')
  const bodyHtml = doc.body?.innerHTML || html
  const plainText = doc.body?.textContent || html
  if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
    const item = new ClipboardItem({
      'text/html': new Blob([bodyHtml], { type: 'text/html' }),
      'text/plain': new Blob([plainText], { type: 'text/plain' }),
    })
    await navigator.clipboard.write([item])
    return
  }
  await navigator.clipboard.writeText(bodyHtml)
}

export function RightPanel(props: RightPanelProps): ReactElement {
  const [platformTab, setPlatformTab] = useState<PlatformId>('wechat')
  const [showAllStyles, setShowAllStyles] = useState(false)
  const [xhsDraft, setXhsDraft] = useState<string | null>(null)
  const [tuwenDraft, setTuwenDraft] = useState<string | null>(null)
  const [imagePrompt, setImagePrompt] = useState('')
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>(props.settings.imageGen.defaultAspectRatio)
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    setXhsDraft(null)
    setTuwenDraft(null)
    setImagePrompt('')
    setPreviewUrl(null)
  }, [props.articleKey])

  useEffect(() => {
    setAspectRatio(props.settings.imageGen.defaultAspectRatio)
  }, [props.settings.imageGen.defaultAspectRatio])

  const liveWechatHtml = useMemo(
    () => renderWechatHtml(props.draftText, { styleId: props.article.platforms.wechatStyleId }),
    [props.draftText, props.article.platforms.wechatStyleId],
  )

  const visibleStyles = useMemo(() => {
    if (showAllStyles) return props.wechatStyles
    const topTwo = props.wechatStyles.slice(0, 2)
    const activeId = props.article.platforms.wechatStyleId
    if (topTwo.some((s) => s.id === activeId)) return topTwo
    const activeStyle = props.wechatStyles.find((s) => s.id === activeId)
    return activeStyle ? [...topTwo, activeStyle] : topTwo
  }, [props.wechatStyles, props.article.platforms.wechatStyleId, showAllStyles])

  const coverAsset = props.article.assets[0] ?? props.article.extraAssets[0] ?? null
  const xhsValue = xhsDraft ?? props.article.platforms.xiaohongshu
  const tuwenValue = tuwenDraft ?? props.article.platforms.wechatTuwen

  const safeCopyText = async (text: string, okMsg: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text)
      props.onNotify(okMsg, 'info')
    } catch {
      props.onNotify('复制失败，请检查浏览器剪贴板权限', 'error')
    }
  }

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

  return (
    <aside style={panelStyle}>
      <div style={headerRowStyle}>
        <div style={segmentedStyle}>
          <button
            type="button"
            onClick={() => props.onTabChange('platforms')}
            style={{
              ...segBtnStyle,
              ...(props.activeTab === 'platforms' ? segBtnActiveStyle : {}),
            }}
          >
            <IconLayouts size={13} />
            <span>多平台成品</span>
          </button>
          <button
            type="button"
            onClick={() => props.onTabChange('assets')}
            style={{
              ...segBtnStyle,
              ...(props.activeTab === 'assets' ? segBtnActiveStyle : {}),
            }}
          >
            <IconImage size={13} />
            <span>图片与产物</span>
          </button>
        </div>
      </div>

      {props.activeTab === 'platforms' ? (
        <div style={platformColStyle}>
          <div style={subTabBarStyle}>
            {([
              ['wechat', '公众号 HTML'],
              ['xiaohongshu', '小红书'],
              ['wechat-tuwen', '小绿书'],
            ] as const).map(([pid, label]) => {
              const active = platformTab === pid
              return (
                <button
                  key={pid}
                  type="button"
                  onClick={() => setPlatformTab(pid)}
                  style={{
                    ...subTabBtnStyle,
                    color: active ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-label-secondary)',
                    borderBottomColor: active ? 'var(--dsw-alias-state-success-primary)' : 'transparent',
                    fontWeight: active ? 600 : 500,
                  }}
                >
                  {label}
                </button>
              )
            })}
          </div>

          <div style={bodyStyle}>
            {platformTab === 'wechat' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div style={styleToolbarStyle}>
                  <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', alignItems: 'center' }}>
                    {visibleStyles.map((style) => {
                      const active = props.article.platforms.wechatStyleId === style.id
                      return (
                        <button
                          key={style.id}
                          type="button"
                          disabled={props.busyAction !== null}
                          onClick={() => void props.onGeneratePlatform('wechat', style.id)}
                          style={{
                            ...stylePillStyle,
                            ...(active ? stylePillActiveStyle : {}),
                          }}
                          title={style.description}
                        >
                          {style.name}
                        </button>
                      )
                    })}
                    {props.wechatStyles.length > 2 && (
                      <button
                        type="button"
                        onClick={() => setShowAllStyles((prev) => !prev)}
                        style={moreStylesBtnStyle}
                      >
                        {showAllStyles ? '收起' : '更多'}
                      </button>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await copyRichHtml(liveWechatHtml)
                        props.onNotify('已复制公众号富文本，可直接粘贴到微信公众平台')
                      } catch {
                        props.onNotify('复制富文本失败，请检查剪贴板权限', 'error')
                      }
                    }}
                    style={copyPrimaryBtnStyle}
                  >
                    <IconCopy size={12} />
                    <span>复制 HTML</span>
                  </button>
                </div>

                <div style={wechatPreviewCardStyle}>
                  {coverAsset && (
                    <div style={coverWrapStyle}>
                      <img
                        src={coverAsset.url}
                        alt={coverAsset.name}
                        onClick={() => setPreviewUrl(coverAsset.url)}
                        style={coverImgStyle}
                      />
                    </div>
                  )}
                  <iframe
                    title="wechat-preview"
                    sandbox=""
                    srcDoc={liveWechatHtml}
                    style={wechatIframeStyle}
                  />
                </div>
              </div>
            )}

            {platformTab === 'xiaohongshu' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={rowBetweenStyle}>
                  <span style={mutedTextStyle}>基于当前底稿衍生小红书标题、封面字、短正文与标签</span>
                  <button
                    type="button"
                    disabled={props.busyAction !== null}
                    onClick={async () => {
                      const ok = await props.onGeneratePlatform('xiaohongshu')
                      if (ok) setXhsDraft(null)
                    }}
                    style={copyPrimaryBtnStyle}
                  >
                    {props.busyAction === 'platform-xiaohongshu' ? '生成中...' : '生成小红书'}
                  </button>
                </div>
                <textarea
                  value={xhsValue}
                  onChange={(e) => setXhsDraft(e.target.value)}
                  placeholder="点击「生成小红书」，按底稿生成可直接复制的小红书版本..."
                  style={platformTextareaStyle}
                />
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    disabled={props.busyAction !== null || xhsDraft === null}
                    onClick={async () => {
                      if (xhsDraft === null) return
                      const ok = await props.onSavePlatform('xiaohongshu', xhsDraft)
                      if (ok) setXhsDraft(null)
                    }}
                    style={secondaryBtnStyle}
                  >
                    保存修改
                  </button>
                  <button
                    type="button"
                    disabled={!xhsValue.trim()}
                    onClick={() => void safeCopyText(xhsValue, '已复制小红书成品')}
                    style={copyPrimaryBtnStyle}
                  >
                    <IconCopy size={12} />
                    <span>一键复制</span>
                  </button>
                </div>
              </div>
            )}

            {platformTab === 'wechat-tuwen' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={rowBetweenStyle}>
                  <span style={mutedTextStyle}>基于当前底稿衍生公众号小绿书多图卡片与配文</span>
                  <button
                    type="button"
                    disabled={props.busyAction !== null}
                    onClick={async () => {
                      const ok = await props.onGeneratePlatform('wechat-tuwen')
                      if (ok) setTuwenDraft(null)
                    }}
                    style={copyPrimaryBtnStyle}
                  >
                    {props.busyAction === 'platform-wechat-tuwen' ? '生成中...' : '生成小绿书'}
                  </button>
                </div>
                <textarea
                  value={tuwenValue}
                  onChange={(e) => setTuwenDraft(e.target.value)}
                  placeholder="点击「生成小绿书」，产出多图卡片文案与短配文..."
                  style={platformTextareaStyle}
                />
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    disabled={props.busyAction !== null || tuwenDraft === null}
                    onClick={async () => {
                      if (tuwenDraft === null) return
                      const ok = await props.onSavePlatform('wechat-tuwen', tuwenDraft)
                      if (ok) setTuwenDraft(null)
                    }}
                    style={secondaryBtnStyle}
                  >
                    保存修改
                  </button>
                  <button
                    type="button"
                    disabled={!tuwenValue.trim()}
                    onClick={() => void safeCopyText(tuwenValue, '已复制小绿书成品')}
                    style={copyPrimaryBtnStyle}
                  >
                    <IconCopy size={12} />
                    <span>一键复制</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div style={bodyStyle}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={cardStyle}>
              <div style={rowBetweenStyle}>
                <span style={sectionTitleStyle}>可配置生图 ({props.settings.imageGen.provider})</span>
                <button type="button" onClick={props.onOpenSettings} style={linkBtnStyle}>
                  生图配置
                </button>
              </div>
              {!props.settings.imageGen.enabled || (!props.settings.imageGen.hasApiKey && !props.settings.imageGen.hasEnvKey) ? (
                <div style={mutedTextStyle}>
                  当前未启用生图或未配置密钥（支持 Gemini / OpenAI Compatible）。点「生图配置」后可直接生成封面并落盘到 assets/。
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <textarea
                    value={imagePrompt}
                    onChange={(e) => setImagePrompt(e.target.value)}
                    placeholder="输入生图提示词，或点「提炼提示词」自动生成..."
                    style={{ ...platformTextareaStyle, minHeight: 72 }}
                  />
                  <div style={rowBetweenStyle}>
                    <select
                      value={aspectRatio}
                      onChange={(e) => setAspectRatio(e.target.value as AspectRatio)}
                      style={selectStyle}
                    >
                      <option value="21:9">21:9 公众号头图</option>
                      <option value="1:1">1:1 公众号次图</option>
                      <option value="3:4">3:4 小红书／小绿书</option>
                      <option value="16:9">16:9 通用横图</option>
                    </select>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        disabled={props.busyAction !== null}
                        onClick={async () => {
                          const suggested = await props.onSuggestImagePrompt('cover')
                          if (suggested !== null && suggested.trim() !== '') {
                            setImagePrompt(suggested)
                          }
                        }}
                        style={secondaryBtnStyle}
                      >
                        {props.busyAction === 'suggest-prompt' ? '提炼中...' : '提炼提示词'}
                      </button>
                      <button
                        type="button"
                        disabled={props.busyAction !== null || !imagePrompt.trim()}
                        onClick={() => void props.onGenerateImage(imagePrompt, aspectRatio)}
                        style={copyPrimaryBtnStyle}
                      >
                        {props.busyAction === 'generate-image' ? '生成中...' : '生成图片'}
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div style={cardStyle}>
              <div style={rowBetweenStyle}>
                <span style={sectionTitleStyle}>本篇图片 ({props.article.assets.length})</span>
                <div>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    style={{ display: 'none' }}
                    onChange={(e) => {
                      void handleFilePick(e.target.files?.[0])
                      e.target.value = ''
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    style={secondaryBtnStyle}
                  >
                    上传图片
                  </button>
                </div>
              </div>
              {props.article.assets.length === 0 ? (
                <div style={mutedTextStyle}>当前文章目录 assets/ 下暂无图片。</div>
              ) : (
                <div style={assetGridStyle}>
                  {props.article.assets.map((asset) => (
                    <div key={asset.id} style={assetCardStyle}>
                      <img
                        src={asset.url}
                        alt={asset.name}
                        onClick={() => setPreviewUrl(asset.url)}
                        style={assetImgStyle}
                      />
                      <div style={assetNameStyle} title={asset.name}>{asset.name}</div>
                      <div style={rowBetweenStyle}>
                        <button
                          type="button"
                          onClick={() => void safeCopyText(`![${asset.name}](${asset.relativePath})`, '已复制 Markdown 图片引用')}
                          style={linkBtnStyle}
                        >
                          复制引用
                        </button>
                        <button
                          type="button"
                          onClick={() => void props.onDeleteAsset(asset.name)}
                          style={{ ...linkBtnStyle, color: 'var(--dsw-alias-state-error-primary)' }}
                        >
                          删除
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {props.article.extraAssets.length > 0 && (
              <div style={cardStyle}>
                <div style={sectionTitleStyle}>知识库已有图片（可一键归集）</div>
                <div style={assetGridStyle}>
                  {props.article.extraAssets.slice(0, 12).map((asset) => (
                    <div key={asset.id} style={assetCardStyle}>
                      <img
                        src={asset.url}
                        alt={asset.name}
                        onClick={() => setPreviewUrl(asset.url)}
                        style={assetImgStyle}
                      />
                      <div style={assetNameStyle} title={asset.relativePath}>{asset.relativePath}</div>
                      <button
                        type="button"
                        disabled={props.busyAction !== null}
                        onClick={() => void props.onImportExtraAsset(asset.id)}
                        style={linkBtnStyle}
                      >
                        归集到本篇
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {previewUrl && (
        <div onClick={() => setPreviewUrl(null)} style={lightboxOverlayStyle}>
          <img src={previewUrl} alt="preview" style={lightboxImgStyle} />
        </div>
      )}
    </aside>
  )
}

const panelStyle: CSSProperties = {
  width: 324,
  flexShrink: 0,
  display: 'flex',
  flexDirection: 'column',
  minHeight: 0,
  borderLeft: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
}

const headerRowStyle: CSSProperties = {
  padding: '10px 12px',
  borderBottom: '1px solid var(--dsw-alias-border-l2)',
}

const segmentedStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '1fr 1fr',
  gap: 4,
  padding: 3,
  borderRadius: 'var(--dsw-radius-md)',
  backgroundColor: 'var(--dsw-alias-bg-layer-3)',
}

const segBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 5,
  padding: '6px 8px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: 'none',
  backgroundColor: 'transparent',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 12,
  fontWeight: 500,
  cursor: 'pointer',
}

const segBtnActiveStyle: CSSProperties = {
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  boxShadow: 'var(--dsw-elevation-panel)',
  fontWeight: 600,
}

const platformColStyle: CSSProperties = {
  flex: 1,
  display: 'flex',
  flexDirection: 'column',
  minHeight: 0,
}

const subTabBarStyle: CSSProperties = {
  display: 'flex',
  gap: 14,
  padding: '0 14px',
  borderBottom: '1px solid var(--dsw-alias-border-l2)',
}

const subTabBtnStyle: CSSProperties = {
  padding: '9px 2px',
  border: 'none',
  borderBottom: '2px solid transparent',
  backgroundColor: 'transparent',
  fontSize: 12,
  cursor: 'pointer',
}

const bodyStyle: CSSProperties = {
  flex: 1,
  overflowY: 'auto',
  padding: 12,
}

const styleToolbarStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: 8,
}

const stylePillStyle: CSSProperties = {
  padding: '4px 9px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 11,
  cursor: 'pointer',
}

const stylePillActiveStyle: CSSProperties = {
  borderColor: 'var(--dsw-alias-state-success-primary)',
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 12%, var(--dsw-alias-bg-layer-1))',
  color: 'var(--dsw-alias-state-success-primary)',
  fontWeight: 600,
}

const moreStylesBtnStyle: CSSProperties = {
  padding: '3px 6px',
  border: 'none',
  backgroundColor: 'transparent',
  color: 'var(--dsw-alias-label-tertiary)',
  fontSize: 11,
  cursor: 'pointer',
}

const copyPrimaryBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  padding: '5px 10px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: 'none',
  backgroundColor: 'var(--dsw-alias-state-success-primary)',
  color: 'var(--dsw-alias-label-primary-foreground)',
  fontSize: 11,
  fontWeight: 600,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const wechatPreviewCardStyle: CSSProperties = {
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  overflow: 'hidden',
  boxShadow: 'var(--dsw-elevation-panel)',
}

const coverWrapStyle: CSSProperties = {
  padding: '12px 12px 0',
}

const coverImgStyle: CSSProperties = {
  width: '100%',
  maxHeight: 150,
  objectFit: 'cover',
  borderRadius: 'var(--dsw-radius-sm)',
  cursor: 'pointer',
  display: 'block',
}

const wechatIframeStyle: CSSProperties = {
  width: '100%',
  height: 500,
  border: 'none',
  display: 'block',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
}

const cardStyle: CSSProperties = {
  padding: 12,
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
}

const rowBetweenStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: 8,
}

const sectionTitleStyle: CSSProperties = {
  fontSize: 12,
  fontWeight: 600,
  color: 'var(--dsw-alias-label-primary)',
}

const mutedTextStyle: CSSProperties = {
  fontSize: 12,
  color: 'var(--dsw-alias-label-tertiary)',
  lineHeight: 1.55,
}

const platformTextareaStyle: CSSProperties = {
  width: '100%',
  minHeight: 340,
  resize: 'vertical',
  padding: 10,
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  fontFamily: 'inherit',
  fontSize: 13,
  lineHeight: 1.7,
  boxSizing: 'border-box',
  outline: 'none',
}

const secondaryBtnStyle: CSSProperties = {
  padding: '5px 10px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 12,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const linkBtnStyle: CSSProperties = {
  padding: 0,
  border: 'none',
  backgroundColor: 'transparent',
  color: 'var(--dsw-alias-state-success-primary)',
  fontSize: 11,
  fontWeight: 500,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const selectStyle: CSSProperties = {
  padding: '5px 8px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 12,
}

const assetGridStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
  gap: 8,
}

const assetCardStyle: CSSProperties = {
  padding: 6,
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l1)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  display: 'flex',
  flexDirection: 'column',
  gap: 5,
}

const assetImgStyle: CSSProperties = {
  width: '100%',
  height: 88,
  objectFit: 'cover',
  borderRadius: 'var(--dsw-radius-sm)',
  cursor: 'pointer',
}

const assetNameStyle: CSSProperties = {
  fontSize: 11,
  color: 'var(--dsw-alias-label-secondary)',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}

const lightboxOverlayStyle: CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: 9999,
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-bg-layer-1) 82%, transparent)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 32,
  cursor: 'zoom-out',
}

const lightboxImgStyle: CSSProperties = {
  maxWidth: '90vw',
  maxHeight: '86vh',
  borderRadius: 'var(--dsw-radius-md)',
  boxShadow: 'var(--dsw-elevation-overlay)',
}
