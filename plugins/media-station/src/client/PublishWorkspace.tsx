import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactElement,
} from 'react'
import type {
  ArticleDetail,
  ArticleSummary,
  PlatformId,
  WechatStyleId,
  WechatStyleOption,
} from '../shared/api.ts'
import { renderWechatHtml } from '../shared/wechatHtml.ts'
import { IconCopy } from './Icons.tsx'
import type { Translate } from './locales.ts'

export interface PublishWorkspaceProps {
  readonly articles: readonly ArticleSummary[]
  readonly article: ArticleDetail | null
  readonly articleKey: number
  readonly draftText: string
  readonly wechatStyles: readonly WechatStyleOption[]
  readonly busyAction: string | null
  readonly onSelectArticle: (slug: string) => Promise<void> | void
  readonly onBackToDraft: () => void
  readonly onGoDrafts: () => void
  readonly onRenderWechat: (styleId: WechatStyleId) => Promise<boolean>
  readonly onSavePlatform: (slug: string, platform: Exclude<PlatformId, 'wechat'>, content: string) => Promise<boolean>
  readonly onRequestAiPlatform: (platform: Exclude<PlatformId, 'wechat'>) => void
  readonly onFocusAssets: () => void
  readonly onNotify: (text: string, type?: 'info' | 'error') => void
  readonly t: Translate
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

export function PublishWorkspace(props: PublishWorkspaceProps): ReactElement {
  const [channel, setChannel] = useState<PlatformId>('wechat')
  const [showAllStyles, setShowAllStyles] = useState(false)
  const [xhsDraft, setXhsDraft] = useState<string | null>(null)
  const [tuwenDraft, setTuwenDraft] = useState<string | null>(null)
  const [manualActive, setManualActive] = useState<{ xiaohongshu: boolean; 'wechat-tuwen': boolean }>({
    xiaohongshu: false,
    'wechat-tuwen': false,
  })
  const [copiedChannel, setCopiedChannel] = useState<PlatformId | null>(null)
  const [savingChannel, setSavingChannel] = useState<Exclude<PlatformId, 'wechat'> | null>(null)
  const [failedChannel, setFailedChannel] = useState<Exclude<PlatformId, 'wechat'> | null>(null)

  const saveTimerRef = useRef<number | null>(null)
  const copiedTimerRef = useRef<number | null>(null)
  const inFlightRef = useRef<Promise<void> | null>(null)
  const draftValuesRef = useRef<{ xiaohongshu: string | null; 'wechat-tuwen': string | null }>({
    xiaohongshu: null,
    'wechat-tuwen': null,
  })
  const activeSlugRef = useRef<string | null>(props.article?.summary.slug ?? null)
  const onSavePlatformRef = useRef(props.onSavePlatform)
  onSavePlatformRef.current = props.onSavePlatform

  const flushPlatformSave = useCallback(async (targetSlug?: string): Promise<void> => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current)
      saveTimerRef.current = null
    }
    const slug = targetSlug ?? activeSlugRef.current
    if (!slug) return
    if (inFlightRef.current !== null) {
      await inFlightRef.current
    }
    const runLoop = async (): Promise<void> => {
      for (;;) {
        const nextPlatform: Exclude<PlatformId, 'wechat'> | null =
          draftValuesRef.current.xiaohongshu !== null
            ? 'xiaohongshu'
            : draftValuesRef.current['wechat-tuwen'] !== null
              ? 'wechat-tuwen'
              : null
        if (nextPlatform === null) break
        const valueToSave = draftValuesRef.current[nextPlatform]!
        setSavingChannel(nextPlatform)
        setFailedChannel((prev) => (prev === nextPlatform ? null : prev))
        const ok = await onSavePlatformRef.current(slug, nextPlatform, valueToSave)
        setSavingChannel((curr) => (curr === nextPlatform ? null : curr))
        if (!ok) {
          setFailedChannel(nextPlatform)
          break
        }
        if (draftValuesRef.current[nextPlatform] === valueToSave) {
          draftValuesRef.current[nextPlatform] = null
          if (activeSlugRef.current === slug) {
            if (nextPlatform === 'xiaohongshu') setXhsDraft(null)
            else setTuwenDraft(null)
          }
        }
      }
    }
    const promise = runLoop()
    inFlightRef.current = promise
    try {
      await promise
    } finally {
      if (inFlightRef.current === promise) inFlightRef.current = null
    }
  }, [])

  useEffect(() => {
    const prevSlug = activeSlugRef.current
    const nextSlug = props.article?.summary.slug ?? null
    if (prevSlug !== null && prevSlug !== nextSlug) {
      const pendingXhs = draftValuesRef.current.xiaohongshu
      const pendingTuwen = draftValuesRef.current['wechat-tuwen']
      draftValuesRef.current = { xiaohongshu: null, 'wechat-tuwen': null }
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current)
        saveTimerRef.current = null
      }
      if (pendingXhs !== null) void onSavePlatformRef.current(prevSlug, 'xiaohongshu', pendingXhs)
      if (pendingTuwen !== null) void onSavePlatformRef.current(prevSlug, 'wechat-tuwen', pendingTuwen)
    }
    activeSlugRef.current = nextSlug
    setXhsDraft(null)
    setTuwenDraft(null)
    setFailedChannel(null)
    setManualActive({ xiaohongshu: false, 'wechat-tuwen': false })
  }, [props.articleKey, props.article?.summary.slug])

  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current)
      }
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current)
      }
      const slug = activeSlugRef.current
      if (slug) {
        const pendingXhs = draftValuesRef.current.xiaohongshu
        const pendingTuwen = draftValuesRef.current['wechat-tuwen']
        draftValuesRef.current = { xiaohongshu: null, 'wechat-tuwen': null }
        if (pendingXhs !== null) void onSavePlatformRef.current(slug, 'xiaohongshu', pendingXhs)
        if (pendingTuwen !== null) void onSavePlatformRef.current(slug, 'wechat-tuwen', pendingTuwen)
      }
    }
  }, [])

  const schedulePlatformSave = useCallback((platform: Exclude<PlatformId, 'wechat'>, value: string): void => {
    draftValuesRef.current[platform] = value
    if (platform === 'xiaohongshu') setXhsDraft(value)
    else setTuwenDraft(value)
    setFailedChannel((prev) => (prev === platform ? null : prev))
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current)
    }
    saveTimerRef.current = window.setTimeout(() => {
      void flushPlatformSave()
    }, 750)
  }, [flushPlatformSave])

  const markCopied = useCallback((pid: PlatformId): void => {
    setCopiedChannel(pid)
    if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current)
    copiedTimerRef.current = window.setTimeout(() => setCopiedChannel(null), 1800)
  }, [])

  const liveWechatHtml = useMemo(() => {
    if (!props.article) return ''
    return renderWechatHtml(props.draftText, { styleId: props.article.platforms.wechatStyleId })
  }, [props.article, props.draftText])

  const visibleStyles = useMemo(() => {
    if (!props.article) return []
    if (showAllStyles) return props.wechatStyles
    const topFour = props.wechatStyles.slice(0, 4)
    const activeId = props.article.platforms.wechatStyleId
    if (topFour.some((style) => style.id === activeId)) return topFour
    const activeStyle = props.wechatStyles.find((style) => style.id === activeId)
    return activeStyle ? [...topFour, activeStyle] : topFour
  }, [props.article, props.wechatStyles, showAllStyles])

  if (props.article === null) {
    return (
      <div style={emptyStageStyle}>
        <div style={emptyCardStyle}>
          <strong style={emptyTitleStyle}>{props.t('publishEmptyTitle')}</strong>
          <button type="button" onClick={props.onGoDrafts} style={primaryBtnStyle}>
            {props.t('goToCatalog')}
          </button>
        </div>
      </div>
    )
  }

  const { article } = props
  const coverAsset = article.assets[0] ?? article.extraAssets[0] ?? null
  const xhsValue = xhsDraft ?? article.platforms.xiaohongshu
  const tuwenValue = tuwenDraft ?? article.platforms.wechatTuwen

  const handleSelectChannel = async (next: PlatformId): Promise<void> => {
    await flushPlatformSave()
    setChannel(next)
  }

  const handleSelectArticle = async (slug: string): Promise<void> => {
    await flushPlatformSave()
    await props.onSelectArticle(slug)
  }

  const renderTextChannel = (platform: Exclude<PlatformId, 'wechat'>, value: string): ReactElement => {
    const platformName = props.t(platform === 'xiaohongshu' ? 'platformXiaohongshu' : 'platformWechatTuwen')
    const showEditor = value.trim().length > 0 || manualActive[platform]
    const isSaving = savingChannel === platform
    const isFailed = failedChannel === platform
    const isPending = draftValuesRef.current[platform] !== null
    const isCopied = copiedChannel === platform

    if (!showEditor) {
      return (
        <div style={emptyCardStyle}>
          <strong style={emptyTitleStyle}>
            {props.t('publishPlatformEmptyTitle', { platform: platformName })}
          </strong>
          <span style={emptySubStyle}>{props.t('publishPlatformEmptySub')}</span>
          <div style={{ display: 'flex', gap: 8, marginTop: 4, flexWrap: 'wrap', justifyContent: 'center' }}>
            <button
              type="button"
              onClick={() => props.onRequestAiPlatform(platform)}
              style={primaryBtnStyle}
            >
              {props.t('publishGenerateWithAi', { platform: platformName })}
            </button>
            <button
              type="button"
              onClick={() => setManualActive((prev) => ({ ...prev, [platform]: true }))}
              style={secondaryBtnStyle}
            >
              {props.t('publishWriteManually')}
            </button>
          </div>
        </div>
      )
    }

    return (
      <div style={platformEditorCardStyle}>
        <div style={cardHeaderRowStyle}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <strong style={{ fontSize: 13.5 }}>{platformName}</strong>
            {isFailed ? (
              <button
                type="button"
                onClick={() => void flushPlatformSave()}
                style={retrySaveBtnStyle}
              >
                保存失败，点击重试
              </button>
            ) : (
              <span style={isSaving || isPending ? savingMetaStyle : savedMetaStyle}>
                {isSaving || isPending ? props.t('saving') : props.t('savedBadge')}
              </span>
            )}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              type="button"
              onClick={() => props.onRequestAiPlatform(platform)}
              style={secondaryBtnStyle}
            >
              {props.t('publishRewriteWithAi')}
            </button>
            <button
              type="button"
              disabled={!value.trim()}
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(value)
                  markCopied(platform)
                } catch {
                  props.onNotify('复制失败，请检查浏览器剪贴板权限', 'error')
                }
              }}
              style={successBtnStyle}
            >
              <IconCopy size={12} />
              <span>{isCopied ? props.t('publishCopied') : props.t('publishCopyText')}</span>
            </button>
          </div>
        </div>

        <textarea
          value={value}
          onChange={(event) => schedulePlatformSave(platform, event.target.value)}
          onBlur={() => void flushPlatformSave()}
          placeholder={platformName}
          style={platformTextareaStyle}
        />
      </div>
    )
  }

  return (
    <div style={rootStyle}>
      <div style={topBarStyle}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <select
            aria-label="Select draft for publish"
            value={article.summary.slug}
            onChange={(event) => void handleSelectArticle(event.target.value)}
            style={articleSelectStyle}
          >
            {props.articles.map((item) => (
              <option key={item.slug} value={item.slug}>
                {item.title || item.slug}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => {
              void flushPlatformSave()
              props.onBackToDraft()
            }}
            style={secondaryBtnStyle}
          >
            {props.t('backToDraftEdit')}
          </button>
        </div>

        <div style={channelSegStyle} role="tablist" aria-label="Publish channel">
          {([
            ['wechat', 'platformWechat'],
            ['xiaohongshu', 'platformXiaohongshu'],
            ['wechat-tuwen', 'platformWechatTuwen'],
          ] as const).map(([pid, key]) => {
            const active = channel === pid
            return (
              <button
                key={pid}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => void handleSelectChannel(pid)}
                style={{ ...channelBtnStyle, ...(active ? channelBtnActiveStyle : {}) }}
              >
                {props.t(key)}
              </button>
            )
          })}
        </div>
      </div>

      <div style={stageScrollStyle}>
        {channel === 'wechat' ? (
          <div style={wechatCardStyle}>
            <div style={wechatBarStyle}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                <div style={styleGroupStyle}>
                  {visibleStyles.map((style) => {
                    const active = article.platforms.wechatStyleId === style.id
                    return (
                      <button
                        key={style.id}
                        type="button"
                        disabled={props.busyAction !== null}
                        onClick={() => void props.onRenderWechat(style.id)}
                        style={{ ...styleBtnStyle, ...(active ? styleBtnActiveStyle : {}) }}
                        title={style.description}
                      >
                        {style.name}
                      </button>
                    )
                  })}
                </div>
                {props.wechatStyles.length > 4 && (
                  <button
                    type="button"
                    onClick={() => setShowAllStyles((prev) => !prev)}
                    style={ghostSmallBtnStyle}
                  >
                    {showAllStyles ? props.t('publishCollapseStyles') : props.t('publishMoreStyles')}
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={async () => {
                  try {
                    await copyRichHtml(liveWechatHtml)
                    markCopied('wechat')
                  } catch {
                    props.onNotify('复制排版失败，请检查浏览器剪贴板权限', 'error')
                  }
                }}
                style={successBtnStyle}
              >
                <IconCopy size={12} />
                <span>
                  {copiedChannel === 'wechat' ? props.t('publishCopied') : props.t('publishCopyWechat')}
                </span>
              </button>
            </div>

            <div style={wechatBodyWrapStyle}>
              <div style={coverBoxStyle}>
                {coverAsset ? (
                  <img src={coverAsset.url} alt={coverAsset.name} style={coverImgStyle} />
                ) : (
                  <span style={emptySubStyle}>{props.t('publishNoCover')}</span>
                )}
                <button type="button" onClick={props.onFocusAssets} style={coverActionBtnStyle}>
                  {props.t('publishChangeCover')}
                </button>
              </div>
              <iframe
                title="wechat-preview"
                sandbox=""
                srcDoc={liveWechatHtml}
                style={wechatIframeStyle}
              />
            </div>
          </div>
        ) : channel === 'xiaohongshu' ? (
          renderTextChannel('xiaohongshu', xhsValue)
        ) : (
          renderTextChannel('wechat-tuwen', tuwenValue)
        )}
      </div>
    </div>
  )
}

const rootStyle: CSSProperties = {
  flex: 1,
  minWidth: 360,
  minHeight: 0,
  display: 'flex',
  flexDirection: 'column',
  overflow: 'hidden',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
}

const topBarStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 12,
  flexWrap: 'wrap',
  padding: '9px 20px',
  borderBottom: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  flexShrink: 0,
}

const articleSelectStyle: CSSProperties = {
  maxWidth: 320,
  padding: '4px 8px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 13,
  fontWeight: 600,
  outline: 'none',
}

const channelSegStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 2,
  padding: 2,
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
}

