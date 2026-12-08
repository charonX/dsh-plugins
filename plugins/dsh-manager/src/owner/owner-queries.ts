import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type { TicketRecord, TicketView } from '../board-domain.ts'
import type { AttentionStorePort } from '../attention/attention-core.ts'
import type { DispatchRecord, DispatchStorePort } from '../dispatch/dispatch-core.ts'
import { inspectTicketWorktree, removeTicketWorktree } from '../dispatch/worktree.ts'
import type { ResolvedTicketWorktreeSpec } from '../dispatch/worktree-target.ts'
import type {
  ChangesRef,
  DeliverableRef,
  DispatchView,
  FileDiffView,
  TicketChangeDiffInput,
  TicketDetailInput,
  TicketDetailView,
  TicketLinkView,
  WorktreeInspectionView,
} from '../dispatch/wire-types.ts'
import { flowChain, flowTimelineOf, type FlowTimelineView } from '../flow/flow-core.ts'
import type { FlowDef } from '../flow/flow-ir.ts'
import type { SessionQueryReadPort } from '../session/session-events-read.ts'
import {
  appendTimelineEvent,
  artifactsOf,
  backfillTimeline,
  type TimelineActivity,
  type TimelineEvent,
  type TimelineStorePort,
} from '../timeline/timeline-core.ts'
import {
  presentedArtifactsFromEvents,
  readSessionEventsForInspection,
  workspaceChangesFromEvents,
  type WorkspaceChangesSummaryPort,
} from './owner-session-mirror.ts'

export interface OwnerQueryContext {
  readonly ticketRecord: (id: string) => TicketRecord | undefined
  readonly ticketRecords: () => readonly TicketRecord[]
  readonly ticketView?: (id: string) => TicketView | undefined
  readonly ticketLinks?: (id: string) => { parent?: TicketLinkView; children: readonly TicketLinkView[] }
  readonly attentionStore: () => AttentionStorePort
  readonly dispatchStore?: () => DispatchStorePort
  readonly timelineStore?: () => TimelineStorePort
  readonly flowById: (flowId: string) => FlowDef | undefined
  readonly resolveSpec: (ticket: TicketRecord) => ResolvedTicketWorktreeSpec
  readonly getLiveSession: (sessionId: SessionId) => Session | undefined
  readonly sessionQuery: () => SessionQueryReadPort | undefined
  readonly workspaceChanges: () => (WorkspaceChangesSummaryPort & {
    diff?(sessionId: SessionId, seq: number, index: number, signal?: AbortSignal): Promise<unknown>
  }) | undefined
  readonly subprocess: () => SubprocessRuntime | undefined
  readonly appendTimeline: (
    ticketId: string,
    kind: 'instruction' | 'report' | 'system' | 'artifact',
    author: 'user' | 'executor' | 'system',
    code: string,
    body: string,
    sessionId?: string,
    extra?: {
      readonly id?: string
      readonly turnId?: string
      readonly turn?: number
      readonly activity?: TimelineActivity
      readonly backfilled?: boolean
    },
  ) => Promise<void>
}

function legacyDispatchViewOf(record: DispatchRecord): DispatchView {
  return {
    id: record.id,
    ticketId: record.ticketId,
    state: record.state,
    ...(record.outcome === undefined ? {} : { outcome: record.outcome }),
    ...(record.sessionId === undefined ? {} : { sessionId: record.sessionId }),
    ...(record.agentKind === undefined ? {} : { agentKind: record.agentKind }),
    ...(record.externalSessionId === undefined ? {} : { externalSessionId: record.externalSessionId }),
    ...(record.prompt === undefined ? {} : { prompt: record.prompt }),
    reports: record.reports.map(report => ({
      id: report.id,
      kind: report.kind,
      message: report.message,
      at: report.at,
      ...(report.activity === undefined ? {} : { activity: report.activity }),
    })),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  }
}

async function eventsOfTicket(
  query: OwnerQueryContext,
  ticketId: string,
  dispatches: readonly DispatchRecord[],
): Promise<readonly TimelineEvent[]> {
  const store = query.timelineStore?.()
  if (store === undefined) return []
  const existing = store.getTimeline(ticketId)
  if (existing !== undefined) return existing.events
  const attentions = query.attentionStore().listAttentions().filter(record => record.ticketId === ticketId)
  if (dispatches.length === 0 && attentions.length === 0) return []
  const folded = backfillTimeline(ticketId, dispatches, attentions, Date.now())
  await store.putTimeline(folded)
  return folded.events
}

