import type { Context } from '@deepseek-ai/cordis'

export function getOptionalService<T>(ctx: Context, name: string): T | undefined {
  const getter = (ctx as unknown as { get?: (key: string) => unknown }).get
  if (typeof getter !== 'function') return undefined
  try {
    return getter.call(ctx, name) as T | undefined
  } catch {
    return undefined
  }
}
