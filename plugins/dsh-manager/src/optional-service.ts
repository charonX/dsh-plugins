import type { Context } from '@deepseek-ai/cordis'

/** Read a host service by name; `undefined` when no provider is mounted. */
export function getOptionalService<T>(ctx: Context, name: string): T | undefined {
  return (ctx as unknown as { get(key: string): unknown }).get(name) as T | undefined
}
