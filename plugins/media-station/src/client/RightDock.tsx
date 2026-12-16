import type { CSSProperties, ReactElement, ReactNode } from 'react'
import type { MessageKey, Translate } from './locales.ts'

export type DockTab = 'session' | 'products' | 'snapshots'

export interface RightDockProps {
  readonly activeTab: DockTab
  readonly onTabChange: (tab: DockTab) => void
  readonly sessionPane: ReactNode
  readonly productsPane: ReactNode
  readonly snapshotsPane: ReactNode
  readonly t: Translate
}

const TABS: readonly { readonly id: DockTab; readonly labelKey: MessageKey }[] = [
  { id: 'session', labelKey: 'dockSession' },
  { id: 'products', labelKey: 'dockProducts' },
  { id: 'snapshots', labelKey: 'dockSnapshots' },
]

export function RightDock(props: RightDockProps): ReactElement {
  return (
    <aside style={dockStyle}>
      <div style={tabBarStyle}>
        {TABS.map((tab) => {
          const active = props.activeTab === tab.id
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => props.onTabChange(tab.id)}
              style={{ ...tabStyle, ...(active ? tabActiveStyle : {}) }}
            >
              {props.t(tab.labelKey)}
            </button>
          )
        })}
      </div>
      <div style={bodyStyle}>
        <div style={{ ...paneStyle, display: props.activeTab === 'session' ? 'flex' : 'none' }}>
          {props.sessionPane}
        </div>
        <div style={{ ...paneStyle, display: props.activeTab === 'products' ? 'flex' : 'none' }}>
          {props.productsPane}
        </div>
        <div style={{ ...paneStyle, display: props.activeTab === 'snapshots' ? 'flex' : 'none' }}>
          {props.snapshotsPane}
        </div>
      </div>
    </aside>
  )
}

const dockStyle: CSSProperties = {
  width: 420,
  flexShrink: 0,
  display: 'flex',
  flexDirection: 'column',
  minHeight: 0,
  minWidth: 0,
  borderLeft: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  overflow: 'hidden',
}

const tabBarStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 4,
  padding: '8px 10px',
  borderBottom: '1px solid var(--dsw-alias-border-l2)',
  flexShrink: 0,
}

const tabStyle: CSSProperties = {
  padding: '5px 10px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: 'none',
  backgroundColor: 'transparent',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 12,
  cursor: 'pointer',
}

const tabActiveStyle: CSSProperties = {
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  fontWeight: 600,
  boxShadow: 'var(--dsw-elevation-panel)',
}

const bodyStyle: CSSProperties = {
  flex: 1,
  minHeight: 0,
  minWidth: 0,
  display: 'flex',
  flexDirection: 'column',
}

const paneStyle: CSSProperties = {
  flex: 1,
  minHeight: 0,
  minWidth: 0,
  flexDirection: 'column',
}
