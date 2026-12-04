/** The landing fallback recommendation: safety default and per-forge choices. */
import { describe, expect, test } from 'vitest'
import { recommendLandingFallback } from '../../src/dispatch/landing-discovery.ts'

describe('recommendLandingFallback', () => {
  test.each<[string, Parameters<typeof recommendLandingFallback>[0], ReturnType<typeof recommendLandingFallback>]>([
    ['without an explicit policy it stays manual even on a known forge', { forge: 'gitlab', hasExplicitLandingPolicy: false }, 'manual'],
    ['a GitLab remote with an explicit policy lands through a merge request', { forge: 'gitlab', hasExplicitLandingPolicy: true }, 'remote-mr'],
    ['a GitHub remote with an explicit policy lands through a pull request', { forge: 'github', hasExplicitLandingPolicy: true }, 'remote-pr'],
    ['a bare repository with an explicit policy and a base branch merges locally', { forge: 'none', hasExplicitLandingPolicy: true, defaultBaseBranch: 'main' }, 'local-merge'],
    ['a bare repository without a base branch stays manual', { forge: 'none', hasExplicitLandingPolicy: true }, 'manual'],
    ['an unknown forge stays manual', { forge: 'unknown', hasExplicitLandingPolicy: true, defaultBaseBranch: 'main' }, 'manual'],
  ])('%s', (_name, facts, expected) => {
    expect(recommendLandingFallback(facts)).toBe(expected)
  })
})
