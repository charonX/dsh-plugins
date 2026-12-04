import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { IconShieldOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'

export function PolicyNavIcon({ size }: PropsRuntime<'sidebar.panellist'>) {
  return <IconShieldOutlineRegular size={size} />
}
