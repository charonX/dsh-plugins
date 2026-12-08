import type { Context as ClientContext } from '@deepseek-ai/cordis'
import remote from '../remote.ts'
import { registerUi, UI_INJECT } from './register.ts'

export const inject = ['remote', 'slots', 'locale']

export async function apply(ctx: ClientContext): Promise<() => Promise<void>> {
  const unmountRemote = await ctx.remote.$mount(remote)
  const ui = ctx.inject([...UI_INJECT, 'uiWorkspace'], uiCtx => registerUi(uiCtx))
  return async () => {
    ui.dispose()
    await unmountRemote()
  }
}
