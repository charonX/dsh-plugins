import type { CSSProperties, ReactElement } from 'react'
import type { ArticleSummary, PlatformId } from '../shared/api.ts'
import {
  filterDraftArticles,
  formatShortTimestamp,
  getArticlePlatformBadges,
  resolveArticleStatusKind,
  type ArticleStatusKind,
} from '../shared/layoutHelpers.ts'
import { IconPlus, IconSearch } from './Icons.tsx'
import type { Translate } from './locales.ts'

export interface DraftCatalogProps {
  readonly articles: readonly ArticleSummary[]
  readonly activeSlug: string | null
  readonly filterText: string
  readonly onFilterChange: (value: string) => void
  readonly onOpenCreateModal: () => void
  readonly onGoTopics: () => void
  readonly onOpenArticle: (slug: string) => Promise<void> | void
  readonly onOpenPublish: (slug: string) => Promise<void> | void
  readonly t: Translate
}

const PLATFORM_LABEL_KEY: Record<PlatformId, string> = {
  wechat: 'platformWechat',
  xiaohongshu: 'platformXiaohongshuTuwen',
  'wechat-tuwen': 'platformXiaohongshuTuwen',
}

function statusMeta(kind: ArticleStatusKind, t: Translate): { label: string; style: CSSProperties } {
  if (kind === 'published') {
    return {
      label: t('statusPublished'),
      style: {
        ...statusTagBaseStyle,
        color: 'var(--dsw-alias-state-success-primary)',
        borderColor: 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 28%, transparent)',
        backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, transparent)',
      },
    }
  }
  if (kind === 'review') {
    return {
      label: t('statusReview'),
      style: {
        ...statusTagBaseStyle,
        color: 'var(--dsw-alias-brand-primary)',
        borderColor: 'color-mix(in srgb, var(--dsw-alias-brand-primary) 28%, transparent)',
        backgroundColor: 'color-mix(in srgb, var(--dsw-alias-brand-primary) 10%, transparent)',
      },
    }
  }
  return {
    label: t('statusDraft'),
    style: {
      ...statusTagBaseStyle,
      color: 'var(--dsw-alias-label-secondary)',
      borderColor: 'var(--dsw-alias-border-l1)',
      backgroundColor: 'var(--dsw-alias-bg-layer-2)',
    },
  }
}

