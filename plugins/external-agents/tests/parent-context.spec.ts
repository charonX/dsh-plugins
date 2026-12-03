import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import {
  extractParentTurns,
  parentContextPathOf,
  renderParentContext,
  writeParentContext,
  type ParentSessionLike,
} from '../src/parent-context.ts'

let dir: string

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dsh-parent-context-'))
})

afterAll(async () => {
  await rm(dir, { recursive: true, force: true })
})

const session = (events: unknown[], id = 'sess-1'): ParentSessionLike => ({
  id,
  snapshotEvents: () => events as never,
})

test('extractParentTurns keeps human turns and prose, drops injected noise', () => {
  const turns = extractParentTurns(session([
    { type: 'user/message', data: { content: [{ type: 'text', text: '把看板改成 owner 会话' }] } },
    { type: 'user/message', data: { source: { kind: 'runtime' }, content: [{ type: 'text', text: '<injected>' }] } },
    { type: 'assistant/message', data: { content: [{ type: 'text', text: '先拆 job 再拆 steward' }] } },
    { type: 'tool/result', data: {} },
  ]))
  expect(turns).toEqual([
    { role: 'user', text: '把看板改成 owner 会话' },
    { role: 'assistant', text: '先拆 job 再拆 steward' },
  ])
})

test('snapshot is 0600 and carries the pointer instruction', async () => {
  const turns = extractParentTurns(session([{ type: 'user/message', data: { content: [{ type: 'text', text: '实现 T3' }] } }]))
  const path = parentContextPathOf(dir, 'sess-1')
  const content = renderParentContext({ turns, path, sessionId: 'sess-1' })
  expect(writeParentContext(dir, 'sess-1', content)).toBe(path)
  expect((await stat(path)).mode & 0o777).toBe(0o600)
  const text = await readFile(path, 'utf8')
  expect(text).toContain('# Parent session context')
  expect(text).toContain('Read the complete saved chat record from this file before continuing')
  expect(text).toContain('User: 实现 T3')
})
