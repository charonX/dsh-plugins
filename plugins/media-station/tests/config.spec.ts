import { describe, expect, it } from 'vitest'
import { Config } from '../src/config.js'
import { DEFAULT_ROUTE_PREFIX } from '../src/shared/api.js'

describe('media-station config', () => {
  it('provides default routePrefix', () => {
    const parsed = Config({})
    expect(parsed.routePrefix).toBe(DEFAULT_ROUTE_PREFIX)
  })

  it('accepts custom directories and trusted hosts', () => {
    const parsed = Config({
      routePrefix: '/custom-media',
      draftsDir: '/tmp/drafts',
      dbsSkillsDir: '/tmp/dbs',
      trustedHosts: ['localhost:3000'],
    })
    expect(parsed.routePrefix).toBe('/custom-media')
    expect(parsed.draftsDir).toBe('/tmp/drafts')
    expect(parsed.dbsSkillsDir).toBe('/tmp/dbs')
    expect(parsed.trustedHosts).toEqual(['localhost:3000'])
  })
})
