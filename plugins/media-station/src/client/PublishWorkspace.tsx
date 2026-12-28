import {
  Fragment,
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
  CardChannel,
  CardValidationResponse,
  PlatformId,
  PublishBrief,
  PublishPlan,
  StyleSummary,
  WechatValidationResponse,
} from '../shared/api.ts'
import { CardDeckGallery } from './CardDeckGallery.tsx'
import { IconCopy } from './Icons.tsx'
import type { Translate } from './locales.ts'
import { StylePickerBar } from './StylePickerBar.tsx'

export interface PublishWorkspaceProps {
  readonly articles: readonly ArticleSummary[]
  readonly article: ArticleDetail | null
  readonly articleKey: number
  readonly styles: readonly StyleSummary[]
  readonly busyAction: string | null
  readonly onSelectArticle: (slug: string) => Promise<void> | void
  readonly onBackToDraft: () => void
  readonly onGoDrafts: () => void
  readonly onSavePlatform: (slug: string, platform: Exclude<PlatformId, 'wechat'>, content: string) => Promise<boolean>
  readonly onRequestAiPlatform: (platform: Exclude<PlatformId, 'wechat'>) => void
  readonly onRequestWechatLayout: (styleId: string, paletteId: string) => void
  readonly onRequestWechatFix: (validation: WechatValidationResponse) => void
  readonly onValidateWechat: () => Promise<WechatValidationResponse | null>
  readonly onRequestCardsGenerate: (options: {
    channel: CardChannel
    styleId: string
    paletteId: string
    pageCount?: number
    imagePolicy: 'assets-first' | 'search-fallback' | 'ai-gen'
  }) => void
  readonly onRethemeCards: (channel: CardChannel, paletteId: string, styleId?: string) => Promise<void>
  readonly onValidateCards: (channel: CardChannel, styleId?: string) => Promise<CardValidationResponse | null>
  readonly onRequestCardsFix: (channel: CardChannel, validation: CardValidationResponse) => void
  readonly onRequestCardRevise: (channel: CardChannel, posterId: string, instruction: string) => void
  readonly onApplyCardAsCover: (channel: CardChannel, filename: string) => Promise<void>
  readonly onRequestExtractStyle: () => void
  readonly onRefreshStyles: () => void
  readonly onRequestPublishPlan: (
    channel: PlatformId,
    brief: PublishBrief,
    options?: { revision?: string; previous?: PublishPlan | null },
  ) => Promise<boolean>
  readonly onRequestPublishBrief: (channel: PlatformId) => Promise<boolean>
  readonly onConfirmPublishPlan: (
    channel: PlatformId,
    selection?: { styleId?: string; paletteId?: string },
  ) => Promise<boolean>
  readonly onOpenDock: (tab: 'assets' | 'session') => void
  readonly onCloseDock: () => void
  readonly onFocusAssets: () => void
  readonly onNotify: (text: string, type?: 'info' | 'error') => void
  readonly t: Translate
}

const EMPTY_BRIEF: PublishBrief = { audience: '', goal: '', length: '', constraints: '' }

function briefOf(article: ArticleDetail | null, channel: PlatformId): PublishBrief {
  const brief = article?.publishPrep?.[channel]?.brief
  return brief === null || brief === undefined ? { ...EMPTY_BRIEF } : { ...brief }
}

function hasExistingOutput(article: ArticleDetail, channel: PlatformId): boolean {
  if (channel === 'wechat') {
    const deck = article.cards['wechat-cover']
    return article.platforms.wechatHtml.trim() !== ''
      || deck.hasHtml
      || deck.images.length > 0
  }
  const deck = article.cards[channel]
  const text = channel === 'xiaohongshu' ? article.platforms.xiaohongshu : article.platforms.wechatTuwen
  return text.trim() !== '' || deck.hasHtml || deck.images.length > 0
}

function stepOf(article: ArticleDetail | null, channel: PlatformId): 1 | 2 | 3 {
  const plan = article?.publishPrep?.[channel]?.plan
  if (plan?.confirmedAt) return 3
  if (plan) return 2
  if (article !== null && hasExistingOutput(article, channel)) return 3
  return 1
}

function platformName(platform: PlatformId): string {
  if (platform === 'wechat') return '公众号精排'
  return platform === 'xiaohongshu' ? '小红书 3:4 套图' : '小绿书 3:4 套图'
}

function outputSignature(article: ArticleDetail, channel: PlatformId): string {
  if (channel === 'wechat') {
    return [
      article.platforms.wechatHtml.length,
      article.platforms.wechatMeta?.updatedAt ?? '',
      article.cards['wechat-cover'].images.length,
      article.cards['wechat-cover'].meta?.updatedAt ?? '',
    ].join(':')
  }
  const text = channel === 'xiaohongshu' ? article.platforms.xiaohongshu : article.platforms.wechatTuwen
  const deck = article.cards[channel]
  return [text.length, deck.images.length, deck.meta?.updatedAt ?? ''].join(':')
}

