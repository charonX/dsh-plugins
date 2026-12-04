import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-tools'
import { Config, type Config as ConfigShape } from './config.js'
import { DEFAULT_ROUTE_PREFIX, LOCALE_NAMESPACE } from './shared/api.js'

export { Config } from './config.js'
export type { Config as MediaStationConfig } from './config.js'
export * from './shared/api.js'

export const name = LOCALE_NAMESPACE
export const inject = ['tools']

export function apply(ctx: Context, config: ConfigShape = {}): void {
  const routePrefix = config.routePrefix || DEFAULT_ROUTE_PREFIX
  ctx.logger?.info?.(`[media-station] Initializing with routePrefix=${routePrefix}`)

  ctx.inject(['webServer'], (hostCtx) => {
    hostCtx.logger?.info?.(`[media-station] Registering HTTP routes at ${routePrefix}`)
  })
}
