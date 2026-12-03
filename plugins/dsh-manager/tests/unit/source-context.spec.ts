import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import {
  MAX_SNAPSHOT_BYTES,
  renderSourceContext,
  sourceContextPathOf,
  writeSourceContext,
} from '../../src/dispatch/source-context.ts'

describe('source session snapshot', () => {
  test('renders header, last prompt, bounded excerpt and read instruction', () => {
    const text = renderSourceContext({
      sessionId: 'sess-1',
      turns: [
        { role: 'user', text: '把 owner 会话改造落地' },
        { role: 'assistant', text: 'y'.repeat(5_000) },
      ],
    })
    expect(text).toContain('# Source session context')
    expect(text).toContain('Source session: sess-1')
    expect(text).toContain('Last user prompt: 把 owner 会话改造落地')
    expect(text).toContain('Read the complete saved chat record from this file before continuing.')
    expect(text).toContain('Do not modify or delete this snapshot.')
    expect([...text].length).toBeLessThan(2_500)
  })

  test('writes mode 0600 atomically and reports size', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'source-ctx-'))
    try {
      const snapshot = writeSourceContext(dir, renderSourceContext({ turns: [{ role: 'user', text: 'hi' }] }))
      expect(snapshot.path).toBe(sourceContextPathOf(dir))
      expect(snapshot.truncated).toBe(false)
      const file = await stat(snapshot.path)
      expect(file.mode & 0o777).toBe(0o600)
      expect(await readFile(snapshot.path, 'utf8')).toContain('hi')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('caps oversized snapshots at 256 KB with a marker', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'source-ctx-'))
    try {
      const snapshot = writeSourceContext(dir, 'x'.repeat(MAX_SNAPSHOT_BYTES + 10))
      expect(snapshot.truncated).toBe(true)
      expect(snapshot.bytes).toBeLessThanOrEqual(MAX_SNAPSHOT_BYTES + 64)
      expect(await readFile(snapshot.path, 'utf8')).toContain('[source-context: truncated at')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
