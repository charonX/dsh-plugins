import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { IconAlarmClockOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'

export function TriggersNavIcon({ size }: PropsRuntime<'sidebar.panellist'>) {
  return <IconAlarmClockOutlineRegular size={size} />
}
