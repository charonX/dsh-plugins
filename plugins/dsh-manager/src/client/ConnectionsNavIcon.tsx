import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { IconLinkOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'

export function ConnectionsNavIcon({ size }: PropsRuntime<'sidebar.panellist'>) {
  return <IconLinkOutlineRegular size={size} />
}
