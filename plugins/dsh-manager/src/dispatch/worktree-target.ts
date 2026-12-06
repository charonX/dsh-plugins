import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import type { TicketRecord } from '../board-domain.ts'
import { worktreeBranchFor, worktreePathFor } from './worktree.ts'

export interface TicketTargetText {
  readonly title: string
  readonly mandateScope?: string | undefined
  readonly acceptanceCriteria?: string | undefined
}

const MAX_ANCESTOR_HOPS = 4

const NAMED_REPO_PATTERN = /(?:^|[\s`'"(（【[])((?:repos|references)\/[A-Za-z0-9._-]+)/g

export type TargetRepoDetection =
  | { readonly kind: 'named'; readonly relativePath: string; readonly repoRoot: string }
  | { readonly kind: 'missing'; readonly relativePath: string; readonly triedPaths: readonly string[] }
  | { readonly kind: 'none' }

export function namedRepoTargetOf(text: TicketTargetText): string | undefined {
  const haystack = [text.title, text.mandateScope ?? '', text.acceptanceCriteria ?? ''].join('\n')
  const matches: string[] = []
  for (const match of haystack.matchAll(NAMED_REPO_PATTERN)) {
    const candidate = match[1]!.replace(/[.,;:]$/, '')
    if (!matches.includes(candidate)) matches.push(candidate)
  }
  return matches[0]
}

function isGitRepo(path: string): boolean {
  return existsSync(join(path, '.git'))
}

function resolveNamedRepo(relativePath: string, basePaths: readonly string[]): string | undefined {
  const tried = new Set<string>()
  for (const base of basePaths) {
    let cursor = resolve(base)
    for (let hop = 0; hop <= MAX_ANCESTOR_HOPS; hop += 1) {
      const candidate = join(cursor, relativePath)
      if (!tried.has(candidate)) {
        tried.add(candidate)
        if (isGitRepo(candidate)) return candidate
      }
      const parent = dirname(cursor)
      if (parent === cursor) break
      cursor = parent
    }
  }
  return undefined
}

/**
 * Detect the repo the ticket talks about. `named` carries a resolved git root,
 * `missing` means the ticket names a checkout that does not exist (the caller
 * must refuse the dispatch), `none` means the text names no sub-repo at all.
 */
export function detectTicketTargetRepo(
  text: TicketTargetText,
  basePaths: readonly (string | undefined)[],
): TargetRepoDetection {
  const relativePath = namedRepoTargetOf(text)
  if (relativePath === undefined) return { kind: 'none' }
  const bases = basePaths.filter((base): base is string => base !== undefined && base !== '')
  const repoRoot = resolveNamedRepo(relativePath, bases)
  if (repoRoot !== undefined) return { kind: 'named', relativePath, repoRoot }
  return {
    kind: 'missing',
    relativePath,
    triedPaths: bases.map(base => resolve(base, relativePath)),
  }
}

/** Precedence when the plan root, the workspace root, and the ticket text disagree. */
export interface RepoRootDecision {
  readonly repoRoot: string | undefined
  readonly targetRepoError?: string
  readonly corrected: boolean
}

/**
 * Choose the repo root for one dispatch.
 *
 * Precedence: a `repos/<name>` target named by the ticket (it is the only root
 * that can commit that code) > the Steward's plan root > the mapped workspace
 * root. A named target that does not resolve is an error, because falling back
 * to the aggregate workspace silently produces an uncommittable worktree.
 */
export function decideRepoRoot(input: {
  readonly detection: TargetRepoDetection
  readonly planRepoRoot?: string | undefined
  readonly mappedRoot?: string | undefined
}): RepoRootDecision {
  const plan = input.planRepoRoot?.trim() === '' ? undefined : input.planRepoRoot?.trim()
  if (input.detection.kind === 'named') {
    return {
      repoRoot: input.detection.repoRoot,
      corrected: plan !== undefined && resolve(plan) !== resolve(input.detection.repoRoot),
    }
  }
  if (input.detection.kind === 'missing') {
    if (plan !== undefined && isGitRepo(plan)) return { repoRoot: plan, corrected: false }
    return {
      repoRoot: plan ?? input.mappedRoot,
      corrected: false,
      targetRepoError: `ticket names ${input.detection.relativePath} but no git repository was found there (tried: ${input.detection.triedPaths.join(', ')})`,
    }
  }
  return { repoRoot: plan ?? input.mappedRoot, corrected: false }
}

export interface ResolvedTicketWorktreeSpec {
  readonly rootTicketId: string
  readonly mode: 'worktree' | 'in-place' | 'none'
  readonly repoRoot?: string
  readonly baseBranch: string
  readonly branch: string
  readonly path?: string
  readonly mergeTarget?: string
  readonly targetRepoError?: string
}

export function resolveTicketWorktreeSpec(
  ticket: TicketRecord,
  options: {
    readonly rootTicket?: TicketRecord | undefined
    readonly mappedRoot?: string | undefined
    readonly fallbackRepoRoot?: string | undefined
  } = {},
): ResolvedTicketWorktreeSpec {
  const root = options.rootTicket
  const rootTicketId = root?.id ?? ticket.id
  const plan = ticket.worktree ?? root?.worktree
  const mappedRoot = options.mappedRoot ?? options.fallbackRepoRoot
  const detection = detectTicketTargetRepo(
    { title: ticket.title, mandateScope: ticket.mandate?.scope, acceptanceCriteria: ticket.acceptanceCriteria },
    [mappedRoot, options.fallbackRepoRoot],
  )
  const decision = decideRepoRoot({ detection, planRepoRoot: plan?.repoRoot, mappedRoot })
  const repoRoot = decision.repoRoot
  const hasGitRepo = repoRoot !== undefined && existsSync(join(repoRoot, '.git'))
  let mode: 'worktree' | 'in-place' | 'none'
  if (ticket.workspaceMode === 'none') {
    mode = 'none'
  } else if (ticket.workspaceMode === 'in-place') {
    mode = 'in-place'
  } else if (plan?.mode !== undefined) {
    mode = plan.mode
  } else if (ticket.workspaceMode === 'worktree') {
    mode = hasGitRepo ? 'worktree' : 'in-place'
  } else {
    mode = hasGitRepo ? 'worktree' : (repoRoot !== undefined ? 'in-place' : 'none')
  }
  if (mode === 'worktree' && !hasGitRepo) {
    mode = repoRoot !== undefined ? 'in-place' : 'none'
  }
  const branch = worktreeBranchFor(rootTicketId, plan?.branch)
  const baseBranch = plan?.baseBranch?.trim() || 'main'
  const plannedPath = plan?.path !== undefined && plan.path.trim() !== '' ? plan.path.trim() : undefined
  const plannedPathInsideRoot = plannedPath !== undefined && repoRoot !== undefined
    && resolve(plannedPath).startsWith(`${resolve(repoRoot)}/`)
  const path = plannedPathInsideRoot
    ? plannedPath
    : (repoRoot === undefined ? undefined : worktreePathFor(repoRoot, rootTicketId, { branch: plan?.branch }))
  const mergeTarget = plan?.mergeTarget?.trim() || undefined
  return {
    rootTicketId,
    mode,
    ...(repoRoot === undefined ? {} : { repoRoot }),
    baseBranch,
    branch,
    ...(path === undefined ? {} : { path }),
    ...(mergeTarget === undefined ? {} : { mergeTarget }),
    ...(decision.targetRepoError === undefined ? {} : { targetRepoError: decision.targetRepoError }),
  }
}
