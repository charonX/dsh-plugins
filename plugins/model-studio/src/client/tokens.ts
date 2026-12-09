export const COLORS = {
  layer1: 'var(--dsw-alias-bg-layer-1, #f8fafc)',
  layer2: 'var(--dsw-alias-bg-layer-2, #ffffff)',
  layer3: 'var(--dsw-alias-bg-layer-3, #f1f5f9)',
  text: 'var(--dsw-alias-label-primary, #111827)',
  secondary: 'var(--dsw-alias-label-secondary, #4b5563)',
  tertiary: 'var(--dsw-alias-label-tertiary, #6b7280)',
  brand: 'var(--dsw-alias-brand-primary, #2563eb)',
  onBrand: 'var(--dsw-alias-label-primary-foreground, #ffffff)',
  border: 'var(--dsw-alias-border-l1, rgba(0,0,0,0.08))',
  borderStrong: 'var(--dsw-alias-border-l2, rgba(0,0,0,0.14))',
  borderInput: 'var(--dsw-alias-border-l3, rgba(0,0,0,0.18))',
  error: 'var(--dsw-alias-state-error-primary, #dc2626)',
  warn: 'var(--dsw-alias-state-warn-primary, #d97706)',
  radiusSm: 'var(--dsw-radius-sm, 6px)',
  radiusMd: 'var(--dsw-radius-md, 8px)',
  radiusLg: 'var(--dsw-radius-lg, 12px)',
} as const

export const badgeStyle = {
  fontSize: 11,
  fontWeight: 400,
  letterSpacing: 0.2,
  color: COLORS.tertiary,
  border: `0.5px solid ${COLORS.border}`,
  borderRadius: COLORS.radiusSm,
  padding: '1px 6px',
} as const

export const hintStyle = {
  margin: '4px 0 0',
  fontSize: 12,
  lineHeight: 1.5,
  color: COLORS.tertiary,
} as const

export const errorStyle = {
  ...hintStyle,
  color: COLORS.error,
} as const

export const noticeStyle = {
  ...hintStyle,
  color: COLORS.secondary,
} as const

export const inputStyle = {
  boxSizing: 'border-box',
  width: '100%',
  height: 32,
  padding: '0 10px',
  border: `0.5px solid ${COLORS.borderInput}`,
  borderRadius: COLORS.radiusMd,
  font: 'inherit',
  fontSize: 14,
  lineHeight: '22px',
  background: COLORS.layer1,
  color: COLORS.text,
} as const

export const selectStyle = {
  ...inputStyle,
  appearance: 'none' as const,
  paddingRight: 32,
  cursor: 'pointer',
  backgroundImage:
    "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12' fill='none'%3E%3Cpath d='M3 4.5L6 7.5L9 4.5' stroke='%2381858C' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E\")",
  backgroundRepeat: 'no-repeat' as const,
  backgroundPosition: 'right 12px center',
  backgroundSize: '12px 12px',
} as const

export const fieldStyle = {
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  marginBottom: 14,
} as const

export const labelStyle = {
  fontSize: 12,
  lineHeight: '18px',
  fontWeight: 500,
  color: COLORS.secondary,
} as const

const controlBase = {
  boxSizing: 'border-box' as const,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 4,
  height: 36,
  padding: '0 14px',
  border: 'none',
  borderRadius: COLORS.radiusMd,
  font: 'inherit',
  fontSize: 14,
  lineHeight: '22px',
  cursor: 'pointer',
} as const

export const primaryButtonStyle = {
  ...controlBase,
  background: 'var(--dsw-alias-button-primary-fill, #2563eb)',
  color: COLORS.onBrand,
} as const

export const quietButtonStyle = {
  ...controlBase,
  border: `0.5px solid ${COLORS.borderInput}`,
  background: 'transparent',
  color: COLORS.text,
} as const

export const addButtonStyle = {
  ...controlBase,
  flex: '1 1 0',
  minWidth: 180,
  gap: 6,
  height: 44,
  border: `1px dashed ${COLORS.borderInput}`,
  borderRadius: COLORS.radiusLg,
  background: 'transparent',
  color: COLORS.text,
} as const

export const dialogRootStyle = {
  position: 'fixed' as const,
  inset: 0,
  zIndex: 1000,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 'max(24px, var(--dsh-frame-overlay-top, 24px)) 24px',
} as const

export const dialogMaskStyle = {
  position: 'absolute' as const,
  inset: 0,
  background: 'var(--dsw-alias-bg-mask-1, rgba(0, 0, 0, 0.32))',
  backdropFilter: 'var(--dsw-mask-blur)',
} as const

export const dialogStyle = {
  boxSizing: 'border-box' as const,
  position: 'relative' as const,
  zIndex: 1,
  display: 'flex',
  flexDirection: 'column' as const,
  gap: 20,
  width: 'min(560px, 100%)',
  maxHeight: '100%',
  padding: '0 0 24px',
  overflow: 'hidden',
  border: 0,
  borderRadius: 'var(--dsw-radius-panel, 12px)',
  background: COLORS.layer2,
  boxShadow: 'var(--dsw-elevation-prominent)',
} as const

