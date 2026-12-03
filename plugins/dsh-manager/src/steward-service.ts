/**
 * The Steward: coordinates batched Thread Evals, pipeline routing, skip
 * decisions, Dispatch Reviews, and end suggestions through
 * short-lived isolated DSH Sessions (without `meta.cwd` so background turns do
 * not clutter the Web workspace session tree). Every decision is recorded
 * durably in storage-domain.
 */
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { Service, type Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { defineTool } from '@deepseek-ai/dsh-tools'
import z from '@deepseek-ai/schemastery'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import { resolveAgentModelOptions } from './agent-model-options.ts'
import type { EvalRecord, TicketRecord, TicketWorktreePlan } from './board-domain.ts'
import { effectiveClosePolicy, mergeApproval } from './review/close-policy.ts'
import { POLICY_VERSION, abandonEval, finishEval, pendingBacklog, requeueEval, startEval, type AcceptMode, type EvalDecision, type TicketOrigin } from './evals/eval-core.ts'
import {
  acceptCandidateInputSchema,
  evalListInputSchema,
  stewardPromptInputSchema,
  type CandidateView, type DecisionAction, type DecisionView, type EvalListInput, type EvalRecordView, type EvalTriggerView,
  type StewardPromptInput, type StewardPromptView, type StewardStatusView,
} from './evals/wire-types.ts'
import { AGENT_KINDS, type AgentKind, type FlowAgentBinding, type FlowDef, type FlowStepDef } from './flow/flow-ir.ts'
import {
  MAX_RENDERED_PROMPT_BYTES,
  buildStewardBatchEvalPrompt,
  buildStewardEndSuggestionPrompt,
  buildStewardEvalPrompt,
  buildStewardPlanAdvancePrompt,
  buildStewardRoutePrompt,
  truncateUtf8Bytes,
} from './prompt/prompt-builder.ts'
import { decisionsDomain, type DecisionRecord } from './decisions/decisions-domain.ts'
import { askAttention, classifyConfirmationAnswer, settlePendingEscalationAttentions, type AttentionRecord } from './attention/attention-core.ts'
import { activeNode, appendContext, completeNode, createJob, failNode, insertPlanNode, planComplete, skipNode, startNode, updateNode } from './job/job-plan.ts'
import { planForTicket } from './job/planner.ts'
import type { JobNodeRecord, JobRecord } from './job/job-domain.ts'
import { readJobPlanMarkdown, renderJobPlanMarkdown, resolveJobPlanPath, saveJobAndSyncPlan } from './job/plan-markdown.ts'
import { resolveTaskScratchDir } from './dispatch/scratch-artifacts.ts'
import type { PolicyProposalChange } from './policy/policy-core.ts'
import { inheritMandate } from './mandate/mandate-core.ts'
import { SessionGovernor, SessionInconclusiveError } from './session/governor.ts'
import { externalObjectEnded } from './triggers/trigger-core.ts'
import type { TriggerRecord } from './triggers/triggers-domain.ts'
import { flowChain } from './flow/flow-core.ts'
import { unresolvedDependencies } from './board/dependency-core.ts'
import { StewardCircuit, normalizeCircuitPolicy } from './steward/circuit-breaker.ts'
import { buildPortfolioSnapshot, formatPortfolioPromptLines } from './steward/portfolio-context.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** The Steward's main Session API served to the Dsh Manager client. */
    dshManagerSteward: DshManagerSteward
  }
}

/** Steward facet configuration. */
export interface StewardConfig {
  /** The LLM provider route the main Session uses. */
  provider?: string
  /** The model the main Session uses. */
  model?: string
  /** The operating mode: `auto` accepts explicit evidence, `confirm` asks. */
  mode?: 'auto' | 'confirm'
  /** The idle scheduler tick in milliseconds; defaults to 5s. */
  tickMs?: number
  /** The eval turn budget in milliseconds; defaults to 2 minutes. */
  evalTimeoutMs?: number
  /** Maximum backlog threads triaged together in one batch turn; defaults to 10. */
  evalBatchSize?: number
  /** Consecutive failed model turns that open the Steward's circuit; defaults to 3. */
  failureThreshold?: number
  /** First cooldown while the circuit is open; doubles per failure; defaults to 30s. */
  cooldownMs?: number
  /** Cooldown ceiling; defaults to 15 minutes. */
  maxCooldownMs?: number
  /** Consecutive failures that stop automatic retries until a human resumes; defaults to 8. */
  haltAfter?: number
}

export const StewardConfig: z<StewardConfig> = z.object({
  provider: z.string(),
  model: z.string(),
  mode: z.union([z.const('auto'), z.const('confirm')]),
  tickMs: z.natural(),
  evalTimeoutMs: z.natural(),
  evalBatchSize: z.natural(),
  failureThreshold: z.natural(),
  cooldownMs: z.natural(),
  maxCooldownMs: z.natural(),
  haltAfter: z.natural(),
})

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The addressed eval does not exist. */
    'dshManager/eval-not-found': { readonly id: string }
    /** The addressed eval is not a candidate (or has no acceptance to confirm). */
    'dshManager/eval-not-candidate': { readonly id: string }
    /** The addressed eval is not in a re-queueable state. */
    'dshManager/eval-not-requeueable': { readonly id: string }
  }
}

/** Default maximum backlog threads evaluated+routed together in one Steward turn. */
export const DEFAULT_EVAL_BATCH_SIZE = 10

/** Minimum/maximum clamped batch triage size. */
const MAX_EVAL_BATCH_SIZE = 50

/** The scheduler tick while idle. */
const DEFAULT_TICK_MS = 5_000

/** The effect kind an answered skip decision (or an accepted stage) enqueues to walk the pipeline. */
const FLOW_ADVANCE_EFFECT_KIND = 'flow-advance'

/** The eval turn budget. */
const DEFAULT_EVAL_TIMEOUT_MS = 120_000

interface PlannedNodeInput {
  readonly id?: string
  readonly title: string
  readonly stepId?: string
  readonly skills?: readonly string[]
  readonly goal?: string
  readonly readOnly?: boolean
  readonly optional?: boolean
  readonly humanVerify?: boolean
  readonly agent?: FlowAgentBinding
}

interface StewardRoutePick {
  readonly flowId?: string
  readonly none?: boolean
  readonly rationale?: string
  readonly dependsOn?: readonly string[]
  readonly worktree?: TicketWorktreePlan
  readonly skipStepIds?: readonly string[]
  readonly nodes?: readonly PlannedNodeInput[]
}

function normalizePlannedNodes(raw: unknown): PlannedNodeInput[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined
  const nodes: PlannedNodeInput[] = []
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) continue
    const obj = item as Record<string, unknown>
    const title = typeof obj.title === 'string' ? obj.title.trim() : ''
    if (title === '') continue
    const id = typeof obj.id === 'string' && obj.id.trim() !== '' ? obj.id.trim() : undefined
    const stepId = typeof obj.stepId === 'string' && obj.stepId.trim() !== '' ? obj.stepId.trim() : undefined
    const goal = typeof obj.goal === 'string' && obj.goal.trim() !== '' ? obj.goal.trim() : undefined
    const skills = Array.isArray(obj.skills)
      ? obj.skills.filter((s): s is string => typeof s === 'string' && s.trim() !== '').map(s => s.trim())
      : undefined
    let agent: FlowAgentBinding | undefined
    if (typeof obj.agent === 'object' && obj.agent !== null) {
      const a = obj.agent as Record<string, unknown>
      if (typeof a.kind === 'string' && (AGENT_KINDS as readonly string[]).includes(a.kind)) {
        agent = {
          kind: a.kind as AgentKind,
          ...(typeof a.provider === 'string' && a.provider.trim() !== '' ? { provider: a.provider.trim() } : {}),
          ...(typeof a.model === 'string' && a.model.trim() !== '' ? { model: a.model.trim() } : {}),
        }
      }
    }
    nodes.push({
      ...(id === undefined ? {} : { id }),
      title,
      ...(stepId === undefined ? {} : { stepId }),
      ...(skills === undefined ? {} : { skills }),
      ...(goal === undefined ? {} : { goal }),
      ...(typeof obj.readOnly === 'boolean' ? { readOnly: obj.readOnly } : {}),
      ...(typeof obj.optional === 'boolean' ? { optional: obj.optional } : {}),
      ...(typeof obj.humanVerify === 'boolean' ? { humanVerify: obj.humanVerify } : {}),
      ...(agent === undefined ? {} : { agent }),
    })
  }
  return nodes.length > 0 ? nodes : undefined
}

const PLANNED_NODE_SCHEMA = {
  type: 'object' as const,
  additionalProperties: false,
  properties: {
    id: { type: 'string' as const, description: 'Optional stable node id (e.g. n1); auto-numbered if omitted.' },
    title: { type: 'string' as const, required: true as const, description: 'Short node title.' },
    stepId: { type: 'string' as const, description: 'Optional template stepId from reference flow.' },
    skills: { type: 'array' as const, items: { type: 'string' as const }, description: 'Mounted skill names.' },
    goal: { type: 'string' as const, description: 'Concise node goal / criteria.' },
    readOnly: { type: 'boolean' as const, description: 'Prompt-level constraint asking not to edit tracked repo files.' },
    optional: { type: 'boolean' as const, description: 'Ask human before running.' },
    humanVerify: { type: 'boolean' as const, description: 'Ask human to accept after running.' },
    agent: {
      type: 'object' as const,
      additionalProperties: false,
      description: 'Optional executor backend override.',
      properties: {
        kind: { type: 'string' as const, enum: [...AGENT_KINDS], description: 'Execution backend kind.' },
        provider: { type: 'string' as const, description: 'Optional model provider.' },
        model: { type: 'string' as const, description: 'Optional model id.' },
      },
    },
  },
}

function normalizeWorktreePlan(raw: unknown): TicketWorktreePlan | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const obj = raw as Record<string, unknown>
  const mode = obj.mode === 'none' || obj.mode === 'in-place' || obj.mode === 'worktree' ? obj.mode : undefined
  const clean = (v: unknown): string | undefined => typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined
  const repoRoot = clean(obj.repoRoot)
  const baseBranch = clean(obj.baseBranch)
  const branch = clean(obj.branch)
  const mergeTarget = clean(obj.mergeTarget)
  const path = clean(obj.path)
  if (mode === undefined && repoRoot === undefined && branch === undefined && mergeTarget === undefined && baseBranch === undefined && path === undefined) {
    return undefined
  }
  return {
    mode: mode ?? 'worktree',
    ...(repoRoot === undefined ? {} : { repoRoot }),
    ...(baseBranch === undefined ? {} : { baseBranch }),
    ...(branch === undefined ? {} : { branch }),
    ...(mergeTarget === undefined ? {} : { mergeTarget }),
    ...(path === undefined ? {} : { path }),
  }
}

const WORKTREE_PLAN_PARAM = {
  type: 'object' as const,
  additionalProperties: false,
  description: 'Optional AI-analyzed worktree & target repo plan written onto the ticket.',
  properties: {
    mode: { type: 'string' as const, enum: ['worktree', 'in-place', 'none'], description: 'worktree for isolated code edits (default), none for read-only analysis, in-place for non-git paths.' },
    repoRoot: { type: 'string' as const, description: 'Git repository root that actually holds the code to change: the sub-repo (repos/<name>) when the ticket names one, never an aggregate workspace container whose sub-repos are untracked.' },
    baseBranch: { type: 'string' as const, description: 'Base branch to cut the new worktree from (default main).' },
    branch: { type: 'string' as const, description: 'Semantic feature branch starting with feat- (kebab-case, e.g. feat-dsh-manager-xxx).' },
    mergeTarget: { type: 'string' as const, description: 'Local integration target branch declared by that repo rules (e.g. test for dsh-plugins, or omit if PR-only).' },
  },
}

/**
 * One human-readable descriptor of a trigger's payload, so the main Session
 * can weigh the evidence (for example: a pipeline failure on the user's own
 * MR is explicit; a stranger's comment is only a hint).
 */
function describePayload(payload: unknown): string | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined
  const record = payload as Record<string, unknown>
  const kind = typeof record.kind === 'string' ? record.kind : undefined
  if (kind === 'comment') {
    const author = typeof record.author === 'string' ? record.author : 'someone'
    const body = typeof record.body === 'string' ? record.body.slice(0, 120) : ''
    return `new comment by ${author}: ${body}`
  }
  if (kind === 'pipeline') {
    const project = typeof record.project === 'string' ? record.project : ''
    const ref = typeof record.ref === 'string' ? ` on ${record.ref}` : ''
    const own = record.mine === true ? ', on the user’s own MR' : ''
    return `pipeline of ${project}${ref} failed${own}`
  }
  if (kind === 'mr') {
    return typeof record.state === 'string' ? `merge request (${record.state})` : 'merge request'
  }
  if (kind === 'manual') {
    return typeof record.description === 'string'
      ? `the user's own manual request: ${record.description.slice(0, 200)}`
      : 'the user\'s own manual request'
  }
  if (kind === 'jira') {
    const key = typeof record.key === 'string' ? record.key : ''
    const status = typeof record.status === 'string' ? record.status : typeof record.resolution === 'string' ? record.resolution : 'updated'
    return `jira issue ${key} (${status})`
  }
  return undefined
}

/** Keyword overlap between a playbook's `when` text and the ticket text. */
function pickPlaybookFor(ticket: TicketRecord, flows: readonly FlowDef[]): FlowDef | undefined {
  if (flows.length <= 1) return flows[0]
  const haystack = `${ticket.title} ${ticket.mandate?.scope ?? ''} ${ticket.acceptanceCriteria ?? ''}`.toLowerCase()
  let best: { flow: FlowDef; score: number } | undefined
  for (const flow of flows) {
    const tokens = flow.when.toLowerCase().split(/[^a-z0-9\u4e00-\u9fff]+/u).filter(token => token.length >= 2)
    const score = tokens.reduce((sum, token) => (haystack.includes(token) ? sum + 1 : sum), 0)
    if (best === undefined || score > best.score) best = { flow, score }
  }
  return best?.flow
}

export class DshManagerSteward extends TypertRemoteService {
  /** Host services the Steward reads; notifications publish attentions, the executor dispatches & handles rework, and Flow IR supplies active workflows. */
  static inject = ['storageDomain', 'agents', 'dshManagerSettings', 'dshManagerBoard', 'dshManagerSources', 'dshManagerNotifications', 'dshManagerExecutor', 'dshManagerPolicy', 'dshManagerConnections', 'dshManagerEffects', 'dshManagerFlow', 'dshManagerOwner']

  static Config: z<StewardConfig> = StewardConfig

  private config: StewardConfig
  private domain?: Domain<typeof decisionsDomain>
  private ticking = false
  private ticker?: ReturnType<typeof setInterval> | undefined
  private disposed = false
  /** End-state triggers already put to a review turn, per ticket — never re-asked this process. */
  private handledEndTriggers = new Set<string>()
  /** Set when automatic turns must stop until a human resumes (rate breach or quota exhaustion). */
  private paused: { readonly reason: string; readonly at: number } | undefined
  /** Whether the one-off legacy-ticket-to-job migration already ran. */
  private migrated = false
  /** Process start; the legacy migration only backfills tickets older than this. */
  private readonly startedAt = Date.now()
  private suggesting = false
  /** The recent-activity ring the status RPC serves; capped, newest appended. */
  private activity: StewardStatusView['activity'] = []
  /** Ring buffer of the last 20 rendered Steward turn prompts for MonitorPage inspection. */
  private recentPrompts = new Map<string, StewardPromptView>()
  /** Consecutive model-turn failures and the cooldown/halt policy over them. */
  private circuit: StewardCircuit
  /** The single gate every automatic session passes through (attempts, rate, artifact contract). */
  private governor!: SessionGovernor
  /** Dispatch ids already folded into a job node; report and tick can race. */
  private settledDispatches = new Set<string>()
  /** Per-ticket FIFO mutex serializing job plan mutations and dispatches across parallel tool calls. */
  private jobLocks = new Map<string, Promise<void>>()
  /** Per-ticket FIFO mutex serializing Steward advance turns so concurrent events run sequentially. */
  private advanceLocks = new Map<string, Promise<void>>()

