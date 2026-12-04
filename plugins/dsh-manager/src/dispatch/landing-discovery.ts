import { existsSync, realpathSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { discoverWorkspaceSkills, type DiscoveredSkill } from './workspace-skills.ts'
import { runGit } from './worktree.ts'

const MAX_DOC_EXCERPT_CHARS = 2400
const CANDIDATE_DOC_NAMES = ['AGENTS.md', 'CLAUDE.md', 'docs/verify/README.md'] as const
const DEFAULT_BASE_BRANCH_CANDIDATES = ['main', 'master', 'test', 'develop'] as const
const PR_SKILL_PATTERN = /\b(pr|mr|pull|merge|ship|land|release|gitflow)\b/i
const DOC_LANDING_HINT_PATTERN = /\b(pr|mr|pull\s+request|merge\s+request|gitflow|merge\s+to\s+main|glab|gh\s+pr|ship-pr|cherry-pick)\b/i

export interface DiscoveredDoc {
  readonly path: string
  readonly scope: 'repo' | 'ancestor'
  readonly excerpt: string
  readonly mentionsLandingWorkflow: boolean
}

export type RemoteForgeKind = 'github' | 'gitlab' | 'unknown' | 'none'

export type LandingFallbackMode = 'manual' | 'local-merge' | 'remote-pr' | 'remote-mr'

export interface ProjectLandingFacts {
  readonly repoRoot: string
  readonly currentBranch?: string
  readonly upstreamBranch?: string
  readonly originUrl?: string
  readonly forge: RemoteForgeKind
  readonly existingBaseBranches: readonly string[]
  readonly defaultBaseBranch?: string
  readonly docs: readonly DiscoveredDoc[]
  readonly deliverySkills: readonly DiscoveredSkill[]
  readonly hasExplicitLandingPolicy: boolean
  readonly recommendedFallback: LandingFallbackMode
}

function classifyForge(originUrl: string | undefined): RemoteForgeKind {
  if (originUrl === undefined || originUrl.trim() === '') return 'none'
  const lower = originUrl.toLowerCase()
  if (lower.includes('github.com') || lower.includes('github.')) return 'github'
  if (lower.includes('gitlab')) return 'gitlab'
  return 'unknown'
}

function ancestorDirs(startDir: string, maxDepth = 4): string[] {
  const dirs: string[] = []
  let current = resolve(startDir)
  for (let i = 0; i <= maxDepth; i++) {
    dirs.push(current)
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  return dirs
}

function realpathOrSelf(filePath: string): string {
  try {
    return realpathSync(filePath)
  } catch {
    return filePath
  }
}

async function readDocExcerpts(repoRoot: string): Promise<DiscoveredDoc[]> {
  const docs: DiscoveredDoc[] = []
  const seen = new Set<string>()
  const dirs = ancestorDirs(repoRoot, 4)

  for (let idx = 0; idx < dirs.length; idx++) {
    const dir = dirs[idx]!
    const scope: 'repo' | 'ancestor' = idx === 0 ? 'repo' : 'ancestor'
    if (scope === 'ancestor' && !existsSync(join(dir, 'AGENTS.md')) && !existsSync(join(dir, 'CLAUDE.md'))) {
      continue
    }
    for (const rel of CANDIDATE_DOC_NAMES) {
      if (scope === 'ancestor' && rel === 'docs/verify/README.md') continue
      const fullPath = join(dir, rel)
      if (!existsSync(fullPath)) continue
      const identity = realpathOrSelf(fullPath)
      if (seen.has(identity)) continue
      seen.add(identity)
      try {
        const raw = await readFile(fullPath, 'utf8')
        const trimmed = raw.trim()
        if (trimmed === '') continue
        const excerpt = trimmed.length > MAX_DOC_EXCERPT_CHARS
          ? `${trimmed.slice(0, MAX_DOC_EXCERPT_CHARS)}\n…(truncated)`
          : trimmed
        docs.push({
          path: fullPath,
          scope,
          excerpt,
          mentionsLandingWorkflow: DOC_LANDING_HINT_PATTERN.test(trimmed),
        })
      } catch {
      }
    }
  }
  return docs
}

function chooseDefaultBaseBranch(
  originHead: string | undefined,
  existingBranches: readonly string[],
): string | undefined {
  if (originHead !== undefined && originHead !== '') {
    const stripped = originHead.replace(/^origin\//, '')
    if (stripped !== '' && existingBranches.includes(stripped)) return stripped
    return stripped
  }
  return existingBranches[0]
}

export function recommendLandingFallback(facts: {
  readonly forge: RemoteForgeKind
  readonly hasExplicitLandingPolicy: boolean
  readonly defaultBaseBranch?: string
}): LandingFallbackMode {
  if (!facts.hasExplicitLandingPolicy) return 'manual'
  if (facts.forge === 'gitlab') return 'remote-mr'
  if (facts.forge === 'github') return 'remote-pr'
  if (facts.forge === 'none' && facts.defaultBaseBranch !== undefined) return 'local-merge'
  return 'manual'
}

export async function discoverProjectLandingFacts(
  subprocess: SubprocessRuntime,
  cwd: string,
): Promise<ProjectLandingFacts> {
  const topLevel = await runGit(subprocess, 'git', ['rev-parse', '--show-toplevel'], cwd)
  const repoRoot = topLevel.exitCode === 0 && topLevel.stdout.trim() !== ''
    ? topLevel.stdout.trim()
    : resolve(cwd)

  const [docs, skills] = await Promise.all([
    readDocExcerpts(repoRoot),
    discoverWorkspaceSkills(repoRoot),
  ])

  const deliverySkills = skills.filter(skill =>
    PR_SKILL_PATTERN.test(skill.name) || PR_SKILL_PATTERN.test(skill.description))

  let currentBranch: string | undefined
  let upstreamBranch: string | undefined
  let originUrl: string | undefined
  let originHead: string | undefined
  const existingBaseBranches: string[] = []

  if (topLevel.exitCode === 0) {
    const [branchRes, upstreamRes, remoteRes, originHeadRes, ...branchChecks] = await Promise.all([
      runGit(subprocess, 'git', ['symbolic-ref', '--short', 'HEAD'], repoRoot),
      runGit(subprocess, 'git', ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], repoRoot),
      runGit(subprocess, 'git', ['remote', 'get-url', 'origin'], repoRoot),
      runGit(subprocess, 'git', ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], repoRoot),
      ...DEFAULT_BASE_BRANCH_CANDIDATES.map(name =>
        runGit(subprocess, 'git', ['show-ref', '--verify', '--quiet', `refs/heads/${name}`], repoRoot)
          .then(res => ({ name, ok: res.exitCode === 0 }))),
    ])
    if (branchRes.exitCode === 0 && branchRes.stdout.trim() !== '') currentBranch = branchRes.stdout.trim()
    if (upstreamRes.exitCode === 0 && upstreamRes.stdout.trim() !== '') upstreamBranch = upstreamRes.stdout.trim()
    if (remoteRes.exitCode === 0 && remoteRes.stdout.trim() !== '') originUrl = remoteRes.stdout.trim()
    if (originHeadRes.exitCode === 0 && originHeadRes.stdout.trim() !== '') originHead = originHeadRes.stdout.trim()
    for (const check of branchChecks) {
      if (check.ok) existingBaseBranches.push(check.name)
    }
  }

  const forge = classifyForge(originUrl)
  const repoDocExplicit = docs.some(doc => doc.scope === 'repo' && doc.mentionsLandingWorkflow)
  const hasExplicitLandingPolicy = repoDocExplicit || deliverySkills.length > 0
  const defaultBaseBranch = chooseDefaultBaseBranch(originHead, existingBaseBranches)

  const recommendedFallback = recommendLandingFallback({
    forge,
    hasExplicitLandingPolicy,
    ...(defaultBaseBranch === undefined ? {} : { defaultBaseBranch }),
  })

  return {
    repoRoot,
    ...(currentBranch === undefined ? {} : { currentBranch }),
    ...(upstreamBranch === undefined ? {} : { upstreamBranch }),
    ...(originUrl === undefined ? {} : { originUrl }),
    forge,
    existingBaseBranches,
    ...(defaultBaseBranch === undefined ? {} : { defaultBaseBranch }),
    docs,
    deliverySkills,
    hasExplicitLandingPolicy,
    recommendedFallback,
  }
}

/**
 * Format the probed landing facts for landing/review steps. Repository docs are
 * deliberately NOT inlined: the agent reads `AGENTS.md` itself, and duplicating
 * its body (plus the `CLAUDE.md` symlink and ancestor copies) dominated the
 * dispatch prompt. Only the machine-readable landing facts stay here.
 */
export function formatLandingDiscoveryPromptLines(facts: ProjectLandingFacts): string[] {
  const lines: string[] = [
    'Project landing discovery (probed live — follow repo rules first; if ambiguous, keep the change verified on the current branch and ask a human):',
    `- repoRoot: ${facts.repoRoot}`,
    `- currentBranch: ${facts.currentBranch ?? '(unknown/non-git)'}${facts.upstreamBranch === undefined ? '' : ` | upstream: ${facts.upstreamBranch}`}`,
    `- originRemote: ${facts.originUrl ?? '(none)'} (forge: ${facts.forge})`,
    `- baseBranchCandidates: ${facts.existingBaseBranches.length > 0 ? facts.existingBaseBranches.join(', ') : '(none)'}${facts.defaultBaseBranch === undefined ? '' : ` (default: ${facts.defaultBaseBranch})`}`,
    `- safeFallbackMode: ${facts.recommendedFallback} (explicitPolicy=${String(facts.hasExplicitLandingPolicy)})`,
  ]
  if (facts.deliverySkills.length > 0) {
    lines.push('Discovered project/workspace delivery & PR skills (prefer project-local skill over generic defaults):')
    for (const skill of facts.deliverySkills) {
      lines.push(`  - /${skill.name} (${skill.path}): ${skill.description}`)
    }
  }
  return lines
}
