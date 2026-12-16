import type { CSSProperties, ReactElement } from 'react'
import type { ArticleSummary, MediaStationSettingsView, PlatformId } from '../shared/api.ts'
import {
  filterDraftArticles,
  formatShortTimestamp,
  getArticlePlatformBadges,
  resolveArticleStatusKind,
  shortDraftsDirLabel,
  type ArticleStatusKind,
} from '../shared/layoutHelpers.ts'
import { IconFile, IconFolder, IconPen, IconPlus, IconSearch } from './Icons.tsx'
import type { Translate } from './locales.ts'

export interface DraftCatalogProps {
  readonly articles: readonly ArticleSummary[]
  readonly activeSlug: string | null
  readonly settings: MediaStationSettingsView | null
  readonly filterText: string
  readonly onFilterChange: (value: string) => void
  readonly creatingTitle: string | null
  readonly creatingMode: 'article' | 'draft'
  readonly onCreatingTitleChange: (value: string | null) => void
  readonly onBeginCreate: (mode: 'article' | 'draft') => Promise<void>
  readonly onSubmitCreate: () => Promise<void>
  readonly onOpenArticle: (slug: string) => Promise<void>
  readonly onMigrateLegacy: (slug: string) => Promise<void>
  readonly busyAction: string | null
  readonly t: Translate
}

const PLATFORM_LABEL_KEY: Record<PlatformId, string> = {
  wechat: 'platformWechat',
  xiaohongshu: 'platformXiaohongshu',
  'wechat-tuwen': 'platformWechatTuwen',
}

function statusPillStyle(kind: ArticleStatusKind): CSSProperties {
  if (kind === 'legacy') {
    return {
      ...statusTagBaseStyle,
      color: 'var(--dsw-alias-state-warn-primary)',
      borderColor: 'color-mix(in srgb, var(--dsw-alias-state-warn-primary) 35%, transparent)',
      backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-warn-primary) 12%, transparent)',
    }
  }
  if (kind === 'published') {
    return {
      ...statusTagBaseStyle,
      color: 'var(--dsw-alias-state-success-primary)',
      borderColor: 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 35%, transparent)',
      backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 12%, transparent)',
    }
  }
  if (kind === 'review') {
    return {
      ...statusTagBaseStyle,
      color: 'var(--dsw-alias-brand-primary)',
      borderColor: 'color-mix(in srgb, var(--dsw-alias-brand-primary) 35%, transparent)',
      backgroundColor: 'color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent)',
    }
  }
  return {
    ...statusTagBaseStyle,
    color: 'var(--dsw-alias-label-secondary)',
    borderColor: 'var(--dsw-alias-border-l2)',
    backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  }
}

