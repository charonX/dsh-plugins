import type { Context } from '@deepseek-ai/cordis'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { approvalQuestion, categorizeTool, requiresApproval, type ActionCategory } from '../approval/approval-policy.ts'
import { askAttention, type AttentionRecord, type AttentionStorePort } from '../attention/attention-core.ts'
import type { TicketRecord } from '../board-domain.ts'
import { checkBranchRebaseStatus, createMrOrPr, localMergeBranch, pushBranch } from '../dispatch/landing-ops.ts'
import type { ResolvedTicketWorktreeSpec } from '../dispatch/worktree-target.ts'

export interface OwnerChannelPort {
  execute(
    action: 'post_mr_comment' | 'set_jira_status',
    connectionId: string,
    payload: Record<string, unknown>,
  ): Promise<{ readonly ok: boolean; readonly detail: string }>
}

export interface OwnerLandingContext {
  readonly ticket: TicketRecord
  readonly cwd: string
  readonly spec: ResolvedTicketWorktreeSpec
  readonly subprocess: SubprocessRuntime | undefined
  readonly channel: OwnerChannelPort | undefined
  readonly attentionStore: () => AttentionStorePort
  readonly notify: (attention: AttentionRecord) => Promise<void>
  readonly parkedApprovals: Map<string, (answer: string) => void>
  readonly parkedApprovalTickets?: Map<string, string>
}

export function installOwnerApprovalGate(agentCtx: Context, host: OwnerLandingContext): void {
  agentCtx.on('tools/pre-execute', async (exec, next) => {
    const category = categorizeTool(exec.name)
    if (category === undefined || !requiresApproval(category)) return await next()
    const payload = typeof exec.arguments === 'object' && exec.arguments !== null
      ? exec.arguments as Record<string, unknown>
      : undefined
    const decision = await waitForOwnerApproval(host, category, exec.name, payload, exec.signal)
    if (decision.kind === 'allow') return await next()
    return decision
  })
}

async function waitForOwnerApproval(
  host: OwnerLandingContext,
  category: ActionCategory,
  toolName: string,
  payload: Record<string, unknown> | undefined,
  signal?: AbortSignal,
): Promise<{ readonly kind: 'allow' } | { readonly kind: 'deny'; readonly reason: string }> {
  const attention = await askAttention(host.attentionStore(), {
    ticketId: host.ticket.id,
    dispatchId: '',
    kind: 'approval',
    question: approvalQuestion(category, toolName, payload),
    action: { category, tool: toolName, payload: payload ?? {} },
  }, Date.now())
  await host.notify(attention)
  try {
    const answer = await new Promise<string>((resolve) => {
      host.parkedApprovals.set(attention.id, resolve)
      if (signal !== undefined) {
        signal.addEventListener('abort', () => resolve('rejected'), { once: true })
      }
    })
    const opinion = answer.replace(/^rejected:\s*/, '')
    return answer.startsWith('approved')
      ? { kind: 'allow' }
      : { kind: 'deny', reason: opinion === '' ? 'the user rejected this action' : `the user rejected this action: ${opinion}` }
  } finally {
    host.parkedApprovals.delete(attention.id)
    host.parkedApprovalTickets?.delete(attention.id)
  }
}

export function registerOwnerLandingTools(agentCtx: Context, host: OwnerLandingContext): void {
  const { ticket, cwd, spec, subprocess, channel } = host
  if (subprocess !== undefined) {
    agentCtx.tools.register(checkBranchRebaseTool(subprocess, cwd))
    if (spec.repoRoot !== undefined) {
      agentCtx.tools.register(localMergeBranchTool(subprocess, ticket, cwd, spec))
    }
    agentCtx.tools.register(pushBranchTool(subprocess, cwd, ticket.projectId))
    agentCtx.tools.register(createMrOrPrTool(subprocess, cwd))
  }
  if (channel !== undefined) {
    agentCtx.tools.register(commentTool(channel))
    agentCtx.tools.register(jiraStatusTool(channel))
  }
}

