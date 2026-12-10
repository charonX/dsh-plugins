import type { Context } from '@deepseek-ai/cordis'
import { getOptionalService } from './optional-service.ts'
import type { ImBindingView } from './wire-types.ts'

export interface DraftDeliveryTarget {
  readonly kind: string
  readonly route: Record<string, string | number>
}

export interface DshImDescribedConversation {
  readonly channel: string
  readonly botId: string
  readonly conversationKey: string
  readonly chatType?: string | null
  readonly senderId?: string | null
  readonly senderName?: string | null
}

export interface DshImServiceLike {
  describeConversation?(sessionId: string): Promise<DshImDescribedConversation | null>
  send?(
    botId: string,
    target: DraftDeliveryTarget | string,
    text: string,
    options?: { readonly format?: 'plain' | 'markdown' },
  ): Promise<{ readonly sent?: boolean }>
  deliverSessionText?(
    sessionId: string,
    text: string,
    options?: { readonly format?: 'plain' | 'markdown' },
  ): Promise<{ readonly sent: boolean; readonly reason?: string }>
}

const SUPPORTED_CHANNELS = new Set([
  'weixin',
  'feishu',
  'dingtalk',
  'wecom',
  'wecom-app',
  'qq',
  'slack',
  'telegram',
  'discord',
  'whatsapp',
  'imessage',
  'matrix',
])

function isOpaqueId(value: string): boolean {
  return value.length > 0
    && value.length <= 512
    && value.trim() === value
    && !/[\s:\u0000-\u001f\u007f]/u.test(value)
}

function afterPrefix(key: string, prefix: string): string | null {
  const marker = `${prefix}:`
  if (!key.startsWith(marker)) return null
  const value = key.slice(marker.length)
  return isOpaqueId(value) ? value : null
}

function simpleTarget(key: string, definitions: readonly (readonly [string, string, string])[]): DraftDeliveryTarget | null {
  for (const [prefix, kind, field] of definitions) {
    const value = afterPrefix(key, prefix)
    if (value !== null) return { kind, route: { [field]: value } }
  }
  return null
}

function feishuTarget(key: string): DraftDeliveryTarget | null {
  const openId = afterPrefix(key, 'p2p')
  if (openId?.startsWith('ou_')) return { kind: 'user', route: { openId } }
  return simpleTarget(key, [['group', 'group', 'chatId']])
}

function slackTarget(key: string): DraftDeliveryTarget | null {
  const directChannel = afterPrefix(key, 'direct')
  if (directChannel !== null && /^[A-Za-z0-9_-]{1,128}$/.test(directChannel)) {
    return { kind: 'conversation', route: { channelId: directChannel } }
  }
  const match = /^group:([^:]+):(\d{1,20}(?:\.\d{1,20})?)$/.exec(key)
  if (!match || !/^[A-Za-z0-9_-]{1,128}$/.test(match[1]!)) return null
  return { kind: 'thread', route: { channelId: match[1]!, threadTs: match[2]! } }
}

function telegramTarget(key: string): DraftDeliveryTarget | null {
  const match = /^(direct|group):(-?\d+)(?::([1-9]\d*))?$/.exec(key)
  if (!match) return null
  const chatId = Number(match[2])
  if (!Number.isSafeInteger(chatId)) return null
  if (match[3] === undefined) return { kind: 'chat', route: { chatId: match[2]! } }
  const messageThreadId = Number(match[3])
  if (!Number.isSafeInteger(messageThreadId) || messageThreadId <= 0) return null
  return { kind: 'topic', route: { chatId: match[2]!, messageThreadId } }
}

