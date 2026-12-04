import { Service, type Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import z from '@deepseek-ai/schemastery'
import type { ManagerNotification, NotificationOutlet, NotificationView } from './notifications/notification-core.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    dshManagerNotifications: DshManagerNotifications
  }
}

export interface NotificationsConfig {}

export const NotificationsConfig: z<NotificationsConfig> = z.object({})

const FEED_LIMIT = 100

export class DshManagerNotifications extends TypertRemoteService {
  static inject = []

  static Config: z<NotificationsConfig> = NotificationsConfig

  private outlets: NotificationOutlet[] = []

  private feed: NotificationView[] = []

  constructor(ctx: Context, config: NotificationsConfig) {
    super(ctx, 'dshManagerNotifications', { namespace: 'dshManager' })
    void config
  }

  protected [Service.init](): void {
    this.registerOutlet({
      id: 'gui',
      notify: async notification => {
        if (notification.kind === 'progress') return
        this.feed = [...this.feed, {
          id: notification.id,
          kind: notification.kind,
          attentionId: notification.attentionId,
          ticketId: notification.ticketId,
          title: notification.title,
          at: notification.at,
        }].slice(-FEED_LIMIT)
      },
    })
  }

  registerOutlet(outlet: NotificationOutlet): () => void {
    this.outlets.push(outlet)
    return () => {
      this.outlets = this.outlets.filter(registered => registered !== outlet)
    }
  }

  /** Publish one notification to every outlet; a failing leg logs, never throws. */
  async notify(notification: ManagerNotification): Promise<void> {
    for (const outlet of this.outlets) {
      try {
        await outlet.notify(notification)
      } catch (error) {
        this.ctx.logger?.warn('notification outlet %s failed: %s', outlet.id, String(error))
      }
    }
  }

  /** The GUI feed, newest first. */
  @Remote
  async notificationList(): Promise<{ readonly notifications: readonly NotificationView[] }> {
    return { notifications: [...this.feed].reverse() }
  }
}

export type { ManagerNotification, NotificationOutlet, NotificationView }
export default DshManagerNotifications