export function DraftCatalog(props: DraftCatalogProps): ReactElement {
  const filtered = filterDraftArticles(props.articles, props.filterText)
  const hasFilter = props.filterText.trim().length > 0
  const countLabel = hasFilter
    ? props.t('catalogFiltered', { shown: filtered.length, total: props.articles.length })
    : props.t('catalogTotal', { count: props.articles.length })

  return (
    <div style={rootStyle}>
      <div style={innerContainerStyle}>
        <div style={toolbarStyle}>
          <div style={toolbarLeftStyle}>
            <div style={searchWrapStyle}>
              <span style={{ color: 'var(--dsw-alias-label-tertiary)', display: 'inline-flex', flexShrink: 0 }}>
                <IconSearch size={13} />
              </span>
              <input
                type="text"
                value={props.filterText}
                onChange={(e) => props.onFilterChange(e.target.value)}
                placeholder={props.t('filterPlaceholder')}
                style={searchInputStyle}
              />
            </div>

            {props.settings && (
              <span style={pathHintStyle} title={props.settings.draftsDir}>
                {shortDraftsDirLabel(props.settings.draftsDir)}
              </span>
            )}
            <span style={countBadgeStyle}>{countLabel}</span>
          </div>

          <div style={toolbarActionsStyle}>
            <button
              type="button"
              disabled={props.busyAction !== null}
              onClick={() => void props.onBeginCreate('draft')}
              style={writeDraftBtnStyle}
            >
              <IconPen size={13} />
              <span>{props.t('writeDraft')}</span>
            </button>
            <button
              type="button"
              disabled={props.busyAction !== null}
              onClick={() => void props.onBeginCreate('article')}
              style={newBtnStyle}
            >
              <IconPlus size={13} />
              <span>{props.t('newArticle')}</span>
            </button>
          </div>
        </div>

        {props.creatingTitle !== null && (
          <div style={createBoxStyle}>
            <input
              type="text"
              autoFocus
              value={props.creatingTitle}
              onChange={(e) => props.onCreatingTitleChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void props.onSubmitCreate()
                if (e.key === 'Escape') props.onCreatingTitleChange(null)
              }}
              placeholder={props.t(props.creatingMode === 'draft' ? 'createDraftPlaceholder' : 'createPlaceholder')}
              style={createInputStyle}
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button
                type="button"
                onClick={() => props.onCreatingTitleChange(null)}
                style={ghostBtnStyle}
              >
                {props.t('cancel')}
              </button>
              <button
                type="button"
                disabled={props.busyAction !== null || !props.creatingTitle.trim()}
                onClick={() => void props.onSubmitCreate()}
                style={newBtnStyle}
              >
                {props.t('create')}
              </button>
            </div>
          </div>
        )}

        {filtered.length === 0 ? (
          <div style={emptyStateStyle}>
            {hasFilter ? props.t('emptyListHint') : props.t('catalogEmptyHint')}
          </div>
        ) : (
          <div style={gridStyle}>
            {filtered.map((item) => {
              const isActive = item.slug === props.activeSlug
              const isLegacy = item.kind === 'legacy-file'
              const statusKind = resolveArticleStatusKind(item)
              const statusLabel = isLegacy ? props.t('legacyTag') : (item.status || 'draft')
              const platformBadges = getArticlePlatformBadges(item)
              const updatedLabel = formatShortTimestamp(item.updatedAt)

              return (
                <div
                  key={item.slug}
                  role="button"
                  tabIndex={0}
                  onClick={() => void props.onOpenArticle(item.slug)}
                  onKeyDown={(e) => {
                    if (e.target !== e.currentTarget) return
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      void props.onOpenArticle(item.slug)
                    }
                  }}
                  style={{
                    ...cardStyle,
                    ...(isActive ? cardActiveStyle : {}),
                  }}
                >
                  <div style={cardTopRowStyle}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', minWidth: 0 }}>
                      <span style={statusPillStyle(statusKind)}>{statusLabel}</span>
                      {isActive && (
                        <span style={editingBadgeStyle}>{props.t('catalogEditingBadge')}</span>
                      )}
                    </div>
                    <span
                      style={{
                        color: isLegacy
                          ? 'var(--dsw-alias-state-warn-primary)'
                          : isActive
                            ? 'var(--dsw-alias-state-success-primary)'
                            : 'var(--dsw-alias-label-tertiary)',
                        display: 'inline-flex',
                        flexShrink: 0,
                      }}
                    >
                      {isLegacy ? <IconFile size={14} /> : <IconFolder size={14} />}
                    </span>
                  </div>

                  <div style={cardTitleStyle} title={item.title}>
                    {item.title || item.slug}
                  </div>

                  <div style={cardSlugStyle} title={item.slug}>
                    {isLegacy ? `${item.slug} · ${props.t('legacyHint')}` : item.slug}
                  </div>

                  <div style={metricsRowStyle}>
                    <span>{item.wordCount.toLocaleString()} {props.t('words')}</span>
                    <span>{props.t('catalogSnapshots')} {item.snapshotCount}</span>
                    <span>{props.t('catalogAssets')} {item.assetCount}</span>
                    <span>{props.t('catalogAiChecks')} {item.aiCheckCount}</span>
                  </div>

                  <div style={cardBottomRowStyle}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap', minWidth: 0 }}>
                      {platformBadges.map((platform) => (
                        <span key={platform} style={platformBadgeStyle}>
                          {props.t(PLATFORM_LABEL_KEY[platform])}
                        </span>
                      ))}
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                      {isLegacy && (
                        <button
                          type="button"
                          disabled={props.busyAction !== null}
                          onClick={(e) => {
                            e.stopPropagation()
                            void props.onMigrateLegacy(item.slug)
                          }}
                          style={migrateBtnStyle}
                        >
                          {busyMigrateLabel(props.busyAction, item.slug, props.t)}
                        </button>
                      )}
                      {updatedLabel && <span style={timeMetaStyle}>{updatedLabel}</span>}
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}

function busyMigrateLabel(busyAction: string | null, slug: string, t: Translate): string {
  return busyAction === `migrate-${slug}` ? t('saving') : t('migrateLegacy')
}

const rootStyle: CSSProperties = {
  flex: 1,
  minHeight: 0,
  minWidth: 0,
  overflowY: 'auto',
  overflowX: 'hidden',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  padding: '20px 24px 36px',
}

const innerContainerStyle: CSSProperties = {
  width: '100%',
  maxWidth: 1360,
  margin: '0 auto',
  display: 'flex',
  flexDirection: 'column',
  gap: 16,
  minWidth: 0,
}

const toolbarStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  flexWrap: 'wrap',
  gap: 12,
  padding: '12px 14px',
  borderRadius: 'var(--dsw-radius-lg)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
}

const toolbarLeftStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  flexWrap: 'wrap',
  gap: 10,
  flex: '1 1 320px',
  minWidth: 0,
}

const searchWrapStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 7,
  flex: '1 1 220px',
  maxWidth: 340,
  minWidth: 160,
  padding: '6px 10px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
}

const searchInputStyle: CSSProperties = {
  flex: 1,
  minWidth: 0,
  border: 'none',
  outline: 'none',
  backgroundColor: 'transparent',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 12.5,
}

const pathHintStyle: CSSProperties = {
  fontSize: 11.5,
  color: 'var(--dsw-alias-label-tertiary)',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  maxWidth: 280,
}

const countBadgeStyle: CSSProperties = {
  fontSize: 11.5,
  padding: '2px 8px',
  borderRadius: 'var(--dsw-radius-sm)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  border: '1px solid var(--dsw-alias-border-l1)',
  color: 'var(--dsw-alias-label-secondary)',
  whiteSpace: 'nowrap',
}

const toolbarActionsStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  flexShrink: 0,
}

const writeDraftBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  padding: '6px 12px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid color-mix(in srgb, var(--dsw-alias-state-success-primary) 35%, var(--dsw-alias-border-l2))',
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, var(--dsw-alias-bg-layer-1))',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 12,
  fontWeight: 600,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const newBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  padding: '6px 12px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: 'none',
  backgroundColor: 'var(--dsw-alias-state-success-primary)',
  color: 'var(--dsw-alias-label-primary-foreground)',
  fontSize: 12,
  fontWeight: 600,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const createBoxStyle: CSSProperties = {
  padding: 12,
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
}