function briefValueKey(brief: PublishBrief | null): string {
  if (brief === null) return 'null'
  return JSON.stringify([brief.audience, brief.goal, brief.length, brief.constraints])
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
  const [xhsDraft, setXhsDraft] = useState<string | null>(null)
  const [tuwenDraft, setTuwenDraft] = useState<string | null>(null)
  const [manualActive, setManualActive] = useState<{ xiaohongshu: boolean; 'wechat-tuwen': boolean }>({
    xiaohongshu: false,
    'wechat-tuwen': false,
  })
  const [copiedChannel, setCopiedChannel] = useState<PlatformId | null>(null)
  const [savingChannel, setSavingChannel] = useState<Exclude<PlatformId, 'wechat'> | null>(null)
  const [failedChannel, setFailedChannel] = useState<Exclude<PlatformId, 'wechat'> | null>(null)
  const [step, setStep] = useState<1 | 2 | 3>(() => stepOf(props.article, 'wechat'))
  const [briefDrafts, setBriefDrafts] = useState<Record<PlatformId, PublishBrief>>(() => ({
    wechat: briefOf(props.article, 'wechat'),
    xiaohongshu: briefOf(props.article, 'xiaohongshu'),
    'wechat-tuwen': briefOf(props.article, 'wechat-tuwen'),
  }))
  const [planBusy, setPlanBusy] = useState(false)
  const [planFailed, setPlanFailed] = useState(false)
  const [outputPending, setOutputPending] = useState(false)
  const [briefBusy, setBriefBusy] = useState(false)
  const [revision, setRevision] = useState('')
  const [showStylePicker, setShowStylePicker] = useState(false)
  const [styleDraft, setStyleDraft] = useState<{ styleId: string; paletteId: string } | null>(null)

  const wechatStyles = useMemo(() => props.styles.filter((s) => s.hasWechat), [props.styles])
  const [selectedWechatStyleId, setSelectedWechatStyleId] = useState<string>(
    props.article?.platforms.wechatMeta?.styleId || wechatStyles[0]?.id || '',
  )
  const [selectedWechatPaletteId, setSelectedWechatPaletteId] = useState<string>(
    props.article?.platforms.wechatMeta?.paletteId || wechatStyles[0]?.defaultPalette || '',
  )
  const [wechatValidation, setWechatValidation] = useState<WechatValidationResponse | null>(null)
  const [showCoverPair, setShowCoverPair] = useState(false)
  const coverPairRef = useRef<HTMLDivElement | null>(null)

  const saveTimerRef = useRef<number | null>(null)
  const copiedTimerRef = useRef<number | null>(null)
  const inFlightRef = useRef<Promise<void> | null>(null)
  const planStampRef = useRef<string>(props.article?.publishPrep?.wechat.plan?.generatedAt ?? '')
  const planBusyRef = useRef(false)
  const planRequestIdRef = useRef(0)
  const planTimeoutRef = useRef<number | null>(null)
  const briefTimeoutRef = useRef<number | null>(null)
  const briefRef = useRef<string>('null')
  const outputStampRef = useRef<string>('')
  const channelRef = useRef<PlatformId>(channel)
  channelRef.current = channel
  const draftValuesRef = useRef<{ xiaohongshu: string | null; 'wechat-tuwen': string | null }>({
    xiaohongshu: null,
    'wechat-tuwen': null,
  })
  const activeSlugRef = useRef<string | null>(props.article?.summary.slug ?? null)
  const onSavePlatformRef = useRef(props.onSavePlatform)
  onSavePlatformRef.current = props.onSavePlatform

  const lastWechatMetaKeyRef = useRef<string>('')
  const wechatMetaKey = `${props.articleKey}:${props.article?.platforms.wechatMeta?.styleId ?? ''}:${props.article?.platforms.wechatMeta?.paletteId ?? ''}:${props.article?.platforms.wechatMeta?.updatedAt ?? ''}`

  useEffect(() => {
    const meta = props.article?.platforms.wechatMeta
    if (wechatMetaKey !== lastWechatMetaKeyRef.current) {
      lastWechatMetaKeyRef.current = wechatMetaKey
      if (meta?.styleId) {
        setSelectedWechatStyleId(meta.styleId)
        if (meta.paletteId) setSelectedWechatPaletteId(meta.paletteId)
        return
      }
    }
    setSelectedWechatStyleId((prev) => {
      if (wechatStyles.some((s) => s.id === prev)) return prev
      const fallback = wechatStyles[0]
      if (fallback) setSelectedWechatPaletteId(fallback.defaultPalette)
      return fallback?.id ?? ''
    })
  }, [wechatMetaKey, props.article?.platforms.wechatMeta, wechatStyles])

  useEffect(() => {
    setWechatValidation(null)
  }, [props.articleKey, props.article?.platforms.wechatHtml])

  useEffect(() => {
    setStep(stepOf(props.article, channel))
    setRevision('')
    setPlanBusy(false)
    planBusyRef.current = false
    planRequestIdRef.current += 1
    if (planTimeoutRef.current !== null) {
      window.clearTimeout(planTimeoutRef.current)
      planTimeoutRef.current = null
    }
    setPlanFailed(false)
    setOutputPending(false)
    setBriefBusy(false)
    if (briefTimeoutRef.current !== null) {
      window.clearTimeout(briefTimeoutRef.current)
      briefTimeoutRef.current = null
    }
    setShowStylePicker(false)
    setStyleDraft(null)
    planStampRef.current = props.article?.publishPrep?.[channel]?.plan?.generatedAt ?? ''
  }, [props.articleKey, channel])

  useEffect(() => {
    setBriefDrafts({
      wechat: briefOf(props.article, 'wechat'),
      xiaohongshu: briefOf(props.article, 'xiaohongshu'),
      'wechat-tuwen': briefOf(props.article, 'wechat-tuwen'),
    })
  }, [props.articleKey])

  const briefDraft = briefDrafts[channel] ?? EMPTY_BRIEF
  const briefFromArticle = props.article?.publishPrep?.[channel]?.brief ?? null
  const setBriefDraft = (updater: PublishBrief | ((prev: PublishBrief) => PublishBrief)): void => {
    setBriefDrafts((prev) => {
      const current = prev[channel] ?? EMPTY_BRIEF
      const next = typeof updater === 'function' ? updater(current) : updater
      return { ...prev, [channel]: next }
    })
  }

  const currentPlan = props.article?.publishPrep?.[channel]?.plan ?? null
  const briefValue = briefValueKey(briefFromArticle)

  useEffect(() => {
    if (!briefBusy) return
    if (briefValue === briefRef.current) return
    setBriefBusy(false)
    if (briefFromArticle !== null) {
      setBriefDrafts((prev) => ({ ...prev, [channel]: { ...briefFromArticle } }))
    }
    if (briefTimeoutRef.current !== null) {
      window.clearTimeout(briefTimeoutRef.current)
      briefTimeoutRef.current = null
    }
  }, [briefBusy, briefValue, channel])

  useEffect(() => {
    if (planBusy && (currentPlan?.generatedAt ?? '') !== planStampRef.current) {
      planBusyRef.current = false
      setPlanBusy(false)
      setStyleDraft(null)
      if (planTimeoutRef.current !== null) {
        window.clearTimeout(planTimeoutRef.current)
        planTimeoutRef.current = null
      }
    }
  }, [planBusy, currentPlan?.generatedAt])

  useEffect(() => {
    if (currentPlan !== null) setPlanFailed(false)
  }, [currentPlan?.generatedAt])

  useEffect(() => {
    if (!outputPending || props.article === null) return
    if (outputSignature(props.article, channel) !== outputStampRef.current) setOutputPending(false)
  }, [outputPending, props.article, channel])

  useEffect(() => {
    return () => {
      if (planTimeoutRef.current !== null) window.clearTimeout(planTimeoutRef.current)
      if (briefTimeoutRef.current !== null) window.clearTimeout(briefTimeoutRef.current)
    }
  }, [])

  useEffect(() => {
    if (step === 3 && currentPlan !== null && currentPlan.confirmedAt === null) setStep(2)
  }, [step, currentPlan])

  useEffect(() => {
    if (currentPlan === null || channel !== 'wechat') return
    setSelectedWechatStyleId(currentPlan.styleId)
    if (currentPlan.paletteId !== '') setSelectedWechatPaletteId(currentPlan.paletteId)
  }, [channel, currentPlan?.styleId, currentPlan?.paletteId])

  useEffect(() => {
    if (!showCoverPair) return
    coverPairRef.current?.scrollIntoView({ block: 'start' })
  }, [showCoverPair])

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
  const wechatHtml = article.platforms.wechatHtml
  const hasWechatHtml = wechatHtml.trim().length > 0
  const flowLocked = planBusy || outputPending
  const busyTitle = outputPending
    ? props.t('publishFlowOutputBusyTitle')
    : planBusy
      ? props.t('publishFlowPlanBusyTitle')
      : ''
  const busyDetail = outputPending
    ? props.t('publishFlowOutputGenerating')
    : planBusy
      ? props.t('publishFlowPlanBusyDetail')
      : ''
  const effectiveWechatStyle = wechatStyles.find((s) => s.id === selectedWechatStyleId) ?? wechatStyles[0] ?? null
  const effectiveWechatStyleId = effectiveWechatStyle?.id ?? ''
  const effectiveWechatPaletteId = selectedWechatPaletteId || effectiveWechatStyle?.defaultPalette || ''

  const handleSelectChannel = async (next: PlatformId): Promise<void> => {
    if (next === channel) return
    await flushPlatformSave()
    const targetPrep = article.publishPrep?.[next]
    const targetStarted = targetPrep?.plan != null
      || targetPrep?.brief != null
      || hasExistingOutput(article, next)
    const localTarget = briefDrafts[next] ?? EMPTY_BRIEF
    const targetIsBlank = localTarget.audience.trim() === ''
      && localTarget.goal.trim() === ''
      && localTarget.length.trim() === ''
      && localTarget.constraints.trim() === ''
    if (!targetStarted && targetIsBlank
      && (briefDraft.audience.trim() !== '' || briefDraft.goal.trim() !== '' || briefDraft.constraints.trim() !== '')) {
      setBriefDrafts((prev) => ({
        ...prev,
        [next]: {
          audience: briefDraft.audience,
          goal: briefDraft.goal,
          length: '',
          constraints: briefDraft.constraints,
        },
      }))
    }
    setChannel(next)
  }

  const handleSelectArticle = async (slug: string): Promise<void> => {
    await flushPlatformSave()
    await props.onSelectArticle(slug)
  }

  const handleRunWechatValidate = async (): Promise<void> => {
    const res = await props.onValidateWechat()
    if (res) setWechatValidation(res)
  }

  const renderTextChannel = (platform: Exclude<PlatformId, 'wechat'>, value: string): ReactElement => {
    const platformName = props.t(platform === 'xiaohongshu' ? 'platformXiaohongshu' : 'platformWechatTuwen')
    const showEditor = value.trim().length > 0 || manualActive[platform]
    const isSaving = savingChannel === platform
    const isFailed = failedChannel === platform
    const isPending = draftValuesRef.current[platform] !== null
    const isCopied = copiedChannel === platform

    return (
      <div style={channelStackStyle}>
        {!showEditor ? (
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
        ) : (
          <div style={platformEditorCardStyle}>
            <div style={cardHeaderRowStyle}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <strong style={{ fontSize: 13.5 }}>{props.t('publishCopyCaption', { platform: platformName })}</strong>
                {isFailed ? (
                  <button
                    type="button"
                    onClick={() => void flushPlatformSave()}
                    style={retrySaveBtnStyle}
                  >
                    {props.t('publishSaveFailedRetry')}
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
                      props.onNotify(props.t('publishClipboardFailed'), 'error')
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
        )}

        <CardDeckGallery
          channel={platform}
          deck={article.cards[platform]}
          styles={props.styles}
          preferredStyleId={currentPlan?.styleId}
          preferredPaletteId={currentPlan?.paletteId}
          preferredPageCount={currentPlan?.blocks.length}
          busyAction={props.busyAction}
          onGenerateCards={props.onRequestCardsGenerate}
          onRethemeCards={props.onRethemeCards}
          onValidateCards={props.onValidateCards}
          onFixCards={props.onRequestCardsFix}
          onReviseCard={props.onRequestCardRevise}
          onApplyAsCover={props.onApplyCardAsCover}
          onExtractStyle={props.onRequestExtractStyle}
          onRefreshStyles={props.onRefreshStyles}
          t={props.t}
        />
      </div>
    )
  }

  const canRequestPlan = briefDraft.audience.trim() !== '' && briefDraft.goal.trim() !== ''
  const chosenStyleId = styleDraft?.styleId ?? currentPlan?.styleId ?? ''
  const chosenPaletteId = styleDraft?.paletteId ?? currentPlan?.paletteId ?? ''
  const eligibleStyles = props.styles.filter((item) => (channel === 'wechat' ? item.hasWechat : item.hasCards))
  const chosenStyle = eligibleStyles.find((item) => item.id === chosenStyleId) ?? null
  const chosenPalette = chosenStyle?.palettes.find((item) => item.id === chosenPaletteId) ?? null
  const channelStatusLabel = (pid: PlatformId): string => {
    if (hasExistingOutput(article, pid)) return props.t('publishFlowChannelDone')
    const state = stepOf(article, pid)
    if (state === 2) return props.t('publishFlowChannelPlan')
    if (state === 3) return props.t('publishFlowChannelConfirmed')
    return props.t('publishFlowChannelNew')
  }

  const requestPlan = async (revisionText: string): Promise<void> => {
    if (!canRequestPlan || planBusyRef.current) return
    planBusyRef.current = true
    planStampRef.current = currentPlan?.generatedAt ?? ''
    const requestId = ++planRequestIdRef.current
    const requestChannel = channel
    setPlanBusy(true)
    setPlanFailed(false)
    if (planTimeoutRef.current !== null) window.clearTimeout(planTimeoutRef.current)
    planTimeoutRef.current = window.setTimeout(() => {
      if (planRequestIdRef.current !== requestId) return
      if (!planBusyRef.current) return
      planBusyRef.current = false
      setPlanBusy(false)
      setPlanFailed(true)
    }, 45000)
    let ok = false
    try {
      ok = await props.onRequestPublishPlan(channel, briefDraft, {
        ...(revisionText.trim() === '' ? {} : { revision: revisionText.trim() }),
        ...(currentPlan === null ? {} : { previous: currentPlan }),
      })
    } catch (error) {
      props.onNotify(error instanceof Error ? error.message : String(error), 'error')
    }
    if (requestId !== planRequestIdRef.current || channelRef.current !== requestChannel) return
    if (!ok) {
      planBusyRef.current = false
      setPlanBusy(false)
      setPlanFailed(true)
      setStep(2)
      if (planTimeoutRef.current !== null) {
        window.clearTimeout(planTimeoutRef.current)
        planTimeoutRef.current = null
      }
      return
    }
    setStep(2)
    if (revisionText.trim() !== '') setRevision('')
  }

  const requestBrief = async (): Promise<void> => {
    if (briefBusy) return
    briefRef.current = briefValue
    setBriefBusy(true)
    if (briefTimeoutRef.current !== null) window.clearTimeout(briefTimeoutRef.current)
    briefTimeoutRef.current = window.setTimeout(() => {
      briefTimeoutRef.current = null
      setBriefBusy(false)
    }, 45000)
    const ok = await props.onRequestPublishBrief(channel)
    if (!ok) {
      setBriefBusy(false)
      if (briefTimeoutRef.current !== null) {
        window.clearTimeout(briefTimeoutRef.current)
        briefTimeoutRef.current = null
      }
    }
  }

  const returnToBrief = (): void => {
    setStep(1)
    setShowStylePicker(false)
  }

  const confirmPlan = async (): Promise<void> => {
    if (planBusyRef.current || currentPlan === null) return
    planBusyRef.current = true
    setPlanBusy(true)
    const ok = await props.onConfirmPublishPlan(channel, styleDraft ?? undefined)
    if (!ok) {
      planBusyRef.current = false
      setPlanBusy(false)
      return
    }
    outputStampRef.current = outputSignature(article, channel)
    setOutputPending(true)
    setShowStylePicker(false)
    planBusyRef.current = false
    setPlanBusy(false)
    setStep(3)
  }

  const renderOtherChannels = (): ReactElement => {
    const others = (['wechat', 'xiaohongshu', 'wechat-tuwen'] as const).filter((id) => id !== channel)
    return (
      <div style={flowReuseBarStyle}>
        <span style={flowNoteStyle}>{props.t('publishFlowMoreChannels')}</span>
        {others.map((pid) => {
          return (
            <button
              key={pid}
              type="button"
              onClick={() => void handleSelectChannel(pid)}
              style={secondaryBtnStyle}
            >
              {platformName(pid)} · {channelStatusLabel(pid)} →
            </button>
          )
        })}
        <span style={flowNoteStyle}>{props.t('publishFlowReuseHint')}</span>
      </div>
    )
  }

  const renderStepper = (): ReactElement => {
    const steps = [
      [1, props.t('publishFlowStep1'), props.t('publishFlowStep1Hint')],
      [2, props.t('publishFlowStep2'), props.t('publishFlowStep2Hint')],
      [3, props.t('publishFlowStep3'), props.t('publishFlowStep3Hint')],
    ] as const
    return (
      <div style={flowStepperStyle}>
        {steps.map(([num, label, hint], index) => {
          const active = step === num
          const done = step > num
          const canVisit = num === 1 || (num === 2
            ? currentPlan !== null
            : currentPlan?.confirmedAt != null || hasExistingOutput(article, channel))
          return (
            <Fragment key={num}>
              <button
                type="button"
                disabled={active || !canVisit}
                onClick={() => {
                  if (active || !canVisit) return
                  if (num === 1) returnToBrief()
                  else setStep(num)
                }}
                style={{
                  ...flowStepStyle,
                  ...(active ? flowStepActiveStyle : {}),
                  ...(done ? flowStepDoneStyle : {}),
                  cursor: active || !canVisit ? 'default' : 'pointer',
                }}
              >
                <span
                  style={{
                    ...flowStepNumStyle,
                    ...(active ? flowStepNumActiveStyle : {}),
                    ...(done ? flowStepNumDoneStyle : {}),
                  }}
                >
                  {num}
                </span>
                <span style={{ textAlign: 'left' }}>
                  <strong style={{ display: 'block', fontSize: 12.5 }}>{label}</strong>
                  <span style={{ fontSize: 11, color: 'var(--dsw-alias-label-tertiary)' }}>{hint}</span>
                </span>
              </button>
              {index < steps.length - 1 && <div style={flowStepLineStyle} />}
            </Fragment>
          )
        })}
      </div>
    )
  }

  const renderBriefStep = (): ReactElement => {
    const channels: readonly PlatformId[] = ['wechat', 'xiaohongshu', 'wechat-tuwen']
    const channelHint = (pid: PlatformId): string => {
      if (pid === 'wechat') return props.t('platformWechat')
      return pid === 'xiaohongshu' ? props.t('platformXiaohongshu') : props.t('platformWechatTuwen')
    }
    return (
      <section style={flowCardStyle}>
        <div style={flowEyebrowStyle}>{props.t('publishFlowEyebrow1')}</div>
        <h1 style={flowTitleStyle}>{props.t('publishFlowBriefTitle')}</h1>
        <p style={flowLedeStyle}>{props.t('publishFlowBriefSub')}</p>
        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
          <button
            type="button"
            disabled={briefBusy}
            onClick={() => void requestBrief()}
            style={secondaryBtnStyle}
          >
            {briefBusy ? props.t('publishFlowPrefillingBrief') : props.t('publishFlowPrefillBrief')}
          </button>
          <span style={flowNoteStyle}>{props.t('publishFlowPrefillHint')}</span>
        </div>

        <div style={flowFieldStyle}>
          <div style={flowFieldLabelStyle}>
            {props.t('publishFlowChannel')}
            <span style={flowOptionalStyle}>{props.t('publishFlowChannelHint')}</span>
          </div>
          <div style={flowChoiceRowStyle}>
            {channels.map((pid) => {
              const active = channel === pid
              return (
                <button
                  key={pid}
                  type="button"
                  aria-pressed={active}
                  onClick={() => void handleSelectChannel(pid)}
                  style={{ ...flowChoiceStyle, ...(active ? flowChoiceActiveStyle : {}) }}
                >
                  <strong>{platformName(pid)}</strong>
                  <span style={flowChoiceHintStyle}>{channelHint(pid)}</span>
                </button>
              )
            })}
          </div>
        </div>

        <div style={flowFieldStyle}>
          <label htmlFor="publish-flow-audience" style={flowFieldLabelStyle}>
            {props.t('publishFlowAudience')}
            <span style={flowRequiredStyle}>{props.t('publishFlowRequired')}</span>
          </label>
          <input
            id="publish-flow-audience"
            value={briefDraft.audience}
            placeholder={props.t('publishFlowAudiencePlaceholder')}
            onChange={(event) => setBriefDraft((prev) => ({ ...prev, audience: event.target.value }))}
            style={flowInputStyle}
          />
        </div>
        <div style={flowFieldStyle}>
          <label htmlFor="publish-flow-goal" style={flowFieldLabelStyle}>
            {props.t('publishFlowGoal')}
            <span style={flowRequiredStyle}>{props.t('publishFlowRequired')}</span>
          </label>
          <input
            id="publish-flow-goal"
            value={briefDraft.goal}
            placeholder={props.t('publishFlowGoalPlaceholder')}
            onChange={(event) => setBriefDraft((prev) => ({ ...prev, goal: event.target.value }))}
            style={flowInputStyle}
          />
        </div>
        <div style={flowFieldStyle}>
          <label htmlFor="publish-flow-length" style={flowFieldLabelStyle}>
            {props.t('publishFlowLength')}
            <span style={flowOptionalStyle}>{props.t('publishFlowOptional')}</span>
          </label>
          <input
            id="publish-flow-length"
            value={briefDraft.length}
            placeholder={props.t('publishFlowLengthPlaceholder')}
            onChange={(event) => setBriefDraft((prev) => ({ ...prev, length: event.target.value }))}
            style={flowInputStyle}
          />
        </div>
        <div style={flowFieldStyle}>
          <div style={flowFieldLabelStyle}>{props.t('publishFlowMaterials')}</div>
          <div style={flowChipRowStyle}>
            <span style={flowTagStyle}>
              {props.t('publishFlowMaterialsDraft', { count: article.summary.wordCount })}
            </span>
            <span style={flowTagStyle}>{article.assets.length} · {props.t('dockAssets')}</span>
            <button type="button" onClick={() => props.onOpenDock('assets')} style={flowInlineButtonStyle}>
              {props.t('publishFlowManageAssets')}
            </button>
          </div>
        </div>
        <div style={flowFieldStyle}>
          <label htmlFor="publish-flow-constraints" style={flowFieldLabelStyle}>
            {props.t('publishFlowConstraints')}
            <span style={flowOptionalStyle}>{props.t('publishFlowOptional')}</span>
          </label>
          <textarea
            id="publish-flow-constraints"
            value={briefDraft.constraints}
            placeholder={props.t('publishFlowConstraintsPlaceholder')}
            onChange={(event) => setBriefDraft((prev) => ({ ...prev, constraints: event.target.value }))}
            style={flowTextareaStyle}
          />
        </div>

        <div style={flowFootRowStyle}>
          <button
            type="button"
            disabled={!canRequestPlan || planBusy}
            onClick={() => void requestPlan('')}
            style={primaryBtnStyle}
          >
            {planBusy ? props.t('publishFlowGeneratingPlan') : props.t('publishFlowGeneratePlan')}
          </button>
          <button type="button" onClick={() => props.onOpenDock('session')} style={flowInlineButtonStyle}>
            {props.t('publishFlowOpenAssistant')}
          </button>
          <span style={flowNoteStyle}>{props.t('publishFlowConfirmGate')}</span>
        </div>
      </section>
    )
  }

  const renderPlanStep = (): ReactElement => {
    if (currentPlan === null) {
      return (
        <section style={flowCardStyle}>
          <div style={flowEyebrowStyle}>{props.t('publishFlowEyebrow2')}</div>
          <h1 style={flowTitleStyle}>
            {planBusy
              ? props.t('publishFlowGeneratingPlan')
              : planFailed
                ? props.t('publishFlowPlanFailedTitle')
                : props.t('publishFlowPlanNotReady')}
          </h1>
          <p style={flowLedeStyle}>
            {planFailed
              ? props.t('publishFlowPlanFailedBody')
              : props.t('publishFlowPlanPendingBody')}
          </p>
          {!planBusy && !planFailed && <p style={flowLedeStyle}>{props.t('publishFlowPlanNotReadyBody')}</p>}
          <div style={flowFootRowStyle}>
            <button
              type="button"
              disabled={planBusy || !canRequestPlan}
              onClick={() => void requestPlan('')}
              style={primaryBtnStyle}
            >
              {props.t('publishFlowRetryPlan')}
            </button>
            <button type="button" onClick={returnToBrief} style={secondaryBtnStyle}>
              {props.t('publishFlowBackBrief')}
            </button>
            <button type="button" onClick={() => props.onOpenDock('session')} style={flowInlineButtonStyle}>
              {props.t('publishFlowOpenAssistant')}
            </button>
          </div>
        </section>
      )
    }

    return (
      <section style={flowCardStyle}>
        <div style={flowEyebrowStyle}>{props.t('publishFlowEyebrow2')}</div>
        <h1 style={flowTitleStyle}>{props.t('publishFlowPlanTitle')}</h1>
        <p style={flowLedeStyle}>
          {platformName(channel)} · {briefDraft.audience}
          {briefDraft.goal === '' ? '' : ` · ${briefDraft.goal}`}
        </p>
        {!planBusy && planFailed && (
          <div style={flowFailureBannerStyle}>{props.t('publishFlowPlanFailedBody')}</div>
        )}

        <div style={flowPlanBlockStyle}>
          <div style={flowMiniLabelStyle}>{props.t('publishFlowClaim')}</div>
          <div style={flowClaimStyle}>{currentPlan.claim}</div>
        </div>
        <div style={flowPlanBlockStyle}>
          <div style={flowMiniLabelStyle}>{props.t('publishFlowPlanTitleLabel')}</div>
          <div style={flowPlanTitleStyle}>{currentPlan.title}</div>
        </div>
        <div style={flowPlanBlockStyle}>
          <div style={flowMiniLabelStyle}>
            {channel === 'wechat' ? props.t('publishFlowOutline') : props.t('publishFlowOutlineCards')}
          </div>
          <ol style={flowOutlineStyle}>
            {currentPlan.blocks.map((block, index) => (
              <li key={`${index}-${block.heading}`} style={flowOutlineItemStyle}>
                <span style={flowOutlineNoStyle}>{String(index + 1).padStart(2, '0')}</span>
                <strong style={flowBlockHeadingStyle}>{block.heading}</strong>
                <span style={flowBlockDetailStyle}>{block.detail}</span>
              </li>
            ))}
          </ol>
        </div>
        <div style={flowPlanBlockStyle}>
          <div style={flowMiniLabelStyle}>{props.t('publishFlowStyle')}</div>
          <div style={flowStyleCardStyle}>
            <div>
              <strong style={flowStyleNameStyle}>{chosenStyle?.name ?? chosenStyleId}</strong>
              {chosenPalette && (
                <span style={flowStyleReasonStyle}> · {chosenPalette.name}</span>
              )}
              <div style={flowStyleReasonStyle}>
                {styleDraft === null
                  ? currentPlan.styleReason
                  : props.t('publishFlowStyleManual')}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowStylePicker((prev) => !prev)}
              style={flowInlineButtonStyle}
            >
              {props.t('publishFlowChangeStyle')}
            </button>
          </div>
          {showStylePicker && (
            <div style={{ marginTop: 10 }}>
              <StylePickerBar
                target={channel === 'wechat' ? 'wechat' : 'cards'}
                styles={props.styles}
                selectedStyleId={chosenStyleId}
                selectedPaletteId={chosenPaletteId}
                onSelectStyle={(styleId, defaultPalette) => {
                  setStyleDraft({ styleId, paletteId: defaultPalette })
                  if (channel === 'wechat') {
                    setSelectedWechatStyleId(styleId)
                    setSelectedWechatPaletteId(defaultPalette)
                  }
                }}
                onSelectPalette={(paletteId) => {
                  setStyleDraft({
                    styleId: chosenStyleId,
                    paletteId: paletteId === '' ? chosenPaletteId : paletteId,
                  })
                  if (channel === 'wechat') setSelectedWechatPaletteId(paletteId)
                }}
                onExtractStyle={props.onRequestExtractStyle}
                onRefreshStyles={props.onRefreshStyles}
                t={props.t}
              />
            </div>
          )}
        </div>
        <div style={flowPlanBlockStyle}>
          <label htmlFor="publish-flow-revision" style={flowMiniLabelStyle}>
            {props.t('publishFlowRevise')}
          </label>
          <div style={flowRevisionRowStyle}>
            <textarea
              id="publish-flow-revision"
              value={revision}
              placeholder={props.t('publishFlowRevisePlaceholder')}
              onChange={(event) => setRevision(event.target.value)}
              style={flowTextareaStyle}
            />
            <button
              type="button"
              disabled={planBusy || revision.trim() === ''}
              onClick={() => void requestPlan(revision)}
              style={secondaryBtnStyle}
            >
              {props.t('publishFlowReviseApply')}
            </button>
          </div>
        </div>
        <div style={flowFootRowStyle}>
          <button type="button" onClick={returnToBrief} style={secondaryBtnStyle}>
            {props.t('publishFlowBackBrief')}
          </button>
          <span style={{ flex: 1 }} />
          <button
            type="button"
            disabled={planBusy || chosenStyleId === ''}
            onClick={() => void confirmPlan()}
            style={primaryBtnStyle}
          >
            {channel === 'wechat'
              ? props.t('publishFlowConfirmWechat')
              : props.t('publishFlowConfirmCards')}
          </button>
        </div>
      </section>
    )
  }

  return (
    <div style={rootStyle} aria-busy={flowLocked}>
      <div
        style={{ ...topBarStyle, ...(flowLocked ? flowLockedContentStyle : {}) }}
        inert={flowLocked ? true : undefined}
      >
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
          {(['wechat', 'xiaohongshu', 'wechat-tuwen'] as const).map((pid) => {
            const active = channel === pid
            const status = channelStatusLabel(pid)
            return (
              <button
                key={pid}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => void handleSelectChannel(pid)}
                style={{ ...channelBtnStyle, ...(active ? channelBtnActiveStyle : {}) }}
              >
                {props.t(pid === 'wechat'
                  ? 'platformWechat'
                  : pid === 'xiaohongshu'
                    ? 'platformXiaohongshu'
                    : 'platformWechatTuwen')}
                <span style={{ marginLeft: 4, fontSize: 10.5, color: 'var(--dsw-alias-label-tertiary)' }}>{status}</span>
              </button>
            )
          })}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button type="button" onClick={() => props.onOpenDock('assets')} style={secondaryBtnStyle}>
            {props.t('dockAssets')}{article.assets.length > 0 ? ` (${article.assets.length})` : ''}
          </button>
          <button type="button" onClick={() => props.onOpenDock('session')} style={secondaryBtnStyle}>
            {props.t('dockAssistant')}
          </button>
        </div>
      </div>

      <div style={stageScrollStyle}>
        <div style={flowWrapStyle}>
          {flowLocked && (
            <div role="status" aria-live="polite" style={flowBusyBannerStyle}>
              <span style={flowBusyTitleStyle}>{busyTitle}</span>
              <span style={flowBusyDetailStyle}>{busyDetail}</span>
            </div>
          )}
          <div
            inert={flowLocked ? true : undefined}
            aria-disabled={flowLocked ? true : undefined}
            style={flowLocked ? flowLockedContentStyle : undefined}
          >
            {renderStepper()}
            {step === 1 ? (
              renderBriefStep()
            ) : step === 2 ? (
              renderPlanStep()
            ) : (
              <>
                {renderOtherChannels()}
              {channel === 'wechat' ? (
          <div style={channelStackStyle}>
            <div style={wechatCardStyle}>
              <div style={wechatHeaderStyle}>
                <div style={cardHeaderRowStyle}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <strong style={{ fontSize: 13.5 }}>{props.t('publishWechatLayoutTitle')}</strong>
                    {article.platforms.wechatMeta && (
                      <span style={metaBadgeStyle}>
                        {article.platforms.wechatMeta.styleId}
                        {article.platforms.wechatMeta.paletteId ? ` · ${article.platforms.wechatMeta.paletteId}` : ''}
                      </span>
                    )}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      onClick={() => setShowCoverPair((prev) => !prev)}
                      style={secondaryBtnStyle}
                    >
                      {showCoverPair ? props.t('publishToggleCoverPairHide') : props.t('publishToggleCoverPairShow')}
                    </button>
                    {hasWechatHtml && (
                      <button
                        type="button"
                        disabled={props.busyAction !== null}
                        onClick={() => void handleRunWechatValidate()}
                        style={secondaryBtnStyle}
                      >
                        {props.busyAction === 'validate-wechat' ? props.t('publishValidating') : props.t('publishValidateWechat')}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={props.busyAction !== null || effectiveWechatStyleId === ''}
                      onClick={() => props.onRequestWechatLayout(effectiveWechatStyleId, effectiveWechatPaletteId)}
                      style={primaryBtnStyle}
                    >
                      {props.t('publishGenerateWechatLayout')}
                    </button>
                    <button
                      type="button"
                      disabled={!hasWechatHtml}
                      onClick={async () => {
                        try {
                          await copyRichHtml(wechatHtml)
                          markCopied('wechat')
                        } catch {
                          props.onNotify(props.t('publishClipboardRichFailed'), 'error')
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
                </div>

                <StylePickerBar
                  target="wechat"
                  styles={props.styles}
                  selectedStyleId={effectiveWechatStyleId}
                  selectedPaletteId={effectiveWechatPaletteId}
                  onSelectStyle={(styleId, defaultPalette) => {
                    setSelectedWechatStyleId(styleId)
                    setSelectedWechatPaletteId(defaultPalette)
                  }}
                  onSelectPalette={(paletteId) => setSelectedWechatPaletteId(paletteId)}
                  onExtractStyle={props.onRequestExtractStyle}
                  onRefreshStyles={props.onRefreshStyles}
                  t={props.t}
                />

                {wechatValidation && (
                  <div style={wechatValidation.ok ? okBannerStyle : warnBannerStyle}>
                    <div style={cardHeaderRowStyle}>
                      <span>
                        {props.t('publishWechatValidationSummary', {
                          errors: wechatValidation.errors,
                          warnings: wechatValidation.warnings,
                          count: wechatValidation.spanLeafCount,
                        })}
                      </span>
                      {(!wechatValidation.ok || wechatValidation.warnings > 0) && (
                        <button
                          type="button"
                          onClick={() => props.onRequestWechatFix(wechatValidation)}
                          style={secondaryBtnStyle}
                        >
                          {props.t('publishFixWithAi')}
                        </button>
                      )}
                    </div>
                    {wechatValidation.findings.slice(0, 5).map((f, idx) => (
                      <div key={`${f.code}-${idx}`} style={findingLineStyle}>
                        [{f.severity.toUpperCase()}] {f.code}: {f.message}
                      </div>
                    ))}
                  </div>
                )}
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

                {hasWechatHtml ? (
                  <iframe
                    title="wechat-preview"
                    sandbox=""
                    srcDoc={wechatHtml}
                    style={wechatIframeStyle}
                  />
                ) : (
                  <div style={wechatEmptyWrapStyle}>
                    <strong style={emptyTitleStyle}>{props.t('publishWechatEmptyTitle')}</strong>
                    <span style={emptySubStyle}>{props.t('publishWechatEmptySub')}</span>
                    <button
                      type="button"
                      disabled={effectiveWechatStyleId === ''}
                      onClick={() => props.onRequestWechatLayout(effectiveWechatStyleId, effectiveWechatPaletteId)}
                      style={primaryBtnStyle}
                    >
                      {props.t('publishGenerateWechatLayout')}
                    </button>
                  </div>
                )}
              </div>
            </div>

            {(showCoverPair || article.cards['wechat-cover'].images.length > 0 || article.cards['wechat-cover'].hasHtml) && (
              <div ref={coverPairRef}>
                <CardDeckGallery
                  channel="wechat-cover"
                  deck={article.cards['wechat-cover']}
                  styles={props.styles}
                  preferredStyleId={currentPlan?.styleId}
                  preferredPaletteId={currentPlan?.paletteId}
                  preferredPageCount={currentPlan?.blocks.length}
                  busyAction={props.busyAction}
                  onGenerateCards={props.onRequestCardsGenerate}
                  onRethemeCards={props.onRethemeCards}
                  onValidateCards={props.onValidateCards}
                  onFixCards={props.onRequestCardsFix}
                  onReviseCard={props.onRequestCardRevise}
                  onApplyAsCover={props.onApplyCardAsCover}
                  onExtractStyle={props.onRequestExtractStyle}
                  onRefreshStyles={props.onRefreshStyles}
                  t={props.t}
                />
              </div>
            )}
          </div>
        ) : channel === 'xiaohongshu' ? (
          renderTextChannel('xiaohongshu', xhsValue)
        ) : (
          renderTextChannel('wechat-tuwen', tuwenValue)
        )}
              </>
            )}
          </div>
        </div>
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

const channelStackStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 16,
}

const wechatCardStyle: CSSProperties = {
  maxWidth: 740,
  width: '100%',
  margin: '0 auto',
  borderRadius: 'var(--dsw-radius-lg)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  boxShadow: 'var(--dsw-elevation-panel)',
  overflow: 'hidden',
}

const wechatHeaderStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
  padding: '14px 18px',
  borderBottom: '1px solid var(--dsw-alias-border-l1)',
}

const metaBadgeStyle: CSSProperties = {
  fontSize: 11.5,
  padding: '2px 8px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-secondary)',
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

const wechatEmptyWrapStyle: CSSProperties = {
  padding: '40px 24px',
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px dashed var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  textAlign: 'center',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  gap: 10,
}

const platformEditorCardStyle: CSSProperties = {
  maxWidth: 740,
  width: '100%',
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
  minHeight: 260,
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
  margin: '12px auto',
  maxWidth: 740,
  width: '100%',
  padding: '32px 24px',
  borderRadius: 'var(--dsw-radius-lg)',
  border: '1px dashed var(--dsw-alias-border-l3)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  textAlign: 'center',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  gap: 10,
  boxSizing: 'border-box',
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

const okBannerStyle: CSSProperties = {
  padding: '8px 12px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid color-mix(in srgb, var(--dsw-alias-state-success-primary) 35%, transparent)',
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 8%, var(--dsw-alias-bg-layer-2))',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 12,
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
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
  gap: 4,
}

const findingLineStyle: CSSProperties = {
  fontSize: 11.5,
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  color: 'var(--dsw-alias-label-secondary)',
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

const flowWrapStyle: CSSProperties = {
  maxWidth: 980,
  width: '100%',
  margin: '0 auto',
}

const flowReuseBarStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  flexWrap: 'wrap',
  gap: 8,
  marginBottom: 10,
  padding: '8px 10px',
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
}

const flowStepperStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 10,
  margin: '0 0 14px',
}

const flowStepStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  border: 'none',
  background: 'transparent',
  padding: 0,
  color: 'var(--dsw-alias-label-tertiary)',
  cursor: 'default',
  textAlign: 'left',
}

const flowStepActiveStyle: CSSProperties = {
  color: 'var(--dsw-alias-label-primary)',
}

const flowStepDoneStyle: CSSProperties = {
  color: 'var(--dsw-alias-label-secondary)',
  cursor: 'pointer',
}

const flowStepNumStyle: CSSProperties = {
  width: 24,
  height: 24,
  borderRadius: '50%',
  border: '1px solid var(--dsw-alias-border-l3)',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  fontSize: 11,
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  flexShrink: 0,
}

const flowStepNumActiveStyle: CSSProperties = {
  backgroundColor: 'var(--dsw-alias-brand-primary)',
  borderColor: 'var(--dsw-alias-brand-primary)',
  color: 'var(--dsw-alias-label-primary-foreground)',
}

const flowStepNumDoneStyle: CSSProperties = {
  borderColor: 'var(--dsw-alias-state-success-primary)',
  color: 'var(--dsw-alias-state-success-primary)',
}

const flowStepLineStyle: CSSProperties = {
  flex: 1,
  height: 1,
  backgroundColor: 'var(--dsw-alias-border-l2)',
}

const flowCardStyle: CSSProperties = {
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  border: '1px solid var(--dsw-alias-border-l2)',
  borderRadius: 'var(--dsw-radius-lg)',
  boxShadow: 'var(--dsw-elevation-panel)',
  padding: '18px 24px',
}

const flowEyebrowStyle: CSSProperties = {
  fontSize: 10.5,
  letterSpacing: '.1em',
  color: 'var(--dsw-alias-label-tertiary)',
  marginBottom: 4,
}

const flowTitleStyle: CSSProperties = {
  margin: '0 0 4px',
  fontSize: 21,
  lineHeight: 1.3,
  letterSpacing: '-.01em',
}

const flowLedeStyle: CSSProperties = {
  margin: '0 0 12px',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 12.5,
}

const flowFieldStyle: CSSProperties = {
  marginBottom: 11,
}

const flowFieldLabelStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  fontSize: 12,
  fontWeight: 600,
  marginBottom: 4,
}

const flowOptionalStyle: CSSProperties = {
  fontSize: 11,
  fontWeight: 400,
  color: 'var(--dsw-alias-label-tertiary)',
}

const flowRequiredStyle: CSSProperties = {
  fontSize: 11,
  fontWeight: 400,
  color: 'var(--dsw-alias-state-error-primary)',
}

const flowChoiceRowStyle: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: 6,
}

const flowChoiceStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'flex-start',
  gap: 1,
  border: '1px solid var(--dsw-alias-border-l2)',
  borderRadius: 'var(--dsw-radius-md)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-secondary)',
  padding: '6px 12px',
  fontSize: 12,
  cursor: 'pointer',
}

const flowChoiceActiveStyle: CSSProperties = {
  borderColor: 'var(--dsw-alias-brand-primary)',
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-brand-primary) 9%, var(--dsw-alias-bg-layer-1))',
  color: 'var(--dsw-alias-label-primary)',
}

