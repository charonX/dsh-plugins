export interface WeixinBotEntry {
  readonly botId: string
  readonly name: string
  readonly accountIdMasked?: string
  readonly connected: boolean
  readonly state: string
  readonly workspace?: string
  readonly conversations: readonly {
    readonly conversationKey: string
    readonly sessionId: string
  }[]
}

export interface WeixinPanelState {
  readonly available: boolean
  readonly bots: readonly WeixinBotEntry[]
}

export interface ConnectionRpcClientLike {
  rpc?: {
    call?: (
      namespace: string,
      endpoint: string,
      payload: { readonly method: string; readonly payload: Record<string, unknown> },
      signal?: AbortSignal,
    ) => Promise<{
      readonly ok: boolean
      readonly value?: unknown
      readonly error?: { readonly code?: string; readonly message?: string }
    }>
  }
}

export interface ModelCatalogLike {
  readonly default?: {
    readonly provider?: string
    readonly model?: string
    readonly reasoningEffort?: string
  }
  readonly groups: readonly {
    readonly id: string
    readonly name: string
    readonly models: readonly {
      readonly id: string
      readonly name: string
      readonly reasoning?: {
        readonly efforts: readonly { readonly id: string; readonly name: string }[]
        readonly defaultEffort?: string
      }
    }[]
  }[]
}

interface RawWeixinStatus {
  readonly bots?: readonly {
    readonly botId?: string
    readonly connected?: boolean
    readonly state?: string
    readonly workspace?: string | { readonly current?: string; readonly effective?: string }
    readonly bot?: { readonly name?: string; readonly accountIdMasked?: string }
  }[]
}

interface RawBindingResponse {
  readonly sessions?: Record<string, string>
}

function extractWorkspacePath(raw: unknown): string | undefined {
  if (typeof raw === 'string' && raw.trim() !== '') return raw.trim()
  if (typeof raw === 'object' && raw !== null) {
    const rec = raw as { readonly current?: unknown; readonly effective?: unknown; readonly path?: unknown }
    if (typeof rec.effective === 'string' && rec.effective.trim() !== '') return rec.effective.trim()
    if (typeof rec.current === 'string' && rec.current.trim() !== '') return rec.current.trim()
    if (typeof rec.path === 'string' && rec.path.trim() !== '') return rec.path.trim()
  }
  return undefined
}

async function callWeixinRpc(
  connection: ConnectionRpcClientLike | undefined,
  method: string,
  payload: Record<string, unknown>,
): Promise<{ readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly message: string }> {
  const rpc = connection?.rpc
  const call = rpc?.call
  if (rpc === undefined || call === undefined) {
    return { ok: false, message: 'DSH connection unavailable' }
  }
  try {
    const res = await call.call(rpc, '/api', 'dsh-im/weixin', { method, payload })
    if (res.ok) {
      return { ok: true, value: res.value }
    }
    return { ok: false, message: res.error?.message ?? res.error?.code ?? 'Weixin RPC failed' }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
}

export async function loadWeixinPanelState(
  connection: ConnectionRpcClientLike | undefined,
): Promise<WeixinPanelState> {
  const statusRes = await callWeixinRpc(connection, 'connection.status', {})
  if (!statusRes.ok) {
    return { available: false, bots: [] }
  }
  const raw = statusRes.value as RawWeixinStatus | undefined
  const rawBots = Array.isArray(raw?.bots) ? raw.bots : []
  const bots: WeixinBotEntry[] = []

  for (const item of rawBots) {
    if (typeof item.botId !== 'string' || item.botId === '') continue
    const bindingsRes = await callWeixinRpc(connection, 'bot.session-binding.get', { botId: item.botId })
    const sessionsObj = bindingsRes.ok
      ? ((bindingsRes.value as RawBindingResponse | undefined)?.sessions ?? {})
      : {}
    const conversations = Object.entries(sessionsObj)
      .filter(([key, sid]) => key.startsWith('p2p:') && typeof sid === 'string')
      .map(([conversationKey, sessionId]) => ({ conversationKey, sessionId }))
    const workspace = extractWorkspacePath(item.workspace)
    const masked = item.bot?.accountIdMasked
    bots.push({
      botId: item.botId,
      name: item.bot?.name || item.botId,
      ...(masked === undefined ? {} : { accountIdMasked: masked }),
      connected: item.connected === true,
      state: item.state ?? 'offline',
      ...(workspace === undefined ? {} : { workspace }),
      conversations,
    })
  }

  return { available: true, bots }
}

export async function bindWeixinChatToBotSession(
  connection: ConnectionRpcClientLike | undefined,
  input: {
    readonly weixinBotId: string
    readonly conversationKey: string
    readonly sessionId: string
    readonly targetWorkspace: string
    readonly currentWorkspace?: string
  },
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  if (input.currentWorkspace !== input.targetWorkspace) {
    const wsRes = await callWeixinRpc(connection, 'bot.workspace.set', {
      botId: input.weixinBotId,
      workspace: input.targetWorkspace,
    })
    if (!wsRes.ok) {
      return { ok: false, error: wsRes.message }
    }
  }
  const bindRes = await callWeixinRpc(connection, 'bot.session-binding.set', {
    botId: input.weixinBotId,
    conversationKey: input.conversationKey,
    sessionId: input.sessionId,
  })
  if (!bindRes.ok) {
    return { ok: false, error: bindRes.message }
  }
  return { ok: true }
}
