import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type { CreateBotInput, UpdateBotInput } from '../remote.ts'
import {
  DEFAULT_BOT_ID,
  MEMORY_MODES,
  type BotModelOverride,
  type BotStatus,
  type BotView,
  type CoreMemoryView,
  type DispatchView,
  type MemoryMode,
  type SessionCandidateView,
  type StewardStatusView,
} from '../wire-types.ts'
import type { ModelCatalogLike, WeixinPanelState } from './weixin.ts'
import css from './StewardPage.module.css'

export interface StewardPageInjected {
  readonly readStatus: () => Promise<StewardStatusView | undefined>
  readonly createBot: (input: CreateBotInput) => Promise<{ readonly ok: true; readonly bot: BotView } | { readonly ok: false; readonly error: string }>
  readonly updateBot: (input: UpdateBotInput) => Promise<{ readonly ok: true; readonly bot: BotView } | { readonly ok: false; readonly error: string }>
  readonly deleteBot: (botId: string) => Promise<{ readonly ok: boolean; readonly error?: string }>
  readonly ensureBotSession: (botId: string) => Promise<BotView | undefined>
  readonly setBotSession: (botId: string, sessionId: string | null) => Promise<{ readonly ok: boolean; readonly error?: string }>
  readonly listDispatches: (botId: string) => Promise<readonly DispatchView[]>
  readonly readCoreMemory: (botId: string) => Promise<CoreMemoryView | undefined>
  readonly listSessions: () => Promise<readonly SessionCandidateView[]>
  readonly readModelCatalog: () => Promise<ModelCatalogLike | undefined>
  readonly readWeixinState: () => Promise<WeixinPanelState>
  readonly bindWeixinChat: (input: {
    readonly weixinBotId: string
    readonly conversationKey: string
    readonly sessionId: string
    readonly targetWorkspace: string
    readonly currentWorkspace?: string
  }) => Promise<{ readonly ok: boolean; readonly error?: string }>
  readonly openSession: (sessionId: string) => void
}

function candidateLabel(candidate: SessionCandidateView, currentBotId: string, boundLabel: string): string {
  const title = candidate.title ?? candidate.sessionId
  const where = candidate.workspacePath ?? candidate.cwd
  const clipped = title.length > 44 ? `${title.slice(0, 41)}...` : title
  const base = where === '' ? clipped : `${clipped} · ${where}`
  if (candidate.boundBotId !== undefined && candidate.boundBotId !== currentBotId) {
    return `${base} [${boundLabel}: ${candidate.boundBotId}]`
  }
  return base
}

function joinClasses(...names: Array<string | undefined>): string {
  return names.filter((name): name is string => name !== undefined && name !== '').join(' ')
}

function botStatusClass(status: BotStatus): string {
  if (status === 'running') return joinClasses(css.badge, css.badgeRunning)
  if (status === 'idle') return joinClasses(css.badge, css.badgeIdle)
  if (status === 'disabled') return joinClasses(css.badge, css.badgeDisabled)
  return joinClasses(css.badge, css.badgeOffline)
}

function dispatchStatusClass(status: 'running' | 'idle' | 'ended'): string {
  if (status === 'running') return joinClasses(css.badge, css.badgeRunning)
  if (status === 'idle') return joinClasses(css.badge, css.badgeIdle)
  return joinClasses(css.badge)
}

function modelOptionValue(provider: string, model: string): string {
  return JSON.stringify([provider, model])
}

function parseModelOptionValue(value: string): { readonly provider: string; readonly model: string } | undefined {
  if (value === '') return undefined
  try {
    const parsed: unknown = JSON.parse(value)
    if (
      Array.isArray(parsed)
      && parsed.length === 2
      && typeof parsed[0] === 'string'
      && typeof parsed[1] === 'string'
      && parsed[0] !== ''
      && parsed[1] !== ''
    ) {
      return { provider: parsed[0], model: parsed[1] }
    }
  } catch {
  }
  return undefined
}

function formatModelOptionFallback(value: string): string {
  const parsed = parseModelOptionValue(value)
  return parsed ? `${parsed.provider} / ${parsed.model}` : value
}

