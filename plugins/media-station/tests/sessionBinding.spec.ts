import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SessionBindingStore } from '../src/host/sessionBinding.js'

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe('SessionBindingStore', () => {
  it('persists article-session bindings and rejects duplicate sessions', () => {
    const dir = mkdtempSync(join(tmpdir(), 'media-station-session-binding-'))
    tempDirs.push(dir)
    const file = join(dir, 'ai-sessions.json')
    const store = new SessionBindingStore(file, () => new Date('2026-12-16T10:00:00.000Z'))

    const binding = store.bind('article-a', 'sess-a')
    expect(binding).toEqual({ sessionId: 'sess-a', createdAt: '2026-12-16T10:00:00.000Z' })
    expect(store.get('article-a')?.sessionId).toBe('sess-a')
    expect(store.slugForSession('sess-a')).toBe('article-a')

    expect(() => store.bind('article-b', 'sess-a')).toThrowError(/already bound/)
    store.bind('article-a', 'sess-b')
    expect(store.slugForSession('sess-a')).toBeNull()
    expect(store.slugForSession('sess-b')).toBe('article-a')

    const reloaded = new SessionBindingStore(file)
    expect(reloaded.get('article-a')?.sessionId).toBe('sess-b')
    expect(reloaded.unbind('article-a')).toBe(true)
    expect(reloaded.unbind('article-a')).toBe(false)

    const again = new SessionBindingStore(file)
    expect(again.get('article-a')).toBeNull()
  })
})
