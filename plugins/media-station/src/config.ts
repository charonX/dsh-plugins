import z from '@deepseek-ai/schemastery'
import type Schema from '@deepseek-ai/schemastery'
import { DEFAULT_ROUTE_PREFIX } from './shared/api.js'

export interface Config {
  dbPath?: string
  routePrefix?: string
  fastModel?: {
    provider?: string
    model?: string
  }
  crawlerEngine?: 'crawl4ai' | 'jina' | 'firecrawl'
  crawl4aiUrl?: string
  jinaApiKey?: string
  minHeatThreshold?: number
  enableDedup?: boolean
  /** Schedule timing: 'hourly' | 'every-2h' | 'daily' | Cron expression */
  scheduleTiming?: string
  enableShortCircuit?: boolean
  customPromptTemplate?: string
}

export const Config: Schema<Config> = z.object({
  dbPath: z.string(),
  routePrefix: z.string().default(DEFAULT_ROUTE_PREFIX),
  fastModel: z.object({
    provider: z.string(),
    model: z.string(),
  }),
  crawlerEngine: z.union(['crawl4ai', 'jina', 'firecrawl']).default('jina'),
  crawl4aiUrl: z.string(),
  jinaApiKey: z.string(),
  minHeatThreshold: z.number().default(60),
  enableDedup: z.boolean().default(true),
  scheduleTiming: z.string().default('hourly'),
  enableShortCircuit: z.boolean().default(true),
  customPromptTemplate: z.string(),
})
