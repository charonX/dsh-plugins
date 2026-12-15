import type { ReactElement } from 'react'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'

export function MediaPanelIcon({ size }: PropsRuntime<'sidebar.panellist'>): ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="3" y="2.75" width="14" height="14.5" rx="2.5" stroke="currentColor" strokeWidth="1.3" />
      <path d="M6.25 6.75h7.5M6.25 10h7.5M6.25 13.25h4.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      <circle cx="13.5" cy="13.25" r="1.25" fill="currentColor" />
    </svg>
  )
}