const channelBtnStyle: CSSProperties = {
  padding: '4px 12px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: 'none',
  backgroundColor: 'transparent',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 12.5,
  fontWeight: 500,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const channelBtnActiveStyle: CSSProperties = {
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  fontWeight: 600,
  boxShadow: 'var(--dsw-elevation-panel)',
}

const stageScrollStyle: CSSProperties = {
  flex: 1,
  minHeight: 0,
  overflowY: 'auto',
  padding: '22px 28px 44px',
}

const wechatCardStyle: CSSProperties = {
  maxWidth: 740,
  margin: '0 auto',
  borderRadius: 'var(--dsw-radius-lg)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  boxShadow: 'var(--dsw-elevation-panel)',
  overflow: 'hidden',
}

const wechatBarStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 10,
  flexWrap: 'wrap',
  padding: '12px 18px',
  borderBottom: '1px solid var(--dsw-alias-border-l1)',
}

const styleGroupStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 2,
  padding: 2,
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  flexWrap: 'wrap',
}

const styleBtnStyle: CSSProperties = {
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

const ghostSmallBtnStyle: CSSProperties = {
  padding: '4px 8px',
  border: 'none',
  backgroundColor: 'transparent',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 12,
  cursor: 'pointer',
}

const wechatBodyWrapStyle: CSSProperties = {
  padding: '22px 28px 28px',
  display: 'flex',
  flexDirection: 'column',
  gap: 16,
}

const coverBoxStyle: CSSProperties = {
  position: 'relative',
  height: 160,
  borderRadius: 'var(--dsw-radius-md)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  border: '1px solid var(--dsw-alias-border-l1)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  overflow: 'hidden',
}

const coverImgStyle: CSSProperties = {
  width: '100%',
  height: '100%',
  objectFit: 'cover',
}

const coverActionBtnStyle: CSSProperties = {
  position: 'absolute',
  right: 12,
  bottom: 12,
  padding: '4px 10px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 11.5,
  fontWeight: 500,
  cursor: 'pointer',
  boxShadow: 'var(--dsw-elevation-panel)',
}

const wechatIframeStyle: CSSProperties = {
  width: '100%',
  minHeight: 560,
  border: 'none',
  backgroundColor: 'transparent',
}

const platformEditorCardStyle: CSSProperties = {
  maxWidth: 740,
  margin: '0 auto',
  padding: '18px 22px',
  borderRadius: 'var(--dsw-radius-lg)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  boxShadow: 'var(--dsw-elevation-panel)',
  display: 'flex',
  flexDirection: 'column',
  gap: 14,
}

const cardHeaderRowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 10,
  flexWrap: 'wrap',
}

