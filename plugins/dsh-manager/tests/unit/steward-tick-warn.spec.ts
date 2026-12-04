/** Unit tests: a failed Steward tick is reported instead of swallowed silently. */
import { Context, Service } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { DshManagerSteward } from '../../src/steward-service.ts'

const contexts: Context[] = []

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  await Promise.all(contexts.splice(0).map(context => context.fiber.dispose()))
})

async function startSteward(tickMs: number): Promise<{ ctx: Context; steward: DshManagerSteward; warn: ReturnType<typeof vi.spyOn> }> {
  const ctx = new Context()
  contexts.push(ctx)
  ctx.provide('storageDomain' as never, { open: async () => ({ close: async () => {} }) } as never)
  ctx.provide('dshManagerBoard' as never, {
    evalStore: () => ({ listEvals: () => [] }),
    sessionStore: () => ({}),
  } as never)

  vi.useFakeTimers()
  const warn = vi.spyOn(ctx.logger, 'warn')
  const steward = new DshManagerSteward(ctx, { tickMs })
  await (steward as unknown as { [Service.init](): Promise<void> })[Service.init]()
  return { ctx, steward, warn }
}

describe('steward tick failures', () => {
  test('warns when a tick rejects while the service is running', async () => {
    const { steward, warn } = await startSteward(20)
    steward.runTick = async () => { throw new Error('tick exploded') }

    await vi.advanceTimersByTimeAsync(20)

    expect(warn).toHaveBeenCalledWith('dsh-manager: steward tick failed: %s', 'tick exploded')
  })

  test('stays silent when a tick rejects after the service was disposed', async () => {
    const { ctx, steward, warn } = await startSteward(20)
    let rejectTick: ((error: Error) => void) | undefined
    steward.runTick = () => new Promise<void>((_resolve, reject) => { rejectTick = reject })

    await vi.advanceTimersByTimeAsync(20)
    await ctx.fiber.dispose()
    rejectTick?.(new Error('late tick failure'))
    await vi.advanceTimersByTimeAsync(20)

    expect(warn).not.toHaveBeenCalled()
  })
})