function matrixTarget(key: string): DraftDeliveryTarget | null {
  const normalized = key.replace(/^(direct|group):/, '')
  const dm = /^dm:(@[A-Za-z0-9._=\-\/+]+:[A-Za-z0-9.-]+(?::\d{1,5})?)$/.exec(normalized)
  if (dm) return { kind: 'dm', route: { userId: dm[1]! } }
  const room = /^room:([!#][^:$\s]+:[A-Za-z0-9.-]+(?::\d{1,5})?)(?:\$(\$[^\s]+))?$/u.exec(normalized)
  if (!room) return null
  if (room[2] === undefined) return { kind: 'room', route: { roomId: room[1]! } }
  return { kind: 'thread', route: { roomId: room[1]!, threadId: room[2]! } }
}

export function conversationKeyToDraftTarget(channel: string, key: string): DraftDeliveryTarget | null {
  if (!SUPPORTED_CHANNELS.has(channel) || typeof key !== 'string') return null
  switch (channel) {
    case 'weixin':
      return simpleTarget(key, [['p2p', 'user', 'toUserId']])
    case 'feishu':
      return feishuTarget(key)
    case 'dingtalk':
      return simpleTarget(key, [
        ['p2p', 'user', 'userId'],
        ['group', 'group', 'openConversationId'],
      ])
    case 'wecom':
      return simpleTarget(key, [
        ['direct', 'user', 'chatId'],
        ['group', 'group', 'chatId'],
      ])
    case 'wecom-app':
      return simpleTarget(key, [['p2p', 'user', 'chatId']])
    case 'qq':
      return simpleTarget(key, [
        ['c2c', 'user', 'userOpenId'],
        ['group', 'group', 'groupOpenId'],
      ])
    case 'slack':
      return slackTarget(key)
    case 'telegram':
      return telegramTarget(key)
    case 'discord': {
      const match = /^(?:direct|group):(\d{1,32})$/.exec(key)
      return match ? { kind: 'channel', route: { channelId: match[1]! } } : null
    }
    case 'whatsapp': {
      const direct = /^direct:(\d{5,32}@(s\.whatsapp\.net|lid))$/.exec(key)
      if (direct) return { kind: 'user', route: { jid: direct[1]! } }
      const group = /^group:(\d{5,32}(?:-\d{1,32})?@g\.us)$/.exec(key)
      return group ? { kind: 'group', route: { jid: group[1]! } } : null
    }
    case 'imessage': {
      const chatGuid = key.startsWith('direct:') ? key.slice('direct:'.length) : ''
      return /^(?:iMessage|any);-;[^;]+$/u.test(chatGuid)
        && chatGuid.length <= 512
        && chatGuid.trim() === chatGuid
        && !/[\u0000-\u001f\u007f]/u.test(chatGuid)
        ? { kind: 'user', route: { chatGuid } }
        : null
    }
    case 'matrix':
      return matrixTarget(key)
    default:
      return null
  }
}

export async function describeSessionImBinding(
  ctx: Context,
  sessionId: string,
): Promise<ImBindingView | undefined> {
  if (sessionId === '') return undefined
  const dshIm = getOptionalService<DshImServiceLike>(ctx, 'dshIm')
  if (dshIm?.describeConversation === undefined) return undefined
  try {
    const described = await dshIm.describeConversation(sessionId)
    if (described === null || described === undefined) return undefined
    return {
      channel: described.channel,
      botId: described.botId,
      conversationKey: described.conversationKey,
      ...(described.chatType === undefined ? {} : { chatType: described.chatType }),
      ...(described.senderId === undefined ? {} : { senderId: described.senderId }),
      ...(described.senderName === undefined ? {} : { senderName: described.senderName }),
    }
  } catch {
    return undefined
  }
}

export async function deliverToBoundIm(
  ctx: Context,
  sessionId: string,
  text: string,
): Promise<boolean> {
  if (sessionId === '' || text.trim() === '') return false
  const dshIm = getOptionalService<DshImServiceLike>(ctx, 'dshIm')
  if (dshIm === undefined) return false

  if (dshIm.describeConversation !== undefined && dshIm.send !== undefined) {
    try {
      const described = await dshIm.describeConversation(sessionId)
      if (described === null || described === undefined) return false
      const draft = conversationKeyToDraftTarget(described.channel, described.conversationKey)
      if (draft === null) return false
      const sent = await dshIm.send(described.botId, draft, text, { format: 'markdown' })
      return sent.sent !== false
    } catch {
      return false
    }
  }

  if (dshIm.deliverSessionText !== undefined) {
    try {
      const res = await dshIm.deliverSessionText(sessionId, text, { format: 'markdown' })
      return res.sent
    } catch {
      return false
    }
  }

  return false
}