const flowChoiceHintStyle: CSSProperties = {
  fontSize: 10.5,
  color: 'var(--dsw-alias-label-tertiary)',
}

const flowInputStyle: CSSProperties = {
  width: '100%',
  border: '1px solid var(--dsw-alias-border-l2)',
  borderRadius: 'var(--dsw-radius-sm)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-primary)',
  padding: '6px 9px',
  fontSize: 12.5,
  outline: 'none',
}

const flowTextareaStyle: CSSProperties = {
  width: '100%',
  minHeight: 46,
  border: '1px solid var(--dsw-alias-border-l2)',
  borderRadius: 'var(--dsw-radius-sm)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-primary)',
  padding: '6px 9px',
  fontSize: 12.5,
  fontFamily: 'inherit',
  resize: 'vertical',
  outline: 'none',
}

const flowChipRowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  flexWrap: 'wrap',
  gap: 6,
}

const flowTagStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  padding: '2px 7px',
  borderRadius: 4,
  backgroundColor: 'var(--dsw-alias-bg-layer-3)',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 10.5,
}

const flowInlineButtonStyle: CSSProperties = {
  border: 'none',
  background: 'transparent',
  color: 'var(--dsw-alias-brand-primary)',
  padding: '2px 4px',
  fontSize: 12,
  cursor: 'pointer',
}

const flowFootRowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  flexWrap: 'wrap',
  gap: 10,
  marginTop: 10,
  paddingTop: 10,
  borderTop: '1px solid var(--dsw-alias-border-l1)',
}

const flowNoteStyle: CSSProperties = {
  color: 'var(--dsw-alias-label-tertiary)',
  fontSize: 11,
}

const flowBusyBannerStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  marginBottom: 16,
  padding: '14px 16px',
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 35%, transparent)',
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-brand-primary) 8%, var(--dsw-alias-bg-layer-2))',
  color: 'var(--dsw-alias-label-primary)',
}

const flowBusyTitleStyle: CSSProperties = {
  fontSize: 15,
  fontWeight: 700,
  lineHeight: 1.4,
}

const flowBusyDetailStyle: CSSProperties = {
  fontSize: 13.5,
  lineHeight: 1.6,
  color: 'var(--dsw-alias-label-secondary)',
}

const flowFailureBannerStyle: CSSProperties = {
  marginBottom: 10,
  padding: '6px 10px',
  borderRadius: 'var(--dsw-radius-sm)',
  backgroundColor: 'var(--dsw-alias-bg-layer-3)',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 12,
}

const flowLockedContentStyle: CSSProperties = {
  opacity: 0.55,
  pointerEvents: 'none',
  transition: 'opacity 120ms ease',
}

