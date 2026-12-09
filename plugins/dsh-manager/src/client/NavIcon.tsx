import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import { IconLayersOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'

export function StewardNavIcon({ size }: PropsRuntime<'sidebar.panellist'>) {
  return <IconLayersOutlineRegular size={size} />
}