  private withKeyedLock<T>(locks: Map<string, Promise<void>>, key: string, fn: () => Promise<T>): Promise<T> {
    const prev = locks.get(key) ?? Promise.resolve()
    const run = prev.then(fn, fn)
    const tail = run.then(() => undefined, () => undefined)
    locks.set(key, tail)
    void tail.finally(() => {
      if (locks.get(key) === tail) locks.delete(key)
    })
    return run
  }

  /** Serialize async job plan mutations per ticket (acquires FIFO slot synchronously before any await). */
  private withJobLock<T>(ticketId: string, fn: () => Promise<T>): Promise<T> {
    return this.withKeyedLock(this.jobLocks, ticketId, fn)
  }

  /** Serialize `driveStewardAdvance` turns per ticket without blocking inner tool-level `withJobLock`. */
  private withAdvanceLock<T>(ticketId: string, fn: () => Promise<T>): Promise<T> {
    return this.withKeyedLock(this.advanceLocks, ticketId, fn)
  }

  constructor(ctx: Context, config: StewardConfig) {
    super(ctx, 'dshManagerSteward', { namespace: 'dshManager' })
    this.config = config
    this.circuit = new StewardCircuit(normalizeCircuitPolicy({
      ...(config.failureThreshold === undefined ? {} : { failureThreshold: config.failureThreshold }),
      ...(config.cooldownMs === undefined ? {} : { cooldownMs: config.cooldownMs }),
      ...(config.maxCooldownMs === undefined ? {} : { maxCooldownMs: config.maxCooldownMs }),
      ...(config.haltAfter === undefined ? {} : { haltAfter: config.haltAfter }),
    }))
  }

  protected async [Service.init](): Promise<void> {
    const domain = await this.ctx.storageDomain.open(decisionsDomain)
    this.domain = domain
    this.ctx.effect(() => async () => { await domain.close() }, 'dsh-manager: close decisions domain')
    const store = this.ctx.dshManagerBoard.evalStore()
    // A crash mid-eval left `running` records behind; this process owns the
    // eval loop and starts with none, so every leftover re-queues.
    for (const record of store.listEvals()) {
      if (record.status === 'running') await abandonEval(store, record.id, 'failed')
    }
    // The Steward drives backlog evals, completed dispatch reviews, and end suggestions on each tick.
    const tickMs = this.config.tickMs ?? DEFAULT_TICK_MS
    this.ticker = setInterval(() => {
      void this.runTick().catch(() => {
        // Ignore teardown races when host services dispose mid-tick.
      })
    }, tickMs)
    this.ctx.effect(() => () => {
      this.disposed = true
      clearInterval(this.ticker)
    }, 'dsh-manager: stop steward tick')
    this.governor = new SessionGovernor({
      store: this.ctx.dshManagerBoard.sessionStore(),
      policy: () => this.ctx.dshManagerSettings.sessionGuardPolicy(),
      onRefused: refusal => {
        this.note('circuit', `session refused (${refusal.reason}) · ${refusal.kind} · ${refusal.entityId}`)
        this.ctx.logger?.warn('dsh-manager: %s', refusal.message)
      },
      onBreach: breach => {
        // A rate breach and an exhausted provider allowance both mean the next
        // session only burns the remaining budget; stop until a human resumes.
        this.pause(breach.message)
      },
    })
    // A flow advance (an answered skip decision, or an accepted stage) rides
    // the durable queue back into the steward: it owns the pipeline walk.
    this.ctx.dshManagerEffects.register(FLOW_ADVANCE_EFFECT_KIND, async delivery => {
      const payload = delivery.payload as { ticketId?: string; skipDecision?: 'approved' | 'rejected' }
      if (typeof payload.ticketId === 'string') {
        await this.advanceFlow({
          ticketId: payload.ticketId,
          ...(payload.skipDecision === undefined ? {} : { skipDecision: payload.skipDecision }),
        })
      }
    })
  }

  /**
   * One-off bridge from the legacy per-stage dispatches to jobs. Every ticket
   * without a job gets one; an ended ticket's nodes are recorded as done, and a
   * live ticket's first node starts through the normal job path.
   */
  private async migrateLegacyTicketsToJobs(): Promise<void> {
    const store = this.ctx.dshManagerBoard.jobStore()
    const now = Date.now()
    for (const ticket of this.ctx.dshManagerBoard.ticketRecords()) {
      if (store.getJob(ticket.id) !== undefined) continue
      // Backfill only work that predates this process. A ticket minted while we
      // run gets its job from the normal routing path; backfilling it here would
      // race a second node dispatch onto a ticket the Executor already started.
      if (ticket.createdAt >= this.startedAt) continue
      const pipelineId = ticket.flow?.pipelineId
      let flow
      if (pipelineId !== undefined) {
        try {
          flow = this.ctx.dshManagerFlow.require(pipelineId)
        } catch (error) {
          this.ctx.logger?.warn('dsh-manager: legacy migration skipped %s: %s', ticket.id, String(error))
          continue
        }
      }
      try {
        const plan = planForTicket({ ticketId: ticket.id, ...(flow === undefined ? {} : { flow }), now })
        let job: JobRecord = plan.job
        if (ticket.state === 'ended') {
          for (const node of job.plan) job = updateNode(job, node.id, { status: 'done' }, now)
        }
        await store.putJob(job)
        this.note('eval-decision', `migrated legacy ticket to a ${job.plan.length}-node job · ${ticket.id}`)
        if (ticket.state !== 'ended') await this.dispatchJobNode(ticket.id)
      } catch (error) {
        this.ctx.logger?.warn('dsh-manager: legacy migration failed for %s: %s', ticket.id, String(error))
      }
    }
  }

  /** List the decisions recorded so far, newest first. */
  async listDecisions(): Promise<readonly DecisionRecord[]> {
    return [...this.domain!.table('decisions').entries()]
      .map(([, record]) => record)
      .sort((left, right) => right.decidedAt - left.decidedAt)
  }

  /** Record one activity entry for the status feed; the ring holds the last 50. */
  private note(kind: StewardStatusView['activity'][number]['kind'], text: string, promptId?: string): void {
    this.activity = [
      ...this.activity.slice(-49),
      { at: Date.now(), kind, text, ...(promptId === undefined ? {} : { promptId }) },
    ]
  }

  private teamConfigRevision(): number {
    const svc = (this.ctx as unknown as {
      get?: (key: string) => { status?: () => { readonly revision: number } } | undefined
    }).get?.('dshManagerTeamConfig')
    return svc?.status?.().revision ?? 1
  }

  private recordStewardPrompt(
    turnId: string,
    rawText: string,
  ): { readonly text: string; readonly promptId: string } {
    const capped = truncateUtf8Bytes(rawText, MAX_RENDERED_PROMPT_BYTES)
    const promptId = `steward-prompt-${crypto.randomUUID()}`
    const view: StewardPromptView = {
      promptId,
      turnId,
      text: capped.text,
      truncated: capped.truncated,
      sections: [{ id: 'body', text: capped.text, source: 'builtin', locked: false }],
      templateRevision: this.teamConfigRevision(),
      renderedAt: Date.now(),
    }
    this.recentPrompts.set(promptId, view)
    while (this.recentPrompts.size > 20) {
      const oldest = this.recentPrompts.keys().next().value
      if (oldest === undefined) break
      this.recentPrompts.delete(oldest)
    }
    return { text: capped.text, promptId }
  }

  /** Fetch the full rendered prompt for a recent Steward activity entry. */
  @Remote
  async stewardPrompt(rawInput: StewardPromptInput): Promise<{ readonly prompt?: StewardPromptView }> {
    const input = stewardPromptInputSchema.parse(rawInput)
    const prompt = this.recentPrompts.get(input.promptId)
    return { ...(prompt === undefined ? {} : { prompt }) }
  }

  /** The steward's live status: what it is doing, what waits, what it just did. */
  @Remote
  async stewardStatus(): Promise<StewardStatusView> {
    const busy = this.ticking || this.suggesting
    return {
      busy,
      backlog: this.currentBacklog().length,
      mode: this.config.mode ?? 'auto',
      activity: [...this.activity].reverse(),
      circuit: this.circuit.snapshot(Date.now()),
      ...(this.paused === undefined ? {} : { paused: this.paused }),
    }
  }

  /**
   * Clear the Steward's halted/open circuit after a human fixed the model
   * route or quota. This is the only way back from `halted` short of a restart.
   */
  @Remote
  async stewardResume(): Promise<StewardStatusView> {
    if (this.circuit.resume().changed) {
      this.note('circuit', 'resumed by the user; the next tick may retry')
    }
    this.resume('the user resumed the steward')
    return await this.stewardStatus()
  }

  /** List the acceptance candidates waiting for a human, newest first. */
  @Remote
  async candidateList(): Promise<{ readonly candidates: readonly CandidateView[] }> {
    const store = this.ctx.dshManagerBoard.evalStore()
    const decisionsByEval = new Map<string, DecisionRecord>()
    for (const [, record] of this.domain!.table('decisions').entries()) {
      const existing = decisionsByEval.get(record.evalId)
      if (existing === undefined || record.decidedAt > existing.decidedAt) decisionsByEval.set(record.evalId, record)
    }
    const candidates: CandidateView[] = []
    for (const evalRecord of store.listEvals()) {
      if (evalRecord.status !== 'candidate') continue
      const decisionRecord = decisionsByEval.get(evalRecord.id)
      const firstTriggerId = evalRecord.triggerIds[0]
      const firstTrigger = firstTriggerId === undefined
        ? undefined
        : this.ctx.dshManagerSources.threadTriggers(evalRecord.threadId)
          .find(trigger => evalRecord.triggerIds.includes(trigger.id))
      candidates.push({
        evalId: evalRecord.id,
        threadId: evalRecord.threadId,
        ...(decisionRecord?.title === undefined ? {} : { title: decisionRecord.title }),
        ...(firstTrigger === undefined ? {} : { externalKey: firstTrigger.externalKey, url: firstTrigger.url }),
        ...(decisionRecord === undefined ? {} : { rationale: decisionRecord.rationale }),
        ...(decisionRecord === undefined ? {} : { strength: decisionRecord.strength }),
      })
    }
    candidates.sort((left, right) => {
      const leftAt = store.getEval(left.evalId)?.startedAt ?? 0
      const rightAt = store.getEval(right.evalId)?.startedAt ?? 0
      return rightAt - leftAt
    })
    return { candidates }
  }

  /**
   * List every eval joined with its decision, batch, and source, newest
   * first — the records behind the eval records page.
   */
  @Remote
  async evalList(rawInput: EvalListInput): Promise<{ readonly evals: readonly EvalRecordView[] }> {
    const input = evalListInputSchema.parse(rawInput ?? {})
    const store = this.ctx.dshManagerBoard.evalStore()
    // One decision per eval: the latest write wins.
    const decisionsByEval = new Map<string, DecisionRecord>()
    for (const [, record] of this.domain!.table('decisions').entries()) {
      const existing = decisionsByEval.get(record.evalId)
      if (existing === undefined || record.decidedAt > existing.decidedAt) decisionsByEval.set(record.evalId, record)
    }
    const threadConnections = new Map(
      this.ctx.dshManagerSources.listThreadFacts().map(fact => [fact.id, fact.connectionId]))
    const views: EvalRecordView[] = []
    for (const evalRecord of store.listEvals()) {
      const connectionId = threadConnections.get(evalRecord.threadId)
      if (input.connectionId !== undefined && connectionId !== input.connectionId) continue
      if (input.status !== undefined && evalRecord.status !== input.status) continue
      const decisionRecord = decisionsByEval.get(evalRecord.id)
      if (input.action !== undefined && decisionRecord?.action !== input.action) continue
      const triggers: readonly EvalTriggerView[] = this.ctx.dshManagerSources.threadTriggers(evalRecord.threadId)
        .filter(trigger => evalRecord.triggerIds.includes(trigger.id))
        .map(trigger => ({ id: trigger.id, externalKey: trigger.externalKey, url: trigger.url }))
      const decision: DecisionView | undefined = decisionRecord === undefined ? undefined : {
        action: decisionRecord.action,
        strength: decisionRecord.strength,
        ...(decisionRecord.scope === undefined ? {} : { scope: decisionRecord.scope }),
        ...(decisionRecord.supersededBy === undefined ? {} : { supersededBy: decisionRecord.supersededBy }),
        policyVersion: decisionRecord.policyVersion,
        rationale: decisionRecord.rationale,
        decidedAt: decisionRecord.decidedAt,
      }
      // The flow view lets the run records present a walk's progress: the
      // stage facts come verbatim off the accepted ticket's annotation.
      const ticketFlow = evalRecord.ticketId === undefined
        ? undefined
        : this.ctx.dshManagerBoard.ticketRecord(evalRecord.ticketId)?.flow
      views.push({
        id: evalRecord.id,
        threadId: evalRecord.threadId,
        status: evalRecord.status,
        startedAt: evalRecord.startedAt,
        ...(evalRecord.finishedAt === undefined ? {} : { finishedAt: evalRecord.finishedAt }),
        policyVersion: evalRecord.policyVersion,
        ...(decision === undefined ? {} : { decision }),
        ...(connectionId === undefined ? {} : { sourceConnectionId: connectionId }),
        ...(ticketFlow === undefined ? {} : { flow: { pipelineName: ticketFlow.pipelineName, stageIndex: ticketFlow.stageIndex, stageCount: ticketFlow.stageCount } }),
        triggers,
      })
    }
    views.sort((left, right) => right.startedAt - left.startedAt)
    return { evals: views }
  }

  /** Resolve the effective batch size from UI settings, config, or default (10). */
  private resolveEvalBatchSize(): number {
    const raw = this.ctx.get('dshManagerSettings')?.configuredEvalBatchSize()
      ?? this.config.evalBatchSize
      ?? DEFAULT_EVAL_BATCH_SIZE
    if (!Number.isFinite(raw)) return DEFAULT_EVAL_BATCH_SIZE
    return Math.max(1, Math.min(MAX_EVAL_BATCH_SIZE, Math.floor(raw)))
  }

  /** Scheduled tick: evaluate trigger backlogs, review completed dispatches, and check end suggestions. */
  async runTick(): Promise<void> {
    if (this.disposed || this.paused !== undefined) return
    if (!this.migrated) {
      this.migrated = true
      await this.migrateLegacyTicketsToJobs()
      if (this.disposed || this.paused !== undefined) return
    }
    await this.settleEndedJobDispatches()
    if (this.disposed || this.paused !== undefined) return
    await this.runPending()
    if (this.disposed || this.paused !== undefined) return
    await this.runEndSuggestions()
  }

  /** Stop every automatic turn until a human resumes (rate breach or quota exhaustion). */
  pause(reason: string): void {
    if (this.paused !== undefined) return
    this.paused = { reason, at: Date.now() }
    this.note('circuit', `paused: ${reason}`)
  }

  /** Clear the pause, so the next tick may run again. */
  resume(reason: string): void {
    if (this.paused === undefined) return
    this.paused = undefined
    this.note('circuit', `resumed: ${reason}`)
  }

  /**
   * Evaluate every thread backlog pending at the start of the pass in
   * configurable batches (default 10), combining Eval + Route into one short
   * Steward turn whenever multiple threads await triage.
   */
  async runPending(): Promise<void> {
    if (this.ticking || !this.circuit.canRun(Date.now())) return
    this.ticking = true
    try {
      const backlog = this.currentBacklog()
      const batchSize = this.resolveEvalBatchSize()
      for (let offset = 0; offset < backlog.length; offset += batchSize) {
        const chunk = backlog.slice(offset, offset + batchSize)
        try {
          if (chunk.length === 1) {
            const next = chunk[0]!
            await this.evaluateThread(next.threadId, next.triggerIds, next.acceptMode)
          } else {
            await this.evaluateBatch(chunk)
          }
        } catch (error) {
          // A failed eval (model unavailable, crashed turn) stays on the
          // backlog; the next boot's sweep re-queues it.
          this.ctx.logger?.error(error)
          this.note('eval-failed', String(error).slice(0, 160))
          break
        }
      }
    } finally {
      this.ticking = false
    }
  }

