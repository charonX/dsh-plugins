import { access, readFile, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

const MAX_ANCESTOR_DEPTH = 6
const CONTRACT_CANDIDATE_ROOTS = [
  'skills/do',
  '.dsh/skills/do',
  '.agents/skills/do',
  '.claude/skills/do',
] as const

export interface ResolvedOwnerContracts {
  readonly ownerText: string
  readonly ownerPath: string
  readonly ownerSource: 'workspace' | 'builtin'
  readonly workerPath: string
  readonly workerSource: 'workspace' | 'builtin'
}

export interface VerdictGateResult {
  readonly ok: boolean
  readonly reason?: string
}

async function existsFile(filePath: string): Promise<boolean> {
  try {
    await access(filePath)
    return true
  } catch {
    return false
  }
}

async function resolveBuiltinContractsDir(): Promise<string | undefined> {
  const candidates = [
    join(import.meta.dirname, '../../contracts'),
    join(import.meta.dirname, '../contracts'),
  ]
  for (const dir of candidates) {
    try {
      if ((await stat(dir)).isDirectory()) return dir
    } catch {
    }
  }
  return undefined
}

async function findWorkspaceContractFile(cwd: string, fileName: string): Promise<string | undefined> {
  let cursor = resolve(cwd)
  for (let depth = 0; depth <= MAX_ANCESTOR_DEPTH; depth += 1) {
    for (const root of CONTRACT_CANDIDATE_ROOTS) {
      const candidate = join(cursor, root, fileName)
      if (await existsFile(candidate)) return candidate
    }
    const parent = dirname(cursor)
    if (parent === cursor) break
    cursor = parent
  }
  return undefined
}

/**
 * Load `owner.md` and locate `worker.md` with workspace precedence (`skills/do/*`),
 * falling back to plugin-bundled `contracts/*` so rules live in files rather than code.
 */
export async function resolveOwnerContracts(
  cwd: string,
  options?: { readonly builtinDir?: string },
): Promise<ResolvedOwnerContracts> {
  const builtinDir = options?.builtinDir ?? await resolveBuiltinContractsDir()
  const wsOwner = await findWorkspaceContractFile(cwd, 'owner.md')
  const wsWorker = await findWorkspaceContractFile(cwd, 'worker.md')

  const builtinOwner = builtinDir === undefined ? '' : join(builtinDir, 'owner.md')
  const builtinWorker = builtinDir === undefined ? '' : join(builtinDir, 'worker.md')

  let ownerPath = wsOwner ?? ''
  let ownerSource: 'workspace' | 'builtin' = wsOwner !== undefined ? 'workspace' : 'builtin'
  if (ownerPath === '' && builtinOwner !== '' && await existsFile(builtinOwner)) {
    ownerPath = builtinOwner
    ownerSource = 'builtin'
  }
  const ownerText = ownerPath === '' ? '' : (await readFile(ownerPath, 'utf8')).trim()

  let workerPath = wsWorker ?? ''
  let workerSource: 'workspace' | 'builtin' = wsWorker !== undefined ? 'workspace' : 'builtin'
  if (workerPath === '' && builtinWorker !== '' && await existsFile(builtinWorker)) {
    workerPath = builtinWorker
    workerSource = 'builtin'
  }

  return { ownerText, ownerPath, ownerSource, workerPath, workerSource }
}

/**
 * Enforce the minimal `verdict.md` gate before `finish_ticket` closes or asks
 * acceptance on code-delivery flows. Non-code flows opt out via `requiresVerdict: false`.
 */
export async function checkOwnerVerdictGate(input: {
  readonly scratchDir: string
  readonly requiresVerdict?: boolean | undefined
}): Promise<VerdictGateResult> {
  if (input.requiresVerdict === false) return { ok: true }
  const verdictPath = join(input.scratchDir, 'verdict.md')
  let raw: string
  try {
    raw = await readFile(verdictPath, 'utf8')
  } catch {
    return {
      ok: false,
      reason: `缺少独立验收报告 ${verdictPath}（代码类工单须先由独立 verifier 实跑并写入 VERDICT: PASS 或 PASS+NOTES）`,
    }
  }
  const firstLine = raw.split(/\r?\n/).map(line => line.trim()).find(line => line !== '')
  if (firstLine === undefined) {
    return {
      ok: false,
      reason: `${verdictPath} 为空（首行须为 VERDICT: PASS 或 PASS+NOTES）`,
    }
  }
  if (/^(?:VERDICT:\s*)?PASS(?:\+NOTES)?(?:\b|$)/i.test(firstLine)) {
    return { ok: true }
  }
  return {
    ok: false,
    reason: `独立验收未通过（${verdictPath} 首行为 "${firstLine}"，需为 VERDICT: PASS 或 PASS+NOTES）`,
  }
}