function checkBranchRebaseTool(subprocess: SubprocessRuntime, cwd: string) {
  return defineTool({
    name: 'check_branch_rebase',
    description: 'Non-destructively inspect ahead/behind counts and dry-run merge/rebase conflict status against targetBranch.',
    parameters: {
      targetBranch: { type: 'string', description: 'Target branch name to compare against (defaults to main).' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          currentBranch: { type: 'string' },
          targetBranch: { type: 'string' },
          cleanWorkingTree: { type: 'boolean' },
          behind: { type: 'number' },
          ahead: { type: 'number' },
          rebaseNeeded: { type: 'boolean' },
          rebaseWouldConflict: { type: 'boolean' },
          conflictFiles: { type: 'array', items: { type: 'string' } },
          error: { type: 'string' },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.ok
          ? `${String(value.currentBranch ?? 'HEAD')} vs ${String(value.targetBranch)}: ahead=${String(value.ahead)}, behind=${String(value.behind)}, conflicts=${String(value.conflictFiles?.length ?? 0)}`
          : `failed: ${String(value.error)}`,
      }],
    },
    async execute(args) {
      const target = typeof args.targetBranch === 'string' && args.targetBranch.trim() !== '' ? args.targetBranch.trim() : 'main'
      const res = await checkBranchRebaseStatus(subprocess, cwd, target)
      return { ...res, conflictFiles: [...res.conflictFiles] }
    },
  })
}

function localMergeBranchTool(subprocess: SubprocessRuntime, ticket: TicketRecord, cwd: string, spec: ResolvedTicketWorktreeSpec) {
  const effectiveRepoRoot = spec.repoRoot!
  return defineTool({
    name: 'local_merge_branch',
    description: 'Rebase the ticket branch onto targetBranch (if configured) and merge locally under a per-project lock; requires Approval.',
    parameters: {
      targetBranch: { type: 'string', required: true, description: 'Target local branch to merge into (e.g. test or the branch specified in repo git-flow).' },
      strategy: { type: 'string', enum: ['rebase-then-ff', 'ff-only', 'merge-commit'], description: 'Merge strategy (default: rebase-then-ff).' },
      removeWorktreeOnSuccess: { type: 'boolean', description: 'Remove the ticket worktree cleanly after a successful merge.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          merged: { type: 'boolean' },
          aborted: { type: 'boolean' },
          targetBranch: { type: 'string' },
          sourceBranch: { type: 'string' },
          commitSha: { type: 'string' },
          conflictFiles: { type: 'array', items: { type: 'string' } },
          worktreeRemoved: { type: 'boolean' },
          error: { type: 'string' },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.merged
          ? `merged ${String(value.sourceBranch)} -> ${String(value.targetBranch)} (${String(value.commitSha ?? '')})`
          : `not merged (aborted=${String(value.aborted)}): ${String(value.error)}`,
      }],
    },
    async execute(args) {
      const requestedTarget = typeof args.targetBranch === 'string' && args.targetBranch.trim() !== ''
        ? args.targetBranch.trim()
        : spec.mergeTarget ?? 'main'
      const res = await localMergeBranch(subprocess, {
        repoRoot: effectiveRepoRoot,
        sourceBranch: spec.branch,
        targetBranch: requestedTarget,
        worktreeCwd: spec.path ?? cwd,
        ...(args.strategy === 'rebase-then-ff' || args.strategy === 'ff-only' || args.strategy === 'merge-commit'
          ? { strategy: args.strategy }
          : {}),
        ...(args.removeWorktreeOnSuccess === true
          ? { removeWorktreeOnSuccess: true, ticketId: spec.rootTicketId, worktreeBranch: spec.branch, ...(spec.path === undefined ? {} : { worktreePath: spec.path }) }
          : {}),
        lockKey: ticket.projectId ?? effectiveRepoRoot,
      })
      return { ...res, conflictFiles: [...res.conflictFiles] }
    },
  })
}

function pushBranchTool(subprocess: SubprocessRuntime, cwd: string, projectId: string | undefined) {
  return defineTool({
    name: 'push_branch',
    description: 'Push the current or specified branch to remote under a per-project lock; requires Approval.',
    parameters: {
      remote: { type: 'string', description: 'Remote name (default: origin).' },
      branch: { type: 'string', description: 'Branch name to push (default: current checked-out branch).' },
      forceWithLease: { type: 'boolean', description: 'Use --force-with-lease after an approved rebase.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          pushed: { type: 'boolean' },
          remote: { type: 'string' },
          branch: { type: 'string' },
          output: { type: 'string' },
          error: { type: 'string' },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.pushed ? `pushed ${String(value.branch)} -> ${String(value.remote)}` : `push failed: ${String(value.error)}`,
      }],
    },
    async execute(args) {
      return await pushBranch(subprocess, {
        cwd,
        ...(typeof args.remote === 'string' && args.remote.trim() !== '' ? { remote: args.remote.trim() } : {}),
        ...(typeof args.branch === 'string' && args.branch.trim() !== '' ? { branch: args.branch.trim() } : {}),
        ...(args.forceWithLease === true ? { forceWithLease: true } : {}),
        ...(projectId === undefined ? {} : { lockKey: projectId }),
      })
    },
  })
}