  /** The threads whose triggers no eval has covered and no live ticket subscribes, with their accept modes. */
  private currentBacklog(): readonly { threadId: string; triggerIds: readonly string[]; acceptMode: AcceptMode }[] {
    const store = this.ctx.dshManagerBoard.evalStore()
    const facts = this.ctx.dshManagerSources.listTriggerFacts()
    const evals: readonly EvalRecord[] = store.listEvals()
    const tickets = store.listTickets()
    return pendingBacklog(facts, evals, tickets).map(entry => ({
      threadId: entry.threadId,
      triggerIds: entry.triggerIds,
      // The mode rides the thread's first trigger's Source instance.
      acceptMode: facts.find(fact => fact.threadId === entry.threadId)?.acceptMode as AcceptMode ?? this.config.mode ?? 'auto',
    }))
  }

  /** Abandon an inconclusive eval or retire it after repeated failures. */
  private async abandonInconclusive(threadId: string, evalId: string): Promise<void> {
    const store = this.ctx.dshManagerBoard.evalStore()
    const previousFailures = store.listThreadEvals(threadId)
      .filter(record => record.status === 'failed').length
    if (previousFailures >= 1) {
      const abandoned = await abandonEval(store, evalId, 'incomplete')
      this.note('eval-incomplete', threadId)
      await this.recordIncomplete(abandoned.threadId, evalId, previousFailures + 1)
      return
    }
    await abandonEval(store, evalId, 'failed')
    this.note('eval-failed', threadId)
  }

  /** Persist decision audit row, finalize the eval, and route/dispatch any accepted ticket. */
  private async settleEvalOutcome(
    threadId: string,
    evalId: string,
    triggers: readonly TriggerRecord[],
    acceptMode: AcceptMode,
    decision: EvalDecision,
    flows: readonly FlowDef[],
    inlineRoute?: StewardRoutePick,
    evalPromptId?: string,
  ): Promise<void> {
    const store = this.ctx.dshManagerBoard.evalStore()
    await this.recordEvalDecision(evalId, threadId, decision)
    const first = triggers[0]
    const connectionId = this.ctx.dshManagerSources.listThreadFacts()
      .find(fact => fact.id === threadId)?.connectionId
    const payload = first?.payload as { readonly projectId?: unknown } | undefined
    const origin: TicketOrigin = {
      ...(first === undefined ? {} : { externalKey: first.externalKey, url: first.url }),
      ...(connectionId === undefined ? {} : { sourceConnectionId: connectionId }),
      ...(typeof payload?.projectId === 'string' ? { projectId: payload.projectId } : {}),
    }
    await finishEval(store, evalId, decision, undefined, acceptMode, Date.now(), origin)
    const noteSuffix = decision.action === 'ignore' && decision.supersededBy !== undefined
      ? ` · supersededBy ${decision.supersededBy}`
      : decision.title === undefined ? '' : ` · ${decision.title}`
    this.note('eval-decision', `${decision.action}${noteSuffix}`, evalPromptId)
    const outcomeTicket = store.getEval(evalId)?.ticketId
    if (decision.action !== 'accept' || outcomeTicket === undefined) return
    if (inlineRoute !== undefined && (inlineRoute.none === true || inlineRoute.flowId !== undefined)) {
      await this.applyRoutePick(outcomeTicket, flows, inlineRoute, evalPromptId)
      return
    }
    await this.routeAndDispatch(outcomeTicket)
  }

  /** Drive one eval turn for an already-started eval record and settle or abandon it. */
  private async runSingleEval(
    evalId: string,
    threadId: string,
    triggers: readonly TriggerRecord[],
    acceptMode: AcceptMode,
  ): Promise<void> {
    const store = this.ctx.dshManagerBoard.evalStore()
    let evalOutcome: { readonly decision: EvalDecision | undefined; readonly promptId: string } | undefined
    try {
      this.note('eval-start', `${triggers[0]?.externalKey ?? threadId} (+${triggers.length})`)
      evalOutcome = await this.driveTurn(evalId, threadId, triggers)
    } catch (error) {
      await abandonEval(store, evalId, 'failed')
      throw error
    }
    if (evalOutcome.decision === undefined) {
      await this.abandonInconclusive(threadId, evalId)
      return
    }
    const flows = this.ctx.dshManagerFlow.list().filter(flow => flow.enabled)
    await this.settleEvalOutcome(threadId, evalId, triggers, acceptMode, evalOutcome.decision, flows, undefined, evalOutcome.promptId)
  }

  /** Drive one eval turn for one thread's triggers in an isolated short Session. */
  private async evaluateThread(threadId: string, triggerIds: readonly string[], acceptMode: AcceptMode): Promise<void> {
    const store = this.ctx.dshManagerBoard.evalStore()
    const evalId = `eval-${crypto.randomUUID()}`
    await startEval(store, threadId, triggerIds, evalId, Date.now())
    const triggers = this.ctx.dshManagerSources.threadTriggers(threadId)
      .filter(trigger => triggerIds.includes(trigger.id))
    await this.runSingleEval(evalId, threadId, triggers, acceptMode)
  }

  /** Drive one combined Eval + Route triage turn over a batch of pending threads. */
  private async evaluateBatch(
    chunk: readonly { readonly threadId: string; readonly triggerIds: readonly string[]; readonly acceptMode: AcceptMode }[],
  ): Promise<void> {
    const store = this.ctx.dshManagerBoard.evalStore()
    const now = Date.now()
    const prepared = chunk.map(entry => ({
      ...entry,
      evalId: `eval-${crypto.randomUUID()}`,
      triggers: this.ctx.dshManagerSources.threadTriggers(entry.threadId)
        .filter(trigger => entry.triggerIds.includes(trigger.id)),
    }))
    for (const item of prepared) {
      await startEval(store, item.threadId, item.triggerIds, item.evalId, now)
    }
    const flows = this.ctx.dshManagerFlow.list().filter(flow => flow.enabled)
    const decisions = this.ctx.dshManagerPolicy.currentPolicy().decisions
    const recordLines = decisions.map(entry => `- [${entry.kind}] ${entry.statement}`)
    const threadBlocks = prepared.map((item, idx) => {
      const triggerLines = item.triggers.map(trigger => {
        const detail = describePayload(trigger.payload)
        return `  - [${trigger.externalKey}] ${trigger.url} (collected ${new Date(trigger.collectedAt).toISOString()}${detail === undefined ? '' : `; ${detail}`})`
      })
      return [
        `${idx + 1}. thread ${item.threadId} (eval ${item.evalId})`,
        ...triggerLines,
      ].join('\n')
    })
    const flowLines = flows.map(flow =>
      `- flow ${flow.id} "${flow.name}" (${flow.steps.length} steps, workspace=${flow.workspaceMode}): ${flow.when}`,
    )
    const batchProjectIds = new Set(
      prepared.flatMap(item => item.triggers.map(t => (t.payload as { readonly projectId?: unknown } | undefined)?.projectId))
        .filter((id): id is string => typeof id === 'string' && id !== ''),
    )
    const batchProjectId = batchProjectIds.size === 1 ? [...batchProjectIds][0] : undefined
    const portfolioLines = this.portfolioLinesFor(batchProjectId)
    const repoContextLines = this.workspaceRepoContextLines(batchProjectId)
    const promptBody = buildStewardBatchEvalPrompt({
      items: ['Items:', ...threadBlocks],
      decisions: ['Decision records (binding):', ...(recordLines.length > 0 ? recordLines : ['- none recorded'])],
      portfolio: portfolioLines,
      repoContext: repoContextLines,
      flows: flowLines.length > 0 ? ['Available flows:', ...flowLines] : ['Available flows: none (accepted tasks run single-step fallback)'],
    })
    const { text: promptText, promptId } = this.recordStewardPrompt('steward.batch-eval', promptBody)

    const recorded = new Map<string, {
      readonly decision: EvalDecision
      readonly route?: StewardRoutePick
    }>()
    try {
      this.note('eval-start', `batch (${prepared.length} threads)`, promptId)
      await this.runStewardTurn(
        'steward.batch-eval',
        prepared.map(item => item.evalId).sort().join('+'),
        agentCtx => {
          agentCtx.tools.register(this.triageBatchTool(prepared, recorded))
          agentCtx.tools.register(this.batchFallbackDecisionTool(prepared, recorded))
        },
        promptText,
        () => recorded.size > 0,
      )
    } catch (error) {
      for (const item of prepared) {
        await abandonEval(store, item.evalId, 'failed')
      }
      throw error
    }

    if (recorded.size === 0) {
      for (const item of prepared) {
        await this.abandonInconclusive(item.threadId, item.evalId)
      }
      return
    }

    const missed: typeof prepared[number][] = []
    for (const item of prepared) {
      const outcome = recorded.get(item.evalId)
      if (outcome === undefined) {
        missed.push(item)
        continue
      }
      await this.settleEvalOutcome(
        item.threadId,
        item.evalId,
        item.triggers,
        item.acceptMode,
        outcome.decision,
        flows,
        outcome.route,
        promptId,
      )
    }
    for (const item of missed) {
      await this.runSingleEval(item.evalId, item.threadId, item.triggers, item.acceptMode)
    }
  }

  /**
   * Accept one candidate: the user confirms the eval's recorded acceptance,
   * so the ticket mints with a human-confirmed mandate. The confirmation is
   * itself recorded on the audit trail.
   */
  @Remote
  async acceptCandidate(rawInput: { readonly evalId: string }): Promise<void> {
    const input = acceptCandidateInputSchema.parse(rawInput)
    const store = this.ctx.dshManagerBoard.evalStore()
    const evalRecord = store.getEval(input.evalId)
    if (evalRecord === undefined) {
      throw new RemoteError('dshManager/eval-not-found', `eval ${input.evalId} does not exist`, { id: input.evalId })
    }
    if (evalRecord.status !== 'candidate') {
      throw new RemoteError('dshManager/eval-not-candidate', `eval ${input.evalId} is not a candidate (status ${evalRecord.status})`, { id: input.evalId })
    }
    // One decision per eval: the latest write wins.
    const decisions = [...this.domain!.table('decisions').entries()]
      .map(([, record]) => record)
      .filter(record => record.evalId === input.evalId)
      .sort((left, right) => right.decidedAt - left.decidedAt)
    const decision = decisions[0]
    if (decision === undefined || decision.action !== 'accept') {
      throw new RemoteError('dshManager/eval-not-candidate', `eval ${input.evalId} has no recorded acceptance to confirm`, { id: input.evalId })
    }
    // The user's confirmation upgrades the evidence to explicit and mints.
    const confirmed: EvalDecision = {
      action: 'accept',
      strength: 'explicit',
      ...(decision.title === undefined ? {} : { title: decision.title }),
      ...(decision.scope === undefined ? {} : { scope: decision.scope }),
      rationale: `${decision.rationale} (accepted by the user)`,
    }
    const record: DecisionRecord = {
      id: crypto.randomUUID(),
      evalId: input.evalId,
      threadId: decision.threadId,
      action: 'accept',
      strength: 'explicit',
      ...(decision.scope === undefined ? {} : { scope: decision.scope }),
      policyVersion: decision.policyVersion,
      rationale: confirmed.rationale,
      decidedAt: Date.now(),
    }
    await this.domain!.table('decisions').put(record.id as never, record)
    const threadConnection = this.ctx.dshManagerSources.listThreadFacts()
      .find(fact => fact.id === evalRecord.threadId)?.connectionId
    const firstTriggerId = evalRecord.triggerIds[0]
    const firstTrigger = firstTriggerId === undefined
      ? undefined
      : this.ctx.dshManagerSources.threadTriggers(evalRecord.threadId).find(trigger => trigger.id === firstTriggerId)
    const origin: TicketOrigin = {
      ...(firstTrigger === undefined ? {} : { externalKey: firstTrigger.externalKey, url: firstTrigger.url }),
      ...(threadConnection === undefined ? {} : { sourceConnectionId: threadConnection }),
    }
    await finishEval(store, input.evalId, confirmed, () => 'accept', 'auto', Date.now(), origin)
    const confirmedTicket = store.getEval(input.evalId)?.ticketId
    if (confirmedTicket !== undefined) await this.routeAndDispatch(confirmedTicket)
  }

  /** Resolve the ticket's scratch directory (if configured or derivable). */
  private scratchDirOf(ticket: TicketRecord): string | undefined {
    const basePath = this.fallbackJobRootOf(ticket)
    const hasHint = (ticket.scratchDir !== undefined && ticket.scratchDir.trim() !== '')
      || ticket.projectId !== undefined
    if (!hasHint && ticket.mandate?.scope === undefined && ticket.acceptanceCriteria === undefined) {
      return undefined
    }
    return resolveTaskScratchDir({
      ...(ticket.scratchDir === undefined ? {} : { scratchDir: ticket.scratchDir }),
      ...(ticket.mandate?.scope === undefined ? {} : { scope: ticket.mandate.scope }),
      ...(ticket.acceptanceCriteria === undefined ? {} : { acceptanceCriteria: ticket.acceptanceCriteria }),
      rootTicketId: ticket.id,
      basePath,
    })
  }

  /** Resolve fallback directory root for storing `.dsh-manager/jobs/<ticketId>.md`. */
  private fallbackJobRootOf(ticket: TicketRecord | undefined): string {
    if (ticket?.projectId !== undefined) {
      const registry = (this.ctx as unknown as {
        get?: (name: string) => { get?: (id: WorkspaceId) => { readonly path?: string } | undefined } | undefined
      }).get?.('workspaceRegistry')
      const wsPath = registry?.get?.(ticket.projectId as WorkspaceId)?.path
      if (wsPath !== undefined && wsPath !== '') return wsPath
    }
    return this.ctx.dshManagerBoard.flowsRoot()
  }

  /** Persist `job` to `jobStore` and atomically rewrite its canonical `plan.md`. */
  private async saveJob(job: JobRecord, ticket?: TicketRecord): Promise<JobRecord> {
    const resolvedTicket = ticket ?? this.ctx.dshManagerBoard.ticketRecord(job.ticketId)
    return await saveJobAndSyncPlan(this.ctx.dshManagerBoard.jobStore(), job, {
      ...(resolvedTicket === undefined ? {} : { ticket: resolvedTicket }),
      fallbackRoot: this.fallbackJobRootOf(resolvedTicket),
      onWarn: message => this.ctx.logger?.warn('dsh-manager: %s', message),
    })
  }

  /** Build prompt hint lines describing the ticket's scratch directory & existing files. */
  private scratchContextLines(ticket: TicketRecord): { readonly scratchDir?: string; readonly lines: readonly string[] } {
    const scratchDir = this.scratchDirOf(ticket)
    if (scratchDir === undefined) return { lines: [] }
    if (!existsSync(scratchDir)) {
      return { scratchDir, lines: [`Scratch directory: ${scratchDir} (does not exist yet).`] }
    }
    try {
      const entries = readdirSync(scratchDir).slice(0, 30)
      return {
        scratchDir,
        lines: [
          entries.length > 0
            ? `Scratch directory: ${scratchDir} (existing files: ${entries.join(', ')})`
            : `Scratch directory: ${scratchDir} (empty)`,
        ],
      }
    } catch {
      return { scratchDir, lines: [`Scratch directory: ${scratchDir}`] }
    }
  }

  /** Route and dispatch a directly handed-off ticket, returning whether a flow or job plan was attached. */
  async routeDirectTicket(ticketId: string): Promise<boolean> {
    const ticket = this.ctx.dshManagerBoard.ticketRecord(ticketId)
    if (ticket === undefined) return false
    this.note('eval-decision', `direct · ${ticket.title}`)
    await this.routeAndDispatch(ticketId)
    const updated = this.ctx.dshManagerBoard.ticketRecord(ticketId)
    return updated?.flow !== undefined || this.ctx.dshManagerBoard.jobStore().getJob(ticketId) !== undefined
  }

