import type { StoredAttentionKind } from '../attention/attention-core.ts'

export type NotificationKind = 'attention' | 'progress'

/** Who initiated the event behind a notification, for echo suppression. */
export type NotificationOrigin = 'web' | 'im-tool' | 'system'

export interface ManagerNotification {
  readonly id: string
  readonly kind: NotificationKind
  /** The attention the notification points at; empty for non-attention kinds. */
  readonly attentionId: string
  readonly ticketId: string
  readonly title: string
  readonly at: number
  /** Optional kind of attention, when `kind === 'attention'`. */
  readonly attentionKind?: StoredAttentionKind
  readonly details?: string
  /** Optional origin so an IM outlet skips echoing actions just performed inside IM. */
  readonly origin?: NotificationOrigin
}

/** One replaceable notification outlet; producers never depend on an implementation. */
export interface NotificationOutlet {
  readonly id: string
  notify(notification: ManagerNotification): Promise<void>
}

export interface NotificationView {
  readonly id: string
  readonly kind: 'attention'
  readonly attentionId: string
  readonly ticketId: string
  readonly title: string
  readonly at: number
}