export const dialogHeaderStyle = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  padding: '22px 14px 12px 24px',
} as const

export const dialogTitleStyle = {
  margin: 0,
  fontSize: 16,
  lineHeight: '24px',
  fontWeight: 500,
  color: COLORS.text,
} as const

export const dialogCloseStyle = {
  flex: 'none',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 28,
  height: 28,
  border: 'none',
  borderRadius: COLORS.radiusSm,
  background: 'transparent',
  color: COLORS.secondary,
  cursor: 'pointer',
  fontSize: 16,
} as const

export const dialogBodyStyle = {
  display: 'flex',
  flexDirection: 'column' as const,
  minWidth: 0,
  marginTop: 20,
  padding: '0 24px',
  overflowY: 'auto' as const,
} as const

export const dialogFooterStyle = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'flex-end',
  gap: 8,
  padding: '0 24px',
} as const

export const rowStyle = {
  display: 'flex',
  flexDirection: 'column',
  gap: 2,
  width: '100%',
  padding: '6px 8px',
  font: 'inherit',
  fontSize: 13,
  textAlign: 'left' as const,
  color: COLORS.text,
  background: 'transparent',
  border: `0.5px solid transparent`,
  borderRadius: COLORS.radiusSm,
  cursor: 'pointer',
} as const

export const selectedRowStyle = {
  ...rowStyle,
  background: COLORS.layer3,
  border: `0.5px solid ${COLORS.borderStrong}`,
} as const

export const listStyle = {
  display: 'flex',
  flexDirection: 'column',
  gap: 2,
  maxHeight: 320,
  overflowY: 'auto' as const,
  marginTop: 8,
  padding: 2,
} as const

export const rowHintStyle = {
  fontSize: 11,
  color: COLORS.tertiary,
  overflowWrap: 'anywhere' as const,
} as const

export const keyValueStyle = {
  display: 'grid',
  gridTemplateColumns: 'minmax(96px, auto) 1fr',
  gap: '4px 10px',
  margin: '8px 0 0',
  fontSize: 12,
} as const

export const keyStyle = {
  color: COLORS.tertiary,
} as const

export const valueStyle = {
  color: COLORS.secondary,
  overflowWrap: 'anywhere' as const,
} as const

export const groupStyle = {
  border: `0.5px solid ${COLORS.border}`,
  borderRadius: COLORS.radiusLg,
  background: COLORS.layer1,
  padding: '12px 14px',
  marginBottom: 14,
} as const

export const groupHeaderStyle = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  flexWrap: 'wrap' as const,
  paddingBottom: 10,
  borderBottom: `0.5px solid ${COLORS.border}`,
} as const

export const groupTitleStyle = {
  margin: 0,
  fontSize: 14,
  lineHeight: '22px',
  fontWeight: 500,
  color: COLORS.text,
} as const

export const pageTitleStyle = {
  margin: 0,
  fontSize: 16,
  lineHeight: '24px',
  fontWeight: 500,
  color: COLORS.text,
} as const

export const modelListStyle = {
  display: 'flex',
  flexDirection: 'column' as const,
  marginTop: 10,
  paddingLeft: 12,
  borderLeft: `2px solid ${COLORS.border}`,
} as const

export const modelRowStyle = {
  display: 'flex',
  flexDirection: 'column' as const,
  gap: 8,
  padding: '8px 0',
  borderTop: `0.5px solid ${COLORS.border}`,
} as const

export const firstModelRowStyle = {
  ...modelRowStyle,
  borderTop: 'none',
} as const

export const overridePanelStyle = {
  display: 'flex',
  flexDirection: 'column' as const,
  gap: 0,
  marginTop: 4,
  paddingLeft: 12,
  borderLeft: `2px solid ${COLORS.borderStrong}`,
} as const

export const metaStyle = {
  fontSize: 12,
  color: COLORS.tertiary,
} as const

export const modelNameStyle = {
  fontSize: 13,
  fontWeight: 500,
  color: COLORS.text,
} as const

export const rowActionStyle = {
  ...quietButtonStyleBase(),
  minWidth: 88,
  height: 28,
  padding: '0 10px',
  borderRadius: COLORS.radiusSm,
  fontSize: 12,
  lineHeight: '18px',
  marginLeft: 'auto',
  flex: 'none',
} as const

function quietButtonStyleBase() {
  return {
    boxSizing: 'border-box' as const,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    border: `0.5px solid ${COLORS.borderInput}`,
    background: 'transparent',
    color: COLORS.text,
    font: 'inherit',
    cursor: 'pointer',
  }
}

export const modelSummaryStyle = {
  display: 'flex',
  alignItems: 'center',
  gap: 10,
  flexWrap: 'wrap' as const,
} as const

export const codeStyle = {
  fontFamily: 'monospace',
  fontSize: 12,
  color: COLORS.secondary,
  overflowWrap: 'anywhere' as const,
} as const

export const actionsStyle = {
  display: 'flex',
  gap: 8,
  marginTop: 12,
  alignItems: 'center',
} as const
