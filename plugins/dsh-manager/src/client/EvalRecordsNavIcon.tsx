import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { IconChecklistOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'

export function EvalRecordsNavIcon({ size }: PropsRuntime<'sidebar.panellist'>) {
  return <IconChecklistOutlineRegular size={size} />
}