  /**
   * Route one accepted ticket onto a playbook and start its owner session.
   * Dependencies are still checked here; the executor is no longer consulted.
   */
  private async routeAndDispatch(ticketId: string): Promise<void> {
    const ticket = this.ctx.dshManagerBoard.ticketRecord(ticketId)
    if (ticket === undefined) return
    const flows = this.ctx.dshManagerFlow.list().filter(flow => flow.enabled)
    const chosen = pickPlaybookFor(ticket, flows)
    if (chosen !== undefined) {
      await this.ctx.dshManagerBoard.patchTicket(ticketId, { playbookId: chosen.id } as never)
    }
    const waitingOn = unresolvedDependencies(this.ctx.dshManagerBoard.ticketRecords(), ticket)
    if (waitingOn.length > 0) {
      this.note('eval-decision', `waiting (${waitingOn.length} dep) · ${ticketId}`)
      return
    }
    this.note('eval-decision', `owner start · ${chosen?.id ?? 'none'} · ${ticketId}`)
    // Kick the owner in the background: minting must return before the first
    // turn finishes so board reads see the durable ticket immediately.
    void this.ctx.dshManagerOwner.startTicket(ticketId).catch(error => {
      this.ctx.logger?.warn(`dsh-manager: owner start failed for ${ticketId}: ${String(error)}`)
    })
  }

  /** Apply a routing decision (inline from batch triage or dedicated route turn). */
  private async applyRoutePick(
    ticketId: string,
    flows: readonly FlowDef[],
    pick: StewardRoutePick | undefined,
    routePromptId?: string,
  ): Promise<void> {
    if (pick?.worktree !== undefined) {
      await this.ctx.dshManagerBoard.updateWorktreePlan(ticketId, pick.worktree)
    }
    if (pick === undefined || pick.none === true || (pick.flowId === undefined && pick.nodes === undefined)) {
      const ticket = this.ctx.dshManagerBoard.ticketRecord(ticketId)
      const waitingOn = ticket === undefined
        ? []
        : unresolvedDependencies(this.ctx.dshManagerBoard.ticketRecords(), ticket)
      if (waitingOn.length > 0) {
        this.note('eval-decision', `waiting (${waitingOn.length} dep) · single-step fallback · ${ticketId}`, routePromptId)
        return
      }
      this.note('eval-decision', `route → single-step fallback · ${ticketId}`, routePromptId)
      await this.planAndStart(ticketId)
      return
    }
    const flow = pick.flowId === undefined ? undefined : flows.find(entry => entry.id === pick.flowId)
    if (pick.flowId !== undefined && flow === undefined && pick.nodes === undefined) {
      this.note('eval-failed', `flow ${pick.flowId} vanished · ${ticketId}`, routePromptId)
      return
    }
    if (flow !== undefined && flow.steps.length === 0 && pick.nodes === undefined) {
      this.note('eval-failed', `flow ${flow.name} is empty · ${ticketId}`, routePromptId)
      return
    }
    const ticket = this.ctx.dshManagerBoard.ticketRecord(ticketId)
    if (ticket === undefined) return
    if (flow?.workspaceMode === 'in-place' && pick.worktree === undefined) {
      await this.ctx.dshManagerBoard.updateWorktreePlan(ticketId, { mode: 'in-place' })
    }
    if (flow !== undefined) {
      const expectedCount = pick.nodes !== undefined
        ? pick.nodes.length
        : flow.steps.filter(s => !s.preflight && !s.skills.includes('align') && !/^(align|对齐|需求对齐)$/i.test(s.id) && !(pick.skipStepIds ?? []).includes(s.id)).length
      await this.ctx.dshManagerBoard.annotateFlow(ticketId, {
        pipelineId: flow.id,
        pipelineName: flow.name,
        stageIndex: 0,
        stageCount: Math.max(1, expectedCount),
      })
    }
    if (pick.dependsOn !== undefined && pick.dependsOn.length > 0) {
      const existingIds = new Set(this.ctx.dshManagerBoard.ticketRecords().map(record => record.id))
      const validAdditions = pick.dependsOn.filter(id => id !== ticketId && existingIds.has(id))
      if (validAdditions.length > 0) {
        const mergedDeps = [...new Set([...(ticket.dependsOn ?? []), ...validAdditions])]
        try {
          await this.ctx.dshManagerBoard.setTicketDependencies({ ticketId, dependsOn: mergedDeps })
        } catch (error) {
          this.ctx.logger?.warn('steward route ignored invalid dependsOn for %s: %s', ticketId, String(error))
        }
      }
    }
    const annotatedTicket = this.ctx.dshManagerBoard.ticketRecord(ticketId)
    const waitingOn = annotatedTicket === undefined
      ? []
      : unresolvedDependencies(this.ctx.dshManagerBoard.ticketRecords(), annotatedTicket)
    if (waitingOn.length > 0) {
      this.note('eval-decision', `waiting (${waitingOn.length} dep) · ${flow?.name ?? 'plan'} · ${ticketId}`, routePromptId)
      return
    }
    this.note('eval-decision', `route → ${flow?.name ?? 'custom'} · ${ticketId}`, routePromptId)
    await this.planAndStart(ticketId, flow, {
      ...(pick.skipStepIds === undefined ? {} : { skipStepIds: pick.skipStepIds }),
      ...(pick.nodes === undefined ? {} : { nodes: pick.nodes }),
      ...(pick.rationale === undefined ? {} : { note: pick.rationale }),
    })
  }

  /** Materialize a `PlannedNodeInput[]` list into `JobNodeRecord` blueprints. */
  private toJobNodeBlueprints(
    nodes: readonly PlannedNodeInput[],
    flow?: FlowDef,
  ): Omit<JobNodeRecord, 'status' | 'dispatchIds' | 'attempts'>[] {
    const usedIds = new Set<string>()
    return nodes.map((node, index) => {
      let id = node.id?.trim() || `n${index + 1}`
      while (usedIds.has(id)) id = `${id}_${index + 1}`
      usedIds.add(id)
      const flowStep = node.stepId !== undefined && node.stepId !== ''
        ? flow?.steps.find(step => step.id === node.stepId)
        : undefined
      const skills = node.skills !== undefined ? [...node.skills] : [...(flowStep?.skills ?? [])]
      const goal = node.goal ?? flowStep?.goal
      const readOnly = node.readOnly ?? flowStep?.readOnly
      const agent = node.agent ?? flowStep?.agent
      return {
        id,
        title: node.title,
        stepId: node.stepId ?? '',
        skills,
        ...(goal === undefined ? {} : { goal }),
        ...(readOnly === undefined ? {} : { readOnly }),
        ...(agent === undefined ? {} : { agent }),
        optional: node.optional ?? (flowStep?.optional === true),
        humanVerify: node.humanVerify ?? (flowStep?.humanVerify === true || node.optional === true || flowStep?.optional === true),
      }
    })
  }

  /**
   * Plan the ticket onto a template or custom node list, sync `plan.md`, and
   * start the first runnable node.
   */
  private async planAndStart(
    ticketId: string,
    flow?: FlowDef,
    options?: {
      readonly skipStepIds?: readonly string[]
      readonly nodes?: readonly PlannedNodeInput[]
      readonly note?: string
    },
  ): Promise<void> {
    const store = this.ctx.dshManagerBoard.jobStore()
    if (store.getJob(ticketId) !== undefined) return
    const now = Date.now()
    let job: JobRecord
    if (options?.nodes !== undefined && options.nodes.length > 0) {
      job = createJob({
        ticketId,
        ...(flow === undefined ? {} : { pipelineId: flow.id, pipelineName: flow.name }),
        nodes: this.toJobNodeBlueprints(options.nodes, flow),
        now,
      })
      if (options.note !== undefined && options.note.trim() !== '') {
        job = appendContext(job, 'decision', options.note.trim(), now)
      }
    } else {
      const plan = planForTicket({
        ticketId,
        ...(flow === undefined ? {} : { flow }),
        ...(options?.skipStepIds === undefined ? {} : { skipStepIds: options.skipStepIds }),
        now,
      })
      job = plan.job
    }
    job = await this.saveJob(job)
    this.note('eval-decision', `plan ${job.plan.length} node(s)${flow === undefined ? '' : ` · ${flow.name}`} · ${ticketId}`)
    await this.dispatchJobNode(ticketId)
  }

  /**
   * Dispatch the next planned node (or `targetNodeId`), ask before an optional
   * node, or ask the human to close a finished job. Running nodes are never duplicated.
   */
  private async dispatchJobNode(ticketId: string, targetNodeId?: string): Promise<boolean> {
    const store = this.ctx.dshManagerBoard.jobStore()
    let job = store.getJob(ticketId)
    const ticket = this.ctx.dshManagerBoard.ticketRecord(ticketId)
    if (job === undefined || ticket === undefined || ticket.state === 'ended') return false
    if (job.plan.some(node => node.status === 'running')) return false
    if (targetNodeId !== undefined) {
      const explicit = job.plan.find(entry => entry.id === targetNodeId && entry.status === 'planned')
      if (explicit === undefined) return false
    }
    const node = targetNodeId !== undefined
      ? job.plan.find(entry => entry.id === targetNodeId && entry.status === 'planned')
      : activeNode(job)
    if (node === undefined) {
      if (!planComplete(job)) return false
      await this.requestJobClose(ticketId, job)
      return true
    }
    if (node.optional) {
      const ref = `job-optional:${node.id}`
      if (this.hasPendingRef(ticketId, ref)) return true
      const attention = await askAttention(this.attentionStore(), {
        ticketId,
        dispatchId: 'steward',
        kind: 'review',
        question: `run optional step "${node.title}" for ticket ${ticketId}?`,
        details: 'Confirm to run it; reject (or reply with a reason) to skip it and continue the plan.',
        ref,
      }, Date.now())
      await this.publish(attention)
      this.note('eval-decision', `optional node ${node.id} awaiting human · ${ticketId}`)
      return true
    }
    let dispatch
    try {
      dispatch = await this.ctx.dshManagerExecutor.dispatchTicket({ ticketId })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      job = failNode(job, node.id, message, Date.now())
      job = appendContext(job, 'outcome', `node ${node.id} failed to dispatch: ${message}`, Date.now())
      await this.saveJob(job, ticket)
      await this.askJobFailed(ticketId, node.id, message)
      return true
    }
    job = startNode(job, node.id, dispatch.id, Date.now())
    job = appendContext(job, 'outcome', `node ${node.id} "${node.title}" dispatched (${dispatch.id})`, Date.now())
    await this.saveJob(job, ticket)
    this.note('eval-start', `node ${node.id} "${node.title}" · ${ticketId}`)
    return true
  }

  /**
   * Called by the executor whenever one dispatch settles. Updates the active
   * node + `plan.md`, then wakes the Steward Agent to drive the next transition.
   */
  async onDispatchSettled(ticketId: string, dispatchId: string): Promise<void> {
    if (this.settledDispatches.has(dispatchId)) return
    const followUp = await this.withJobLock(ticketId, async () => {
      if (this.settledDispatches.has(dispatchId)) return undefined
      const store = this.ctx.dshManagerBoard.jobStore()
      let job = store.getJob(ticketId)
      if (job === undefined) return undefined
      let node = job.plan.find(entry => entry.dispatchIds.includes(dispatchId))
      if (node === undefined) {
        node = job.plan.find(entry => entry.status === 'running')
        if (node === undefined) return undefined
        job = updateNode(job, node.id, { dispatchIds: [...node.dispatchIds, dispatchId] }, Date.now())
      }
      if (node.status !== 'running') return undefined
      const dispatchStore = this.ctx.dshManagerBoard.dispatchStore()
      const dispatch = dispatchStore.getDispatch(dispatchId)
      if (dispatch === undefined || dispatch.state !== 'ended') return undefined
      this.settledDispatches.add(dispatchId)
      if (dispatch.outcome === 'interrupted') {
        const superseding = dispatchStore.listDispatches().some(entry =>
          entry.ticketId === ticketId
          && entry.id !== dispatchId
          && (entry.state === 'running' || entry.state === 'queued')
          && entry.createdAt >= dispatch.createdAt)
        if (superseding) return undefined
      }
      const now = Date.now()
      const summary = [...dispatch.reports].reverse().find(report =>
        report.kind === 'ready' || report.kind === 'failed' || report.kind === 'blocked' || report.kind === 'not-needed')?.message
      const ticket = this.ctx.dshManagerBoard.ticketRecord(ticketId)
      if (dispatch.outcome === 'ready' || dispatch.outcome === 'not-needed') {
        job = completeNode(job, node.id, summary, now)
        job = appendContext(job, 'outcome', `node ${node.id} "${node.title}" ${dispatch.outcome}${summary === undefined ? '' : `: ${summary}`}`, now)
        job = await this.saveJob(job, ticket)
        if (node.humanVerify) {
          return { kind: 'verify' as const, node }
        }
        return {
          kind: 'advance' as const,
          event: {
            entityKey: `dispatch:${dispatchId}`,
            summary: `Node ${node.id} ("${node.title}") completed with outcome=${dispatch.outcome}.${summary === undefined ? '' : `\nReport summary: ${summary}`}`,
          },
        }
      }
      job = failNode(job, node.id, summary, now)
      job = appendContext(job, 'outcome', `node ${node.id} "${node.title}" ended with ${dispatch.outcome ?? 'failed'} (attempts=${node.attempts})${summary === undefined ? '' : `: ${summary}`}`, now)
      job = await this.saveJob(job, ticket)
      const hasEscalationForDispatch = this.attentionStore().listAttentions()
        .some(att => att.ticketId === ticketId && att.dispatchId === dispatchId && att.status === 'pending')
      if (hasEscalationForDispatch) return undefined
      return {
        kind: 'advance' as const,
        event: {
          entityKey: `dispatch:${dispatchId}`,
          summary: `Node ${node.id} ("${node.title}") ended with outcome=${dispatch.outcome ?? 'failed'} (attempts=${node.attempts}).${summary === undefined ? '' : `\nFailure/blocker summary: ${summary}`}`,
        },
      }
    })
    if (followUp === undefined) return
    if (followUp.kind === 'verify') {
      await this.askJobVerify(ticketId, followUp.node)
      return
    }
    await this.driveStewardAdvance(ticketId, followUp.event)
  }

