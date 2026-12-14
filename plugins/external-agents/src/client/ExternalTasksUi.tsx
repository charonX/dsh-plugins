import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import {
  IconUsersOutlineRegular,
  StateDot,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { SessionPanelActivityItem, SessionPanelActivityItemStatus } from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type {} from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { ExternalTaskState } from '../types.ts'
import type { ExternalAgentsLocaleKey } from './locales.ts'
import { createExternalTasksStore, type ExternalTasksStore } from './external-tasks-store.ts'
import css from './ExternalTasksUi.module.css'

export { createExternalTasksStore, type ExternalTasksStore } from './external-tasks-store.ts'

function useExternalTasks(
  store: ExternalTasksStore,
  sessionId: string,
  running: boolean,
): readonly ExternalTaskState[] {
  useEffect(() => {
    store.syncRunning(sessionId, running)
  }, [store, sessionId, running])

  return useSyncExternalStore(
    listener => store.subscribe(sessionId, listener),
    () => store.getSnapshot(sessionId),
  )
}

function formatElapsedSeconds(startedAt: number, now: number): string {
  const secs = Math.max(0, Math.floor((now - startedAt) / 1_000))
  if (secs < 60) return `${secs}s`
  const mins = Math.floor(secs / 60)
  return `${mins}m ${secs % 60}s`
}

function activityStatusForTask(status: ExternalTaskState['status']): SessionPanelActivityItemStatus {
  switch (status) {
    case 'running': return 'running'
    case 'completed': return 'done'
    case 'failed': return 'failed'
    case 'stopped': return 'canceled'
  }
}

type TranslateFn = (key: ExternalAgentsLocaleKey, params?: Record<string, unknown>) => string

export interface ExternalTasksInjected {
  readonly store: ExternalTasksStore
}

export function ExternalTasksInputDock({
  sessionId,
  useSessionStatus,
  store,
  t,
}: PropsRuntime<'conversation.input.dock'> & ExternalTasksInjected & { readonly t: TranslateFn }) {
  const running = useSessionStatus(snapshot => snapshot.get(sessionId)?.running ?? false)
  const tasks = useExternalTasks(store, String(sessionId), running)
  const active = tasks.filter(task => task.status === 'running')
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (active.length === 0) return
    const timer = setInterval(() => { setNow(Date.now()) }, 1_000)
    return () => { clearInterval(timer) }
  }, [active.length])

  if (active.length === 0) return null

  return (
    <div className={css.dockBar} data-external-tasks-dock="">
      <div className={css.dockHeader}>
        <span className={css.dockLead} aria-hidden="true">
          <StateDot state="ongoing" size={14} />
        </span>
        <span>{t('tasksDockTitle')}</span>
        <span className={css.dockHeaderMeta}>{t('tasksRunningBadge', { count: active.length })}</span>
      </div>
      <div className={css.taskList}>
        {active.slice(0, 4).map((task) => {
          const desc = task.summary || task.description || task.label
          return (
            <div key={task.taskId} className={css.taskItem}>
              <span className={css.taskLabel}>{task.label}</span>
              <span className={css.taskDesc}>{desc}</span>
              {task.lastToolName !== undefined && (
                <span className={css.taskTool}>{t('tasksLastTool', { name: task.lastToolName })}</span>
              )}
              <span className={css.taskDuration}>{formatElapsedSeconds(task.startedAt, now)}</span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

export function ExternalTasksActivityIcon(): ReactNode {
  return <IconUsersOutlineRegular size={16} />
}

export function externalTasksToActivityItems(
  tasks: readonly ExternalTaskState[],
  t: TranslateFn,
): readonly SessionPanelActivityItem[] {
  const statusText = (status: ExternalTaskState['status']): string => {
    switch (status) {
      case 'running': return t('tasksStatusRunning')
      case 'completed': return t('tasksStatusCompleted')
      case 'failed': return t('tasksStatusFailed')
      case 'stopped': return t('tasksStatusStopped')
    }
  }
  return tasks.map((task) => {
    const title = task.description || task.label
    const description = [
      task.label,
      ...(task.lastToolName !== undefined ? [t('tasksLastTool', { name: task.lastToolName })] : []),
      ...(task.summary ? [task.summary] : []),
    ]
    return {
      id: task.taskId,
      status: activityStatusForTask(task.status),
      text: title,
      time: task.status === 'running' ? task.startedAt : task.updatedAt,
      details: {
        title,
        statusText: statusText(task.status),
        description,
        ...(task.totalTokens !== undefined || task.status !== 'running'
          ? {
            usage: {
              ...(task.totalTokens !== undefined ? { tokens: task.totalTokens } : {}),
              ...(task.status !== 'running' ? { durationMs: Math.max(0, task.updatedAt - task.startedAt) } : {}),
            },
          }
          : {}),
      },
    }
  })
}