const platformTextareaStyle: CSSProperties = {
  width: '100%',
  minHeight: 380,
  resize: 'vertical',
  padding: '12px 14px',
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 13.5,
  lineHeight: 1.75,
  outline: 'none',
  boxSizing: 'border-box',
}

const emptyStageStyle: CSSProperties = {
  flex: 1,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 24,
}

const emptyCardStyle: CSSProperties = {
  margin: '40px auto',
  maxWidth: 440,
  padding: '40px 28px',
  borderRadius: 'var(--dsw-radius-lg)',
  border: '1px dashed var(--dsw-alias-border-l3)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  textAlign: 'center',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  gap: 10,
}

const emptyTitleStyle: CSSProperties = {
  fontSize: 15,
  fontWeight: 600,
  color: 'var(--dsw-alias-label-primary)',
}

const emptySubStyle: CSSProperties = {
  fontSize: 12.5,
  color: 'var(--dsw-alias-label-secondary)',
  lineHeight: 1.6,
}

const savedMetaStyle: CSSProperties = {
  fontSize: 11.5,
  color: 'var(--dsw-alias-label-tertiary)',
}

const savingMetaStyle: CSSProperties = {
  fontSize: 11.5,
  color: 'var(--dsw-alias-brand-primary)',
}

const retrySaveBtnStyle: CSSProperties = {
  padding: '2px 7px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 40%, transparent)',
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent)',
  color: 'var(--dsw-alias-state-error-primary)',
  fontSize: 11.5,
  fontWeight: 600,
  cursor: 'pointer',
}

const primaryBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  padding: '6px 13px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: 'none',
  backgroundColor: 'var(--dsw-alias-brand-primary)',
  color: 'var(--dsw-alias-label-primary-foreground)',
  fontSize: 12.5,
  fontWeight: 600,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const successBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  padding: '6px 13px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: 'none',
  backgroundColor: 'var(--dsw-alias-state-success-primary)',
  color: 'var(--dsw-alias-label-primary-foreground)',
  fontSize: 12.5,
  fontWeight: 600,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const secondaryBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  padding: '5px 10px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 12,
  fontWeight: 500,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}