export function StewardPage({
  t,
  readStatus,
  createBot,
  updateBot,
  deleteBot,
  ensureBotSession,
  setBotSession,
  listDispatches,
  readCoreMemory,
  listSessions,
  readModelCatalog,
  readWeixinState,
  bindWeixinChat,
  openSession,
}: PropsRuntime<'main'> & InjectFace<StewardPageInjected> & PropsLocale<'dshManager'>) {
  const [status, setStatus] = useState<StewardStatusView | undefined>(undefined)
  const [selectedBotId, setSelectedBotId] = useState<string>(DEFAULT_BOT_ID)
  const [botDispatches, setBotDispatches] = useState<readonly DispatchView[]>([])
  const [botMemory, setBotMemory] = useState<CoreMemoryView | undefined>(undefined)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [sessions, setSessions] = useState<readonly SessionCandidateView[]>([])
  const [catalog, setCatalog] = useState<ModelCatalogLike | undefined>(undefined)
  const [weixin, setWeixin] = useState<WeixinPanelState>({ available: false, bots: [] })

  const [selectedSessionPin, setSelectedSessionPin] = useState('')
  const [busy, setBusy] = useState(false)
  const [sessionMessage, setSessionMessage] = useState<string | undefined>(undefined)

  const [showCreate, setShowCreate] = useState(false)
  const [createName, setCreateName] = useState('')
  const [createCwd, setCreateCwd] = useState('')
  const [createPersona, setCreatePersona] = useState('')
  const [createMemoryMode, setCreateMemoryMode] = useState<MemoryMode>('isolated')
  const [createDispatch, setCreateDispatch] = useState(true)
  const [createError, setCreateError] = useState<string | undefined>(undefined)

  const [draftName, setDraftName] = useState('')
  const [draftCwd, setDraftCwd] = useState('')
  const [draftPersona, setDraftPersona] = useState('')
  const [draftMemoryMode, setDraftMemoryMode] = useState<MemoryMode>('isolated')
  const [draftModelKey, setDraftModelKey] = useState('')
  const [draftReasoning, setDraftReasoning] = useState('')
  const [draftDispatch, setDraftDispatch] = useState(true)
  const [configFeedback, setConfigFeedback] = useState<{ readonly ok: boolean; readonly text: string } | undefined>(undefined)
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | undefined>(undefined)

  const [selectedWxBotId, setSelectedWxBotId] = useState('')
  const [selectedWxConversation, setSelectedWxConversation] = useState('')
  const [wxFeedback, setWxFeedback] = useState<{ readonly ok: boolean; readonly text: string } | undefined>(undefined)

  const selectedBotIdRef = useRef(selectedBotId)
  selectedBotIdRef.current = selectedBotId
  const selectedWxBotIdRef = useRef(selectedWxBotId)
  selectedWxBotIdRef.current = selectedWxBotId
  const selectedWxConversationRef = useRef(selectedWxConversation)
  selectedWxConversationRef.current = selectedWxConversation
  const detailsSeqRef = useRef(0)
  const prevActiveBotIdRef = useRef<string | undefined>(undefined)

  const bots = status?.bots ?? []
  const activeBot = useMemo(
    () => bots.find(bot => bot.id === selectedBotId) ?? bots[0],
    [bots, selectedBotId],
  )

  const loadBotDetails = useCallback(async (botId: string) => {
    const seq = ++detailsSeqRef.current
    const [dispatches, memory] = await Promise.all([
      listDispatches(botId),
      readCoreMemory(botId),
    ])
    if (selectedBotIdRef.current !== botId || detailsSeqRef.current !== seq) return
    setBotDispatches(dispatches)
    setBotMemory(memory)
  }, [listDispatches, readCoreMemory])

  const refresh = useCallback(async (focusBotId?: string) => {
    setError(false)
    const next = await readStatus()
    if (next === undefined) {
      setError(true)
      setLoading(false)
      return
    }
    setStatus(next)
    const currentId = selectedBotIdRef.current
    const resolvedId = (focusBotId && next.bots.some(b => b.id === focusBotId))
      ? focusBotId
      : (next.bots.some(b => b.id === currentId) ? currentId : (next.bots[0]?.id ?? DEFAULT_BOT_ID))
    selectedBotIdRef.current = resolvedId
    setSelectedBotId(resolvedId)
    await loadBotDetails(resolvedId)
    setLoading(false)
  }, [readStatus, loadBotDetails])

  const refreshAuxiliary = useCallback(async () => {
    const [nextSessions, nextCatalog, nextWeixin] = await Promise.all([
      listSessions(),
      readModelCatalog(),
      readWeixinState(),
    ])
    setSessions(nextSessions)
    setCatalog(nextCatalog)
    setWeixin(nextWeixin)
    const currentWxId = selectedWxBotIdRef.current
    const targetWx = nextWeixin.bots.find(b => b.botId === currentWxId) ?? nextWeixin.bots[0]
    if (targetWx === undefined) {
      if (currentWxId !== '') {
        selectedWxBotIdRef.current = ''
        setSelectedWxBotId('')
      }
      if (selectedWxConversationRef.current !== '') {
        selectedWxConversationRef.current = ''
        setSelectedWxConversation('')
      }
      return
    }
    if (targetWx.botId !== currentWxId) {
      selectedWxBotIdRef.current = targetWx.botId
      setSelectedWxBotId(targetWx.botId)
    }
    const currentChat = selectedWxConversationRef.current
    const stillValid = currentChat !== '' && targetWx.conversations.some(c => c.conversationKey === currentChat)
    if (!stillValid) {
      const nextChat = targetWx.conversations[0]?.conversationKey ?? ''
      selectedWxConversationRef.current = nextChat
      setSelectedWxConversation(nextChat)
    }
  }, [listSessions, readModelCatalog, readWeixinState])

  useEffect(() => {
    void refresh()
    void refreshAuxiliary()
  }, [refresh, refreshAuxiliary])

  useEffect(() => {
    if (activeBot === undefined) return
    const switchedBot = prevActiveBotIdRef.current !== activeBot.id
    prevActiveBotIdRef.current = activeBot.id
    setDraftName(activeBot.name)
    setDraftCwd(activeBot.cwd)
    setDraftPersona(activeBot.persona)
    setDraftMemoryMode(activeBot.memoryMode)
    setDraftModelKey(
      activeBot.modelOverride
        ? modelOptionValue(activeBot.modelOverride.provider, activeBot.modelOverride.model)
        : '',
    )
    setDraftReasoning(activeBot.modelOverride?.reasoningEffort ?? '')
    setDraftDispatch(activeBot.enableDispatch)
    if (switchedBot) {
      setSelectedSessionPin('')
      setSessionMessage(undefined)
      setConfigFeedback(undefined)
      setWxFeedback(undefined)
      setConfirmDeleteId(undefined)
    }
  }, [activeBot])

  const handleSelectBot = async (botId: string) => {
    selectedBotIdRef.current = botId
    setSelectedBotId(botId)
    await loadBotDetails(botId)
  }

  const handleCreateBot = async () => {
    if (createName.trim() === '') return
    setBusy(true)
    setCreateError(undefined)
    const res = await createBot({
      name: createName.trim(),
      ...(createCwd.trim() === '' ? {} : { cwd: createCwd.trim() }),
      ...(createPersona.trim() === '' ? {} : { persona: createPersona.trim() }),
      memoryMode: createMemoryMode,
      enableDispatch: createDispatch,
    })
    setBusy(false)
    if (!res.ok) {
      setCreateError(`${t('bots.createFailed')}: ${res.error}`)
      return
    }
    setShowCreate(false)
    setCreateName('')
    setCreateCwd('')
    setCreatePersona('')
    setCreateMemoryMode('isolated')
    setCreateDispatch(true)
    await refresh(res.bot.id)
    await refreshAuxiliary()
  }

  const handleToggleEnabled = async (bot: BotView) => {
    setBusy(true)
    const res = await updateBot({ botId: bot.id, enabled: !bot.enabled })
    setBusy(false)
    if (res.ok) {
      await refresh()
    } else {
      setConfigFeedback({ ok: false, text: `${t('config.saveFailed')}: ${res.error}` })
    }
  }

  const handleDeleteBot = async (botId: string) => {
    if (confirmDeleteId !== botId) {
      setConfirmDeleteId(botId)
      return
    }
    setBusy(true)
    const res = await deleteBot(botId)
    setBusy(false)
    setConfirmDeleteId(undefined)
    if (res.ok) {
      await refresh(DEFAULT_BOT_ID)
      await refreshAuxiliary()
    } else {
      setConfigFeedback({ ok: false, text: `${t('bots.deleteFailed')}${res.error ? `: ${res.error}` : ''}` })
    }
  }

  const handleSaveConfig = async () => {
    if (activeBot === undefined) return
    setBusy(true)
    setConfigFeedback(undefined)
    const parsedModel = parseModelOptionValue(draftModelKey)
    const modelOverride: BotModelOverride | null = parsedModel === undefined
      ? null
      : {
        provider: parsedModel.provider,
        model: parsedModel.model,
        ...(draftReasoning.trim() === '' ? {} : { reasoningEffort: draftReasoning.trim() }),
      }
    const res = await updateBot({
      botId: activeBot.id,
      name: draftName.trim(),
      cwd: draftCwd.trim(),
      persona: draftPersona,
      memoryMode: draftMemoryMode,
      enableDispatch: draftDispatch,
      modelOverride,
    })
    setBusy(false)
    if (res.ok) {
      setConfigFeedback({ ok: true, text: t('config.saved') })
      await refresh()
      await refreshAuxiliary()
    } else {
      setConfigFeedback({ ok: false, text: `${t('config.saveFailed')}: ${res.error}` })
    }
  }

  const applyBotSession = async (sessionId: string | null) => {
    if (activeBot === undefined) return
    setBusy(true)
    setSessionMessage(undefined)
    const res = await setBotSession(activeBot.id, sessionId)
    if (res.ok) {
      setSelectedSessionPin('')
      await refresh()
      await refreshAuxiliary()
    } else {
      setSessionMessage(res.error ?? t('main.setFailed'))
    }
    setBusy(false)
  }

  const handleOpenOrAnchor = async () => {
    if (activeBot === undefined || !activeBot.enabled) return
    if (activeBot.sessionId !== '') {
      openSession(activeBot.sessionId)
      return
    }
    setBusy(true)
    const ensured = await ensureBotSession(activeBot.id)
    setBusy(false)
    if (ensured !== undefined && ensured.sessionId !== '') {
      await refresh(activeBot.id)
      openSession(ensured.sessionId)
    }
  }

  const selectedWxBot = weixin.bots.find(b => b.botId === selectedWxBotId) ?? weixin.bots[0]
  const workspaceMismatch = Boolean(
    activeBot
    && selectedWxBot
    && selectedWxBot.workspace !== undefined
    && selectedWxBot.workspace !== activeBot.cwd,
  )

  const handleBindWeixin = async () => {
    if (activeBot === undefined || activeBot.sessionId === '' || selectedWxBot === undefined || selectedWxConversation === '') {
      return
    }
    setBusy(true)
    setWxFeedback(undefined)
    const res = await bindWeixinChat({
      weixinBotId: selectedWxBot.botId,
      conversationKey: selectedWxConversation,
      sessionId: activeBot.sessionId,
      targetWorkspace: activeBot.cwd,
      ...(selectedWxBot.workspace === undefined ? {} : { currentWorkspace: selectedWxBot.workspace }),
    })
    setBusy(false)
    if (res.ok) {
      setWxFeedback({ ok: true, text: t('im.weixinBindSuccess') })
      await refresh()
      await refreshAuxiliary()
    } else {
      setWxFeedback({ ok: false, text: `${t('im.weixinBindFailed')}: ${res.error ?? 'unknown error'}` })
    }
  }

  const selectedCatalogEfforts = useMemo(() => {
    const parsed = parseModelOptionValue(draftModelKey)
    if (parsed === undefined || catalog === undefined) return []
    const group = catalog.groups.find(g => g.id === parsed.provider)
    const model = group?.models.find(m => m.id === parsed.model)
    return model?.reasoning?.efforts ?? []
  }, [draftModelKey, catalog])

  return (
    <div id="dsh-steward-page" className={css.page}>
      <div className={css.inner}>
        <header className={css.header}>
          <div className={css.titleBlock}>
            <h1 className={css.title}>{t('app.title')}</h1>
            <p className={css.subtitle}>{t('page.subtitle')}</p>
          </div>
          <div className={css.headerMeta}>
            {status !== undefined ? <span className={css.pathTag}>{status.homeRepoRoot}</span> : null}
            <button
              type="button"
              id="dsh-bot-create-toggle"
              className={css.primaryBtn}
              disabled={busy}
              onClick={() => {
                setShowCreate(prev => !prev)
                setCreateError(undefined)
              }}
            >
              {showCreate ? t('bots.createCancel') : t('bots.createToggle')}
            </button>
            <button
              type="button"
              className={css.secondaryBtn}
              disabled={busy}
              onClick={() => {
                void refresh()
                void refreshAuxiliary()
              }}
            >
              {t('page.refresh')}
            </button>
          </div>
        </header>

        {showCreate ? (
          <section id="dsh-bot-create-card" className={css.card}>
            <h2 className={css.cardTitle}>{t('bots.createHeading')}</h2>
            <div className={css.formGrid}>
              <label className={css.field}>
                <span className={css.label}>{t('config.name')}</span>
                <input
                  id="dsh-bot-create-name"
                  className={css.input}
                  value={createName}
                  onChange={event => setCreateName(event.target.value)}
                />
              </label>
              <label className={css.field}>
                <span className={css.label}>{t('config.cwd')}</span>
                <input
                  id="dsh-bot-create-cwd"
                  className={css.input}
                  placeholder={status?.homeRepoRoot ?? ''}
                  value={createCwd}
                  onChange={event => setCreateCwd(event.target.value)}
                />
              </label>
              <label className={joinClasses(css.field, css.fieldFull)}>
                <span className={css.label}>{t('config.persona')}</span>
                <textarea
                  id="dsh-bot-create-persona"
                  className={css.textarea}
                  placeholder={t('config.personaPlaceholder')}
                  value={createPersona}
                  onChange={event => setCreatePersona(event.target.value)}
                />
              </label>
              <label className={css.field}>
                <span className={css.label}>{t('config.memoryMode')}</span>
                <select
                  id="dsh-bot-create-memory"
                  className={css.select}
                  value={createMemoryMode}
                  onChange={event => setCreateMemoryMode(event.target.value as MemoryMode)}
                >
                  {MEMORY_MODES.map(mode => (
                    <option key={mode} value={mode}>{t(`config.memoryMode.${mode}`)}</option>
                  ))}
                </select>
              </label>
              <div className={css.field}>
                <span className={css.label}>&nbsp;</span>
                <label className={css.checkboxRow}>
                  <input
                    id="dsh-bot-create-dispatch"
                    type="checkbox"
                    checked={createDispatch}
                    onChange={event => setCreateDispatch(event.target.checked)}
                  />
                  <span>{t('config.enableDispatch')}</span>
                </label>
              </div>
            </div>
            {createError !== undefined ? <p className={css.errorMessage}>{createError}</p> : null}
            <div className={css.formActions}>
              <button
                type="button"
                id="dsh-bot-create-submit"
                className={css.primaryBtn}
                disabled={busy || createName.trim() === ''}
                onClick={() => void handleCreateBot()}
              >
                {busy ? t('bots.creating') : t('bots.createSubmit')}
              </button>
              <button
                type="button"
                className={css.secondaryBtn}
                disabled={busy}
                onClick={() => setShowCreate(false)}
              >
                {t('bots.createCancel')}
              </button>
            </div>
          </section>
        ) : null}

        {loading ? <p className={css.empty}>{t('page.loading')}</p> : null}
        {error ? <p className={css.empty}>{t('page.error')}</p> : null}

        {status !== undefined ? (
          <div className={css.workbench}>
            <aside id="dsh-bots-sidebar" className={css.sidebar}>
              <div className={css.sidebarHeader}>
                <h2 className={css.sidebarTitle}>{t('bots.sidebarTitle')} ({bots.length})</h2>
              </div>
              {bots.length === 0 ? (
                <p className={css.empty}>{t('bots.empty')}</p>
              ) : (
                <div className={css.botList}>
                  {bots.map((bot) => {
                    const isSelected = activeBot?.id === bot.id
                    return (
                      <button
                        key={bot.id}
                        type="button"
                        data-bot-id={bot.id}
                        className={joinClasses(css.botItem, isSelected ? css.botItemActive : undefined)}
                        onClick={() => void handleSelectBot(bot.id)}
                      >
                        <div className={css.botItemTop}>
                          <span className={css.botItemName}>{bot.name}</span>
                          <span className={botStatusClass(bot.status)}>{t(`main.status.${bot.status}`)}</span>
                        </div>
                        <div className={css.botItemMeta}>
                          {bot.id === DEFAULT_BOT_ID ? <span>{t('bots.defaultTag')}</span> : <span>{bot.id}</span>}
                          <span>
                            {bot.imBinding !== undefined
                              ? `${bot.imBinding.channel.toUpperCase()} · ${bot.imBinding.conversationKey}`
                              : t('bots.unbound')}
                          </span>
                        </div>
                      </button>
                    )
                  })}
                </div>
              )}
            </aside>

            {activeBot !== undefined ? (
              <div id="dsh-bot-detail" className={css.detail}>
                <section id="dsh-steward-main-card" className={css.card}>
                  <div className={css.cardHeader}>
                    <div>
                      <h2 className={css.cardTitle}>
                        {activeBot.name} ({activeBot.id})
                      </h2>
                      <p className={css.hint}>{t('main.heading')}</p>
                    </div>
                    <div className={css.headerMeta}>
                      <button
                        type="button"
                        id="dsh-bot-toggle-enabled"
                        className={css.secondaryBtn}
                        disabled={busy}
                        onClick={() => void handleToggleEnabled(activeBot)}
                      >
                        {activeBot.enabled ? t('bots.disable') : t('bots.enable')}
                      </button>
                      {activeBot.id !== DEFAULT_BOT_ID ? (
                        <button
                          type="button"
                          id="dsh-bot-delete"
                          className={css.dangerBtn}
                          disabled={busy}
                          onClick={() => void handleDeleteBot(activeBot.id)}
                        >
                          {confirmDeleteId === activeBot.id ? t('bots.deleteConfirm') : t('bots.delete')}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        id="dsh-steward-open-main"
                        className={css.primaryBtn}
                        disabled={busy || !activeBot.enabled}
                        onClick={() => void handleOpenOrAnchor()}
                      >
                        {activeBot.sessionId !== '' ? t('main.open') : t('main.anchor')}
                      </button>
                    </div>
                  </div>

                  {activeBot.sessionId !== '' ? (
                    <div className={css.metaRow}>
                      <span className={botStatusClass(activeBot.status)}>
                        {t(`main.status.${activeBot.status}`)}
                      </span>
                      <span className={css.badge}>
                        {activeBot.pinned ? t('main.pinned') : t('main.synthesized')}
                      </span>
                      <span className={css.mono}>{activeBot.sessionId}</span>
                      <span>{activeBot.cwd}</span>
                    </div>
                  ) : (
                    <p className={css.empty}>{t('main.empty')}</p>
                  )}

                  <div className={css.setup}>
                    <select
                      id="dsh-steward-pin-select"
                      className={css.select}
                      value={selectedSessionPin}
                      disabled={busy}
                      onChange={event => setSelectedSessionPin(event.target.value)}
                    >
                      <option value="">
                        {sessions.length === 0 ? t('main.pickEmpty') : t('main.pick')}
                      </option>
                      {sessions.map((candidate) => {
                        const takenElsewhere = candidate.boundBotId !== undefined && candidate.boundBotId !== activeBot.id
                        return (
                          <option
                            key={candidate.sessionId}
                            value={candidate.sessionId}
                            disabled={takenElsewhere}
                          >
                            {candidateLabel(candidate, activeBot.id, t('main.boundElsewhere'))}
                          </option>
                        )
                      })}
                    </select>
                    <button
                      type="button"
                      id="dsh-steward-pin-apply"
                      className={css.secondaryBtn}
                      disabled={busy || selectedSessionPin === ''}
                      onClick={() => void applyBotSession(selectedSessionPin)}
                    >
                      {t('main.set')}
                    </button>
                    <button
                      type="button"
                      id="dsh-steward-pin-reload"
                      className={css.secondaryBtn}
                      disabled={busy}
                      onClick={() => void refreshAuxiliary()}
                    >
                      {t('main.reloadList')}
                    </button>
                    {activeBot.pinned ? (
                      <button
                        type="button"
                        id="dsh-steward-pin-clear"
                        className={css.secondaryBtn}
                        disabled={busy}
                        onClick={() => void applyBotSession(null)}
                      >
                        {t('main.clearPin')}
                      </button>
                    ) : null}
                  </div>
                  <p className={sessionMessage !== undefined ? css.errorMessage : css.hint}>
                    {sessionMessage ?? t('main.hint')}
                  </p>
                </section>

                <section id="dsh-bot-im-card" className={css.card}>
                  <h2 className={css.cardTitle}>{t('im.heading')}</h2>
                  {activeBot.imBinding !== undefined ? (
                    <div className={css.metaRow}>
                      <span className={joinClasses(css.badge, css.badgeIdle)}>
                        {activeBot.imBinding.channel.toUpperCase()}
                      </span>
                      <span className={css.mono}>{activeBot.imBinding.botId}</span>
                      <span className={css.mono}>{activeBot.imBinding.conversationKey}</span>
                      {activeBot.imBinding.senderName ? <span>{activeBot.imBinding.senderName}</span> : null}
                    </div>
                  ) : (
                    <p className={css.empty}>{t('im.currentNone')}</p>
                  )}

                  {!weixin.available ? (
                    <p className={css.hint}>{t('im.weixinUnavailable')}</p>
                  ) : weixin.bots.length === 0 ? (
                    <p className={css.hint}>{t('im.weixinNoBots')}</p>
                  ) : (
                    <div className={css.formGrid}>
                      <label className={css.field}>
                        <span className={css.label}>{t('im.weixinPickBot')}</span>
                        <select
                          id="dsh-bot-wx-bot-select"
                          className={css.select}
                          value={selectedWxBot?.botId ?? ''}
                          disabled={busy}
                          onChange={(event) => {
                            const nextId = event.target.value
                            setSelectedWxBotId(nextId)
                            const nextWx = weixin.bots.find(item => item.botId === nextId)
                            setSelectedWxConversation(nextWx?.conversations[0]?.conversationKey ?? '')
                          }}
                        >
                          {weixin.bots.map(wxBot => (
                            <option key={wxBot.botId} value={wxBot.botId}>
                              {wxBot.name} ({wxBot.accountIdMasked ?? wxBot.botId}) [{wxBot.state}]
                            </option>
                          ))}
                        </select>
                      </label>

                      <label className={css.field}>
                        <span className={css.label}>{t('im.weixinPickChat')}</span>
                        <select
                          id="dsh-bot-wx-chat-select"
                          className={css.select}
                          value={selectedWxConversation}
                          disabled={busy || (selectedWxBot?.conversations.length ?? 0) === 0}
                          onChange={event => setSelectedWxConversation(event.target.value)}
                        >
                          {(selectedWxBot?.conversations ?? []).length === 0 ? (
                            <option value="">{t('im.weixinNoChats')}</option>
                          ) : (
                            selectedWxBot!.conversations.map(conv => (
                              <option key={conv.conversationKey} value={conv.conversationKey}>
                                {conv.conversationKey} ({conv.sessionId === activeBot.sessionId ? 'current' : conv.sessionId || 'unbound'})
                              </option>
                            ))
                          )}
                        </select>
                      </label>

                      {selectedWxBot?.workspace !== undefined ? (
                        <div className={joinClasses(css.field, css.fieldFull)}>
                          <p className={css.hint}>
                            {t('im.weixinWorkspaceNote')}: <span className={css.mono}>{selectedWxBot.workspace}</span>
                            {workspaceMismatch ? ` — ${t('im.weixinWorkspaceMismatch')}` : ''}
                          </p>
                        </div>
                      ) : null}

                      <div className={joinClasses(css.field, css.fieldFull)}>
                        <div className={css.formActions}>
                          <button
                            type="button"
                            id="dsh-bot-wx-bind"
                            className={css.primaryBtn}
                            disabled={busy || activeBot.sessionId === '' || selectedWxBot === undefined || selectedWxConversation === ''}
                            onClick={() => void handleBindWeixin()}
                          >
                            {busy
                              ? t('im.weixinBinding')
                              : (workspaceMismatch ? t('im.weixinBindAlignBtn') : t('im.weixinBindBtn'))}
                          </button>
                        </div>
                        {wxFeedback !== undefined ? (
                          <p className={wxFeedback.ok ? css.statusMessage : css.errorMessage}>{wxFeedback.text}</p>
                        ) : null}
                      </div>
                    </div>
                  )}

                  {activeBot.sessionId !== '' ? (
                    <p className={css.hint}>
                      {t('im.slashHint')} <span className={css.mono}>/session {activeBot.sessionId}</span>
                    </p>
                  ) : null}
                </section>

                <section id="dsh-bot-config-card" className={css.card}>
                  <h2 className={css.cardTitle}>{t('config.heading')}</h2>
                  <div className={css.formGrid}>
                    <label className={css.field}>
                      <span className={css.label}>{t('config.name')}</span>
                      <input
                        id="dsh-bot-config-name"
                        className={css.input}
                        value={draftName}
                        onChange={event => setDraftName(event.target.value)}
                      />
                    </label>
                    <label className={css.field}>
                      <span className={css.label}>{t('config.cwd')}</span>
                      <input
                        id="dsh-bot-config-cwd"
                        className={css.input}
                        value={draftCwd}
                        onChange={event => setDraftCwd(event.target.value)}
                      />
                    </label>
                    <label className={joinClasses(css.field, css.fieldFull)}>
                      <span className={css.label}>{t('config.persona')}</span>
                      <textarea
                        id="dsh-bot-config-persona"
                        className={css.textarea}
                        placeholder={t('config.personaPlaceholder')}
                        value={draftPersona}
                        onChange={event => setDraftPersona(event.target.value)}
                      />
                    </label>
                    <label className={css.field}>
                      <span className={css.label}>{t('config.memoryMode')}</span>
                      <select
                        id="dsh-bot-config-memory"
                        className={css.select}
                        value={draftMemoryMode}
                        onChange={event => setDraftMemoryMode(event.target.value as MemoryMode)}
                      >
                        {MEMORY_MODES.map(mode => (
                          <option key={mode} value={mode}>{t(`config.memoryMode.${mode}`)}</option>
                        ))}
                      </select>
                    </label>
                    <label className={css.field}>
                      <span className={css.label}>{t('config.model')}</span>
                      <select
                        id="dsh-bot-config-model"
                        className={css.select}
                        value={draftModelKey}
                        onChange={(event) => {
                          setDraftModelKey(event.target.value)
                          setDraftReasoning('')
                        }}
                      >
                        <option value="">{t('config.modelDefault')}</option>
                        {(catalog?.groups ?? []).map(group => (
                          <optgroup key={group.id} label={group.name}>
                            {group.models.map(model => (
                              <option key={`${group.id}:${model.id}`} value={modelOptionValue(group.id, model.id)}>
                                {group.name} / {model.name}
                              </option>
                            ))}
                          </optgroup>
                        ))}
                        {draftModelKey !== ''
                          && !(catalog?.groups ?? []).some(g => g.models.some(m => modelOptionValue(g.id, m.id) === draftModelKey))
                          ? (
                            <option value={draftModelKey}>{formatModelOptionFallback(draftModelKey)}</option>
                            )
                          : null}
                      </select>
                    </label>
                    {selectedCatalogEfforts.length > 0 ? (
                      <label className={css.field}>
                        <span className={css.label}>{t('config.reasoning')}</span>
                        <select
                          id="dsh-bot-config-reasoning"
                          className={css.select}
                          value={draftReasoning}
                          onChange={event => setDraftReasoning(event.target.value)}
                        >
                          <option value="">{t('config.reasoningDefault')}</option>
                          {selectedCatalogEfforts.map(effort => (
                            <option key={effort.id} value={effort.id}>{effort.name}</option>
                          ))}
                        </select>
                      </label>
                    ) : null}
                    <div className={joinClasses(css.field, css.fieldFull)}>
                      <label className={css.checkboxRow}>
                        <input
                          id="dsh-bot-config-dispatch"
                          type="checkbox"
                          checked={draftDispatch}
                          onChange={event => setDraftDispatch(event.target.checked)}
                        />
                        <span>{t('config.enableDispatch')}</span>
                      </label>
                    </div>
                  </div>
                  <div className={css.formActions}>
                    <button
                      type="button"
                      id="dsh-bot-config-save"
                      className={css.primaryBtn}
                      disabled={busy || draftName.trim() === '' || draftCwd.trim() === ''}
                      onClick={() => void handleSaveConfig()}
                    >
                      {busy ? t('config.saving') : t('config.save')}
                    </button>
                    {configFeedback !== undefined ? (
                      <span className={configFeedback.ok ? css.statusMessage : css.errorMessage}>{configFeedback.text}</span>
                    ) : null}
                  </div>
                </section>

                <section id="dsh-steward-dispatches-card" className={css.card}>
                  <h2 className={css.cardTitle}>{t('dispatches.heading')}</h2>
                  {botDispatches.length === 0 ? (
                    <p className={css.empty}>{t('dispatches.empty')}</p>
                  ) : (
                    <div className={css.list}>
                      {botDispatches.map(item => (
                        <div key={item.sessionId} className={css.row}>
                          <div className={css.rowTop}>
                            <span className={css.rowTitle}>{item.title}</span>
                            <div className={css.headerMeta}>
                              <span className={dispatchStatusClass(item.status)}>
                                {t(`dispatches.status.${item.status}`)}
                              </span>
                              <button
                                type="button"
                                className={css.secondaryBtn}
                                onClick={() => openSession(item.sessionId)}
                              >
                                {t('dispatches.open')}
                              </button>
                            </div>
                          </div>
                          <div className={css.metaRow}>
                            <span className={css.mono}>{item.sessionId}</span>
                            <span>{item.cwd}</span>
                          </div>
                          {item.lastSummary !== undefined ? <p className={css.summary}>{item.lastSummary}</p> : null}
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                <section id="dsh-steward-memory-card" className={css.card}>
                  <div className={css.cardHeader}>
                    <h2 className={css.cardTitle}>{t('memory.heading')}</h2>
                    {botMemory?.truncated ? <span className={css.badge}>{t('memory.truncated')}</span> : null}
                  </div>
                  {activeBot.memoryMode === 'none' ? (
                    <p className={css.empty}>{t('memory.disabled')}</p>
                  ) : botMemory === undefined || botMemory.content.trim() === '' ? (
                    <p className={css.empty}>{t('memory.empty')}</p>
                  ) : (
                    <pre id="dsh-steward-memory-preview" className={css.memoryPre}>{botMemory.content}</pre>
                  )}
                  {botMemory !== undefined && activeBot.memoryMode !== 'none' ? (
                    <div className={css.metaRow}>
                      <span className={css.mono}>{botMemory.path}</span>
                      <span>
                        {t('memory.topics')}: {botMemory.topics.length > 0 ? botMemory.topics.join(', ') : t('memory.none')}
                      </span>
                      <span>
                        {t('memory.logs')}: {botMemory.logs.length > 0 ? botMemory.logs.join(', ') : t('memory.none')}
                      </span>
                    </div>
                  ) : null}
                </section>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}
