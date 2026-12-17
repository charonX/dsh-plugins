import { useEffect, useRef, useState, type CSSProperties, type ReactElement } from 'react'
import { IconDots } from './Icons.tsx'

export interface ActionMenuItem {
  readonly id: string
  readonly label: string
  readonly confirmLabel?: string
  readonly danger?: boolean
  readonly disabled?: boolean
  readonly onSelect: () => void | Promise<void>
}

export interface InlineActionMenuProps {
  readonly items: readonly ActionMenuItem[]
  readonly ariaLabel: string
  readonly compact?: boolean
}

export function InlineActionMenu(props: InlineActionMenuProps): ReactElement {
  const [open, setOpen] = useState(false)
  const [armedId, setArmedId] = useState<string | null>(null)
  const wrapRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!open) return
    const handlePointerDown = (event: MouseEvent): void => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setOpen(false)
        setArmedId(null)
      }
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setOpen(false)
        setArmedId(null)
      }
    }
    document.addEventListener('mousedown', handlePointerDown)
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [open])

  useEffect(() => {
    if (armedId === null) return
    const timer = window.setTimeout(() => setArmedId(null), 3500)
    return () => window.clearTimeout(timer)
  }, [armedId])

  return (
    <div ref={wrapRef} style={wrapStyle}>
      <button
        type="button"
        aria-label={props.ariaLabel}
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={(event) => {
          event.stopPropagation()
          setOpen((prev) => {
            if (prev) setArmedId(null)
            return !prev
          })
        }}
        style={props.compact ? compactTriggerStyle : triggerStyle}
      >
        <IconDots size={14} />
      </button>

      {open && (
        <div role="menu" style={menuStyle}>
          {props.items.map((item) => {
            const isArmed = item.confirmLabel !== undefined && armedId === item.id
            return (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                disabled={item.disabled}
                onClick={(event) => {
                  event.stopPropagation()
                  if (item.confirmLabel !== undefined && !isArmed) {
                    setArmedId(item.id)
                    return
                  }
                  setOpen(false)
                  setArmedId(null)
                  void item.onSelect()
                }}
                style={{
                  ...itemStyle,
                  ...(item.danger ? dangerItemStyle : {}),
                  ...(isArmed ? armedItemStyle : {}),
                  ...(item.disabled ? disabledItemStyle : {}),
                }}
              >
                {isArmed ? item.confirmLabel : item.label}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

const wrapStyle: CSSProperties = {
  position: 'relative',
  display: 'inline-flex',
  flexShrink: 0,
}

const triggerStyle: CSSProperties = {
  width: 28,
  height: 28,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-secondary)',
  cursor: 'pointer',
}

const compactTriggerStyle: CSSProperties = {
  width: 24,
  height: 24,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  borderRadius: 'var(--dsw-radius-sm)',
  border: 'none',
  backgroundColor: 'transparent',
  color: 'var(--dsw-alias-label-secondary)',
  cursor: 'pointer',
}

const menuStyle: CSSProperties = {
  position: 'absolute',
  top: 'calc(100% + 4px)',
  right: 0,
  minWidth: 176,
  padding: 5,
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  boxShadow: 'var(--dsw-elevation-overlay)',
  zIndex: 45,
  display: 'flex',
  flexDirection: 'column',
  gap: 2,
}

const itemStyle: CSSProperties = {
  width: '100%',
  padding: '7px 10px',
  border: 'none',
  borderRadius: 'var(--dsw-radius-sm)',
  backgroundColor: 'transparent',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 12.5,
  textAlign: 'left',
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const dangerItemStyle: CSSProperties = {
  color: 'var(--dsw-alias-state-error-primary)',
}

const armedItemStyle: CSSProperties = {
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-error-primary) 12%, transparent)',
  fontWeight: 600,
}

const disabledItemStyle: CSSProperties = {
  opacity: 0.45,
  cursor: 'not-allowed',
}
