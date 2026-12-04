/** Unit tests for the sub-repo context scan behind the Steward prompt. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'
import { listSubRepoDirs, readDocSnippet } from '../../src/steward-service.ts'

const roots: string[] = []

async function tempRoot(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  roots.push(dir)
  return dir
}

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

describe('readDocSnippet', () => {
  test('collapses whitespace in the first 900 characters of the file', async () => {
    const dir = await tempRoot('dsh-doc-snippet-')
    const path = join(dir, 'AGENTS.md')
    const raw = `merge  into\ttest\n${'x'.repeat(2000)}`
    await writeFile(path, raw)

    const snippet = readDocSnippet(path)

    expect(snippet).toBe(raw.slice(0, 900).replace(/\s+/g, ' '))
    expect(snippet!.length).toBeLessThanOrEqual(900)
    expect(snippet).toContain('merge into test ')
  })

  test('returns undefined when the path cannot be read', async () => {
    const dir = await tempRoot('dsh-doc-snippet-missing-')
    expect(readDocSnippet(join(dir, 'absent.md'))).toBeUndefined()
  })
})

describe('listSubRepoDirs', () => {
  test('returns directories only', async () => {
    const dir = await tempRoot('dsh-sub-repos-')
    await mkdir(join(dir, 'first'))
    await mkdir(join(dir, 'second'))
    await writeFile(join(dir, 'README.md'), '# repos\n')

    expect(listSubRepoDirs(dir).map(dirent => dirent.name).sort()).toEqual(['first', 'second'])
  })

  test('returns an empty list when the directory is unreadable', async () => {
    const dir = await tempRoot('dsh-sub-repos-missing-')
    expect(listSubRepoDirs(join(dir, 'absent'))).toEqual([])
  })

  test('returns an empty list when the path is not a directory', async () => {
    const dir = await tempRoot('dsh-sub-repos-file-')
    const path = join(dir, 'repos.md')
    await writeFile(path, 'not a directory\n')
    expect(listSubRepoDirs(path)).toEqual([])
  })
})
