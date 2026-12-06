#!/usr/bin/env node
/**
 * Mirror-consistency gate for the hand-copied `DETECTED_ENDPOINT_FRAGMENTS`
 * in `plugins/model-studio/src/preset-pick.ts`.
 *
 * The upstream list lives inside `detectCompat()` in the pi-ai install pinned
 * by `pnpm-lock.yaml`. The extraction is scoped to that function body on
 * purpose: pi-ai also matches endpoints outside `detectCompat()` (for example
 * `api.openai.com` in its prompt-cache logic), and a whole-file regex would
 * wrongly fold those in.
 *
 * A missing or unparsable source is a failure, never a skip: this gate needs
 * an installed workspace (`pnpm install --frozen-lockfile`) or an explicit
 * `PI_AI_DIR` override.
 *
 * The extraction is fail-closed: every `.includes(` call inside `detectCompat()`
 * must also match the literal endpoint shape, so an endpoint introduced through
 * a variable, a helper array, or optional chaining fails the gate instead of
 * silently passing as an unmodeled endpoint. It is also baseUrl-token
 * fail-closed: after dropping the standard `const baseUrl = model.baseUrl`
 * declaration, the remaining `baseUrl` tokens must equal the literal matches,
 * so matching via startsWith/indexOf/===, a helper call, or a non-standard
 * declaration fails the gate instead of slipping through.
 */

