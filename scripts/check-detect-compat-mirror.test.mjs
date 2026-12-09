import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  checkDetectCompatMirror,
  compareMirror,
  extractDeclaredFragments,
  extractDetectCompatFragments,
  isDirectInvocation,
  locatePiAiSource,
} from './check-detect-compat-mirror.mjs'

const UPSTREAM = `import { x } from 'y'

function detectCompat(model) {
    const baseUrl = model.baseUrl;
    const note = "unbalanced } inside a string";
    const isAlpha = baseUrl.includes("api.alpha.example");
    const isBeta = baseUrl.toLowerCase().includes('api.beta.example');
    const isAlphaAgain = baseUrl.includes("api.alpha.example");
    return { supportsStore: true };
}

function other(model) {
    return model.baseUrl.includes("outside.example");
}
`

function tempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix))
}

function writePiAiPackage(pkgDir, version, body = 'function detectCompat(model) { return model.baseUrl.includes("api.alpha.example"); }\n') {
  mkdirSync(join(pkgDir, 'dist', 'api'), { recursive: true })
  writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({ name: '@earendil-works/pi-ai', version }))
  writeFileSync(join(pkgDir, 'dist', 'api', 'openai-completions.js'), body)
}

function writePresetPick(root, fragments) {
  const dir = join(root, 'plugins', 'model-studio', 'src')
  mkdirSync(dir, { recursive: true })
  const body = fragments.map((f) => `  '${f}',`).join('\n')
  writeFileSync(
    join(dir, 'preset-pick.ts'),
    `const DETECTED_ENDPOINT_FRAGMENTS: readonly string[] = [\n${body}\n]\n`,
  )
}

test('extractDetectCompatFragments only reads includes() inside detectCompat(), deduped and sorted', () => {
  assert.deepEqual(extractDetectCompatFragments(UPSTREAM), ['api.alpha.example', 'api.beta.example'])
})

test('extractDetectCompatFragments rejects a source without detectCompat()', () => {
  assert.throws(
    () => extractDetectCompatFragments('function getCompat(model) { return {} }\n'),
    (error) => {
      assert.match(error.message, /detectCompat/)
      assert.match(error.message, /update the extraction rule/)
      return true
    },
  )
})

test('extractDetectCompatFragments rejects a detectCompat() body with no fragments', () => {
  assert.throws(
    () => extractDetectCompatFragments('function detectCompat(model) {\n  return {};\n}\n'),
    /0 endpoint fragments/,
  )
})

test('extractDetectCompatFragments fails closed when detectCompat() has non-literal includes() calls', () => {
  const nonLiteral = `function detectCompat(model) {
    const baseUrl = model.baseUrl;
    const extraHosts = ["api.helper-new.example"];
    const hitsExtra = extraHosts.some((host) => baseUrl.includes(host));
    return hitsExtra || baseUrl.includes("api.alpha.example");
}
`
  assert.throws(
    () => extractDetectCompatFragments(nonLiteral),
    (error) => {
      assert.match(error.message, /includes\(\)/)
      assert.match(error.message, /non-literal/)
      assert.match(error.message, /update the extraction rule/)
      return true
    },
  )
})

test('extractDetectCompatFragments fails closed when detectCompat() matches endpoints with startsWith()', () => {
  const startsWithForm = `function detectCompat(model) {
    const baseUrl = model.baseUrl;
    const isAlpha = baseUrl.includes("api.alpha.example");
    const isNew = baseUrl.startsWith("api.new.example");
    return isAlpha || isNew;
}
`
  assert.throws(
    () => extractDetectCompatFragments(startsWithForm),
    (error) => {
      assert.match(error.message, /baseUrl/)
      assert.match(error.message, /startsWith/)
      assert.match(error.message, /update the extraction rule/)
      return true
    },
  )
})

test('extractDetectCompatFragments fails closed when detectCompat() matches endpoints with indexOf()', () => {
  const indexOfForm = `function detectCompat(model) {
    const baseUrl = model.baseUrl;
    const isAlpha = baseUrl.includes("api.alpha.example");
    const index = baseUrl.indexOf("api.index.example");
    return isAlpha || index >= 0;
}
`
  assert.throws(
    () => extractDetectCompatFragments(indexOfForm),
    (error) => {
      assert.match(error.message, /baseUrl/)
      assert.match(error.message, /indexOf/)
      assert.match(error.message, /update the extraction rule/)
      return true
    },
  )
})

