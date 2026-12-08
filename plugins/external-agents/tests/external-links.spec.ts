import { describe, expect, it } from 'vitest'
import {
  StreamingExternalLinkNormalizer,
  fileUrlToLocalPath,
  normalizeExternalFileLinks,
} from '../src/external-links.ts'

describe('external-links normalization', () => {
  it('converts local file:// URLs while keeping fragments, line suffixes, and UNC hosts', () => {
    expect(fileUrlToLocalPath('file:///Users/zhanglei/align-card.md')).toBe('/Users/zhanglei/align-card.md')
    expect(fileUrlToLocalPath('file://localhost/Users/zhanglei/claude.ts#L683-L684')).toBe('/Users/zhanglei/claude.ts#L683-L684')
    expect(fileUrlToLocalPath('file:///C:/work/file.ts#L10')).toBe('C:/work/file.ts#L10')
    expect(fileUrlToLocalPath('file:///c%3A/work/file.ts:24')).toBe('c:/work/file.ts:24')
    expect(fileUrlToLocalPath('file://C:/work/file.ts')).toBe('C:/work/file.ts')
    expect(fileUrlToLocalPath('file://server/share/notes.md:12')).toBe('//server/share/notes.md:12')
    expect(fileUrlToLocalPath('file:///Users/zhanglei/my%20file.md#L4')).toBe('/Users/zhanglei/my%20file.md#L4')
    expect(fileUrlToLocalPath('file:///Users/zhanglei/a.html?raw=1')).toBeUndefined()
    expect(fileUrlToLocalPath('https://example.com/a')).toBeUndefined()
  })

  it('rewrites inline, image, bracketed, reference, autolink, and bare file:// links outside code', () => {
    const input = [
      '- [align-card.md](file:///Users/zhanglei/scratch/align-card.md)',
      '- [claude.ts](file:///Users/zhanglei/src/claude.ts#L683-L684)',
      '- [paren](file:///Users/zhanglei/dir(1)/notes.md#L5 "Title")',
      '- [space](<file:///Users/zhanglei/my file.md#L10>)',
      '- ![shot](file:///Users/zhanglei/shot.png)',
      '- <file:///Users/zhanglei/auto.md>',
      '- bare file:///Users/zhanglei/bare.md#L9.',
      '- keep `[raw](file:///Users/zhanglei/raw.md)` and https://example.com and [q](file:///Users/zhanglei/q.html?x=1)',
      '',
      '[ref]: file:///Users/zhanglei/ref.md:42',
      '',
      '```md',
      '[fenced](file:///Users/zhanglei/fenced.md)',
      '```',
      '',
      'After fence [ok](file:///Users/zhanglei/after.md).',
    ].join('\n')

    expect(normalizeExternalFileLinks(input)).toBe([
      '- [align-card.md](/Users/zhanglei/scratch/align-card.md)',
      '- [claude.ts](/Users/zhanglei/src/claude.ts#L683-L684)',
      '- [paren](/Users/zhanglei/dir(1)/notes.md#L5 "Title")',
      '- [space](</Users/zhanglei/my file.md#L10>)',
      '- ![shot](/Users/zhanglei/shot.png)',
      '- [auto.md](/Users/zhanglei/auto.md)',
      '- bare [/Users/zhanglei/bare.md#L9](/Users/zhanglei/bare.md#L9).',
      '- keep `[raw](file:///Users/zhanglei/raw.md)` and https://example.com and [q](file:///Users/zhanglei/q.html?x=1)',
      '',
      '[ref]: /Users/zhanglei/ref.md:42',
      '',
      '```md',
      '[fenced](file:///Users/zhanglei/fenced.md)',
      '```',
      '',
      'After fence [ok](/Users/zhanglei/after.md).',
    ].join('\n'))
  })

  it('produces identical output when fed small arbitrary streaming chunks', () => {
    const sample = [
      'Start `inline file:///tmp/keep.md` then [a.md](file:///Users/a/a.md#L1-L2)',
      '```ts',
      'const u = "file:///Users/a/code.ts"',
      '```',
      'End [b.md](file://localhost/Users/a/b.md)',
    ].join('\n')

    for (const chunkSize of [1, 2, 3, 5, 11]) {
      const normalizer = new StreamingExternalLinkNormalizer()
      let out = ''
      for (let i = 0; i < sample.length; i += chunkSize) {
        out += normalizer.push(sample.slice(i, i + chunkSize))
      }
      out += normalizer.flush()
      expect(out).toBe(normalizeExternalFileLinks(sample))
    }
  })

  it('tracks line-start state across partial flushes and skips indented code without nesting links', () => {
    const streamChunks = (chunks: string[]): string => {
      const normalizer = new StreamingExternalLinkNormalizer()
      return chunks.map((chunk) => normalizer.push(chunk)).join('') + normalizer.flush()
    }

    expect(streamChunks(['Hello ', '```not-a-fence\n[link](file:///Users/a/b.md)\n'])).toBe(
      'Hello ```not-a-fence\n[link](/Users/a/b.md)\n',
    )
    expect(streamChunks(['```ts\n', 'const x = 1; ', '```\n[in-fence](file:///Users/a/b.md)\n```'])).toBe(
      '```ts\nconst x = 1; ```\n[in-fence](file:///Users/a/b.md)\n```',
    )
    expect(streamChunks(['See ', '[ref]: file:///Users/a/b.md\n'])).toBe(
      'See [ref]: [/Users/a/b.md](/Users/a/b.md)\n',
    )

    expect(streamChunks(['请看file:///Users/a/', 'notes.md'])).toBe(
      '请看[/Users/a/notes.md](/Users/a/notes.md)',
    )
    expect(streamChunks(['"file:///Users/a/', 'notes.md"'])).toBe(
      '"[/Users/a/notes.md](/Users/a/notes.md)"',
    )

    expect(normalizeExternalFileLinks('[file:///Users/a/b.md](file:///Users/a/b.md)')).toBe(
      '[file:///Users/a/b.md](/Users/a/b.md)',
    )
    expect(normalizeExternalFileLinks('[<file:///Users/a/b.md>](https://example.com)')).toBe(
      '[file:///Users/a/b.md](https://example.com)',
    )
    expect(streamChunks(['[file:///Users/a/b.md', '](file:///Users/a/b.md)'])).toBe(
      '[file:///Users/a/b.md](/Users/a/b.md)',
    )

    expect(normalizeExternalFileLinks('    [code](file:///a/b.md)\n\n[after](file:///a/c.md)')).toBe(
      '    [code](file:///a/b.md)\n\n[after](/a/c.md)',
    )
    expect(streamChunks(['  ', '  [code](file:///a/b.md)'])).toBe('    [code](file:///a/b.md)')
    expect(normalizeExternalFileLinks('- item\n\n    [link](file:///a/b.md)\n\n      [code](file:///a/c.md)')).toBe(
      '- item\n\n    [link](/a/b.md)\n\n      [code](file:///a/c.md)',
    )
    expect(normalizeExternalFileLinks('Para\n    [link](file:///a/b.md)')).toBe(
      'Para\n    [link](/a/b.md)',
    )

    expect(normalizeExternalFileLinks('See file:///Users/a/app/[id]/page.tsx')).toBe(
      'See [/Users/a/app/[id]/page.tsx](/Users/a/app/[id]/page.tsx)',
    )
    expect(normalizeExternalFileLinks('See file:///Users/a/dir(1)/notes.md')).toBe(
      'See [/Users/a/dir(1)/notes.md](/Users/a/dir(1)/notes.md)',
    )
    expect(normalizeExternalFileLinks('[a](<file:///Users/a/foo)bar.md>)')).toBe(
      '[a](</Users/a/foo)bar.md>)',
    )
    expect(streamChunks(['See file:///Users/a/dir(1)/', 'notes.md'])).toBe(
      'See [/Users/a/dir(1)/notes.md](/Users/a/dir(1)/notes.md)',
    )
  })
})