async function backfillArtifacts(
  query: OwnerQueryContext,
  ticketId: string,
  ownerSessionId: string | undefined,
  dispatches: readonly DispatchRecord[],
): Promise<void> {
  const store = query.timelineStore?.()
  if (store === undefined) return
  const queryPort = query.sessionQuery()
  const targets: { readonly sessionId: SessionId; readonly turnId: string }[] = []
  const seenTargets = new Set<string>()
  if (ownerSessionId !== undefined) {
    seenTargets.add(ownerSessionId)
    targets.push({ sessionId: ownerSessionId as SessionId, turnId: ownerSessionId })
  }
  for (const dispatch of dispatches) {
    if (dispatch.sessionId === undefined || seenTargets.has(dispatch.sessionId)) continue
    seenTargets.add(dispatch.sessionId)
    targets.push({ sessionId: dispatch.sessionId as SessionId, turnId: dispatch.id })
  }
  const existing = store.getTimeline(ticketId)
  const existingDeliverableIds = new Set(
    (existing?.events ?? []).filter(event => event.kind === 'artifact' && event.code === 'deliverable').map(event => event.id),
  )
  let scanned = 0
  for (const target of targets) {
    const liveSession = query.getLiveSession(target.sessionId)
    if (queryPort === undefined && liveSession === undefined) continue
    const events = await readSessionEventsForInspection(queryPort, liveSession, target.sessionId)
    for (const ref of presentedArtifactsFromEvents(target.sessionId, events)) {
      const eventId = `deliverable:${target.sessionId}:${ref.turn}:${ref.index}`
      if (existingDeliverableIds.has(eventId)) continue
      existingDeliverableIds.add(eventId)
      await query.appendTimeline(ticketId, 'artifact', 'executor', 'deliverable', ref.description ?? '', target.sessionId, {
        id: eventId,
        turnId: target.turnId,
        turn: ref.turn,
        activity: { category: 'file', target: ref.path },
        backfilled: true,
      })
    }
    scanned += 1
  }
  await query.appendTimeline(ticketId, 'system', 'system', 'artifacts-scanned', String(scanned), undefined, { backfilled: true })
}

export async function buildTicketDetailView(query: OwnerQueryContext, input: TicketDetailInput): Promise<TicketDetailView> {
  const ticket = query.ticketView?.(input.ticketId)
  if (ticket === undefined) {
    throw new RemoteError('dshManager/ticket-not-found', `ticket ${input.ticketId} does not exist`, { id: input.ticketId })
  }
  const rawDispatches = query.dispatchStore?.().listDispatches()
    .filter(record => record.ticketId === input.ticketId)
    .sort((left, right) => right.createdAt - left.createdAt) ?? []
  let events = await eventsOfTicket(query, input.ticketId, rawDispatches)
  if ((ticket.ownerSessionId !== undefined || rawDispatches.length > 0) && !events.some(event => event.code === 'artifacts-scanned')) {
    await backfillArtifacts(query, input.ticketId, ticket.ownerSessionId, rawDispatches)
    events = await eventsOfTicket(query, input.ticketId, rawDispatches)
  }
  const ledger = artifactsOf(events)
  const deliverables: DeliverableRef[] = ledger.deliverables.map((artifact, index) => ({
    sessionId: artifact.sessionId as SessionId,
    turn: artifact.turn,
    index,
    path: artifact.path,
    ...(artifact.description === undefined ? {} : { description: artifact.description }),
  }))
  const changes: ChangesRef[] = ledger.changes.map(artifact => ({
    sessionId: artifact.sessionId as SessionId,
    seq: artifact.seq,
    turn: artifact.turn,
    files: artifact.files,
  }))
  const seenDeliverables = new Set(deliverables.map(ref => `${String(ref.sessionId)}:${ref.path}`))
  const seenChanges = new Set(changes.map(ref => `${String(ref.sessionId)}:${ref.seq}`))
  const workspaceChanges = query.workspaceChanges()
  const sessionQuery = query.sessionQuery()

  const collectSessionArtifacts = async (sessionId: SessionId): Promise<void> => {
    const liveSession = query.getLiveSession(sessionId)
    const sessionEvents = await readSessionEventsForInspection(sessionQuery, liveSession, sessionId)
    for (const ref of presentedArtifactsFromEvents(sessionId, sessionEvents)) {
      const key = `${sessionId}:${ref.path}`
      if (seenDeliverables.has(key)) continue
      seenDeliverables.add(key)
      deliverables.push(ref)
    }
    for (const ref of workspaceChangesFromEvents(sessionId, sessionEvents, workspaceChanges)) {
      const key = `${sessionId}:${ref.seq}`
      if (seenChanges.has(key)) continue
      seenChanges.add(key)
      changes.push(ref)
    }
  }

  if (ticket.ownerSessionId !== undefined) {
    await collectSessionArtifacts(ticket.ownerSessionId as SessionId)
  }

  const dispatches: DispatchView[] = []
  for (const record of rawDispatches) {
    if (record.sessionId !== undefined && (record.agentKind === undefined || record.agentKind === 'builtin')) {
      await collectSessionArtifacts(record.sessionId as SessionId)
    }
    dispatches.push(legacyDispatchViewOf(record))
  }

  const links = query.ticketLinks?.(input.ticketId) ?? { children: [] }
  return {
    ticket,
    dispatches,
    deliverables,
    changes,
    timeline: 'ledger',
    events,
    ...(links.parent === undefined ? {} : { followUpOf: links.parent }),
    followUps: links.children,
  }
}

