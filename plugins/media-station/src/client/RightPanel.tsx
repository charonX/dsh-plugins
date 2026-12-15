import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement } from 'react'
import type {
  AiCheckFinding,
  ArticleDetail,
  AspectRatio,
  MediaStationSettingsView,
  PlatformId,
  WechatStyleId,
  WechatStyleOption,
} from '../shared/api.ts'
import { renderWechatHtml } from '../shared/wechatHtml.ts'

export type RightTab = 'checks' | 'platforms' | 'assets'

export interface RightPanelProps {
  readonly articleKey: number
  readonly draftText: string
  readonly activeTab: RightTab
  readonly onTabChange: (tab: RightTab) => void
  readonly article: ArticleDetail
  readonly settings: MediaStationSettingsView
  readonly wechatStyles: readonly WechatStyleOption[]
  readonly busyAction: string | null
  readonly onRunAiCheck: () => Promise<void>
  readonly onLocateFinding: (finding: AiCheckFinding) => void
  readonly onGeneratePlatform: (platform: PlatformId, styleId?: WechatStyleId) => Promise<void>
  readonly onSavePlatform: (platform: Exclude<PlatformId, 'wechat'>, content: string) => Promise<void>
  readonly onUploadAsset: (filename: string, dataBase64: string) => Promise<void>
  readonly onImportExtraAsset: (extraId: string) => Promise<void>
  readonly onDeleteAsset: (assetName: string) => Promise<void>
  readonly onSuggestImagePrompt: (usage: 'cover' | 'inline' | 'card') => Promise<string>
  readonly onGenerateImage: (prompt: string, aspectRatio: AspectRatio) => Promise<void>
  readonly onOpenSettings: () => void
  readonly onNotify: (message: string) => void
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

function severityMeta(severity: AiCheckFinding['severity']): { label: string; color: string } {
  if (severity === 'high') return { label: '强信号', color: 'var(--dsw-alias-state-error-primary)' }
  if (severity === 'low') return { label: '弱信号', color: 'var(--dsw-alias-label-secondary)' }
  return { label: '中信号', color: 'var(--dsw-alias-state-warn-primary)' }
}

export function RightPanel(props: RightPanelProps): ReactElement {
  const [platformTab, setPlatformTab] = useState<PlatformId>('wechat')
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

  const xhsValue = xhsDraft ?? props.article.platforms.xiaohongshu
  const tuwenValue = tuwenDraft ?? props.article.platforms.wechatTuwen

  const handleFilePick = async (file: File | undefined): Promise<void> => {
    if (!file) return
    const reader = new FileReader()
    const base64 = await new Promise<string>((resolve, reject) => {
      reader.onload = () => resolve(String(reader.result ?? ''))
      reader.onerror = () => reject(new Error('读取图片失败'))
      reader.readAsDataURL(file)
    })
    await props.onUploadAsset(file.name, base64)
  }

  return (
    <aside style={panelStyle}>
      <div style={tabBarStyle}>
        {([
          ['checks', '检测与诊断'],
          ['platforms', '多平台成品'],
          ['assets', `图片 (${props.article.assets.length})`],
        ] as const).map(([key, label]) => {
          const active = props.activeTab === key
          return (
            <button
              key={key}
              type="button"
              onClick={() => props.onTabChange(key)}
              style={{
                ...tabBtnStyle,
                color: active ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-label-secondary)',
                borderBottomColor: active ? 'var(--dsw-alias-brand-primary)' : 'transparent',
                fontWeight: active ? 600 : 400,
              }}
            >
              {label}
            </button>
          )
        })}
      </div>

      <div style={bodyStyle}>
        {props.activeTab === 'checks' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={cardStyle}>
              <div style={rowBetweenStyle}>
                <span style={sectionTitleStyle}>AI 味检测（dbs-ai-check）</span>
                <button
                  type="button"
                  disabled={props.busyAction !== null}
                  onClick={() => void props.onRunAiCheck()}
                  style={primaryBtnStyle}
                >
                  {props.busyAction === 'ai-check' ? '检测中...' : '立即检测'}
                </button>
              </div>
              {props.article.latestAiCheck === null ? (
                <div style={mutedTextStyle}>
                  点击“立即检测”扫描当前底稿中的 AI 写作特征；命中后可点击任意条目直接定位到底稿对应句子并弹框改写。
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ fontSize: 12, color: 'var(--dsw-alias-label-primary)', lineHeight: 1.6 }}>
                    {props.article.latestAiCheck.summary}
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--dsw-alias-label-tertiary)' }}>
                    共 {props.article.latestAiCheck.findings.length} 处 · {props.article.latestAiCheck.model}
                  </div>
                  {props.article.latestAiCheck.findings.map((finding) => {
                    const sev = severityMeta(finding.severity)
                    return (
                      <div key={finding.id} style={findingCardStyle}>
                        <div style={rowBetweenStyle}>
                          <span style={{ fontSize: 11, fontWeight: 600, color: sev.color }}>
                            [{sev.label}] {finding.featureId} {finding.featureName}
                          </span>
                          <button
                            type="button"
                            onClick={() => props.onLocateFinding(finding)}
                            style={linkBtnStyle}
                          >
                            {finding.start !== null ? '定位并修改' : '复制原文'}
                          </button>
                        </div>
                        <div style={findingQuoteStyle}>{finding.quote}</div>
                        <div style={{ fontSize: 12, color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.55 }}>
                          {finding.issue}
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>

            {props.article.latestSkillRuns.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={sectionTitleStyle}>最近 Skill 诊断记录</div>
                {props.article.latestSkillRuns.map((run) => (
                  <div key={run.id} style={cardStyle}>
                    <div style={rowBetweenStyle}>
                      <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--dsw-alias-label-primary)' }}>
                        {run.skillId}
                      </span>
                      <button
                        type="button"
                        onClick={async () => {
                          await navigator.clipboard.writeText(run.outputMarkdown)
                          props.onNotify(`已复制 ${run.skillId} 输出`)
                        }}
                        style={linkBtnStyle}
                      >
                        复制全文
                      </button>
                    </div>
                    <pre style={skillOutputPreStyle}>{run.outputMarkdown}</pre>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {props.activeTab === 'platforms' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', gap: 6 }}>
              {([
                ['wechat', '公众号排版'],
                ['xiaohongshu', '小红书'],
                ['wechat-tuwen', '图文号'],
              ] as const).map(([pid, label]) => {
                const active = platformTab === pid
                return (
                  <button
                    key={pid}
                    type="button"
                    onClick={() => setPlatformTab(pid)}
                    style={active ? primaryBtnStyle : secondaryBtnStyle}
                  >
                    {label}
                  </button>
                )
              })}
            </div>

            {platformTab === 'wechat' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {props.wechatStyles.map((style) => {
                    const active = props.article.platforms.wechatStyleId === style.id
                    return (
                      <button
                        key={style.id}
                        type="button"
                        disabled={props.busyAction !== null}
                        onClick={() => void props.onGeneratePlatform('wechat', style.id)}
                        style={{
                          ...chipBtnStyle,
                          borderColor: active ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-border-l2)',
                          color: active ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-label-primary)',
                        }}
                        title={style.description}
                      >
                        {style.name}
                      </button>
                    )
                  })}
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    onClick={async () => {
                      await copyRichHtml(liveWechatHtml)
                      props.onNotify('已复制公众号富文本，可直接粘贴到微信公众平台')
                    }}
                    style={primaryBtnStyle}
                  >
                    一键复制公众号富文本
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await navigator.clipboard.writeText(liveWechatHtml)
                      props.onNotify('已复制 HTML 源码')
                    }}
                    style={secondaryBtnStyle}
                  >
                    复制源码
                  </button>
                </div>
                <iframe
                  title="wechat-preview"
                  sandbox=""
                  srcDoc={liveWechatHtml}
                  style={wechatIframeStyle}
                />
              </div>
            )}

            {platformTab === 'xiaohongshu' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={rowBetweenStyle}>
                  <span style={mutedTextStyle}>基于当前底稿衍生小红书标题、封面字、短段正文与标签</span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button
                      type="button"
                      disabled={props.busyAction !== null}
                      onClick={async () => {
                        setXhsDraft(null)
                        await props.onGeneratePlatform('xiaohongshu')
                      }}
                      style={primaryBtnStyle}
                    >
                      {props.busyAction === 'platform-xiaohongshu' ? '生成中...' : '生成小红书版'}
                    </button>
                  </div>
                </div>
                <textarea
                  value={xhsValue}
                  onChange={(e) => setXhsDraft(e.target.value)}
                  placeholder="点击“生成小红书版”，自动按底稿产出可直接复制的小红书成品..."
                  style={platformTextareaStyle}
                />
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    disabled={props.busyAction !== null || xhsDraft === null}
                    onClick={async () => {
                      if (xhsDraft === null) return
                      await props.onSavePlatform('xiaohongshu', xhsDraft)
                      setXhsDraft(null)
                    }}
                    style={secondaryBtnStyle}
                  >
                    保存修改
                  </button>
                  <button
                    type="button"
                    disabled={!xhsValue.trim()}
                    onClick={async () => {
                      await navigator.clipboard.writeText(xhsValue)
                      props.onNotify('已复制小红书成品')
                    }}
                    style={primaryBtnStyle}
                  >
                    一键复制
                  </button>
                </div>
              </div>
            )}

            {platformTab === 'wechat-tuwen' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={rowBetweenStyle}>
                  <span style={mutedTextStyle}>基于当前底稿衍生公众号图文（小绿书）多图卡片与配文</span>
                  <button
                    type="button"
                    disabled={props.busyAction !== null}
                    onClick={async () => {
                      setTuwenDraft(null)
                      await props.onGeneratePlatform('wechat-tuwen')
                    }}
                    style={primaryBtnStyle}
                  >
                    {props.busyAction === 'platform-wechat-tuwen' ? '生成中...' : '生成图文号版'}
                  </button>
                </div>
                <textarea
                  value={tuwenValue}
                  onChange={(e) => setTuwenDraft(e.target.value)}
                  placeholder="点击“生成图文号版”，自动产出多图卡片大纲与短配文..."
                  style={platformTextareaStyle}
                />
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    disabled={props.busyAction !== null || tuwenDraft === null}
                    onClick={async () => {
                      if (tuwenDraft === null) return
                      await props.onSavePlatform('wechat-tuwen', tuwenDraft)
                      setTuwenDraft(null)
                    }}
                    style={secondaryBtnStyle}
                  >
                    保存修改
                  </button>
                  <button
                    type="button"
                    disabled={!tuwenValue.trim()}
                    onClick={async () => {
                      await navigator.clipboard.writeText(tuwenValue)
                      props.onNotify('已复制图文号成品')
                    }}
                    style={primaryBtnStyle}
                  >
                    一键复制
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {props.activeTab === 'assets' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={cardStyle}>
              <div style={rowBetweenStyle}>
                <span style={sectionTitleStyle}>可配置生图（{props.settings.imageGen.provider}）</span>
                <button type="button" onClick={props.onOpenSettings} style={linkBtnStyle}>
                  生图配置
                </button>
              </div>
              {!props.settings.imageGen.enabled || (!props.settings.imageGen.hasApiKey && !props.settings.imageGen.hasEnvKey) ? (
                <div style={mutedTextStyle}>
                  当前未启用生图或未配置密钥（支持 Gemini / OpenAI Compatible）。点右上角“生图配置”启用并填写环境变量或密钥后，可直接在这里生成封面图并自动落盘到本篇 assets/。
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <textarea
                    value={imagePrompt}
                    onChange={(e) => setImagePrompt(e.target.value)}
                    placeholder="输入生图提示词，或点下方“从底稿提炼”自动生成封面提示词..."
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
                      <option value="3:4">3:4 小红书／图文号</option>
                      <option value="16:9">16:9 通用横图</option>
                    </select>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        disabled={props.busyAction !== null}
                        onClick={async () => {
                          const suggested = await props.onSuggestImagePrompt('cover')
                          setImagePrompt(suggested)
                        }}
                        style={secondaryBtnStyle}
                      >
                        {props.busyAction === 'suggest-prompt' ? '提炼中...' : '从底稿提炼'}
                      </button>
                      <button
                        type="button"
                        disabled={props.busyAction !== null || !imagePrompt.trim()}
                        onClick={() => void props.onGenerateImage(imagePrompt, aspectRatio)}
                        style={primaryBtnStyle}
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
                <span style={sectionTitleStyle}>本篇图片产物（{props.article.assets.length}）</span>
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
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 4 }}>
                        <button
                          type="button"
                          onClick={async () => {
                            await navigator.clipboard.writeText(`![${asset.name}](${asset.relativePath})`)
                            props.onNotify('已复制 Markdown 图片引用')
                          }}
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
                <div style={sectionTitleStyle}>
                  知识库其他图片（可一键归集到本篇）
                </div>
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
        )}
      </div>

      {previewUrl && (
        <div
          onClick={() => setPreviewUrl(null)}
          style={lightboxOverlayStyle}
        >
          <img src={previewUrl} alt="preview" style={lightboxImgStyle} />
        </div>
      )}
    </aside>
  )
}

const panelStyle: CSSProperties = {
  width: 380,
  flexShrink: 0,
  display: 'flex',
  flexDirection: 'column',
  minHeight: 0,
  borderLeft: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
}

const tabBarStyle: CSSProperties = {
  display: 'flex',
  borderBottom: '1px solid var(--dsw-alias-border-l2)',
  padding: '0 10px',
  gap: 6,
}

const tabBtnStyle: CSSProperties = {
  flex: 1,
  padding: '10px 6px',
  border: 'none',
  borderBottom: '2px solid transparent',
  backgroundColor: 'transparent',
  fontSize: 12,
  cursor: 'pointer',
}

const bodyStyle: CSSProperties = {
  flex: 1,
  overflowY: 'auto',
  padding: 14,
}

const cardStyle: CSSProperties = {
  padding: 12,
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid var(--dsw-alias-border-l1)',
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
  fontSize: 13,
  fontWeight: 600,
  color: 'var(--dsw-alias-label-primary)',
}

const mutedTextStyle: CSSProperties = {
  fontSize: 12,
  color: 'var(--dsw-alias-label-tertiary)',
  lineHeight: 1.55,
}

const findingCardStyle: CSSProperties = {
  padding: '9px 10px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l1)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
}

const findingQuoteStyle: CSSProperties = {
  paddingLeft: 8,
  borderLeft: '2px solid var(--dsw-alias-border-l3)',
  fontSize: 12,
  color: 'var(--dsw-alias-label-primary)',
  lineHeight: 1.55,
}

const skillOutputPreStyle: CSSProperties = {
  margin: 0,
  whiteSpace: 'pre-wrap',
  wordBreak: 'break-word',
  fontFamily: 'inherit',
  fontSize: 12,
  lineHeight: 1.65,
  color: 'var(--dsw-alias-label-secondary)',
  maxHeight: 280,
  overflowY: 'auto',
}

const wechatIframeStyle: CSSProperties = {
  width: '100%',
  height: 520,
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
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
  height: 92,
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

const primaryBtnStyle: CSSProperties = {
  padding: '6px 10px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: 'none',
  backgroundColor: 'var(--dsw-alias-brand-primary)',
  color: 'var(--dsw-alias-label-primary-foreground)',
  fontSize: 12,
  fontWeight: 500,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const secondaryBtnStyle: CSSProperties = {
  padding: '6px 10px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 12,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const chipBtnStyle: CSSProperties = {
  padding: '4px 9px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  fontSize: 12,
  cursor: 'pointer',
}

const linkBtnStyle: CSSProperties = {
  padding: 0,
  border: 'none',
  backgroundColor: 'transparent',
  color: 'var(--dsw-alias-brand-primary)',
  fontSize: 11,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const selectStyle: CSSProperties = {
  padding: '5px 8px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 12,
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
