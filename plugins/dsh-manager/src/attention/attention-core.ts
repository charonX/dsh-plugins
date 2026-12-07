import { z } from 'zod'
import { ACTION_CATEGORIES, LEGACY_ACTION_CATEGORIES, type ActionCategory, type StoredActionCategory } from '../approval/approval-policy.ts'

export const ATTENTION_KINDS = ['question', 'approval', 'review', 'suggest-end'] as const
export type AttentionKind = (typeof ATTENTION_KINDS)[number]
/** Read-only compatibility for records written before the Policy feature was retired. */
export const LEGACY_ATTENTION_KINDS = ['policy'] as const
export type StoredAttentionKind = AttentionKind | (typeof LEGACY_ATTENTION_KINDS)[number]

export const ATTENTION_STATUSES = ['pending', 'answered'] as const
export type AttentionStatus = (typeof ATTENTION_STATUSES)[number]

/** The structured external action an approval carries; the Channel replays it verbatim on approval. */
export const attentionAction = z.object({
  category: z.enum([...ACTION_CATEGORIES, ...LEGACY_ACTION_CATEGORIES]),
  tool: z.string(),
  payload: z.any(),
})

export type AttentionAction = z.infer<typeof attentionAction> & { readonly category: StoredActionCategory }
export type AttentionActionInput = Omit<AttentionAction, 'category'> & { readonly category: ActionCategory }

export const attentionRecord = z.object({
  id: z.string(),
  ticketId: z.string(),
  dispatchId: z.string(),
  kind: z.enum([...ATTENTION_KINDS, ...LEGACY_ATTENTION_KINDS]).default('question'),
  question: z.string(),
  details: z.string().optional(),
  action: attentionAction.optional(),
  /** Job-runtime marker (e.g. `node-verify:n2`); absent on ordinary asks. */
  ref: z.string().optional(),
  status: z.enum(ATTENTION_STATUSES).default('pending'),
  /** The user's answer, set exactly when the status is `answered`. */
  answer: z.string().optional(),
  createdAt: z.number(),
  updatedAt: z.number().default(0),
})

export type AttentionRecord = z.infer<typeof attentionRecord>

/** Durable attention storage; synchronous reads. */
export interface AttentionStorePort {
  getAttention(id: string): AttentionRecord | undefined
  putAttention(record: AttentionRecord): Promise<void>
  listAttentions(): readonly AttentionRecord[]
}

/** The structured ask the executor submits through its `ask_user` tool. */
export interface AttentionAskInput {
  readonly ticketId: string
  readonly dispatchId: string
  readonly kind?: AttentionKind
  readonly question: string
  readonly details?: string
  readonly action?: AttentionActionInput
  readonly ref?: string
}

/**
 * Record one new pending attention.
 * @param store - durable attention storage.
 * @param input - the structured ask; the kind defaults to `question`.
 * @param now - epoch millis.
 */
export async function askAttention(store: AttentionStorePort, input: AttentionAskInput, now: number): Promise<AttentionRecord> {
  const record: AttentionRecord = {
    id: `att-${crypto.randomUUID()}`,
    ticketId: input.ticketId,
    dispatchId: input.dispatchId,
    kind: input.kind ?? 'question',
    question: input.question,
    ...(input.details === undefined ? {} : { details: input.details }),
    ...(input.action === undefined ? {} : { action: input.action }),
    ...(input.ref === undefined ? {} : { ref: input.ref }),
    status: 'pending',
    createdAt: now,
    updatedAt: now,
  }
  await store.putAttention(record)
  return record
}

/**
 * Record the user's answer on one pending attention. Unknown ids and
 * already-answered attentions are refused (the record stays untouched).
 */
export async function answerAttention(store: AttentionStorePort, id: string, answer: string, now: number): Promise<AttentionRecord | undefined> {
  const record = store.getAttention(id)
  if (record === undefined || record.status !== 'pending') return undefined
  const updated: AttentionRecord = { ...record, status: 'answered', answer, updatedAt: now }
  await store.putAttention(updated)
  return updated
}

