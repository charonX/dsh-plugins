import type { CSSProperties, ReactElement, ReactNode } from 'react'
import {
  DOCK_DEFAULT_WIDTH,
  getNextDockToggleWidth,
  isDockExpandedWidth,
} from '../shared/layoutHelpers.ts'
import { IconMaximize } from './Icons.tsx'
import type { Translate } from './locales.ts'

export type DockTab = 'session' | 'snapshots' | 'assets' | 'aigc'

export interface DockTabDescriptor {
  readonly id: DockTab
  readonly label: string
}

export interface SecondaryDockPane {
  readonly tabId: Exclude<DockTab, 'session'>
  readonly content: ReactNode
}

export interface RightDockProps {
  readonly tabs: readonly DockTabDescriptor[]
  readonly activeTab: DockTab
  readonly onTabChange: (tab: DockTab) => void
  readonly width?: number
  readonly onWidthChange?: (nextWidth: number) => void
  readonly hidden?: boolean
  readonly onClose?: () => void
  readonly sessionPane: ReactNode
  readonly secondaryPanes: readonly SecondaryDockPane[]
  readonly t: Translate
}

export function RightDock(props: RightDockProps): ReactElement {
  const dockWidth = props.width ?? DOCK_DEFAULT_WIDTH
  const expanded = isDockExpandedWidth(dockWidth)
  const resolvedActiveTab = props.tabs.some((tab) => tab.id === props.activeTab)
    ? props.activeTab
    : (props.tabs[0]?.id ?? 'session')

  return (
    <aside style={{ ...dockStyle, width: dockWidth, ...(props.hidden === true ? { display: 'none' } : {}) }}>
      <div style={tabBarStyle} role="tablist" aria-label="Workspace dock">
        <div style={tabsGroupStyle}>
          {props.tabs.map((tab) => {
            const active = resolvedActiveTab === tab.id
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => props.onTabChange(tab.id)}
                style={{ ...tabStyle, ...(active ? tabActiveStyle : {}) }}
              >
                {tab.label}
              </button>
            )
          })}
        </div>
        {props.onWidthChange && (
          <button
            type="button"
            onClick={() => props.onWidthChange?.(getNextDockToggleWidth(dockWidth))}
            style={widthToggleBtnStyle}
            title={expanded ? props.t('dockStandard') : props.t('dockExpand')}
          >
            <IconMaximize size={12} />
            <span>{expanded ? props.t('dockStandard') : props.t('dockExpand')}</span>
          </button>
        )}
        {props.onClose && (
          <button type="button" onClick={props.onClose} style={widthToggleBtnStyle}>
            <span>{props.t('dockClose')}</span>
          </button>
        )}
      </div>
      <div style={bodyStyle}>
        <div style={{ ...paneStyle, display: resolvedActiveTab === 'session' ? 'flex' : 'none' }}>
          {props.sessionPane}
        </div>
        {props.secondaryPanes.map((pane) => (
          <div
            key={pane.tabId}
            style={{ ...paneStyle, display: resolvedActiveTab === pane.tabId ? 'flex' : 'none' }}
          >
            {pane.content}
          </div>
        ))}
      </div>
    </aside>
  )
}

const dockStyle: CSSProperties = {
  width: DOCK_DEFAULT_WIDTH,
  maxWidth: 'calc(100% - 380px)',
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
  justifyContent: 'space-between',
  gap: 8,
  padding: '6px 10px',
  borderBottom: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  flexShrink: 0,
}

const tabsGroupStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 4,
  minWidth: 0,
}

const widthToggleBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  padding: '4px 8px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 11,
  cursor: 'pointer',
  flexShrink: 0,
  whiteSpace: 'nowrap',
}

const tabStyle: CSSProperties = {
  padding: '5px 11px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: 'none',
  backgroundColor: 'transparent',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 12.5,
  fontWeight: 500,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const tabActiveStyle: CSSProperties = {
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-primary)',
  fontWeight: 600,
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
