import z from '@deepseek-ai/schemastery'
import type Schema from '@deepseek-ai/schemastery'
import { DEFAULT_ROUTE_PREFIX } from './shared/api.js'

export interface Config {
  routePrefix?: string
  vaultDir?: string
  draftsDir?: string
  dbsSkillsDir?: string
  statePath?: string
  trustedHosts?: string[]
}

export const Config: Schema<Config> = z.object({
  routePrefix: z.string().default(DEFAULT_ROUTE_PREFIX),
  vaultDir: z.string(),
  draftsDir: z.string(),
  dbsSkillsDir: z.string(),
  statePath: z.string(),
  trustedHosts: z.array(z.string()),
})