function createMrOrPrTool(subprocess: SubprocessRuntime, cwd: string) {
  return defineTool({
    name: 'create_mr_or_pr',
    description: 'Create a GitHub PR or GitLab MR via gh/glab CLI; requires Approval.',
    parameters: {
      title: { type: 'string', required: true, description: 'Pull/Merge Request title.' },
      body: { type: 'string', required: true, description: 'Pull/Merge Request description and verification summary.' },
      baseBranch: { type: 'string', description: 'Target/base branch (e.g. main or develop).' },
      headBranch: { type: 'string', description: 'Source/head branch (optional; defaults to current branch).' },
      forge: { type: 'string', enum: ['auto', 'github', 'gitlab'], description: 'Forge CLI override (default: auto-detect from origin).' },
      draft: { type: 'boolean', description: 'Open as a draft PR/MR.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          created: { type: 'boolean' },
          forge: { type: 'string' },
          command: { type: 'string' },
          url: { type: 'string' },
          output: { type: 'string' },
          error: { type: 'string' },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.created ? `created ${String(value.forge)} request: ${String(value.url ?? value.output)}` : `failed: ${String(value.error)}`,
      }],
    },
    async execute(args) {
      return await createMrOrPr(subprocess, {
        cwd,
        title: String(args.title),
        body: String(args.body),
        ...(typeof args.baseBranch === 'string' && args.baseBranch.trim() !== '' ? { baseBranch: args.baseBranch.trim() } : {}),
        ...(typeof args.headBranch === 'string' && args.headBranch.trim() !== '' ? { headBranch: args.headBranch.trim() } : {}),
        ...(args.forge === 'github' || args.forge === 'gitlab' ? { forge: args.forge } : {}),
        ...(args.draft === true ? { draft: true } : {}),
      })
    },
  })
}

function commentTool(channel: OwnerChannelPort) {
  return defineTool({
    name: 'post_mr_comment',
    description: 'Post a comment on a GitLab merge request; requires the user\'s approval before it is sent.',
    parameters: {
      connectionId: { type: 'string', required: true, description: 'The GitLab connection to post through.' },
      projectId: { type: 'number', required: true, description: 'The GitLab project id.' },
      iid: { type: 'number', required: true, description: 'The merge request\'s iid.' },
      body: { type: 'string', required: true, description: 'The comment text, verbatim.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { posted: { type: 'boolean' }, detail: { type: 'string' } } },
      render: (_args, value) => [{ type: 'text', text: `${value.posted ? 'posted' : 'failed'}: ${String(value.detail)}` }],
    },
    async execute(args) {
      const result = await channel.execute('post_mr_comment', args.connectionId, args)
      if (!result.ok) throw new Error(result.detail)
      return { posted: true, detail: result.detail }
    },
  })
}

function jiraStatusTool(channel: OwnerChannelPort) {
  return defineTool({
    name: 'set_jira_status',
    description: 'Transition a Jira issue\'s status; requires the user\'s approval before it is applied.',
    parameters: {
      connectionId: { type: 'string', required: true, description: 'The Jira connection to transition through.' },
      issueKey: { type: 'string', required: true, description: 'The issue key, e.g. PROJ-12.' },
      transitionId: { type: 'string', required: true, description: 'The transition id to apply.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { applied: { type: 'boolean' }, detail: { type: 'string' } } },
      render: (_args, value) => [{ type: 'text', text: `${value.applied ? 'applied' : 'failed'}: ${String(value.detail)}` }],
    },
    async execute(args) {
      const result = await channel.execute('set_jira_status', args.connectionId, args)
      if (!result.ok) throw new Error(result.detail)
      return { applied: true, detail: result.detail }
    },
  })
}
