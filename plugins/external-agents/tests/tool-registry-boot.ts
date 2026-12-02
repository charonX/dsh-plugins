import type { Context } from '@deepseek-ai/cordis'

/**
 * dsh-tools 0.2.3 requires an explicit root tool registry in the composition
 * before any tool lookup or execution; 0.2.2 has no such hook. Install the
 * native root only when the host exposes `setRoot`, so the same specs run
 * against both harness generations.
 */
export async function installTestToolRegistry(ctx: Context): Promise<void> {
  const tools = ctx.get('tools') as unknown as { setRoot?: (registry: unknown) => unknown } | undefined
  if (tools === undefined || typeof tools.setRoot !== 'function') return
  const pipeline = await import('@deepseek-ai/dsh-tools/pipeline') as unknown as {
    readonly NativeToolRegistry?: new () => unknown
  }
  const Registry = pipeline.NativeToolRegistry
  if (Registry === undefined) return
  tools.setRoot(new Registry())
}