const createInputStyle: CSSProperties = {
  padding: '8px 10px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 13,
  outline: 'none',
}

const ghostBtnStyle: CSSProperties = {
  padding: '6px 10px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'transparent',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 12,
  cursor: 'pointer',
}

const emptyStateStyle: CSSProperties = {
  padding: '48px 24px',
  borderRadius: 'var(--dsw-radius-lg)',
  border: '1px dashed var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  textAlign: 'center',
  fontSize: 13,
  color: 'var(--dsw-alias-label-tertiary)',
  lineHeight: 1.7,
}

const gridStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fill, minmax(290px, 1fr))',
  gap: 14,
}

const cardStyle: CSSProperties = {
  padding: '14px 16px',
  borderRadius: 'var(--dsw-radius-lg)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  boxShadow: 'var(--dsw-elevation-panel)',
  cursor: 'pointer',
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  minWidth: 0,
  transition: 'border-color 120ms ease, background-color 120ms ease',
}

const cardActiveStyle: CSSProperties = {
  borderColor: 'var(--dsw-alias-state-success-primary)',
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 5%, var(--dsw-alias-bg-layer-1))',
}

const cardTopRowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
}

const statusTagBaseStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  padding: '2px 7px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid transparent',
  fontSize: 10.5,
  fontWeight: 600,
  lineHeight: 1.4,
  textTransform: 'lowercase',
}

const editingBadgeStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  padding: '2px 7px',
  borderRadius: 'var(--dsw-radius-sm)',
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 15%, transparent)',
  color: 'var(--dsw-alias-state-success-primary)',
  fontSize: 10.5,
  fontWeight: 600,
  lineHeight: 1.4,
}

const cardTitleStyle: CSSProperties = {
  fontSize: 14.5,
  fontWeight: 600,
  color: 'var(--dsw-alias-label-primary)',
  lineHeight: 1.45,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  display: '-webkit-box',
  WebkitLineClamp: 2,
  WebkitBoxOrient: 'vertical',
}

const cardSlugStyle: CSSProperties = {
  fontSize: 11.5,
  color: 'var(--dsw-alias-label-tertiary)',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}

const metricsRowStyle: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: '4px 10px',
  fontSize: 11.5,
  color: 'var(--dsw-alias-label-secondary)',
  paddingTop: 4,
  borderTop: '1px solid var(--dsw-alias-border-l1)',
}

const cardBottomRowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  marginTop: 'auto',
  paddingTop: 2,
}

const platformBadgeStyle: CSSProperties = {
  padding: '1px 6px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 10.5,
  fontWeight: 500,
}

const migrateBtnStyle: CSSProperties = {
  padding: '2px 8px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 40%, transparent)',
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-warn-primary) 14%, transparent)',
  color: 'var(--dsw-alias-state-warn-primary)',
  fontSize: 10.5,
  fontWeight: 600,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const timeMetaStyle: CSSProperties = {
  fontSize: 11,
  color: 'var(--dsw-alias-label-tertiary)',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  whiteSpace: 'nowrap',
}