const CONFIRM_TAIL = '(?:[吧呀啊啦了呢]*[。！!.,，~]*)$'
const REJECT_PREFIX = /^(?:rejected?|ignored?|no|cancel|abort|decline|don'?t|do not)\b|^(?:拒绝|取消|放弃|退回|忽略|不跳过|暂不派工|暂不执行|中止|停止|不通过|不同意|不可以|不批准|不接受|不关闭|没通过|未通过|不行|不要|别|算了)/
const REROUTE_PREFIX = /^(?:reroute|re-route)\b|^(?:重新路由|重算路由)/
const OWNER_CLOSE_CONFIRM_EXACT = new RegExp(
  `^(?:(?:confirmed?|approved?|confirm|approve|accepted?|accept|close|yes|ok)(?:[!.,?。！，~]*)$|(?:确认|确认关闭|同意|同意关闭|通过|通过验收|验收通过|批准|批准关闭|接受|关闭|关单|结单|结束|好的|好|可以|没问题|准了|行)${CONFIRM_TAIL})`,
)
const STEWARD_CONFIRM_EXACT = new RegExp(
  `^(?:(?:go|proceed|continue|skip|wait)(?:[!.,?。！，~]*)$|(?:继续|允许|跳过|同意跳过|单次派工|直接派工|等待)${CONFIRM_TAIL})`,
)

/**
 * Classify a human's free-form or button reply to a Steward confirmation question:
 * supports UI button values (`confirmed`, `reroute`, `rejected`) as well as natural
 * Chinese/English confirmation/rejection replies entered in free-text fields or IM.
 */
export function classifyConfirmationAnswer(raw: string): 'reroute' | 'reject' | 'confirm' | 'custom' {
  const normalized = raw.trim().toLowerCase()
  if (normalized === '') return 'custom'
  if (REJECT_PREFIX.test(normalized)) return 'reject'
  if (REROUTE_PREFIX.test(normalized)) return 'reroute'
  if (OWNER_CLOSE_CONFIRM_EXACT.test(normalized) || STEWARD_CONFIRM_EXACT.test(normalized)) {
    return 'confirm'
  }
  return 'custom'
}

/**
 * Check whether a reply to an owner-close review explicitly approves closing
 * the ticket (excludes pause/skip/continue verbs like `wait`, `继续`, or `跳过`).
 */
export function isOwnerCloseConfirmation(raw: string): boolean {
  const normalized = raw.trim().toLowerCase()
  if (normalized === '' || REJECT_PREFIX.test(normalized) || REROUTE_PREFIX.test(normalized)) return false
  return OWNER_CLOSE_CONFIRM_EXACT.test(normalized)
}

export function isEscalationAttention(record: Pick<AttentionRecord, 'kind' | 'question'>): boolean {
  return record.kind === 'question' && record.question.includes('decide whether to accept it or rework it yourself')
}

export async function settleMatchingPendingAttentions(
  store: AttentionStorePort,
  predicate: (record: AttentionRecord) => boolean,
  resolution: string,
  now: number,
  ticketId?: string,
): Promise<readonly AttentionRecord[]> {
  const settled: AttentionRecord[] = []
  for (const record of store.listAttentions()) {
    if (record.status !== 'pending') continue
    if (ticketId !== undefined && record.ticketId !== ticketId) continue
    if (!predicate(record)) continue
    const updated = await answerAttention(store, record.id, resolution, now)
    if (updated !== undefined) settled.push(updated)
  }
  return settled
}

export function settlePendingEscalationAttentions(
  store: AttentionStorePort,
  ticketId: string,
  resolution: string,
  now: number,
): Promise<readonly AttentionRecord[]> {
  return settleMatchingPendingAttentions(store, isEscalationAttention, resolution, now, ticketId)
}