  /**
   * Wake the Steward Agent with the ticket's `plan.md` state machine and latest
   * event so it updates the plan and triggers the next action (`dispatch_node`,
   * `ask_human`, or `finish_ticket`).
   */
  private async driveStewardAdvance(
    ticketId: string,
    event: { readonly entityKey: string; readonly summary: string },
  ): Promise<void> {
    await this.withAdvanceLock(ticketId, async () => {
      if (this.disposed || this.paused !== undefined) return
      const prepared = await this.withJobLock(ticketId, async () => {
        const ticket = this.ctx.dshManagerBoard.ticketRecord(ticketId)
        let job = this.ctx.dshManagerBoard.jobStore().getJob(ticketId)
        if (ticket === undefined || job === undefined || ticket.state === 'ended') return undefined
        if (job.plan.some(node => node.status === 'running')) return undefined
        job = await this.saveJob(job, ticket)
        return { ticket, job }
      })
      if (prepared === undefined) return
      const { ticket, job } = prepared
      const planMarkdown = (await readJobPlanMarkdown(job.planPath)) ?? renderJobPlanMarkdown(job, ticket)
      const promptBody = buildStewardPlanAdvancePrompt({
        ticket,
        eventSummary: event.summary,
        planMarkdown,
      })
      const { text: promptText, promptId } = this.recordStewardPrompt('steward.plan', promptBody)
      const scratchDir = this.scratchDirOf(ticket)
      let acted = false
      const markActed = (): void => { acted = true }

      try {
        await this.runStewardTurn(
          'steward.plan',
          `${ticketId}:${event.entityKey}`,
          agentCtx => {
            agentCtx.tools.register(this.listScratchFilesTool(scratchDir))
            agentCtx.tools.register(this.readScratchFileTool(scratchDir))
            agentCtx.tools.register(this.updateJobNodeTool(ticketId))
            agentCtx.tools.register(this.dispatchNodeTool(ticketId, markActed))
            agentCtx.tools.register(this.askHumanTool(ticketId, markActed))
            agentCtx.tools.register(this.finishTicketTool(ticketId, markActed))
          },
          promptText,
          () => acted,
        )
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error)
        this.note('eval-failed', `steward.plan failed · ${ticketId}: ${msg.slice(0, 120)}`, promptId)
        await this.withJobLock(ticketId, async () => {
          const latest = this.ctx.dshManagerBoard.jobStore().getJob(ticketId)
          const currentTicket = this.ctx.dshManagerBoard.ticketRecord(ticketId)
          if (latest !== undefined) {
            await this.saveJob(appendContext(latest, 'note', `steward advance error: ${msg}`, Date.now()), currentTicket)
          }
        })
        if (!this.hasPendingRef(ticketId, 'job-steward-stalled')) {
          const attention = await askAttention(this.attentionStore(), {
            ticketId,
            dispatchId: 'steward',
            kind: 'question',
            question: `Steward could not advance plan for ticket ${ticketId}; please review or instruct next step`,
            details: `${event.summary}\n\nError: ${msg}`,
            ref: 'job-steward-stalled',
          }, Date.now())
          await this.publish(attention)
        }
        return
      }

      if (!acted) {
        this.note('eval-failed', `steward.plan produced no action · ${ticketId}`, promptId)
        if (!this.hasPendingRef(ticketId, 'job-steward-stalled')) {
          const attention = await askAttention(this.attentionStore(), {
            ticketId,
            dispatchId: 'steward',
            kind: 'question',
            question: `Steward made no transition after "${event.entityKey}" on ticket ${ticketId}; please instruct next step`,
            details: event.summary,
            ref: 'job-steward-stalled',
          }, Date.now())
          await this.publish(attention)
        }
      }
    })
  }

  /**
   * Act on an answer to a Steward-owned question when a job plan exists
   * (without requiring a `job-*` ref).
   */
  async handleStewardQuestionAnswer(attention: AttentionRecord): Promise<boolean> {
    const answer = attention.answer ?? ''
    const hasJob = await this.withJobLock(attention.ticketId, async () => {
      const job = this.ctx.dshManagerBoard.jobStore().getJob(attention.ticketId)
      if (job === undefined) return false
      const updated = appendContext(job, 'human', `answered "${attention.question}": ${answer}`, Date.now())
      await this.saveJob(updated)
      return true
    })
    if (!hasJob) return false
    await this.driveStewardAdvance(attention.ticketId, {
      entityKey: `attention:${attention.id}`,
      summary: `Human answered Steward question ("${attention.question}"): ${answer}`,
    })
    return true
  }

  /**
   * Act on an answer to a job-level gate. Returns true when the attention
   * belonged to the job runtime, so the caller skips legacy flow handling.
   */
  async handleJobAttention(attention: AttentionRecord): Promise<boolean> {
    const ref = attention.ref
    if (ref === undefined || !ref.startsWith('job-')) return false
    const outcome = await this.withJobLock(attention.ticketId, async () => {
      const store = this.ctx.dshManagerBoard.jobStore()
      let job = store.getJob(attention.ticketId)
      if (job === undefined) return undefined
      const [kind, nodeId] = ref.split(':')
      const now = Date.now()
      const answer = attention.answer ?? ''
      const confirmed = classifyConfirmationAnswer(answer) === 'confirm'
      const opinion = answer.replace(/^(?:rejected|approved):\s*/i, '').trim()

      if (kind === 'job-close') {
        if (confirmed) {
          const ended = await this.ctx.dshManagerBoard.finishTicket(attention.ticketId, now, { reason: 'job complete; closed by human' })
          job = appendContext(job, 'human', 'close confirmed by human', now)
          await this.saveJob(job, ended)
          this.note('eval-decision', `job closed by human · ${attention.ticketId}`)
          return { advance: false as const }
        }
        job = appendContext(job, 'human', opinion === '' ? 'close declined' : `close declined: ${opinion}`, now)
        await this.saveJob(job)
        return {
          advance: true as const,
          summary: `Human declined closing ticket ${attention.ticketId}${opinion === '' ? '' : `: ${opinion}`}`,
        }
      }

      if (kind === 'job-optional' && nodeId !== undefined) {
        if (confirmed) {
          this.note('eval-decision', `optional node ${nodeId} accepted · ${attention.ticketId}`)
          job = updateNode(job, nodeId, { optional: false }, now)
          job = appendContext(job, 'human', `optional node ${nodeId} accepted`, now)
        } else {
          job = appendContext(job, 'human', `optional node ${nodeId} skipped${opinion === '' ? '' : `: ${opinion}`}`, now)
          job = skipNode(job, nodeId, opinion === '' ? 'human-declined' : `human-declined: ${opinion}`, now)
        }
        await this.saveJob(job)
        return {
          advance: true as const,
          summary: confirmed
            ? `Human approved running optional node ${nodeId}.`
            : `Human declined optional node ${nodeId} (marked skipped${opinion === '' ? '' : `: ${opinion}`}).`,
        }
      }

      if (kind === 'job-verify' && nodeId !== undefined) {
        if (confirmed) {
          this.note('eval-decision', `node ${nodeId} accepted by human · ${attention.ticketId}`)
          job = appendContext(job, 'human', `node ${nodeId} verified by human`, now)
        } else {
          job = updateNode(job, nodeId, { status: 'planned', endedAt: undefined, summary: opinion === '' ? 'human rejected the result' : opinion }, now)
          job = appendContext(job, 'human', `node ${nodeId} rejected${opinion === '' ? '' : `: ${opinion}`}`, now)
        }
        await this.saveJob(job)
        return {
          advance: true as const,
          summary: confirmed
            ? `Human accepted verification of node ${nodeId}.`
            : `Human rejected verification of node ${nodeId}${opinion === '' ? '' : ` with feedback: ${opinion}`}; node reset to planned.`,
        }
      }

      if (kind === 'job-failed' && nodeId !== undefined) {
        if (confirmed || opinion !== '') {
          job = updateNode(job, nodeId, { status: 'planned', endedAt: undefined, summary: opinion === '' ? undefined : opinion }, now)
          job = appendContext(job, 'human', `node ${nodeId} re-run requested by human${opinion === '' ? '' : `: ${opinion}`}`, now)
        } else {
          job = appendContext(job, 'human', `node ${nodeId} left failed`, now)
        }
        await this.saveJob(job)
        return {
          advance: true as const,
          summary: confirmed || opinion !== ''
            ? `Human answered failed node ${nodeId}${opinion === '' ? ' (confirmed re-run)' : `: ${opinion}`}; node reset to planned.`
            : `Human declined re-running failed node ${nodeId}.`,
        }
      }

      job = appendContext(job, 'human', `answered (${ref}): ${answer}`, now)
      await this.saveJob(job)
      return {
        advance: true as const,
        summary: `Human answered ${ref}: ${answer}`,
      }
    })
    if (outcome === undefined) return false
    if (outcome.advance) {
      await this.driveStewardAdvance(attention.ticketId, {
        entityKey: `attention:${attention.id}`,
        summary: outcome.summary,
      })
    }
    return true
  }

  /** Ask a human to accept one node's result (human-verify gate). */
  private async askJobVerify(ticketId: string, node: { readonly id: string; readonly title: string; readonly summary?: string | undefined }): Promise<void> {
    const ref = `job-verify:${node.id}`
    if (this.hasPendingRef(ticketId, ref)) return
    const attention = await askAttention(this.attentionStore(), {
      ticketId,
      dispatchId: 'steward',
      kind: 'review',
      question: `accept the result of node "${node.title}" for ticket ${ticketId}?`,
      ...(node.summary === undefined ? {} : { details: node.summary }),
      ref,
    }, Date.now())
    await this.publish(attention)
  }

  /** Ask a human what to do after one node failed. */
  private async askJobFailed(ticketId: string, nodeId: string, detail: string): Promise<void> {
    const attention = await askAttention(this.attentionStore(), {
      ticketId,
      dispatchId: 'steward',
      question: `node ${nodeId} of ticket ${ticketId} failed; confirm to run it again, or reply with a reason to adjust it`,
      details: detail,
      ref: `job-failed:${nodeId}`,
    }, Date.now())
    await this.publish(attention)
  }

  /** Ask the human whether a finished job should be closed; never auto-close. */
  private async requestJobClose(ticketId: string, job: JobRecord): Promise<void> {
    if (this.hasPendingRef(ticketId, 'job-close')) return
    const done = job.plan.map(node => `${node.status === 'skipped' ? 'skipped' : 'done'}: ${node.title}`)
    const attention = await askAttention(this.attentionStore(), {
      ticketId,
      dispatchId: 'steward',
      kind: 'review',
      question: `ticket ${ticketId} finished every planned node; close it?`,
      details: done.join('\n'),
      ref: 'job-close',
    }, Date.now())
    await this.publish(attention)
    this.note('eval-decision', `job complete; awaiting human close · ${ticketId}`)
  }

  /** Whether this ticket already has a pending attention with `ref`. */
  private hasPendingRef(ticketId: string, ref: string): boolean {
    return this.attentionStore().listAttentions()
      .some(record => record.ticketId === ticketId && record.status === 'pending' && record.ref === ref)
  }

  /** Build compact same-project portfolio lines for Steward Eval / Route prompts. */
  private portfolioLinesFor(projectId?: string, excludeTicketIds?: readonly string[]): string[] {
    const snapshot = buildPortfolioSnapshot(this.ctx.dshManagerBoard.ticketRecords(), {
      ...(projectId === undefined ? {} : { projectId }),
      ...(excludeTicketIds === undefined ? {} : { excludeTicketIds }),
    })
    return formatPortfolioPromptLines(snapshot)
  }

  /** Build compact workspace & sub-repo git-flow hints so Steward plans target repoRoot & branches accurately. */
  private workspaceRepoContextLines(projectId?: string): string[] {
    const registry = (this.ctx as unknown as {
      get?: (name: string) => {
        get?: (id: WorkspaceId) => { readonly id: string; readonly title?: string; readonly path?: string } | undefined
        list?: () => readonly { readonly id: string; readonly title?: string; readonly path?: string }[]
      } | undefined
    }).get?.('workspaceRegistry')
    const workspaces = projectId !== undefined
      ? [registry?.get?.(projectId as WorkspaceId)].filter((w): w is { readonly id: string; readonly title?: string; readonly path?: string } => w !== undefined)
      : (registry?.list?.() ?? []).slice(0, 4)
    if (workspaces.length === 0) return []
    const lines: string[] = ['Mapped workspace & repository context (for worktree planning):']
    for (const ws of workspaces) {
      if (typeof ws.path !== 'string' || ws.path === '') continue
      lines.push(`- Workspace ${ws.title ?? ws.id} (${ws.path})`)
      const reposDir = join(ws.path, 'repos')
      if (!existsSync(reposDir)) continue
      try {
        const subdirs = readdirSync(reposDir, { withFileTypes: true }).filter(d => d.isDirectory()).slice(0, 8)
        for (const sub of subdirs) {
          const subPath = join(reposDir, sub.name)
          if (!existsSync(join(subPath, '.git'))) continue
          const flowPath = existsSync(join(subPath, 'docs', 'git-flow.md'))
            ? join(subPath, 'docs', 'git-flow.md')
            : existsSync(join(subPath, 'AGENTS.md')) ? join(subPath, 'AGENTS.md') : undefined
          let hint = ''
          if (flowPath !== undefined) {
            try {
              const snippet = readFileSync(flowPath, 'utf8').slice(0, 900).replace(/\s+/g, ' ')
              const targetsTest = /\btest\b/i.test(snippet) && /main/.test(snippet)
              if (targetsTest) hint = ' [doc hints: base=main, mergeTarget=test]'
            } catch {
              // Non-fatal; skip unreadable doc.
            }
          }
          lines.push(`  - sub-repo: ${subPath}${hint}`)
        }
      } catch {
        // Ignore unreadable repos directory.
      }
    }
    return lines.length === 1 ? [] : lines
  }

  /** Send one initial planning/routing turn in an isolated session. */
  private async driveRouteTurn(
    ticket: TicketRecord,
    flows: readonly FlowDef[],
  ): Promise<{
    readonly pick: StewardRoutePick | undefined
    readonly plannedDirectly: boolean
    readonly acted: boolean
    readonly promptId: string
  }> {
    let recordedPick: StewardRoutePick | undefined
    let plannedDirectly = false
    let acted = false
    const flowLines = flows.map(flow => {
      const stepIds = flow.steps.map(step => step.id).join(', ')
      return `- flow ${flow.id} "${flow.name}" (${flow.steps.length} steps: [${stepIds}], workspace=${flow.workspaceMode}): ${flow.when}`
    })
    const portfolioLines = this.portfolioLinesFor(ticket.projectId, [ticket.id])
    const repoContextLines = this.workspaceRepoContextLines(ticket.projectId)
    const { scratchDir, lines: scratchLines } = this.scratchContextLines(ticket)
    const promptBody = buildStewardRoutePrompt({
      ticket,
      portfolio: portfolioLines,
      repoContext: repoContextLines,
      scratchContext: scratchLines,
      flows: flowLines,
    })
    const { text: promptText, promptId } = this.recordStewardPrompt('steward.route', promptBody)
    await this.runStewardTurn(
      'steward.route',
      ticket.id,
      agentCtx => {
        agentCtx.tools.register(this.listScratchFilesTool(scratchDir))
        agentCtx.tools.register(this.readScratchFileTool(scratchDir))
        agentCtx.tools.register(this.routeTool(pick => { recordedPick = pick }))
        agentCtx.tools.register(this.setJobPlanTool(ticket.id, flows, () => { plannedDirectly = true }))
        agentCtx.tools.register(this.dispatchNodeTool(ticket.id, () => { acted = true }))
        agentCtx.tools.register(this.askHumanTool(ticket.id, () => { acted = true }))
      },
      promptText,
      () => recordedPick !== undefined || plannedDirectly,
    )
    return { pick: recordedPick, plannedDirectly, acted, promptId }
  }

  /** Queue a flow walk for one ticket through the durable effects queue. */
  private async enqueueFlowAdvance(payload: { readonly ticketId: string; readonly resumeIndex?: number }): Promise<void> {
    await this.ctx.dshManagerEffects.enqueue(FLOW_ADVANCE_EFFECT_KIND, payload)
  }

  /**
   * Walk one ticket's Flow IR chain from its current step index to the next step,
   * or mint final acceptance once the last step completes.
   */
  async advanceFlow(payload: { readonly ticketId: string; readonly resumeIndex?: number }): Promise<void> {
    const ticket = this.ctx.dshManagerBoard.ticketRecord(payload.ticketId)
    if (ticket === undefined || ticket.flow === undefined || ticket.state === 'ended') return
    const flow = ticket.flow
    const flowTicket = ticket as TicketRecord & { readonly flow: NonNullable<TicketRecord['flow']> }
    const liveFlow = this.resolveLiveFlow(flow.pipelineId)
    if (liveFlow === undefined) {
      await this.mintFlowAcceptance(flowTicket)
      return
    }
    const flowName = liveFlow.name
    const index = payload.resumeIndex ?? flow.stageIndex + 1
    if (index >= liveFlow.steps.length) {
      await this.completePrecedingStages(ticket.id, flow.stageIndex)
      await this.mintFlowAcceptance(flowTicket, flowName)
      return
    }
    const existingStage = flowChain(this.ctx.dshManagerBoard.ticketRecords(), ticket.id)?.stages
      .find(stageTicket => stageTicket.flow.stageIndex === index)
    if (existingStage !== undefined) {
      await this.ctx.dshManagerBoard.reopenStageTicket(existingStage.id)
      await this.completePrecedingStages(existingStage.id, index)
      this.note('eval-start', `step ${index + 1}/${liveFlow.steps.length} (resume) · ${existingStage.id}`)
      await this.ctx.dshManagerExecutor.dispatchTicket({ ticketId: existingStage.id })
      return
    }
    const mintedId = await this.mintNextStage(flowTicket, index, [], flowName, liveFlow.steps.length)
    if (mintedId !== undefined) {
      await this.completePrecedingStages(mintedId, index)
    }
  }

  /**
   * Quietly mark earlier flow stages (stageIndex < `currentIndex`) as `ended`
   * once execution moves forward so handed-off stages no longer stay in `todo`.
   */
  private async completePrecedingStages(anchorTicketId: string, currentIndex: number): Promise<void> {
    const records = this.ctx.dshManagerBoard.ticketRecords()
    const chain = flowChain(records, anchorTicketId)
    if (chain === undefined) return
    const pendingAttentions = this.ctx.dshManagerBoard.pendingAttentionTicketIds()
    const runningTickets = this.ctx.dshManagerBoard.runningDispatchTicketIds()
    const now = Date.now()
    for (const stage of chain.stages) {
      if (stage.flow.stageIndex >= currentIndex) continue
      if (stage.state === 'ended') continue
      if (pendingAttentions.has(stage.id) || runningTickets.has(stage.id)) continue
      await this.ctx.dshManagerBoard.completeSupersededStage(stage.id, now)
    }
  }

  /** Resolve live Flow IR definition without throwing when removed mid-flight. */
  private resolveLiveFlow(flowId: string): FlowDef | undefined {
    try {
      return this.ctx.dshManagerFlow.require(flowId)
    } catch {
      return undefined
    }
  }

  /** The walk has no step left: the ticket that did the work asks for acceptance. */
  private async mintFlowAcceptance(
    ticket: TicketRecord & { readonly flow: NonNullable<TicketRecord['flow']> },
    liveFlowName?: string,
  ): Promise<void> {
    const liveFlow = this.resolveLiveFlow(ticket.flow.pipelineId)
    const flowName = liveFlowName ?? liveFlow?.name ?? ticket.flow.pipelineName
    if (effectiveClosePolicy(ticket, liveFlow as { readonly closePolicy?: 'human' | 'auto' } | undefined) === 'auto'
      && mergeApproval(this.attentionStore().listAttentions(), ticket.id)?.decision === 'approved') {
      await this.ctx.dshManagerBoard.finishTicket(ticket.id, Date.now(), {
        reason: 'flow done; auto-accepted (closePolicy=auto, merge approved)',
      })
      this.note('eval-decision', `flow done · ${ticket.id}`)
      return
    }
    const attention = await askAttention(this.attentionStore(), {
      ticketId: ticket.id,
      dispatchId: 'steward',
      kind: 'review',
      question: `acceptance requested for ticket ${ticket.id}: every step of "${flowName}" is done`,
    }, Date.now())
    await this.publish(attention)
    this.note('eval-decision', `flow done · ${ticket.id}`)
  }

  /** Mint and dispatch one step ticket under the walked ticket's mandate. */
  private async mintNextStage(
    parent: TicketRecord & { readonly flow: NonNullable<TicketRecord['flow']> },
    index: number,
    skipped: readonly { readonly stageIndex: number; readonly reason: string }[],
    flowName = parent.flow.pipelineName,
    stepCount = parent.flow.stageCount,
  ): Promise<string | undefined> {
    const minted = await this.ctx.dshManagerBoard.mintFollowUp({
      parentId: parent.id,
      title: `${parent.title} · ${flowName} ${index + 1}/${stepCount}`,
      scope: parent.mandate?.scope ?? '',
    }, Date.now())
    if (minted === undefined) {
      this.note('eval-failed', `step mint failed · ${parent.id}`)
      return undefined
    }
    await this.ctx.dshManagerBoard.annotateFlow(minted.id, {
      pipelineId: parent.flow.pipelineId,
      pipelineName: flowName,
      stageIndex: index,
      stageCount: stepCount,
      ...(skipped.length > 0 ? { skipped: [...skipped] } : {}),
    })
    this.note('eval-start', `step ${index + 1}/${stepCount} · ${minted.id}`)
    await this.ctx.dshManagerExecutor.dispatchTicket({ ticketId: minted.id })
    return minted.id
  }

  /**
   * Re-queue a retired eval: the user asks the steward to try its trigger
   * batch again. The batch re-enters the backlog and the next tick evaluates
   * it fresh; one more inconclusive run retires it again.
   */
  @Remote
  async evalRequeue(rawInput: { readonly evalId: string }): Promise<void> {
    const input = acceptCandidateInputSchema.parse(rawInput)
    const store = this.ctx.dshManagerBoard.evalStore()
    const evalRecord = store.getEval(input.evalId)
    if (evalRecord === undefined) {
      throw new RemoteError('dshManager/eval-not-found', `eval ${input.evalId} does not exist`, { id: input.evalId })
    }
    if (evalRecord.status !== 'failed' && evalRecord.status !== 'incomplete') {
      throw new RemoteError('dshManager/eval-not-requeueable', `eval ${input.evalId} is not re-queueable (status ${evalRecord.status})`, { id: input.evalId })
    }
    await requeueEval(store, input.evalId)
    this.note('eval-start', `requeued ${evalRecord.threadId}`)
  }

  /** Send one turn describing the batch in an isolated session and wait for the recorded decision. */
  private async driveTurn(
    evalId: string,
    threadId: string,
    triggers: readonly TriggerRecord[],
  ): Promise<{ readonly decision: EvalDecision | undefined; readonly promptId: string }> {
    let recordedDecision: EvalDecision | undefined
    const lines = triggers.map(trigger => {
      const detail = describePayload(trigger.payload)
      return `- [${trigger.externalKey}] ${trigger.url} (collected ${new Date(trigger.collectedAt).toISOString()}${detail === undefined ? '' : `; ${detail}`})`
    })
    // The decision records are binding eval input: an explicit rejection on
    // file decides the same kind of trigger without a fresh judgment call.
    const decisions = this.ctx.dshManagerPolicy.currentPolicy().decisions
    const recordLines = decisions.map(entry => `- [${entry.kind}] ${entry.statement}`)
    const payloadProject = (triggers[0]?.payload as { readonly projectId?: unknown } | undefined)?.projectId
    const portfolioLines = this.portfolioLinesFor(typeof payloadProject === 'string' && payloadProject !== '' ? payloadProject : undefined)
    const promptBody = buildStewardEvalPrompt({
      threadId,
      evalId,
      triggers: ['Triggers:', ...lines],
      decisions: ['Decision records (binding):', ...(recordLines.length > 0 ? recordLines : ['- none recorded'])],
      portfolio: portfolioLines,
    })
    const { text: promptText, promptId } = this.recordStewardPrompt('steward.eval', promptBody)
    await this.runStewardTurn(
      'steward.eval',
      threadId,
      agentCtx => {
        agentCtx.tools.register(this.decisionTool(evalId, threadId, decision => {
          recordedDecision = decision
        }))
      },
      promptText,
      () => recordedDecision !== undefined,
    )
    return { decision: recordedDecision, promptId }
  }

  /** Record the system's `incomplete` decision for a retired batch. */
  private async recordIncomplete(threadId: string, evalId: string, attempts: number): Promise<void> {
    const record: DecisionRecord = {
      id: crypto.randomUUID(),
      evalId,
      threadId,
      action: 'incomplete',
      strength: 'inferred',
      policyVersion: POLICY_VERSION,
      rationale: `the eval was abandoned after ${attempts} inconclusive runs`,
      decidedAt: Date.now(),
    }
    await this.domain!.table('decisions').put(record.id as never, record)
  }

  /**
   * Run one Steward turn in an isolated ephemeral session without `meta.cwd`
   * (so background automation does not clutter the workspace session tree),
   * disposing its handle unconditionally when the turn settles or times out.
   *
   * Every turn passes the session governor first: it refuses to create a
   * session when the entity has burnt its attempt budget or the hourly rate is
   * exhausted, and it makes a turn that resolved without its artifact count as
   * a failure instead of a silent success.
   */
  private async runStewardTurn(
    kind: string,
    entityId: string,
    setup: (agentCtx: Context) => void,
    prompt: string,
    produced?: () => boolean,
  ): Promise<void> {
    if (this.paused !== undefined) {
      throw new Error(`dsh-manager: steward paused (${this.paused.reason})`)
    }
    const now = Date.now()
    if (!this.circuit.beginTurn(now)) {
      const snapshot = this.circuit.snapshot(now)
      throw new Error(
        `dsh-manager: steward ${kind} turn skipped (circuit ${snapshot.state}`
        + `${snapshot.retryAt === undefined ? '' : `, next probe ${new Date(snapshot.retryAt).toISOString()}`})`,
      )
    }
    const sessionId = `dsh-manager-steward-${kind}-${crypto.randomUUID().slice(0, 8)}` as SessionId
    try {
      await this.governor.run({
        kind,
        entityId,
        sessionId,
        ...(produced === undefined ? {} : { produced }),
        body: async () => { await this.runStewardTurnBody(kind, setup, prompt, sessionId) },
      })
      // Only a turn that produced its artifact counts as a successful probe; a
      // quota banner that "completes" without an artifact goes the failure way.
      if (this.circuit.recordSuccess().changed) {
        this.note('circuit', 'model turns recovered; circuit closed')
      }
    } catch (error) {
      if (error instanceof SessionInconclusiveError) {
        // The turn ran but recorded nothing. The governor already spent one
        // attempt; the caller's own fallback decides what the missing artifact
        // means, so this is not a model failure the circuit should punish.
        this.note('circuit', `${kind} turn produced no artifact (attempt ${error.attempts}) · ${entityId}`)
        return
      }
      const message = error instanceof Error ? error.message : String(error)
      const { changed, snapshot } = this.circuit.recordFailure(Date.now(), message)
      if (changed) {
        this.note(
          'circuit',
          snapshot.state === 'halted'
            ? `halted after ${snapshot.consecutiveFailures} consecutive failures: ${message}`
            : `circuit ${snapshot.state} after ${snapshot.consecutiveFailures} consecutive failures: ${message}`,
        )
      }
      throw error
    }
  }

  /** The actual isolated turn; gated by the circuit breaker and the governor above. */
  private async runStewardTurnBody(
    kind: string,
    setup: (agentCtx: Context) => void,
    prompt: string,
    sessionId: SessionId,
  ): Promise<void> {
    const agentOptions = resolveAgentModelOptions(this.ctx, {
      ...(this.config.provider === undefined ? {} : { provider: this.config.provider }),
      ...(this.config.model === undefined ? {} : { model: this.config.model }),
    })
    const handle = await this.ctx.agents.create({
      sessionId,
      agentOptions,
      setup: agentCtx => {
        agentCtx.tools.register(this.proposePolicyTool())
        setup(agentCtx)
      },
    })
    // The turn runs under a budget; an overrunning turn is cancelled and the
    // handle is disposed in `finally`.
    const timeoutMs = this.config.evalTimeoutMs ?? DEFAULT_EVAL_TIMEOUT_MS
    const timer = setTimeout(() => {
      handle.agent.cancel({ kind: 'hook', reason: `dsh-manager: ${kind} turn timed out` })
    }, timeoutMs)
    try {
      handle.agent.followup(createUserMessage({ content: [{ type: 'text', text: prompt }], source: { kind: 'user' } }))
      await handle.agent.whenIdle()
    } finally {
      clearTimeout(timer)
      await handle.dispose().catch(error => {
        this.ctx.logger?.warn('failed to dispose ephemeral steward session %s: %s', sessionId, String(error))
      })
    }
  }

  /** Normalize tool arguments into an `EvalDecision`. */
  private toEvalDecision(args: {
    readonly action: 'accept' | 'stop' | 'ignore'
    readonly strength: 'explicit' | 'inferred'
    readonly title?: string
    readonly scope?: string
    readonly supersededBy?: string
    readonly rationale: string
  }): EvalDecision {
    return {
      action: args.action,
      strength: args.strength,
      ...(args.title === undefined ? {} : { title: args.title }),
      ...(args.scope === undefined ? {} : { scope: args.scope }),
      ...(args.supersededBy === undefined ? {} : { supersededBy: args.supersededBy }),
      rationale: args.rationale,
    }
  }

  /** Persist one Steward decision into the audit table. */
  private async recordEvalDecision(
    evalId: string,
    threadId: string,
    decision: EvalDecision,
  ): Promise<void> {
    const record: DecisionRecord = {
      id: crypto.randomUUID(),
      evalId,
      threadId,
      action: decision.action,
      strength: decision.strength,
      ...(decision.scope === undefined ? {} : { scope: decision.scope }),
      ...(decision.title === undefined ? {} : { title: decision.title }),
      ...(decision.supersededBy === undefined ? {} : { supersededBy: decision.supersededBy }),
      policyVersion: POLICY_VERSION,
      rationale: decision.rationale,
      decidedAt: Date.now(),
    }
    await this.domain!.table('decisions').put(record.id as never, record)
  }

  /** Combined Eval + Route batch tool mounted on multi-thread Steward triage turns. */
  private triageBatchTool(
    prepared: readonly { readonly evalId: string; readonly threadId: string }[],
    recorded: Map<string, {
      readonly decision: EvalDecision
      readonly route?: StewardRoutePick
    }>,
  ) {
    const self = this
    const byEvalId = new Map(prepared.map(item => [item.evalId, item]))
    return defineTool({
      name: 'record_triage_batch',
      description: 'Record Eval and optional inline Route decisions for multiple evaluated thread batches in one pass.',
      parameters: {
        items: {
          type: 'array',
          required: true,
          description: 'List of triage decisions keyed by evalId.',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              evalId: { type: 'string', required: true, description: 'The evalId assigned to this thread item.' },
              action: { type: 'string', required: true, enum: ['accept', 'stop', 'ignore'], description: 'The decision verb.' },
              strength: { type: 'string', required: true, enum: ['explicit', 'inferred'], description: 'How explicitly the triggers support the action.' },
              title: { type: 'string', description: 'The ticket title when accepting.' },
              scope: { type: 'string', description: 'What the mandate covers when accepting.' },
              supersededBy: { type: 'string', description: 'Existing ticket ID that already covers/resolves this thread when ignoring.' },
              rationale: { type: 'string', required: true, description: 'The rationale kept verbatim in the audit trail.' },
              flowId: { type: 'string', description: 'Matched Flow ID when accepting and routing inline.' },
              ruleId: { type: 'string', description: 'Legacy alias for flowId.' },
              none: { type: 'boolean', description: 'True when accepting and no configured flow fits (runs single-step generic fallback).' },
              dependsOn: {
                type: 'array',
                items: { type: 'string' },
                description: 'Prerequisite ticket IDs when accepting and routing inline (omit to run in parallel).',
              },
              worktree: WORKTREE_PLAN_PARAM,
            },
          },
        },
      },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { recorded: { type: 'number' } } },
        render: (_args, value) => [{ type: 'text', text: `recorded: ${String(value.recorded)}` }],
      },
      async execute(args, _exec) {
        let count = 0
        for (const rawEntry of args.items) {
          const entry = rawEntry as {
            readonly evalId?: unknown
            readonly action?: unknown
            readonly strength?: unknown
            readonly title?: unknown
            readonly scope?: unknown
            readonly supersededBy?: unknown
            readonly rationale?: unknown
            readonly flowId?: unknown
            readonly ruleId?: unknown
            readonly none?: unknown
            readonly dependsOn?: unknown
            readonly worktree?: unknown
          }
          if (typeof entry.evalId !== 'string') continue
          const target = byEvalId.get(entry.evalId)
          if (target === undefined) continue
          if (entry.action !== 'accept' && entry.action !== 'stop' && entry.action !== 'ignore') continue
          const strength = entry.strength === 'explicit' ? 'explicit' : 'inferred'
          const rationale = typeof entry.rationale === 'string' ? entry.rationale : ''
          const supersededBy = typeof entry.supersededBy === 'string' && entry.supersededBy.trim() !== ''
            ? entry.supersededBy.trim()
            : undefined
          const decision = self.toEvalDecision({
            action: entry.action,
            strength,
            ...(typeof entry.title === 'string' ? { title: entry.title } : {}),
            ...(typeof entry.scope === 'string' ? { scope: entry.scope } : {}),
            ...(supersededBy === undefined ? {} : { supersededBy }),
            rationale,
          })
          const dependsOn = Array.isArray(entry.dependsOn)
            ? entry.dependsOn.filter((id): id is string => typeof id === 'string' && id.trim() !== '').map(id => id.trim())
            : undefined
          const worktree = normalizeWorktreePlan(entry.worktree)
          const pickedFlowId = typeof entry.flowId === 'string'
            ? entry.flowId
            : (typeof entry.ruleId === 'string' ? entry.ruleId : undefined)
          const route = (pickedFlowId !== undefined || entry.none === true || worktree !== undefined)
            ? {
                ...(pickedFlowId === undefined ? {} : { flowId: pickedFlowId }),
                ...(entry.none === true ? { none: true } : {}),
                ...(dependsOn !== undefined && dependsOn.length > 0 ? { dependsOn } : {}),
                ...(worktree === undefined ? {} : { worktree }),
                rationale,
              }
            : undefined
          recorded.set(target.evalId, route === undefined ? { decision } : { decision, route })
          count += 1
        }
        return { recorded: count }
      },
    })
  }

  /** Per-item fallback tool mounted alongside `record_triage_batch` for single-item tool calls. */
  private batchFallbackDecisionTool(
    prepared: readonly { readonly evalId: string; readonly threadId: string }[],
    recorded: Map<string, {
      readonly decision: EvalDecision
      readonly route?: StewardRoutePick
    }>,
  ) {
    const self = this
    const byEvalId = new Map(prepared.map(item => [item.evalId, item]))
    return defineTool({
      name: 'record_decision',
      description: 'Record the Steward decision for one evaluated evalId from the batch.',
      parameters: {
        action: { type: 'string', required: true, enum: ['accept', 'stop', 'ignore'], description: 'The decision verb.' },
        strength: { type: 'string', required: true, enum: ['explicit', 'inferred'], description: 'How explicitly the triggers support the action.' },
        title: { type: 'string', description: 'The ticket title when accepting.' },
        scope: { type: 'string', description: 'What the mandate covers when accepting.' },
        supersededBy: { type: 'string', description: 'Existing ticket ID that already covers/resolves this thread when ignoring.' },
        rationale: { type: 'string', required: true, description: 'The rationale, kept verbatim in the audit trail.' },
        evalId: { type: 'string', required: true, description: 'The eval id from the batch.' },
      },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { recorded: { type: 'boolean' } } },
        render: (_args, value) => [{ type: 'text', text: `recorded: ${String(value.recorded)}` }],
      },
      async execute(args, _exec) {
        const target = byEvalId.get(args.evalId)
        if (target === undefined) return { recorded: false }
        recorded.set(target.evalId, { decision: self.toEvalDecision(args) })
        return { recorded: true }
      },
    })
  }

  /** The one tool a single-thread eval turn mounts: recording decisions in memory for settlement. */
  private decisionTool(
    _evalId: string,
    _threadId: string,
    onRecorded: (decision: EvalDecision) => void,
  ) {
    const self = this
    return defineTool({
      name: 'record_decision',
      description: 'Record the Steward decision for the evaluated thread batch.',
      parameters: {
        action: { type: 'string', required: true, enum: ['accept', 'stop', 'ignore'], description: 'The decision verb.' },
        strength: { type: 'string', required: true, enum: ['explicit', 'inferred'], description: 'How explicitly the triggers support the action.' },
        title: { type: 'string', description: 'The ticket title when accepting.' },
        scope: { type: 'string', description: 'What the mandate covers when accepting.' },
        supersededBy: { type: 'string', description: 'Existing ticket ID that already covers/resolves this thread when ignoring.' },
        rationale: { type: 'string', required: true, description: 'The rationale, kept verbatim in the audit trail.' },
        evalId: { type: 'string', required: true, description: 'The eval id the turn was asked to decide.' },
      },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { recorded: { type: 'boolean' } } },
        render: (_args, value) => [{ type: 'text', text: `recorded: ${String(value.recorded)}` }],
      },
      async execute(args, _exec) {
        onRecorded(self.toEvalDecision(args))
        return { recorded: true }
      },
    })
  }

  /** The tool a routing turn mounts: picking a reference Flow (optionally skipping steps) or custom nodes. */
  private routeTool(
    onRecorded: (pick: StewardRoutePick) => void,
  ) {
    return defineTool({
      name: 'record_route',
      description: 'Pick the reference Flow that best carries this ticket (optionally skipping steps or supplying custom nodes and worktree plan), or declare none fits.',
      parameters: {
        flowId: { type: 'string', description: 'The matched reference flow id; omit when none fits.' },
        ruleId: { type: 'string', description: 'Legacy alias for flowId.' },
        none: { type: 'boolean', description: 'True when no configured flow fits the ticket (runs single-step fallback).' },
        skipStepIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional step ids from the reference flow to omit (e.g. skip research when align-card.md already exists).',
        },
        nodes: {
          type: 'array',
          items: PLANNED_NODE_SCHEMA,
          description: 'Optional custom node list overriding the template steps.',
        },
        dependsOn: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional prerequisite ticket IDs that must finish before this ticket dispatches (omit to run in parallel).',
        },
        worktree: WORKTREE_PLAN_PARAM,
        rationale: { type: 'string', required: true, description: 'Why this flow/plan fits, or why fallback applies.' },
      },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { recorded: { type: 'boolean' } } },
        render: (_args, value) => [{ type: 'text', text: `recorded: ${String(value.recorded)}` }],
      },
      async execute(args, _exec) {
        const dependsOn = Array.isArray(args.dependsOn)
          ? args.dependsOn.filter((id): id is string => typeof id === 'string' && id.trim() !== '').map(id => id.trim())
          : undefined
        const skipStepIds = Array.isArray(args.skipStepIds)
          ? args.skipStepIds.filter((id): id is string => typeof id === 'string' && id.trim() !== '').map(id => id.trim())
          : undefined
        const nodes = normalizePlannedNodes(args.nodes)
        const worktree = normalizeWorktreePlan(args.worktree)
        const flowId = typeof args.flowId === 'string'
          ? args.flowId
          : (typeof args.ruleId === 'string' ? args.ruleId : undefined)
        onRecorded({
          ...(flowId === undefined ? {} : { flowId }),
          ...(args.none === true ? { none: true } : {}),
          ...(skipStepIds !== undefined && skipStepIds.length > 0 ? { skipStepIds } : {}),
          ...(nodes !== undefined ? { nodes } : {}),
          ...(dependsOn !== undefined && dependsOn.length > 0 ? { dependsOn } : {}),
          ...(worktree === undefined ? {} : { worktree }),
          ...(typeof args.rationale === 'string' ? { rationale: args.rationale } : {}),
        })
        return { recorded: true }
      },
    })
  }

  /** Tool for Steward to list files inside the ticket's scratch directory. */
  private listScratchFilesTool(scratchDir: string | undefined) {
    return defineTool({
      name: 'list_scratch_files',
      description: 'List files inside the ticket scratch directory (e.g. to check whether align-card.md or plan.md already exists).',
      parameters: {},
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            exists: { type: 'boolean' },
            scratchDir: { type: 'string' },
            files: { type: 'array', items: { type: 'string' } },
          },
        },
        render: (_args, value) => [{ type: 'text', text: value.exists ? `files: ${(value.files ?? []).join(', ') || '(empty)'}` : 'scratch directory does not exist' }],
      },
      async execute() {
        if (scratchDir === undefined || !existsSync(scratchDir)) {
          return { exists: false, ...(scratchDir === undefined ? {} : { scratchDir }), files: [] }
        }
        try {
          const files = readdirSync(scratchDir)
          return { exists: true, scratchDir, files }
        } catch {
          return { exists: false, scratchDir, files: [] }
        }
      },
    })
  }

  /** Tool for Steward to read a file inside the ticket's scratch directory safely. */
  private readScratchFileTool(scratchDir: string | undefined) {
    return defineTool({
      name: 'read_scratch_file',
      description: 'Read a text file inside the ticket scratch directory (path-confined to scratchDir).',
      parameters: {
        relativePath: { type: 'string', required: true, description: 'Relative path inside scratchDir (e.g. align-card.md or plan.md).' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            found: { type: 'boolean' },
            content: { type: 'string' },
            error: { type: 'string' },
          },
        },
        render: (_args, value) => [{ type: 'text', text: value.found ? (value.content ?? '') : (value.error ?? 'not found') }],
      },
      async execute(args) {
        if (scratchDir === undefined) return { found: false, error: 'no scratchDir configured for this ticket' }
        const base = resolve(scratchDir)
        const target = resolve(base, args.relativePath)
        if (target !== base && !target.startsWith(`${base}${sep}`)) {
          return { found: false, error: 'path escapes scratchDir' }
        }
        try {
          const realBase = realpathSync(base)
          const realTarget = realpathSync(target)
          if (realTarget !== realBase && !realTarget.startsWith(`${realBase}${sep}`)) {
            return { found: false, error: 'path escapes scratchDir' }
          }
          const raw = await readFile(realTarget, 'utf8')
          return { found: true, content: raw.slice(0, 12_000) }
        } catch {
          return { found: false, error: `file not found: ${args.relativePath}` }
        }
      },
    })
  }

  /** Tool for Steward to author a custom job plan and sync `plan.md`. */
  private setJobPlanTool(
    ticketId: string,
    flows: readonly FlowDef[],
    onPlanned: () => void,
  ) {
    const self = this
    return defineTool({
      name: 'set_job_plan',
      description: 'Create or replace the executable job plan for this ticket and persist plan.md.',
      parameters: {
        pipelineId: { type: 'string', description: 'Optional reference flow id.' },
        pipelineName: { type: 'string', description: 'Optional plan display name.' },
        nodes: { type: 'array', required: true, items: PLANNED_NODE_SCHEMA, description: 'Ordered nodes to execute.' },
        dependsOn: { type: 'array', items: { type: 'string' }, description: 'Optional prerequisite ticket IDs.' },
        worktree: WORKTREE_PLAN_PARAM,
        note: { type: 'string', description: 'Planning rationale recorded in plan.md context.' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            ok: { type: 'boolean' },
            planPath: { type: 'string' },
            nodeCount: { type: 'number' },
          },
        },
        render: (_args, value) => [{ type: 'text', text: `plan set (${value.nodeCount} nodes)` }],
      },
      async execute(args) {
        return await self.withJobLock(ticketId, async () => {
          const ticket = self.ctx.dshManagerBoard.ticketRecord(ticketId)
          if (ticket === undefined) return { ok: false, nodeCount: 0 }
          const nodes = normalizePlannedNodes(args.nodes)
          if (nodes === undefined || nodes.length === 0) return { ok: false, nodeCount: 0 }
          const worktree = normalizeWorktreePlan(args.worktree)
          if (worktree !== undefined) {
            await self.ctx.dshManagerBoard.updateWorktreePlan(ticketId, worktree)
          }
          const pipelineIdArg = typeof args.pipelineId === 'string' ? args.pipelineId.trim() : ''
          const flow = pipelineIdArg !== ''
            ? flows.find(entry => entry.id === pipelineIdArg)
            : undefined
          if (flow?.workspaceMode === 'in-place' && worktree === undefined) {
            await self.ctx.dshManagerBoard.updateWorktreePlan(ticketId, { mode: 'in-place' })
          }
          const pipelineName = typeof args.pipelineName === 'string' && args.pipelineName.trim() !== ''
            ? args.pipelineName.trim()
            : flow?.name
          if (flow !== undefined) {
            await self.ctx.dshManagerBoard.annotateFlow(ticketId, {
              pipelineId: flow.id,
              pipelineName: pipelineName ?? flow.name,
              stageIndex: 0,
              stageCount: nodes.length,
            })
          }
          if (Array.isArray(args.dependsOn) && args.dependsOn.length > 0) {
            const existingIds = new Set(self.ctx.dshManagerBoard.ticketRecords().map(record => record.id))
            const validAdditions = args.dependsOn.filter((id): id is string => typeof id === 'string' && id !== ticketId && existingIds.has(id))
            if (validAdditions.length > 0) {
              const mergedDeps = [...new Set([...(ticket.dependsOn ?? []), ...validAdditions])]
              await self.ctx.dshManagerBoard.setTicketDependencies({ ticketId, dependsOn: mergedDeps }).catch(() => {})
            }
          }
          const now = Date.now()
          let job = createJob({
            ticketId,
            ...(flow === undefined ? {} : { pipelineId: flow.id }),
            ...(pipelineName === undefined ? {} : { pipelineName }),
            nodes: self.toJobNodeBlueprints(nodes, flow),
            now,
          })
          if (typeof args.note === 'string' && args.note.trim() !== '') {
            job = appendContext(job, 'decision', args.note.trim(), now)
          }
          job = await self.saveJob(job)
          onPlanned()
          return {
            ok: true,
            ...(job.planPath === undefined ? {} : { planPath: job.planPath }),
            nodeCount: job.plan.length,
          }
        })
      },
    })
  }

  /** Tool for Steward to update, skip, requeue, or insert nodes in the active plan and sync `plan.md`. */
  private updateJobNodeTool(ticketId: string) {
    const self = this
    return defineTool({
      name: 'update_job_node',
      description: 'Update, skip, requeue, or insert a node in this ticket\'s job plan and sync plan.md.',
      parameters: {
        action: { type: 'string', enum: ['update', 'skip', 'requeue', 'insert'], description: 'Mutation kind (default update).' },
        nodeId: { type: 'string', description: 'Target node id (or id for newly inserted node).' },
        afterNodeId: { type: 'string', description: 'For insert: place the new node after this node id (appends if omitted).' },
        status: { type: 'string', enum: ['planned', 'done', 'skipped', 'failed'], description: 'Optional explicit status.' },
        title: { type: 'string', description: 'Node title (required when inserting).' },
        stepId: { type: 'string', description: 'Optional template stepId.' },
        skills: { type: 'array', items: { type: 'string' }, description: 'Mounted skill names.' },
        goal: { type: 'string', description: 'Node goal / criteria.' },
        readOnly: { type: 'boolean', description: 'Prompt-level soft constraint asking not to edit tracked code.' },
        optional: { type: 'boolean', description: 'Whether to ask human before running.' },
        humanVerify: { type: 'boolean', description: 'Whether to ask human after running.' },
        skipReason: { type: 'string', description: 'Reason when skipping.' },
        summary: { type: 'string', description: 'Summary / retry guidance.' },
        contextNote: { type: 'string', description: 'Decision note appended to plan.md.' },
      },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean' }, nodeId: { type: 'string' } } },
        render: (_args, value) => [{ type: 'text', text: `updated ${value.nodeId ?? 'node'}: ${String(value.ok)}` }],
      },
      async execute(args) {
        return await self.withJobLock(ticketId, async () => {
          const store = self.ctx.dshManagerBoard.jobStore()
          let job = store.getJob(ticketId)
          if (job === undefined) return { ok: false }
          const now = Date.now()
          const action = args.action ?? 'update'
          let targetId = typeof args.nodeId === 'string' && args.nodeId.trim() !== '' ? args.nodeId.trim() : undefined

          if (action === 'insert') {
            const title = typeof args.title === 'string' ? args.title.trim() : ''
            if (title === '') return { ok: false }
            const used = new Set(job.plan.map(entry => entry.id))
            let nextId = targetId ?? `n${job.plan.length + 1}`
            let suffix = job.plan.length + 1
            while (used.has(nextId)) {
              suffix += 1
              nextId = `n${suffix}`
            }
            targetId = nextId
            job = insertPlanNode(job, {
              id: nextId,
              title,
              stepId: typeof args.stepId === 'string' ? args.stepId.trim() : '',
              skills: Array.isArray(args.skills) ? args.skills : [],
              ...(typeof args.goal === 'string' ? { goal: args.goal } : {}),
              ...(typeof args.readOnly === 'boolean' ? { readOnly: args.readOnly } : {}),
              optional: args.optional === true,
              humanVerify: args.humanVerify === true,
            }, now, typeof args.afterNodeId === 'string' ? args.afterNodeId.trim() : undefined)
          } else {
            if (targetId === undefined || !job.plan.some(entry => entry.id === targetId)) return { ok: false }
            if (action === 'skip') {
              job = skipNode(job, targetId, typeof args.skipReason === 'string' && args.skipReason.trim() !== '' ? args.skipReason.trim() : 'skipped by steward', now)
            } else if (action === 'requeue') {
              job = updateNode(job, targetId, {
                status: 'planned',
                endedAt: undefined,
                ...(typeof args.summary === 'string' ? { summary: args.summary } : {}),
                ...(typeof args.goal === 'string' ? { goal: args.goal } : {}),
              }, now)
            } else {
              job = updateNode(job, targetId, {
                ...(args.status === undefined ? {} : { status: args.status }),
                ...(typeof args.title === 'string' && args.title.trim() !== '' ? { title: args.title.trim() } : {}),
                ...(Array.isArray(args.skills) ? { skills: args.skills } : {}),
                ...(typeof args.goal === 'string' ? { goal: args.goal } : {}),
                ...(typeof args.readOnly === 'boolean' ? { readOnly: args.readOnly } : {}),
                ...(typeof args.optional === 'boolean' ? { optional: args.optional } : {}),
                ...(typeof args.humanVerify === 'boolean' ? { humanVerify: args.humanVerify } : {}),
                ...(typeof args.skipReason === 'string' ? { skipReason: args.skipReason } : {}),
                ...(typeof args.summary === 'string' ? { summary: args.summary } : {}),
              }, now)
            }
          }
          if (typeof args.contextNote === 'string' && args.contextNote.trim() !== '') {
            job = appendContext(job, 'decision', args.contextNote.trim(), now)
          }
          await self.saveJob(job)
          return { ok: true, ...(targetId === undefined ? {} : { nodeId: targetId }) }
        })
      },
    })
  }

  /** Tool for Steward to dispatch a planned node (`nodeId` optional; defaults to next `planned` node). */
  private dispatchNodeTool(ticketId: string, onDispatched: () => void) {
    const self = this
    return defineTool({
      name: 'dispatch_node',
      description: 'Dispatch the next planned node (or a specific planned nodeId) to the Executor.',
      parameters: {
        nodeId: { type: 'string', description: 'Optional planned node id; defaults to the next planned node.' },
      },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { dispatched: { type: 'boolean' }, reason: { type: 'string' } } },
        render: (_args, value) => [{ type: 'text', text: value.dispatched ? 'dispatched' : `not dispatched: ${value.reason ?? 'no runnable node'}` }],
      },
      async execute(args) {
        return await self.withJobLock(ticketId, async () => {
          const ticket = self.ctx.dshManagerBoard.ticketRecord(ticketId)
          if (ticket === undefined) return { dispatched: false, reason: 'ticket not found' }
          const waitingOn = unresolvedDependencies(self.ctx.dshManagerBoard.ticketRecords(), ticket)
          if (waitingOn.length > 0) return { dispatched: false, reason: `waiting on dependencies: ${waitingOn.join(', ')}` }
          const ok = await self.dispatchJobNode(ticketId, typeof args.nodeId === 'string' && args.nodeId.trim() !== '' ? args.nodeId.trim() : undefined)
          if (ok) onDispatched()
          return { dispatched: ok, ...(ok ? {} : { reason: 'no planned node available or already running' }) }
        })
      },
    })
  }

  /** Tool for Steward to raise a human Attention (question, verification, or close confirmation). */
  private askHumanTool(ticketId: string, onAsked: () => void) {
    const self = this
    return defineTool({
      name: 'ask_human',
      description: 'Ask the human a question, request node verification, or ask to close the ticket (use ref="job-close" when all nodes finished).',
      parameters: {
        question: { type: 'string', required: true, description: 'Clear question or confirmation prompt for the human.' },
        kind: { type: 'string', enum: ['question', 'review'], description: 'Attention kind (default question; use review for verification/close).' },
        details: { type: 'string', description: 'Optional supporting details or summary.' },
        ref: { type: 'string', description: 'Optional ref key (e.g. job-close, job-verify:n1, job-failed:n1).' },
      },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { asked: { type: 'boolean' }, attentionId: { type: 'string' } } },
        render: (_args, value) => [{ type: 'text', text: `asked: ${value.attentionId ?? ''}` }],
      },
      async execute(args) {
        const attention = await askAttention(self.attentionStore(), {
          ticketId,
          dispatchId: 'steward',
          kind: args.kind === 'review' ? 'review' : 'question',
          question: args.question,
          ...(typeof args.details === 'string' && args.details !== '' ? { details: args.details } : {}),
          ...(typeof args.ref === 'string' && args.ref !== '' ? { ref: args.ref } : {}),
        }, Date.now())
        await self.publish(attention)
        await self.withJobLock(ticketId, async () => {
          const job = self.ctx.dshManagerBoard.jobStore().getJob(ticketId)
          if (job !== undefined) {
            await self.saveJob(appendContext(job, 'note', `asked human (${args.ref ?? args.kind ?? 'question'}): ${args.question}`, Date.now()))
          }
        })
        onAsked()
        return { asked: true, attentionId: attention.id }
      },
    })
  }

  /** Tool for Steward to close a completed ticket once confirmed by the human. */
  private finishTicketTool(ticketId: string, onFinished: () => void) {
    const self = this
    return defineTool({
      name: 'finish_ticket',
      description: 'Finish/close the ticket once the plan is complete and human confirmation has been obtained.',
      parameters: {
        reason: { type: 'string', required: true, description: 'Closing summary/reason recorded on the ticket timeline.' },
      },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { finished: { type: 'boolean' } } },
        render: (_args, value) => [{ type: 'text', text: `finished: ${String(value.finished)}` }],
      },
      async execute(args) {
        return await self.withJobLock(ticketId, async () => {
          const now = Date.now()
          const ended = await self.ctx.dshManagerBoard.finishTicket(ticketId, now, { reason: args.reason })
          const job = self.ctx.dshManagerBoard.jobStore().getJob(ticketId)
          if (job !== undefined) {
            await self.saveJob(appendContext(job, 'outcome', `ticket finished: ${args.reason}`, now), ended)
          }
          if (ended !== undefined) onFinished()
          return { finished: ended !== undefined }
        })
      },
    })
  }

  /**
   * Reconcile job dispatches that settled while the steward was not listening
   * (host restart, crash between report and hook). Idempotent: a node is only
   * advanced while it is still running.
   */
  private async settleEndedJobDispatches(): Promise<void> {
    const store = this.ctx.dshManagerBoard.jobStore()
    for (const job of store.listJobs()) {
      if (!job.plan.some(node => node.status === 'running')) continue
      const ended = this.ctx.dshManagerBoard.dispatchStore().listDispatches()
        .filter(record => record.ticketId === job.ticketId && record.state === 'ended')
        .sort((left, right) => right.createdAt - left.createdAt)
      for (const record of ended) {
        const current = store.getJob(job.ticketId)
        if (current === undefined || !current.plan.some(node => node.status === 'running')) break
        await this.onDispatchSettled(job.ticketId, record.id)
      }
    }
  }

  private async publish(attention: AttentionRecord): Promise<void> {
    await this.ctx.dshManagerNotifications.notify({
      id: attention.id,
      kind: 'attention',
      attentionId: attention.id,
      ticketId: attention.ticketId,
      title: attention.question,
      at: attention.createdAt,
      attentionKind: attention.kind,
      ...(attention.details === undefined ? {} : { details: attention.details }),
    })
  }

  private attentionStore() {
    return this.ctx.dshManagerBoard.attentionStore()
  }

  /**
   * Land one proposed follow-up: an equal-or-narrower scope mints directly
   * under the inherited mandate; a widened scope mints a mandate-expansion
   * Approval carrying the proposal verbatim — approving it mints exactly
   * what was proposed.
   */
  private async applyFollowup(
    intent: { readonly parentTicketId: string; readonly title: string; readonly scope: string; readonly rationale: string },
    dispatchId: string,
  ): Promise<void> {
    const parent = this.ctx.dshManagerBoard.ticketRecord(intent.parentTicketId)
    if (parent === undefined || parent.mandate === undefined) {
      this.ctx.logger?.warn('the follow-up for %s was skipped: no ticket or mandate', intent.parentTicketId)
      return
    }
    const decision = inheritMandate(parent.mandate, intent.scope)
    if (decision.path === 'direct') {
      const minted = await this.ctx.dshManagerBoard.mintFollowUp({
        parentId: parent.id, title: intent.title, scope: intent.scope,
      }, Date.now())
      if (minted === undefined) this.ctx.logger?.warn('the follow-up for %s could not mint', parent.id)
      return
    }
    const now = Date.now()
    const attention = await askAttention(this.attentionStore(), {
      ticketId: parent.id,
      dispatchId,
      kind: 'approval',
      question: `the follow-up "${intent.title}" widens ticket ${parent.id}'s mandate (proposed: ${intent.scope}; current: ${parent.mandate.scope})`,
      details: intent.rationale,
      action: {
        category: 'mandate-expansion',
        tool: 'record_followup',
        payload: {
          parentTicketId: intent.parentTicketId,
          title: intent.title,
          scope: intent.scope,
          rationale: intent.rationale,
        },
      },
    }, now)
    await this.publish(attention)
  }

  /**
   * Suggest ending the live tickets whose Thread collected an ended external
   * object (a merged or closed MR, a resolved Jira issue). The mark is only
   * a suggestion: the session decides through the suggest_end tool, and only
   * the user's confirmation ends the ticket — ignoring keeps it open. A
   * ticket already holding a suggest-end attention is never re-asked, and a
   * handled trigger is not re-asked this process. The scheduler and the
   * tests share this path.
   */
  async runEndSuggestions(): Promise<void> {
    if (this.suggesting || !this.circuit.canRun(Date.now())) return
    this.suggesting = true
    try {
      for (const candidate of this.endSuggestionCandidates()) {
        try {
          await this.driveEndSuggestion(candidate)
        } catch (error) {
          // A failed suggestion turn (model unavailable, crashed turn) stays
          // unhandled; the next pass retries it.
          this.ctx.logger?.error(error)
          break
        }
      }
    } finally {
      this.suggesting = false
    }
  }

  /** The live tickets whose Thread carries an end-state trigger not yet put to the session. */
  private endSuggestionCandidates(): readonly { readonly ticketId: string; readonly threadId: string; readonly trigger: TriggerRecord }[] {
    const suggested = new Set(this.attentionStore().listAttentions()
      .filter(record => record.kind === 'suggest-end')
      .map(record => record.ticketId))
    const candidates: { readonly ticketId: string; readonly threadId: string; readonly trigger: TriggerRecord }[] = []
    for (const ticket of this.ctx.dshManagerBoard.evalStore().listTickets()) {
      if (ticket.state === 'ended' || ticket.threadId === '' || suggested.has(ticket.id)) continue
      const trigger = this.ctx.dshManagerSources.threadTriggers(ticket.threadId)
        .find(record => externalObjectEnded(record.payload) && !this.handledEndTriggers.has(`${ticket.id}:${record.id}`))
      if (trigger !== undefined) candidates.push({ ticketId: ticket.id, threadId: ticket.threadId, trigger })
    }
    return candidates
  }

  /** Drive one end-suggestion turn for one candidate ticket in an isolated session. */
  private async driveEndSuggestion(candidate: { readonly ticketId: string; readonly threadId: string; readonly trigger: TriggerRecord }): Promise<void> {
    const promptBody = buildStewardEndSuggestionPrompt({
      ticketId: candidate.ticketId,
      triggerDetails: [
        `Trigger: [${candidate.trigger.externalKey}] ${describePayload(candidate.trigger.payload) ?? candidate.trigger.externalKey} — ${candidate.trigger.url}`,
      ],
    })
    const { text: promptText, promptId } = this.recordStewardPrompt('steward.end-suggestion', promptBody)
    this.note('eval-decision', `suggest-end · ${candidate.ticketId}`, promptId)
    let recorded = false
    const markRecorded = (): void => { recorded = true }
    await this.runStewardTurn(
      'steward.end-suggestion',
      candidate.ticketId,
      agentCtx => {
        agentCtx.tools.register(this.suggestEndTool(candidate.ticketId, markRecorded))
        agentCtx.tools.register(this.keepOpenTool(markRecorded))
      },
      promptText,
      () => recorded,
    )
    this.handledEndTriggers.add(`${candidate.ticketId}:${candidate.trigger.id}`)
  }

  /** The tool an end-suggestion turn mounts for suggesting a ticket's close. */
  private suggestEndTool(authoritativeTicketId: string, onRecorded: () => void = () => {}) {
    const self = this
    return defineTool({
      name: 'suggest_end',
      description: 'Suggest closing a live ticket because the external object behind it has ended; only the user\'s confirmation ends the ticket.',
      parameters: {
        ticketId: { type: 'string', required: true, description: 'The ticket to suggest closing.' },
        reason: { type: 'string', required: true, description: 'The external evidence that says the ticket is done.' },
      },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { suggested: { type: 'boolean' }, attentionId: { type: 'string' } } },
        render: (_args, value) => [{ type: 'text', text: `suggested: ${String(value.suggested)}` }],
      },
      async execute(args, _exec) {
        const ticketId = authoritativeTicketId !== '' ? authoritativeTicketId : args.ticketId
        const attention = await askAttention(self.attentionStore(), {
          ticketId,
          dispatchId: 'steward',
          kind: 'suggest-end',
          question: `the external object behind ticket ${ticketId} has ended; suggest closing it`,
          details: args.reason,
        }, Date.now())
        await self.publish(attention)
        onRecorded()
        return { suggested: true, attentionId: attention.id }
      },
    })
  }

  /** The tool an end-suggestion turn mounts for keeping a suggested ticket open. */
  private keepOpenTool(onRecorded: () => void = () => {}) {
    return defineTool({
      name: 'keep_open',
      description: 'Keep a ticket open despite the external object behind it having ended; the user\'s attention is not needed.',
      parameters: {
        ticketId: { type: 'string', required: true, description: 'The ticket to keep open.' },
        reason: { type: 'string', required: true, description: 'Why the ticket still needs work.' },
      },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { kept: { type: 'boolean' } } },
        render: (_args, value) => [{ type: 'text', text: `kept open: ${String(value.kept)}` }],
      },
      async execute(_args, _exec) {
        onRecorded()
        return { kept: true }
      },
    })
  }

  /** The tool Steward turns mount for proposing a Policy change; the Steward cannot write Policy directly. */
  private proposePolicyTool() {
    const self = this
    return defineTool({
      name: 'propose_policy',
      description: 'Propose a Policy change for the user\'s confirmation: record a long-term preference or an explicit rejection, or relax an approval category. You cannot write the Policy directly — only this proposal path.',
      parameters: {
        change: { type: 'string', required: true, enum: ['add-preference', 'add-rejection', 'relax-approval'], description: 'The proposed change.' },
        statement: { type: 'string', required: true, description: 'The decision record\'s statement, or the approval category to relax.' },
        rationale: { type: 'string', required: true, description: 'Which exchange revealed this, so the user can judge the proposal.' },
      },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { proposed: { type: 'boolean' }, attentionId: { type: 'string' } } },
        render: (_args, value) => [{ type: 'text', text: `proposed: ${String(value.proposed)}` }],
      },
      async execute(args, _exec) {
        const attention = await askAttention(self.attentionStore(), {
          ticketId: '',
          dispatchId: 'steward',
          kind: 'policy',
          question: `policy change proposed: ${args.change} — ${args.statement}`,
          details: args.rationale,
          action: {
            category: 'policy-change',
            tool: 'propose_policy',
            payload: { change: args.change as PolicyProposalChange, statement: args.statement, rationale: args.rationale },
          },
        }, Date.now())
        await self.publish(attention)
        return { proposed: true, attentionId: attention.id }
      },
    })
  }

  /** The tool a review turn mounts for proposing follow-up tickets. */
  private followUpTool(
    onRecorded: (intent: { readonly parentTicketId: string; readonly title: string; readonly scope: string; readonly rationale: string }) => void,
  ) {
    return defineTool({
      name: 'record_followup',
      description: 'Propose a follow-up ticket on the reviewed thread; its mandate scope may only narrow the parent mandate.',
      parameters: {
        parentTicketId: { type: 'string', required: true, description: 'The ticket this follow-up follows up.' },
        title: { type: 'string', required: true, description: 'The follow-up ticket\'s title.' },
        scope: { type: 'string', required: true, description: 'The proposed mandate scope; it must stay inside the parent mandate\'s scope, or the user must approve the widening first.' },
        rationale: { type: 'string', required: true, description: 'Why this next step belongs on this thread.' },
      },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { recorded: { type: 'boolean' } } },
        render: (_args, value) => [{ type: 'text', text: `recorded: ${String(value.recorded)}` }],
      },
      async execute(args, _exec) {
        onRecorded({
          parentTicketId: args.parentTicketId,
          title: args.title,
          scope: args.scope,
          rationale: args.rationale,
        })
        return { recorded: true }
      },
    })
  }

}
