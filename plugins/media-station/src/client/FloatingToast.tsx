import type { CSSProperties, ReactElement } from 'react'

export interface NotifyOptions {
  readonly undoLabel?: string
  readonly onUndo?: () => void
}

export interface ToastState extends NotifyOptions {
  readonly id: number
  readonly type: 'info' | 'error'
  readonly text: string
}

export interface FloatingToastProps {
  readonly toast: ToastState | null
  readonly onClose: () => void
  readonly closeLabel: string
}

export function FloatingToast(props: FloatingToastProps): ReactElement | null {
  const { toast, onClose, closeLabel } = props
  if (toast === null) return null

  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        ...toastStyle,
        borderColor: toast.type === 'error'
          ? 'color-mix(in srgb, var(--dsw-alias-state-error-primary) 45%, var(--dsw-alias-border-l2))'
          : 'var(--dsw-alias-border-l2)',
      }}
    >
      <span
        style={{
          ...dotStyle,
          backgroundColor: toast.type === 'error'
            ? 'var(--dsw-alias-state-error-primary)'
            : 'var(--dsw-alias-state-success-primary)',
        }}
      />
      <span style={textStyle}>{toast.text}</span>
      {toast.onUndo && toast.undoLabel && (
        <button
          type="button"
          onClick={() => {
            const action = toast.onUndo
            onClose()
            action?.()
          }}
          style={undoBtnStyle}
        >
          {toast.undoLabel}
        </button>
      )}
      <button type="button" onClick={onClose} style={closeBtnStyle} aria-label={closeLabel}>
        {closeLabel}
      </button>
    </div>
  )
}

const toastStyle: CSSProperties = {
  position: 'fixed',
  right: 20,
  bottom: 20,
  zIndex: 60,
  maxWidth: 440,
  display: 'inline-flex',
  alignItems: 'center',
  gap: 10,
  padding: '9px 13px',
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  boxShadow: 'var(--dsw-elevation-overlay)',
  fontSize: 12.5,
}

const dotStyle: CSSProperties = {
  width: 7,
  height: 7,
  borderRadius: 999,
  flexShrink: 0,
}

const textStyle: CSSProperties = {
  lineHeight: 1.45,
  wordBreak: 'break-word',
}

const undoBtnStyle: CSSProperties = {
  padding: '3px 9px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 35%, transparent)',
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-brand-primary) 10%, transparent)',
  color: 'var(--dsw-alias-brand-primary)',
  fontSize: 12,
  fontWeight: 600,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  flexShrink: 0,
}

const closeBtnStyle: CSSProperties = {
  padding: '2px 5px',
  border: 'none',
  backgroundColor: 'transparent',
  color: 'var(--dsw-alias-label-tertiary)',
  fontSize: 11.5,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  flexShrink: 0,
}