export async function buildFlowTimelineView(query: OwnerQueryContext, input: TicketDetailInput): Promise<FlowTimelineView | undefined> {
  const chain = flowChain(query.ticketRecords(), input.ticketId)
  if (chain === undefined) return undefined
  const store = query.dispatchStore?.()
  const decorate = (ticket: { readonly id: string }): { readyReport?: string; deliverables?: readonly string[] } => {
    const dispatches = store?.listDispatches().filter(record => record.ticketId === ticket.id) ?? []
    const ready = [...dispatches]
      .sort((left, right) => left.createdAt - right.createdAt)
      .map(record => [...record.reports].reverse().find(report => report.kind === 'ready'))
      .find(report => report !== undefined)
    return ready === undefined ? {} : { readyReport: ready.message }
  }
  return flowTimelineOf(chain, decorate, (flowId) => {
    const flow = query.flowById(flowId)
    return flow === undefined ? undefined : { name: flow.name, stageCount: 1, stageMemberNames: [] }
  })
}

export async function readTicketChangeDiff(query: OwnerQueryContext, input: TicketChangeDiffInput): Promise<{ readonly diff?: FileDiffView }> {
  const workspaceChanges = query.workspaceChanges()
  if (workspaceChanges?.diff === undefined) return {}
  const diff = await workspaceChanges.diff(input.sessionId as SessionId, input.seq, input.index, new AbortController().signal)
  return { ...(diff === undefined ? {} : { diff: diff as FileDiffView }) }
}

export async function inspectTicketWorktreeView(query: OwnerQueryContext, input: TicketDetailInput): Promise<{ readonly worktree?: WorktreeInspectionView }> {
  const ticket = query.ticketRecord(input.ticketId)
  if (ticket === undefined) {
    throw new RemoteError('dshManager/ticket-not-found', `ticket ${input.ticketId} does not exist`, { id: input.ticketId })
  }
  const subprocess = query.subprocess()
  const spec = query.resolveSpec(ticket)
  if (subprocess === undefined || spec.repoRoot === undefined) return {}
  const worktree = await inspectTicketWorktree(subprocess, spec.repoRoot, spec.rootTicketId, {
    branch: spec.branch,
    ...(spec.path === undefined ? {} : { path: spec.path }),
  })
  return { worktree }
}

export async function removeTicketWorktreeView(query: OwnerQueryContext, input: TicketDetailInput): Promise<{ readonly removed: boolean }> {
  const ticket = query.ticketRecord(input.ticketId)
  if (ticket === undefined) {
    throw new RemoteError('dshManager/ticket-not-found', `ticket ${input.ticketId} does not exist`, { id: input.ticketId })
  }
  if (ticket.ownerSessionId !== undefined && ticket.state !== 'ended') {
    throw new RemoteError('dshManager/dispatch-active', `ticket ${input.ticketId} is owned by session ${ticket.ownerSessionId}`, { id: ticket.ownerSessionId })
  }
  const subprocess = query.subprocess()
  const spec = query.resolveSpec(ticket)
  if (subprocess === undefined || spec.repoRoot === undefined) return { removed: false }
  return await removeTicketWorktree(subprocess, spec.repoRoot, spec.rootTicketId, {
    branch: spec.branch,
    ...(spec.path === undefined ? {} : { path: spec.path }),
  })
}

export { appendTimelineEvent }