export function DraftCatalog(props: DraftCatalogProps): ReactElement {
  const filtered = filterDraftArticles(props.articles, props.filterText)
  const hasFilter = props.filterText.trim().length > 0
  const countLabel = hasFilter
    ? props.t('catalogFiltered', { shown: filtered.length, total: props.articles.length })
    : props.t('catalogTotal', { count: props.articles.length })

  if (props.articles.length === 0) {
    return (
      <div style={rootStyle}>
        <div style={emptyPanelStyle}>
          <strong style={emptyTitleStyle}>{props.t('catalogEmptyTitle')}</strong>
          <span style={emptySubStyle}>{props.t('catalogEmptyHint')}</span>
          <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
            <button type="button" onClick={props.onOpenCreateModal} style={primaryBtnStyle}>
              <IconPlus size={13} />
              <span>{props.t('newArticle')}</span>
            </button>
            <button type="button" onClick={props.onGoTopics} style={secondaryBtnStyle}>
              {props.t('catalogStartFromTopic')}
            </button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div style={rootStyle}>
      <div style={innerContainerStyle}>
        <div style={toolbarStyle}>
          <div style={searchWrapStyle}>
            <span style={{ color: 'var(--dsw-alias-label-tertiary)', display: 'inline-flex', flexShrink: 0 }}>
              <IconSearch size={13} />
            </span>
            <input
              type="text"
              value={props.filterText}
              onChange={(event) => props.onFilterChange(event.target.value)}
              placeholder={props.t('filterPlaceholder')}
              style={searchInputStyle}
            />
          </div>
          <span style={countMetaStyle}>{countLabel}</span>
        </div>

        {filtered.length === 0 ? (
          <div style={emptyPanelStyle}>
            <span style={emptySubStyle}>{props.t('emptyListHint')}</span>
          </div>
        ) : (
          <div style={gridStyle}>
            {filtered.map((item) => {
              const isActive = item.slug === props.activeSlug
              const status = statusMeta(resolveArticleStatusKind(item), props.t)
              const platformBadges = getArticlePlatformBadges(item)
              const updatedLabel = formatShortTimestamp(item.updatedAt)

              return (
                <div
                  key={item.slug}
                  role="button"
                  tabIndex={0}
                  onClick={() => void props.onOpenArticle(item.slug)}
                  onKeyDown={(event) => {
                    if (event.target !== event.currentTarget) return
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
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
                      <span style={status.style}>{status.label}</span>
                      {isActive && (
                        <span style={editingBadgeStyle}>{props.t('catalogEditingBadge')}</span>
                      )}
                    </div>
                    {updatedLabel && <span style={timeMetaStyle}>{updatedLabel}</span>}
                  </div>

                  <div style={cardTitleStyle} title={item.title || item.slug}>
                    {item.title || item.slug}
                  </div>

                  <div style={cardBottomRowStyle}>
                    <div style={metaLeftStyle}>
                      <span>{item.wordCount.toLocaleString()} {props.t('words')}</span>
                      {platformBadges.length > 0 && (
                        <span>
                          · {platformBadges.map((platform) => props.t(PLATFORM_LABEL_KEY[platform])).join(' / ')}
                        </span>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation()
                        void props.onOpenPublish(item.slug)
                      }}
                      style={publishShortcutBtnStyle}
                    >
                      {props.t('goToPublishShort')}
                    </button>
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

const rootStyle: CSSProperties = {
  flex: 1,
  minHeight: 0,
  minWidth: 0,
  overflowY: 'auto',
  overflowX: 'hidden',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  padding: '20px 24px 40px',
}

const innerContainerStyle: CSSProperties = {
  width: '100%',
  maxWidth: 1200,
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
}

const searchWrapStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 7,
  width: 260,
  maxWidth: '100%',
  padding: '6px 11px',
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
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

const countMetaStyle: CSSProperties = {
  fontSize: 12,
  color: 'var(--dsw-alias-label-tertiary)',
  whiteSpace: 'nowrap',
}

const emptyPanelStyle: CSSProperties = {
  margin: '40px auto',
  maxWidth: 440,
  padding: '40px 28px',
  borderRadius: 'var(--dsw-radius-lg)',
  border: '1px dashed var(--dsw-alias-border-l3)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  textAlign: 'center',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  gap: 10,
}

const emptyTitleStyle: CSSProperties = {
  fontSize: 15,
  fontWeight: 600,
  color: 'var(--dsw-alias-label-primary)',
}

const emptySubStyle: CSSProperties = {
  fontSize: 12.5,
  color: 'var(--dsw-alias-label-secondary)',
  lineHeight: 1.6,
}

const primaryBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  padding: '6px 13px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: 'none',
  backgroundColor: 'var(--dsw-alias-brand-primary)',
  color: 'var(--dsw-alias-label-primary-foreground)',
  fontSize: 12.5,
  fontWeight: 600,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const secondaryBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  padding: '6px 12px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 12.5,
  fontWeight: 500,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const gridStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))',
  gap: 14,
}

const cardStyle: CSSProperties = {
  padding: '16px 18px',
  borderRadius: 'var(--dsw-radius-lg)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  boxShadow: 'var(--dsw-elevation-panel)',
  cursor: 'pointer',
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
  minWidth: 0,
  minHeight: 132,
  transition: 'border-color 120ms ease',
}

const cardActiveStyle: CSSProperties = {
  borderColor: 'var(--dsw-alias-brand-primary)',
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-brand-primary) 3%, var(--dsw-alias-bg-layer-1))',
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
  fontSize: 11,
  fontWeight: 600,
  lineHeight: 1.4,
}

const editingBadgeStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  padding: '2px 7px',
  borderRadius: 'var(--dsw-radius-sm)',
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-brand-primary) 10%, transparent)',
  color: 'var(--dsw-alias-brand-primary)',
  fontSize: 11,
  fontWeight: 600,
  lineHeight: 1.4,
}

const cardTitleStyle: CSSProperties = {
  fontSize: 15,
  fontWeight: 600,
  color: 'var(--dsw-alias-label-primary)',
  lineHeight: 1.45,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  display: '-webkit-box',
  WebkitLineClamp: 2,
  WebkitBoxOrient: 'vertical',
}

const cardBottomRowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  marginTop: 'auto',
  paddingTop: 10,
  borderTop: '1px solid var(--dsw-alias-border-l1)',
}

const metaLeftStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  flexWrap: 'wrap',
  fontSize: 12,
  color: 'var(--dsw-alias-label-tertiary)',
  minWidth: 0,
}

const publishShortcutBtnStyle: CSSProperties = {
  padding: '3px 9px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 11.5,
  fontWeight: 500,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  flexShrink: 0,
}

const timeMetaStyle: CSSProperties = {
  fontSize: 11.5,
  color: 'var(--dsw-alias-label-tertiary)',
  whiteSpace: 'nowrap',
}