const flowPlanBlockStyle: CSSProperties = {
  borderTop: '1px solid var(--dsw-alias-border-l1)',
  padding: '9px 0',
}

const flowMiniLabelStyle: CSSProperties = {
  fontSize: 11,
  fontWeight: 600,
  letterSpacing: '.03em',
  color: 'var(--dsw-alias-label-tertiary)',
  marginBottom: 5,
}

const flowClaimStyle: CSSProperties = {
  fontSize: 15,
  lineHeight: 1.5,
}

const flowPlanTitleStyle: CSSProperties = {
  fontSize: 13,
}

const flowOutlineStyle: CSSProperties = {
  listStyle: 'none',
  margin: 0,
  padding: 0,
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
}

const flowOutlineItemStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'baseline',
  gap: 10,
  padding: '4px 8px',
  borderRadius: 'var(--dsw-radius-sm)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
}

const flowOutlineNoStyle: CSSProperties = {
  flex: '0 0 20px',
  fontSize: 10.5,
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  color: 'var(--dsw-alias-label-tertiary)',
}

const flowBlockHeadingStyle: CSSProperties = {
  flex: '0 0 150px',
  fontSize: 12,
}

const flowBlockDetailStyle: CSSProperties = {
  flex: 1,
  fontSize: 12,
  color: 'var(--dsw-alias-label-secondary)',
}

const flowStyleCardStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 12,
  padding: '7px 11px',
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
}

const flowStyleNameStyle: CSSProperties = {
  fontSize: 13,
}

const flowStyleReasonStyle: CSSProperties = {
  fontSize: 11,
  color: 'var(--dsw-alias-label-tertiary)',
}

const flowRevisionRowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'flex-start',
  gap: 8,
}
