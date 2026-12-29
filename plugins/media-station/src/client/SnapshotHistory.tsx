import type { CSSProperties, ReactElement } from 'react'
import type { ArticleDetail, DraftSnapshot, SnapshotSource } from '../shared/api.ts'
import type { Translate } from './locales.ts'

export interface SnapshotHistoryProps {
  readonly article: ArticleDetail | null
  readonly activeSnapshotId: string | null
  readonly diffMode: boolean
  readonly busyAction: string | null
  readonly onToggleSnapshotDiff: (snapshot: DraftSnapshot) => void
  readonly onRollbackSnapshot: (snapshotId: string) => Promise<void>
  readonly t: Translate
}

function formatSnapshotTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const mm = String(date.getMonth() + 1).padStart(2, '0')
  const dd = String(date.getDate()).padStart(2, '0')
  const hh = String(date.getHours()).padStart(2, '0')
  const mi = String(date.getMinutes()).padStart(2, '0')
  return `${mm}/${dd} ${hh}:${mi}`
}

function sourceLabel(source: SnapshotSource): string {
  if (source === 'manual') return '手动存版'
  if (source === 'rollback') return '恢复前备份'
  if (source === 'agent' || source === 'skill' || source === 'selection-rewrite') return 'AI 修改'
  return '自动留档'
}

export function SnapshotHistory(props: SnapshotHistoryProps): ReactElement {
  const article = props.article
  return (
    <div style={rootStyle}>
      <div style={hintStyle}>{props.t('snapshotRollbackHint')}</div>
      {article === null || article.snapshots.length === 0 ? (
        <div style={emptyStyle}>{props.t('snapshotHistoryEmpty')}</div>
      ) : (
        article.snapshots.map((snapshot) => {
          const comparing = props.diffMode && snapshot.id === props.activeSnapshotId
          return (
            <div
              key={snapshot.id}
              style={{
                ...cardStyle,
                ...(comparing ? selectedCardStyle : {}),
              }}
            >
              <div style={rowStyle}>
                <span style={badgeStyle}>{sourceLabel(snapshot.source)}</span>
                <span style={mutedStyle}>{formatSnapshotTime(snapshot.createdAt)}</span>
              </div>
              <div style={labelStyle}>{snapshot.label}</div>
              <div style={rowStyle}>
                <button
                  type="button"
                  onClick={() => props.onToggleSnapshotDiff(snapshot)}
                  style={{ ...linkBtnStyle, ...(comparing ? activeLinkBtnStyle : {}) }}
                >
                  {comparing ? props.t('snapshotHideCompare') : props.t('snapshotCompare')}
                </button>
                <button
                  type="button"
                  disabled={props.busyAction !== null}
                  onClick={() => void props.onRollbackSnapshot(snapshot.id)}
                  style={rollbackBtnStyle}
                >
                  {props.t('snapshotRollback')}
                </button>
              </div>
            </div>
          )
        })
      )}
    </div>
  )
}

const rootStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 9,
  padding: 12,
  overflowY: 'auto',
  flex: 1,
  minHeight: 0,
}

const hintStyle: CSSProperties = {
  fontSize: 11.5,
  color: 'var(--dsw-alias-label-tertiary)',
  lineHeight: 1.5,
}

const mutedStyle: CSSProperties = {
  fontSize: 11,
  color: 'var(--dsw-alias-label-tertiary)',
}

const emptyStyle: CSSProperties = {
  padding: 14,
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px dashed var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  fontSize: 12,
  lineHeight: 1.65,
  color: 'var(--dsw-alias-label-tertiary)',
}

const cardStyle: CSSProperties = {
  padding: '10px 12px',
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
}

const selectedCardStyle: CSSProperties = {
  borderColor: 'var(--dsw-alias-brand-primary)',
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-brand-primary) 5%, var(--dsw-alias-bg-layer-1))',
}

const rowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
}

const badgeStyle: CSSProperties = {
  fontSize: 10.5,
  padding: '1px 6px',
  borderRadius: 'var(--dsw-radius-sm)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-secondary)',
}

const labelStyle: CSSProperties = {
  fontSize: 12.5,
  lineHeight: 1.45,
  color: 'var(--dsw-alias-label-primary)',
}

const linkBtnStyle: CSSProperties = {
  padding: '3px 8px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 11.5,
  cursor: 'pointer',
}

const activeLinkBtnStyle: CSSProperties = {
  borderColor: 'var(--dsw-alias-brand-primary)',
  color: 'var(--dsw-alias-brand-primary)',
}

const rollbackBtnStyle: CSSProperties = {
  padding: '3px 8px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 11.5,
  cursor: 'pointer',
}