test('extractDetectCompatFragments fails closed when detectCompat() hands baseUrl to a helper', () => {
  const helperForm = `function detectCompat(model) {
    const baseUrl = model.baseUrl;
    const isAlpha = baseUrl.includes("api.alpha.example");
    const isKnown = matchesKnownHost(baseUrl);
    return isAlpha || isKnown;
}
`
  assert.throws(
    () => extractDetectCompatFragments(helperForm),
    (error) => {
      assert.match(error.message, /baseUrl/)
      assert.match(error.message, /2 time/)
      assert.match(error.message, /helper call/)
      return true
    },
  )
})

test('extractDetectCompatFragments fails closed when the baseUrl declaration is non-standard', () => {
  const reassignedDeclaration = `function detectCompat(model) {
    let baseUrl = model.baseUrl ?? "";
    const isAlpha = baseUrl.includes("api.alpha.example");
    return isAlpha;
}
`
  assert.throws(() => extractDetectCompatFragments(reassignedDeclaration), /baseUrl/)

  const destructuredDeclaration = `function detectCompat(model) {
    const { baseUrl } = model;
    const isAlpha = baseUrl.includes("api.alpha.example");
    return isAlpha;
}
`
  assert.throws(() => extractDetectCompatFragments(destructuredDeclaration), /baseUrl/)
})

test('extractDetectCompatFragments accepts a literal endpoint matched through model.baseUrl', () => {
  const modelBaseUrlForm = `function detectCompat(model) {
    const baseUrl = model.baseUrl;
    const isAlpha = baseUrl.includes("api.alpha.example");
    return isAlpha || model.baseUrl.includes("api.model.example");
}
`
  assert.deepEqual(extractDetectCompatFragments(modelBaseUrlForm), [
    'api.alpha.example',
    'api.model.example',
  ])
})

test('extractDeclaredFragments parses the array literal past the readonly string[] annotation', () => {
  const source = `const DETECTED_ENDPOINT_FRAGMENTS: readonly string[] = [
  'deepseek.com',
  "api.z.ai",
  'api.moonshot.',
]

export function isDetectedEndpoint(baseURL: string): boolean {
  return baseURL.toLowerCase().includes('deepseek.com')
}
`
  assert.deepEqual(extractDeclaredFragments(source), ['api.moonshot.', 'api.z.ai', 'deepseek.com'])
})

test('extractDeclaredFragments rejects a missing constant or an empty array', () => {
  assert.throws(() => extractDeclaredFragments('const OTHER: readonly string[] = []\n'), /DETECTED_ENDPOINT_FRAGMENTS/)
  assert.throws(
    () => extractDeclaredFragments('const DETECTED_ENDPOINT_FRAGMENTS: readonly string[] = []\n'),
    /0 fragments/,
  )
})

test('compareMirror reports set equality, upstream-only and local-only drift', () => {
  assert.deepEqual(compareMirror(['a.example', 'b.example'], ['b.example', 'a.example']), {
    ok: true,
    onlyUpstream: [],
    onlyLocal: [],
  })

  assert.deepEqual(compareMirror(['a.example'], ['a.example', 'api.new.example']), {
    ok: false,
    onlyUpstream: ['api.new.example'],
    onlyLocal: [],
  })

  assert.deepEqual(compareMirror(['a.example', 'retired.example'], ['a.example']), {
    ok: false,
    onlyUpstream: [],
    onlyLocal: ['retired.example'],
  })
})

