import type { Session, SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-tool-present/types'
import type {} from '@deepseek-ai/dsh-workspace-changes/types'
import type { ChangesRef, DeliverableRef } from '../dispatch/wire-types.ts'
import { readSessionEventsReadOnly, type SessionQueryReadPort } from '../session/session-events-read.ts'
import { appendTimelineEvent, type TimelineStorePort } from '../timeline/timeline-core.ts'

export interface WorkspaceChangesSummaryPort {
  summary(sessionId: SessionId, seq: number): { readonly total: number } | undefined
}

export function presentedArtifactsFromEvents(sessionId: string, events: readonly SessionEvent[]): readonly DeliverableRef[] {
  const refs: DeliverableRef[] = []
  for (const event of events) {
    if (event.type !== 'deliverables/presented') continue
    const data = event.data as { readonly turn: number; readonly files: readonly { readonly path: string; readonly description?: string }[] }
    data.files.forEach((file, index) => {
      refs.push({
        sessionId,
        turn: data.turn,
        index,
        path: file.path,
        ...(file.description === undefined ? {} : { description: file.description }),
      })
    })
  }
  return refs
}

export function workspaceChangesFromEvents(
  sessionId: string,
  events: readonly SessionEvent[],
  workspaceChanges: WorkspaceChangesSummaryPort | undefined,
): readonly ChangesRef[] {
  if (workspaceChanges === undefined) return []
  const refs: ChangesRef[] = []
  for (const event of events) {
    if (event.type !== 'workspace/changes') continue
    const data = event.data as { readonly turn: number }
    const summary = workspaceChanges.summary(sessionId as SessionId, event.seq)
    if (summary === undefined || summary.total === 0) continue
    refs.push({ sessionId, seq: event.seq, turn: data.turn, files: summary.total })
  }
  return refs
}

export async function readSessionEventsForInspection(
  sessionQuery: SessionQueryReadPort | undefined,
  liveSession: Session | undefined,
  sessionId: SessionId,
): Promise<readonly SessionEvent[]> {
  const queried = await readSessionEventsReadOnly(sessionQuery, sessionId)
  if (queried !== undefined) return queried
  if (liveSession === undefined) return []
  // oxlint-disable-next-line typescript/no-deprecated -- Fallback only when host sessionQuery is absent (e.g., stub unit tests).
  return liveSession.snapshotEvents()
}

export function captureOwnerSessionEvent(input: {
  readonly ticketId: string
  readonly sessionId: string
  readonly event: SessionEvent
  readonly timelineStore: TimelineStorePort
  readonly workspaceChanges: WorkspaceChangesSummaryPort | undefined
  readonly lastAssistantBody: Map<string, string>
  readonly onWarn?: (message: string) => void
}): void {
  const { ticketId, sessionId, event, timelineStore, workspaceChanges, lastAssistantBody, onWarn } = input
  const at = event.time
  const id = `session:${sessionId}:${event.seq}`
  if (event.type === 'assistant/message') {
    const text = event.data.message.content
      .flatMap(part => (part.type === 'text' ? [part.text] : []))
      .join('\n')
      .trim()
    if (text === '' || lastAssistantBody.get(ticketId) === text) return
    lastAssistantBody.set(ticketId, text)
    void appendTimelineEvent(timelineStore, {
      ticketId,
      id,
      kind: 'assistant',
      author: 'executor',
      at,
      turnId: sessionId,
      body: text,
    }).catch(error => {
      onWarn?.(`dsh-manager: owner assistant timeline mirror failed: ${String(error)}`)
    })
    return
  }
  if (event.type === 'tool/call') {
    const args = event.data.arguments
    void appendTimelineEvent(timelineStore, {
      ticketId,
      id,
      kind: 'tool',
      author: 'executor',
      at,
      turnId: sessionId,
      code: 'tool-call',
      activity: {
        category: 'tool',
        toolName: event.data.name,
        ...(args === '' ? {} : { target: args.length > 80 ? `${args.slice(0, 80)}…` : args }),
      },
    }).catch(error => {
      onWarn?.(`dsh-manager: owner tool timeline mirror failed: ${String(error)}`)
    })
    return
  }
  if (event.type === 'deliverables/presented') {
    const data = event.data
    data.files.forEach((file, index) => {
      void appendTimelineEvent(timelineStore, {
        ticketId,
        id: `deliverable:${sessionId}:${data.turn}:${index}`,
        kind: 'artifact',
        author: 'executor',
        at,
        turnId: sessionId,
        code: 'deliverable',
        body: file.description ?? '',
        sessionId,
        turn: data.turn,
        activity: { category: 'file', target: file.path },
      }).catch(error => {
        onWarn?.(`dsh-manager: owner deliverable timeline mirror failed: ${String(error)}`)
      })
    })
    return
  }
  if (event.type === 'workspace/changes') {
    const summary = workspaceChanges?.summary(sessionId as SessionId, event.seq)
    if (summary === undefined || summary.total === 0) return
    void appendTimelineEvent(timelineStore, {
      ticketId,
      id: `change:${sessionId}:${event.seq}`,
      kind: 'artifact',
      author: 'executor',
      at,
      turnId: sessionId,
      code: 'change',
      body: String(summary.total),
      sessionId,
      turn: typeof event.data.turn === 'number' ? event.data.turn : 0,
      sourceSeq: event.seq,
      activity: { category: 'file' },
    }).catch(error => {
      onWarn?.(`dsh-manager: owner change timeline mirror failed: ${String(error)}`)
    })
  }
}
