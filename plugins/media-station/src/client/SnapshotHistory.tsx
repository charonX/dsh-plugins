import type { CSSProperties, ReactElement } from 'react'
import type { ArticleDetail, DraftSnapshot } from '../shared/api.ts'
import type { Translate } from './locales.ts'

export interface SnapshotHistoryProps {
  readonly article: ArticleDetail | null
  readonly activeSnapshotId: string | null
  readonly busyAction: string | null
  readonly onSelectSnapshot: (snapshot: DraftSnapshot) => void
  readonly onRollbackSnapshot: (snapshotId: string) => Promise<void>
  readonly t: Translate
}

function formatSnapshotTime(iso: string): string {
  const date = new Date(iso)
  const mm = String(date.getMonth() + 1).padStart(2, '0')
  const dd = String(date.getDate()).padStart(2, '0')
  const hh = String(date.getHours()).padStart(2, '0')
  const mi = String(date.getMinutes()).padStart(2, '0')
  return `${mm}/${dd} ${hh}:${mi}`
}

export function SnapshotHistory(props: SnapshotHistoryProps): ReactElement {
  const article = props.article
  return (
    <div style={rootStyle}>
      <div style={headerStyle}>
        <span style={titleStyle}>{props.t('snapshotHistoryTitle')} {article ? `(${article.snapshots.length})` : ''}</span>
        <span style={mutedStyle}>.history/</span>
      </div>
      {article === null || article.snapshots.length === 0 ? (
        <div style={emptyStyle}>{props.t('snapshotHistoryEmpty')}</div>
      ) : (
        article.snapshots.map((snapshot) => {
          const selected = snapshot.id === props.activeSnapshotId
          return (
            <div
              key={snapshot.id}
              style={{
                ...cardStyle,
                ...(selected ? selectedCardStyle : {}),
              }}
            >
              <div style={rowStyle}>
                <span style={badgeStyle}>{snapshot.source}</span>
                <span style={mutedStyle}>{formatSnapshotTime(snapshot.createdAt)}</span>
              </div>
              <div style={labelStyle}>{snapshot.label}</div>
              <div style={rowStyle}>
                <button type="button" onClick={() => props.onSelectSnapshot(snapshot)} style={linkBtnStyle}>
                  {props.t('snapshotCompare')}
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

const headerStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
}

const titleStyle: CSSProperties = {
  fontSize: 12,
  fontWeight: 600,
  color: 'var(--dsw-alias-label-primary)',
}

const mutedStyle: CSSProperties = {
  fontSize: 10,
  color: 'var(--dsw-alias-label-tertiary)',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
}

const emptyStyle: CSSProperties = {
  padding: 12,
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  fontSize: 12,
  lineHeight: 1.7,
  color: 'var(--dsw-alias-label-tertiary)',
}

const cardStyle: CSSProperties = {
  padding: 10,
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
}

const selectedCardStyle: CSSProperties = {
  borderColor: 'var(--dsw-alias-state-success-primary)',
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 7%, var(--dsw-alias-bg-layer-1))',
}

const rowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
}

const badgeStyle: CSSProperties = {
  fontSize: 10,
  padding: '1px 6px',
  borderRadius: 999,
  backgroundColor: 'var(--dsw-alias-bg-layer-3)',
  color: 'var(--dsw-alias-label-secondary)',
}

const labelStyle: CSSProperties = {
  fontSize: 12,
  lineHeight: 1.5,
  color: 'var(--dsw-alias-label-primary)',
}

const linkBtnStyle: CSSProperties = {
  padding: 0,
  border: 'none',
  background: 'transparent',
  color: 'var(--dsw-alias-state-success-primary)',
  fontSize: 11,
  cursor: 'pointer',
}

const rollbackBtnStyle: CSSProperties = {
  padding: '3px 8px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 11,
  cursor: 'pointer',
}