test('isDirectInvocation resolves a symlinked absolute path to this module', () => {
  const dir = tempDir('dsh-detect-compat-invocation-')
  try {
    const modulePath = fileURLToPath(new URL('./check-detect-compat-mirror.mjs', import.meta.url))
    const link = join(dir, 'gate-link.mjs')
    symlinkSync(modulePath, link)

    assert.equal(isDirectInvocation(link), true)
    assert.equal(isDirectInvocation(modulePath), true)
    assert.equal(isDirectInvocation(join(dir, 'unrelated.mjs')), false)
    assert.equal(isDirectInvocation(''), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('locatePiAiSource finds the adapter dependency through the pnpm virtual store', () => {
  const root = tempDir('dsh-detect-compat-locate-')
  try {
    writePiAiPackage(
      join(root, 'node_modules', '.pnpm', '@deepseek-ai+dsh-llm-pi-ai@9.9.9', 'node_modules', '@earendil-works', 'pi-ai'),
      '9.9.9',
    )
    const located = locatePiAiSource(root, {})
    assert.equal(located.ok, true)
    assert.equal(located.version, '9.9.9')
    assert.equal(located.sourcePath.endsWith(join('dist', 'api', 'openai-completions.js')), true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('locatePiAiSource falls back to a unique @earendil-works+pi-ai install', () => {
  const root = tempDir('dsh-detect-compat-fallback-')
  try {
    writePiAiPackage(
      join(root, 'node_modules', '.pnpm', '@earendil-works+pi-ai@1.2.3_peer', 'node_modules', '@earendil-works', 'pi-ai'),
      '1.2.3',
    )
    const located = locatePiAiSource(root, {})
    assert.equal(located.ok, true)
    assert.equal(located.version, '1.2.3')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('locatePiAiSource rejects an uninstalled root with an actionable detail', () => {
  const root = tempDir('dsh-detect-compat-empty-')
  try {
    const located = locatePiAiSource(root, {})
    assert.equal(located.ok, false)
    assert.match(located.detail, /pnpm install --frozen-lockfile/)
    assert.match(located.detail, /PI_AI_DIR/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('locatePiAiSource rejects an empty PI_AI_DIR override instead of skipping', () => {
  const root = tempDir('dsh-detect-compat-override-')
  try {
    const located = locatePiAiSource(root, { PI_AI_DIR: root })
    assert.equal(located.ok, false)
    assert.match(located.detail, /PI_AI_DIR/)
    assert.match(located.detail, /openai-completions\.js/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('locatePiAiSource resolves PI_AI_DIR given the dist file or its parent directory', () => {
  const root = tempDir('dsh-detect-compat-override-ok-')
  try {
    const pkgDir = join(root, 'pi-ai')
    writePiAiPackage(pkgDir, '3.1.4')
    const sourceFile = join(pkgDir, 'dist', 'api', 'openai-completions.js')

    const byFile = locatePiAiSource(root, { PI_AI_DIR: sourceFile })
    assert.equal(byFile.ok, true)
    assert.equal(byFile.version, '3.1.4')
    assert.equal(byFile.sourcePath, sourceFile)

    const byParent = locatePiAiSource(root, { PI_AI_DIR: join(pkgDir, 'dist', 'api') })
    assert.equal(byParent.ok, true)
    assert.equal(byParent.version, '3.1.4')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('checkDetectCompatMirror passes for a matching mirror and fails with drift detail', () => {
  const root = tempDir('dsh-detect-compat-check-')
  try {
    writePiAiPackage(
      join(root, 'node_modules', '.pnpm', '@deepseek-ai+dsh-llm-pi-ai@9.9.9', 'node_modules', '@earendil-works', 'pi-ai'),
      '9.9.9',
    )
    writePresetPick(root, ['api.alpha.example'])

    const passing = checkDetectCompatMirror(root, {})
    assert.equal(passing.ok, true)
    assert.equal(passing.version, '9.9.9')

    writePresetPick(root, ['api.alpha.example', 'retired.example'])
    const failing = checkDetectCompatMirror(root, {})
    assert.equal(failing.ok, false)
    assert.match(failing.detail, /9\.9\.9/)
    assert.match(failing.detail, /openai-completions\.js/)
    assert.match(failing.detail, /retired\.example/)
    assert.match(failing.fix, /DETECTED_ENDPOINT_FRAGMENTS/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('checkDetectCompatMirror calls out the api.openai.com decision point as a human decision', () => {
  const root = tempDir('dsh-detect-compat-openai-')
  try {
    writePiAiPackage(
      join(root, 'node_modules', '.pnpm', '@deepseek-ai+dsh-llm-pi-ai@9.9.9', 'node_modules', '@earendil-works', 'pi-ai'),
      '9.9.9',
      'function detectCompat(model) {\n  const baseUrl = model.baseUrl\n  return baseUrl.includes("api.openai.com") || baseUrl.includes("api.alpha.example")\n}\n',
    )
    writePresetPick(root, ['api.alpha.example'])

    const failing = checkDetectCompatMirror(root, {})
    assert.equal(failing.ok, false)
    assert.match(failing.detail.split('\n')[0], /api\.openai\.com/)
    assert.match(failing.detail.split('\n')[0], /human decision/)
    assert.match(failing.fix, /api\.openai\.com/)
    assert.match(failing.fix, /human decision/)
    assert.doesNotMatch(failing.fix, /人工确认/)
    assert.doesNotMatch(failing.fix, /exactly/)
    assert.doesNotMatch(failing.detail, /人工确认/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
