import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ImageGenService } from '../src/host/images.js'
import { SettingsStore } from '../src/host/settings.js'

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('ImageGenService', () => {
  it('calls Gemini generateContent endpoint and decodes inline image', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'media-station-img-'))
    tempDirs.push(dir)
    const settings = new SettingsStore(join(dir, 'settings.json'), {
      draftsDir: dir,
      dbsSkillsDir: dir,
      extraAssetDirs: [],
    })
    settings.update({
      imageGen: {
        enabled: true,
        provider: 'gemini',
        baseUrl: 'https://proxy.example.com',
        model: 'gemini-2.5-flash-image',
        apiKey: 'fake-key',
      },
    })

    const fakePng = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64')
    const mockFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toBe('https://proxy.example.com/v1beta/models/gemini-2.5-flash-image:generateContent')
      expect((init?.headers as Record<string, string>)['x-goog-api-key']).toBe('fake-key')
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ inlineData: { mimeType: 'image/png', data: fakePng } }],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    })

    const svc = new ImageGenService(settings, mockFetch as unknown as typeof fetch)
    const out = await svc.generate({ prompt: 'minimal editorial desk', aspectRatio: '21:9' })
    expect(out.extension).toBe('.png')
    expect(out.buffer.subarray(0, 4).equals(Buffer.from([137, 80, 78, 71]))).toBe(true)
  })

  it('rejects when disabled or missing key', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'media-station-img-disabled-'))
    tempDirs.push(dir)
    const settings = new SettingsStore(join(dir, 'settings.json'), {
      draftsDir: dir,
      dbsSkillsDir: dir,
      extraAssetDirs: [],
    })
    const svc = new ImageGenService(settings)
    await expect(svc.generate({ prompt: 'cover', aspectRatio: '1:1' })).rejects.toThrow('disabled')
  })
})