import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const PRESET_PICK_REL = ['plugins', 'model-studio', 'src', 'preset-pick.ts']
const UPSTREAM_SOURCE_REL = ['dist', 'api', 'openai-completions.js']
const DETECT_COMPAT_SIGNATURE = 'function detectCompat('
const FRAGMENT_RE = /baseUrl(?:\.toLowerCase\(\))?\.includes\(\s*(["'])([^"']+)\1\s*\)/g
const DECLARED_ANCHOR = 'const DETECTED_ENDPOINT_FRAGMENTS'
const DECISION_POINT_FRAGMENT = 'api.openai.com'

function skipQuoted(source, start) {
  const quote = source[start]
  for (let i = start + 1; i < source.length; i += 1) {
    if (source[i] === '\\') {
      i += 1
    } else if (source[i] === quote) {
      return i
    }
  }
  return source.length
}

/**
 * Extract the brace-balanced body of the declaration that starts at `start`.
 * Strings and comments are skipped so braces inside them cannot unbalance the
 * scan. Returns null when the declaration or its body is missing.
 */
function balancedBodyAt(source, start) {
  const open = source.indexOf('{', start)
  if (open === -1) return null
  let depth = 0
  for (let i = open; i < source.length; i += 1) {
    const ch = source[i]
    if (ch === '"' || ch === "'" || ch === '`') {
      i = skipQuoted(source, i)
      continue
    }
    if (ch === '/' && source[i + 1] === '/') {
      const newline = source.indexOf('\n', i)
      i = newline === -1 ? source.length : newline
      continue
    }
    if (ch === '/' && source[i + 1] === '*') {
      const close = source.indexOf('*/', i + 2)
      i = close === -1 ? source.length : close + 1
      continue
    }
    if (ch === '{') {
      depth += 1
    } else if (ch === '}') {
      depth -= 1
      if (depth === 0) return source.slice(open + 1, i)
    }
  }
  return null
}

export function extractDetectCompatFragments(sourceText) {
  const source = String(sourceText)
  const start = source.indexOf(DETECT_COMPAT_SIGNATURE)
  if (start === -1) {
    throw new Error(
      'Could not locate `function detectCompat(` in the pi-ai source. Upstream may have renamed or reshaped it — update the extraction rule here.',
    )
  }
  const body = balancedBodyAt(source, start + DETECT_COMPAT_SIGNATURE.length)
  if (body === null) {
    throw new Error(
      'Could not isolate the detectCompat() function body in the pi-ai source. Upstream may have reshaped it — update the extraction rule here.',
    )
  }

  const matches = [...body.matchAll(FRAGMENT_RE)]
  const includesCalls = (body.match(/\.includes\s*\(/g) ?? []).length
  if (includesCalls !== matches.length) {
    throw new Error(
      `detectCompat() contains ${includesCalls} .includes() call(s) but only ${matches.length} matched a baseUrl string-literal endpoint. These non-literal forms (variables, helper arrays, optional chaining) cannot be mirrored automatically — update the extraction rule or review the upstream by hand.`,
    )
  }

  const withoutDeclaration = body.replace(/const\s+baseUrl\s*=\s*model\.baseUrl\s*(?:;|\n|$)/gm, '')
  const residualBaseUrls = (withoutDeclaration.match(/\bbaseUrl\b/g) ?? []).length
  if (residualBaseUrls !== matches.length) {
    throw new Error(
      `detectCompat() still references baseUrl ${residualBaseUrls} time(s) in the function body beyond the ${matches.length} matched string-literal endpoint(s). Matching via startsWith/indexOf/===, a helper call, optional chaining, or a non-standard baseUrl declaration cannot be mirrored automatically — update the extraction rule or review the upstream by hand.`,
    )
  }

  const fragments = new Set()
  for (const match of matches) {
    const fragment = match[2]
    if (fragment) fragments.add(fragment)
  }
  if (fragments.size === 0) {
    throw new Error(
      'Extracted 0 endpoint fragments from detectCompat() in the pi-ai source. Upstream may have changed shape — update the extraction rule here.',
    )
  }
  return [...fragments].sort()
}

export function extractDeclaredFragments(sourceText) {
  const source = String(sourceText)
  const anchor = source.indexOf(DECLARED_ANCHOR)
  if (anchor === -1) {
    throw new Error(
      `Could not find \`${DECLARED_ANCHOR}\` in preset-pick.ts. The constant may have been renamed — update the extraction rule here.`,
    )
  }
  const assignment = source.indexOf('= [', anchor)
  if (assignment === -1) {
    throw new Error(
      `Could not find the \`= [\` array literal for ${DECLARED_ANCHOR} — update the extraction rule here.`,
    )
  }

  let depth = 0
  for (let i = assignment + 2; i < source.length; i += 1) {
    const ch = source[i]
    if (ch === '"' || ch === "'" || ch === '`') {
      i = skipQuoted(source, i)
      continue
    }
    if (ch === '[') {
      depth += 1
    } else if (ch === ']') {
      depth -= 1
      if (depth === 0) {
        const literal = source.slice(assignment + 3, i)
        const fragments = new Set()
        for (const match of literal.matchAll(/["']([^"']+)["']/g)) {
          const fragment = match[1]
          if (fragment) fragments.add(fragment)
        }
        if (fragments.size === 0) {
          throw new Error(
            `DETECTED_ENDPOINT_FRAGMENTS in preset-pick.ts contains 0 fragments — the constant must list the pi-ai endpoints.`,
          )
        }
        return [...fragments].sort()
      }
    }
  }
  throw new Error(`Could not find the closing \`]\` of ${DECLARED_ANCHOR} — update the extraction rule here.`)
}

export function compareMirror(declared, upstream) {
  const local = new Set(declared)
  const remote = new Set(upstream)
  const onlyUpstream = [...remote].filter((fragment) => !local.has(fragment)).sort()
  const onlyLocal = [...local].filter((fragment) => !remote.has(fragment)).sort()
  return { ok: onlyUpstream.length === 0 && onlyLocal.length === 0, onlyUpstream, onlyLocal }
}

function readManifestVersion(dir) {
  try {
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    return typeof manifest.version === 'string' && manifest.version.length > 0 ? manifest.version : undefined
  } catch {
    return undefined
  }
}

function readPiAiPackage(dir) {
  const sourcePath = join(dir, ...UPSTREAM_SOURCE_REL)
  if (!existsSync(sourcePath)) return null
  return { dir, version: readManifestVersion(dir) ?? 'unknown', sourcePath }
}

function resolveOverride(raw, root) {
  const target = resolve(root, raw)
  if (!existsSync(target)) return null

  let stat
  try {
    stat = statSync(target)
  } catch {
    return null
  }

  if (stat.isFile()) {
    return readPiAiPackage(dirname(dirname(dirname(target))))
  }

  // Accept the package directory, `<pkg>/dist`, or `<pkg>/dist/api`.
  for (const candidate of [target, dirname(target), dirname(dirname(target))]) {
    const located = readPiAiPackage(candidate)
    if (located) return located
  }
  return null
}

function piAiInstallsInVirtualStore(root, dirPrefix) {
  const pnpmDir = join(root, 'node_modules', '.pnpm')
  if (!existsSync(pnpmDir)) return []

  const found = []
  const seen = new Set()
  for (const entry of readdirSync(pnpmDir).sort()) {
    if (!entry.startsWith(dirPrefix)) continue
    const linked = join(pnpmDir, entry, 'node_modules', '@earendil-works', 'pi-ai')
    if (!existsSync(linked)) continue
    let real = linked
    try {
      real = realpathSync(linked)
    } catch {
      continue
    }
    if (seen.has(real)) continue
    seen.add(real)
    const located = readPiAiPackage(real)
    if (located) found.push(located)
  }
  return found
}

function resolveUniquePiAi(candidates, sourceLabel) {
  const byVersion = new Map()
  for (const candidate of candidates) {
    const group = byVersion.get(candidate.version) ?? []
    group.push(candidate)
    byVersion.set(candidate.version, group)
  }
  if (byVersion.size === 1) {
    const only = [...byVersion.values()][0]
    return { ok: true, ...only[0] }
  }
  const versions = [...byVersion.keys()].sort()
  const paths = candidates.map((candidate) => candidate.sourcePath).sort()
  return {
    ok: false,
    detail: `Found ${versions.length} distinct @earendil-works/pi-ai versions via ${sourceLabel}: ${versions.join(', ')} (${paths.join(', ')}). Expected exactly one — pin it or set PI_AI_DIR to the pi-ai package to check.`,
  }
}

export function locatePiAiSource(rootDir, env = process.env) {
  const root = resolve(rootDir)
  const override = env?.PI_AI_DIR
  if (typeof override === 'string' && override.trim().length > 0) {
    const located = resolveOverride(override, root)
    if (located === null) {
      return {
        ok: false,
        detail: `PI_AI_DIR points at ${override}, but no @earendil-works/pi-ai source was found there. Point it at the pi-ai package directory, its dist/api/openai-completions.js, or that file's directory.`,
      }
    }
    return { ok: true, ...located }
  }

  const adapter = piAiInstallsInVirtualStore(root, '@deepseek-ai+dsh-llm-pi-ai@')
  if (adapter.length > 0) {
    return resolveUniquePiAi(adapter, 'node_modules/.pnpm/@deepseek-ai+dsh-llm-pi-ai@*')
  }

  const direct = piAiInstallsInVirtualStore(root, '@earendil-works+pi-ai@')
  if (direct.length > 0) {
    return resolveUniquePiAi(direct, 'node_modules/.pnpm/@earendil-works+pi-ai@*')
  }

  return {
    ok: false,
    detail: `Could not locate @earendil-works/pi-ai under ${join(root, 'node_modules', '.pnpm')}. Run \`pnpm install --frozen-lockfile\` (this gate needs an installed workspace) or set PI_AI_DIR to an installed pi-ai package.`,
  }
}

export function checkDetectCompatMirror(rootDir = resolve(import.meta.dirname, '..'), env = process.env) {
  const root = resolve(rootDir)
  const located = locatePiAiSource(root, env)
  if (!located.ok) {
    return {
      ok: false,
      detail: located.detail,
      fix: 'Run `pnpm install --frozen-lockfile` at the repo root, or set PI_AI_DIR to an installed @earendil-works/pi-ai package directory (or its dist/api/openai-completions.js).',
    }
  }

  const presetPath = join(root, ...PRESET_PICK_REL)
  if (!existsSync(presetPath)) {
    return {
      ok: false,
      detail: `Could not read ${presetPath}.`,
      fix: 'Run this gate from a dsh-plugins checkout (scripts/ lives at the repo root).',
    }
  }

  let declared
  try {
    declared = extractDeclaredFragments(readFileSync(presetPath, 'utf8'))
  } catch (error) {
    return {
      ok: false,
      detail: `Could not parse DETECTED_ENDPOINT_FRAGMENTS from ${presetPath}: ${error instanceof Error ? error.message : String(error)}`,
      fix: 'Keep `const DETECTED_ENDPOINT_FRAGMENTS: readonly string[] = [ ... ]` parseable, or update the extraction rule in scripts/check-detect-compat-mirror.mjs.',
    }
  }

  let upstream
  try {
    upstream = extractDetectCompatFragments(readFileSync(located.sourcePath, 'utf8'))
  } catch (error) {
    return {
      ok: false,
      detail: `Could not extract endpoints from ${located.sourcePath} (@earendil-works/pi-ai ${located.version}): ${error instanceof Error ? error.message : String(error)}`,
      fix: 'Inspect detectCompat() in this pi-ai version and update the extraction rule in scripts/check-detect-compat-mirror.mjs if it was renamed or reshaped.',
    }
  }

  const comparison = compareMirror(declared, upstream)
  if (comparison.ok) {
    return { ok: true, version: located.version, sourcePath: located.sourcePath, fragments: declared.length }
  }

  const decisionPoint = comparison.onlyUpstream.includes(DECISION_POINT_FRAGMENT)
  const detailLines = decisionPoint
    ? [
        `Decision point: ${DECISION_POINT_FRAGMENT} entered detectCompat() in @earendil-works/pi-ai ${located.version}. Adding it to DETECTED_ENDPOINT_FRAGMENTS changes isDetectedEndpoint() for OpenAI endpoints — this needs a human decision and is not an automatic sync.`,
      ]
    : []
  detailLines.push(
    `detectCompat() in @earendil-works/pi-ai ${located.version} (${located.sourcePath}) has ${upstream.length} endpoint fragments that differ from DETECTED_ENDPOINT_FRAGMENTS in ${presetPath} (${declared.length} fragments).`,
    `onlyUpstream (upstream has, local lacks): ${comparison.onlyUpstream.length > 0 ? comparison.onlyUpstream.join(', ') : '(none)'}`,
    `onlyLocal (local has, upstream lacks): ${comparison.onlyLocal.length > 0 ? comparison.onlyLocal.join(', ') : '(none)'}`,
  )
  const detail = detailLines.join('\n')

  const fix = decisionPoint
    ? `Reconcile DETECTED_ENDPOINT_FRAGMENTS in plugins/model-studio/src/preset-pick.ts with detectCompat() in @earendil-works/pi-ai ${located.version} by hand: adding ${DECISION_POINT_FRAGMENT} changes isDetectedEndpoint() for OpenAI endpoints, so it needs a human decision and is not an automatic sync. Then re-run \`pnpm check:hygiene\`.`
    : `Update DETECTED_ENDPOINT_FRAGMENTS in plugins/model-studio/src/preset-pick.ts so it mirrors @earendil-works/pi-ai ${located.version} exactly, then re-run \`pnpm check:hygiene\`; isDetectedEndpoint() behaviour must not change otherwise.`

  return { ok: false, detail, fix }
}

function main() {
  const root = resolve(import.meta.dirname, '..')
  const result = checkDetectCompatMirror(root, process.env)
  if (result.ok) {
    console.log(
      `[PASS] detectCompat mirror matches @earendil-works/pi-ai ${result.version} (${result.sourcePath}) — ${result.fragments} fragments`,
    )
    process.exit(0)
  }
  console.error('[FAIL] detectCompat mirror check failed:')
  console.error(`  ${result.detail.split('\n').join('\n  ')}`)
  console.error(`  fix: ${result.fix}`)
  process.exit(1)
}

export function isDirectInvocation(argv1) {
  if (typeof argv1 !== 'string' || argv1.length === 0) return false
  const target = resolve(argv1)
  let realTarget = target
  try {
    realTarget = realpathSync(target)
  } catch {
    realTarget = target
  }
  return import.meta.url === pathToFileURL(realTarget).href
}

if (isDirectInvocation(process.argv[1])) {
  main()
}
