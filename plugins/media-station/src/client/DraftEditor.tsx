import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type ReactElement } from 'react'
import type { DraftSnapshot } from '../shared/api.ts'
import { computeLineDiff, diffStats } from '../shared/diff.ts'
import {
  extractFrontmatterDisplayPills,
  mapDisplayRangeToRaw,
  normalizeLineEndings,
  parseDraftDocument,
  resolveBlockPrefixLength,
  resolveImageBlockSource,
  resolveWikilinkDisplay,
  sanitizeExternalUrl,
  tokenizeDisplayInline,
  type DraftBlock,
} from '../shared/draftBlocks.ts'
import type { AigcBlockMark } from '../shared/aigc.ts'
import { mediaApi } from './api.ts'
import { IconChevron } from './Icons.tsx'

export interface SelectionRange {
  start: number
  end: number
  text: string
  blockIndex?: number
  paragraphIndex?: number | null
}

export interface FocusTarget {
  start: number
  end: number
  hint?: string
  nonce: number
}

export interface DraftEditorProps {
  readonly articleKey: number
  readonly content: string
  readonly snapshots: readonly DraftSnapshot[]
  readonly diffMode: boolean
  readonly sourceMode: boolean
  readonly activeSnapshotId: string | null
  readonly focusRange: FocusTarget | null
  readonly busy: boolean
  readonly onChange: (nextContent: string) => void
  readonly onBlur?: () => void
  readonly onConsumeFocusRange: () => void
  readonly onRequestSourceMode: () => void
  readonly onSelectSnapshotId: (id: string) => void
  readonly onSelectionChange?: (range: SelectionRange | null) => void
  readonly onRollback: (snapshotId: string) => Promise<void>
  readonly onExitDiff: () => void
  readonly mode?: 'workflow' | 'vault'
  readonly frontmatterLabel?: string
  readonly frontmatter?: Record<string, unknown>
  readonly linkResolution?: Record<string, string | null>
  readonly onOpenWikilink?: (targetPath: string, rawTarget: string) => void
  readonly assetBaseDir?: string
  readonly aigcMarks?: readonly AigcBlockMark[]
}

interface InlineRenderOptions {
  readonly linkResolution?: Record<string, string | null>
  readonly onOpenWikilink?: (targetPath: string, rawTarget: string) => void
  readonly interactive: boolean
}

function renderDisplayInline(
  text: string,
  options: InlineRenderOptions,
): Array<string | ReactElement> {
  return tokenizeDisplayInline(text).map((token, idx) => {
    if (token.kind === 'code') {
      return (
        <code key={idx} style={inlineCodeStyle}>
          {token.content}
        </code>
      )
    }
    if (token.kind === 'bold') {
      return (
        <strong key={idx} style={{ fontWeight: 700, color: 'var(--dsw-alias-label-primary)' }}>
          {token.content}
        </strong>
      )
    }
    if (token.kind === 'wikilink') {
      const state = resolveWikilinkDisplay(
        token.target,
        options.linkResolution,
        options.interactive && Boolean(options.onOpenWikilink),
      )
      if (state.status === 'resolved' && state.targetPath) {
        const resolvedPath = state.targetPath
        return (
          <span
            key={idx}
            role={options.interactive && options.onOpenWikilink ? 'button' : undefined}
            tabIndex={options.interactive && options.onOpenWikilink ? 0 : undefined}
            title={resolvedPath}
            onClick={(e) => {
              e.stopPropagation()
              if (!options.interactive || !options.onOpenWikilink) return
              if (window.getSelection()?.toString()) return
              options.onOpenWikilink(resolvedPath, token.target)
            }}
            onDoubleClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (!options.interactive || !options.onOpenWikilink) return
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                e.stopPropagation()
                options.onOpenWikilink(resolvedPath, token.target)
              }
            }}
            style={wikilinkResolvedStyle}
          >
            {token.content}
          </span>
        )
      }
      if (state.status === 'missing') {
        return (
          <span
            key={idx}
            title={`待编译或缺失链接：${token.target}`}
            style={wikilinkMissingStyle}
          >
            {token.content}
          </span>
        )
      }
      return (
        <span key={idx} style={wikilinkPlainStyle}>
          {token.content}
        </span>
      )
    }
    if (token.kind === 'link') {
      const safeUrl = sanitizeExternalUrl(token.url)
      if (safeUrl && options.interactive) {
        return (
          <a
            key={idx}
            href={safeUrl}
            target="_blank"
            rel="noreferrer"
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            style={externalLinkStyle}
          >
            {token.content}
          </a>
        )
      }
      return (
        <span
          key={idx}
          title={safeUrl ? undefined : '已过滤不安全链接协议'}
          style={safeUrl ? externalLinkStyle : unsafeLinkTextStyle}
        >
          {token.content}
        </span>
      )
    }
    return token.content
  })
}

function measureSelectionInContainer(
  container: HTMLElement,
  selection: Selection,
): { start: number; end: number } | null {
  if (selection.rangeCount === 0) return null
  const range = selection.getRangeAt(0)
  if (!container.contains(range.startContainer) || !container.contains(range.endContainer)) {
    return null
  }
  const preRange = document.createRange()
  preRange.selectNodeContents(container)
  preRange.setEnd(range.startContainer, range.startOffset)
  const start = preRange.toString().length

  const endRange = document.createRange()
  endRange.selectNodeContents(container)
  endRange.setEnd(range.endContainer, range.endOffset)
  const end = endRange.toString().length

  if (end <= start) return null
  return { start, end }
}

export function DraftEditor(props: DraftEditorProps): ReactElement {
  const isVaultMode = props.mode === 'vault'
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const blockTextareaRef = useRef<HTMLTextAreaElement | null>(null)
  const blockNodesRef = useRef<Map<number, HTMLDivElement>>(new Map())
  const blockTextNodesRef = useRef<Map<number, HTMLElement>>(new Map())
  const contentRef = useRef(props.content)
  contentRef.current = props.content
  const articleKeyRef = useRef(props.articleKey)
  articleKeyRef.current = props.articleKey
  const onConsumeFocusRef = useRef(props.onConsumeFocusRange)
  onConsumeFocusRef.current = props.onConsumeFocusRange
  const onRequestSourceRef = useRef(props.onRequestSourceMode)
  onRequestSourceRef.current = props.onRequestSourceMode

  const [frontmatterOpen, setFrontmatterOpen] = useState(!isVaultMode)
  const [editingBlock, setEditingBlock] = useState<{
    index: number
    start: number
    end: number
    draftValue: string
  } | null>(null)
  const [hoveredBlockIndex, setHoveredBlockIndex] = useState<number | null>(null)
  const [selection, setSelection] = useState<SelectionRange | null>(null)

  const normalizedContent = useMemo(() => normalizeLineEndings(props.content), [props.content])
  const parsed = useMemo(() => parseDraftDocument(normalizedContent), [normalizedContent])
  const aigcMarkByBlock = useMemo(() => {
    const marks = new Map<number, AigcBlockMark>()
    for (const mark of props.aigcMarks ?? []) marks.set(mark.blockIndex, mark)
    return marks
  }, [props.aigcMarks])
  const frontmatterPills = useMemo(
    () => extractFrontmatterDisplayPills(props.frontmatter),
    [props.frontmatter],
  )
  const hasFrontmatterPills = Boolean(
    frontmatterPills.type || frontmatterPills.status || frontmatterPills.date || frontmatterPills.tags.length > 0,
  )
  const renderInline = (text: string, interactive = true): Array<string | ReactElement> =>
    renderDisplayInline(text, {
      linkResolution: props.linkResolution,
      onOpenWikilink: props.onOpenWikilink,
      interactive,
    })

  useEffect(() => {
    setSelection(null)
    setEditingBlock(null)
    setFrontmatterOpen(!isVaultMode)
  }, [props.articleKey, isVaultMode])

  useEffect(() => {
    props.onSelectionChange?.(selection)
  }, [selection, props.onSelectionChange])

  useEffect(() => {
    if (props.sourceMode || (!isVaultMode && props.diffMode)) {
      setEditingBlock(null)
    }
  }, [props.sourceMode, props.diffMode, isVaultMode])

  useLayoutEffect(() => {
    const el = blockTextareaRef.current
    if (!el) return
    el.style.height = '0px'
    const nextHeight = Math.max(el.scrollHeight, 36)
    el.style.height = `${nextHeight}px`
  }, [editingBlock?.draftValue, editingBlock?.index])

  useEffect(() => {
    const focus = props.focusRange
    if (!focus || (!isVaultMode && props.diffMode)) return
    const latest = normalizeLineEndings(contentRef.current)
    const safeStart = Math.max(0, Math.min(focus.start, latest.length))
    const safeEnd = Math.max(safeStart, Math.min(focus.end, latest.length))
    const selectedText = latest.slice(safeStart, safeEnd)

    if (props.sourceMode) {
      const el = textareaRef.current
      if (el) {
        el.focus()
        el.setSelectionRange(safeStart, safeEnd)
        const beforeLines = latest.slice(0, safeStart).split('\n').length
        el.scrollTop = Math.max(0, (beforeLines - 4) * 28)
      }
      if (!isVaultMode && selectedText.trim()) {
        setSelection({ start: safeStart, end: safeEnd, text: selectedText })
      }
      onConsumeFocusRef.current()
      return
    }

    const doc = parseDraftDocument(latest)
    const hitBlock = doc.blocks.find((b) => safeStart >= b.start && safeStart <= b.end)
    if (hitBlock) {
      setEditingBlock(null)
      if (!isVaultMode) {
        const targetText = selectedText.trim() ? selectedText : hitBlock.raw
        const targetStart = selectedText.trim() ? safeStart : hitBlock.start
        const targetEnd = selectedText.trim() ? safeEnd : hitBlock.end
        setSelection({
          start: targetStart,
          end: targetEnd,
          text: targetText,
          blockIndex: hitBlock.index,
          paragraphIndex: hitBlock.paragraphIndex,
        })
      }
      const node = blockNodesRef.current.get(hitBlock.index)
      node?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      onConsumeFocusRef.current()
      return
    }

    onRequestSourceRef.current()
  }, [props.focusRange, props.diffMode, props.sourceMode, isVaultMode])

  const clearSelection = (): void => {
    setSelection(null)
  }

  const captureTextareaSelection = (): void => {
    if (isVaultMode) return
    const el = textareaRef.current
    if (!el) return
    const start = el.selectionStart
    const end = el.selectionEnd
    if (end > start) {
      const text = normalizedContent.slice(start, end)
      if (text.trim().length > 0) {
        setSelection({ start, end, text })
        return
      }
    }
    setSelection(null)
  }

  const captureBlockSelection = (event: MouseEvent<HTMLDivElement>, block: DraftBlock): void => {
    if (isVaultMode) return
    if (event.detail >= 2) return
    const sel = window.getSelection()
    if (!sel || sel.isCollapsed) return
    const textEl = blockTextNodesRef.current.get(block.index)
    if (!textEl) return
    const measured = measureSelectionInContainer(textEl, sel)
    if (!measured) return
    const picked = sel.toString()
    if (!picked.trim()) return

    let rangeStart: number | null = null
    let rangeEnd: number | null = null

    if (
      block.kind === 'paragraph'
      || block.kind === 'h1'
      || block.kind === 'h2'
      || block.kind === 'h3'
      || block.kind === 'h4'
    ) {
      const prefixLen = resolveBlockPrefixLength(block)
      const bodyRaw = block.raw.slice(prefixLen)
      const mapped = mapDisplayRangeToRaw(bodyRaw, measured.start, measured.end)
      if (mapped) {
        rangeStart = block.start + prefixLen + mapped.start
        rangeEnd = block.start + prefixLen + mapped.end
      }
    } else {
      const exactIdx = block.raw.indexOf(picked)
      if (exactIdx !== -1 && block.raw.indexOf(picked, exactIdx + 1) === -1) {
        rangeStart = block.start + exactIdx
        rangeEnd = rangeStart + picked.length
      }
    }

    setEditingBlock(null)
    if (rangeStart !== null && rangeEnd !== null && rangeEnd > rangeStart) {
      setSelection({
        start: rangeStart,
        end: rangeEnd,
        text: normalizedContent.slice(rangeStart, rangeEnd),
        blockIndex: block.index,
        paragraphIndex: block.paragraphIndex,
      })
    } else {
      setSelection({
        start: block.start,
        end: block.end,
        text: block.raw,
        blockIndex: block.index,
        paragraphIndex: block.paragraphIndex,
      })
    }
  }

  const startEditingBlock = (block: DraftBlock): void => {
    window.getSelection()?.removeAllRanges()
    clearSelection()
    setEditingBlock({
      index: block.index,
      start: block.start,
      end: block.end,
      draftValue: block.raw,
    })
  }

  const commitEditingBlock = (target: { start: number; end: number; draftValue: string } | null): void => {
    setEditingBlock(null)
    if (!target) return
    const latest = normalizeLineEndings(contentRef.current)
    const originalSlice = latest.slice(target.start, target.end)
    if (target.draftValue === originalSlice) return
    const nextContent = `${latest.slice(0, target.start)}${target.draftValue}${latest.slice(target.end)}`
    handleManualEdit(nextContent)
  }

  const handleManualEdit = (nextContent: string): void => {
    clearSelection()
    props.onChange(normalizeLineEndings(nextContent))
  }

  const activeSnapshot = useMemo(
    () => props.snapshots.find((s) => s.id === props.activeSnapshotId) ?? props.snapshots[0] ?? null,
    [props.snapshots, props.activeSnapshotId],
  )

  const historyLines = useMemo(() => {
    if (!props.diffMode || !activeSnapshot) return []
    return computeLineDiff(normalizeLineEndings(activeSnapshot.content), normalizedContent)
  }, [props.diffMode, activeSnapshot, normalizedContent])

  const stats = useMemo(() => diffStats(historyLines), [historyLines])

  if (!isVaultMode && props.diffMode) {
    return (
      <div style={canvasOuterStyle}>
        <div style={diffTopBarStyle}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--dsw-alias-label-primary)' }}>
              历史版本对比
            </span>
            {props.snapshots.length === 0 ? (
              <span style={{ fontSize: 12, color: 'var(--dsw-alias-label-tertiary)' }}>
                暂无历史版本
              </span>
            ) : (
              <select
                value={activeSnapshot?.id ?? ''}
                onChange={(e) => props.onSelectSnapshotId(e.target.value)}
                style={selectStyle}
              >
                {props.snapshots.map((snap) => (
                  <option key={snap.id} value={snap.id}>
                    {new Date(snap.createdAt).toLocaleString()} - {snap.label}
                  </option>
                ))}
              </select>
            )}
            {activeSnapshot && (
              <span style={{ fontSize: 12, color: 'var(--dsw-alias-label-secondary)' }}>
                +{stats.added} / -{stats.removed} 行
              </span>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            {activeSnapshot && (
              <button
                type="button"
                disabled={props.busy}
                onClick={() => void props.onRollback(activeSnapshot.id)}
                style={rejectBtnStyle}
              >
                回滚到此版本
              </button>
            )}
            <button type="button" onClick={props.onExitDiff} style={acceptBtnStyle}>
              返回底稿
            </button>
          </div>
        </div>

        <div style={diffScrollStyle}>
          {activeSnapshot === null ? (
            <div style={emptyDiffStyle}>还没有可对比的历史版本。</div>
          ) : historyLines.length === 0 ? (
            <div style={emptyDiffStyle}>当前底稿与所选版本内容完全一致。</div>
          ) : (
            historyLines.map((line, index) => {
              const rowBg = line.type === 'add'
                ? 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 13%, transparent)'
                : line.type === 'remove'
                  ? 'color-mix(in srgb, var(--dsw-alias-state-error-primary) 13%, transparent)'
                  : 'transparent'
              const marker = line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' '
              const markerColor = line.type === 'add'
                ? 'var(--dsw-alias-state-success-primary)'
                : line.type === 'remove'
                  ? 'var(--dsw-alias-state-error-primary)'
                  : 'var(--dsw-alias-label-tertiary)'
              return (
                <div key={index} style={{ ...diffRowStyle, backgroundColor: rowBg }}>
                  <span style={lineNumStyle}>{line.oldLine ?? ''}</span>
                  <span style={lineNumStyle}>{line.newLine ?? ''}</span>
                  <span style={{ ...diffMarkerStyle, color: markerColor }}>{marker}</span>
                  <span style={diffTextStyle}>{line.text || ' '}</span>
                </div>
              )
            })
          )}
        </div>
      </div>
    )
  }

  if (props.sourceMode) {
    return (
      <div style={canvasOuterStyle}>
        <textarea
          ref={textareaRef}
          value={normalizedContent}
          onChange={(e) => handleManualEdit(e.target.value)}
          onBlur={() => props.onBlur?.()}
          onMouseUp={captureTextareaSelection}
          onKeyUp={captureTextareaSelection}
          spellCheck={false}
          placeholder={isVaultMode ? '在这里编写或粘贴 Markdown 文档...' : '在这里编写或粘贴 Markdown 底稿...'}
          style={sourceTextareaStyle}
        />
      </div>
    )
  }

  const frontmatterHeaderText = props.frontmatterLabel ?? '文档属性'

  return (
    <div style={canvasOuterStyle}>
      <div style={paperScrollStyle}>
        <article style={paperCardStyle}>
          {(parsed.frontmatterBody !== null || hasFrontmatterPills) && (
            <div style={frontmatterBoxStyle}>
              <div style={frontmatterHeaderRowStyle}>
                {parsed.frontmatterBody !== null ? (
                  <button
                    type="button"
                    onClick={() => setFrontmatterOpen((prev) => !prev)}
                    style={frontmatterHeaderBtnStyle}
                  >
                    <IconChevron open={frontmatterOpen} size={11} />
                    <span>{frontmatterHeaderText}</span>
                  </button>
                ) : (
                  <span style={frontmatterHeaderStaticStyle}>{frontmatterHeaderText}</span>
                )}
                {hasFrontmatterPills && (
                  <div style={frontmatterPillsWrapStyle}>
                    {frontmatterPills.type && (
                      <span style={fmTypePillStyle}>{frontmatterPills.type}</span>
                    )}
                    {frontmatterPills.status && (
                      <span style={fmStatusPillStyle}>{frontmatterPills.status}</span>
                    )}
                    {frontmatterPills.date && (
                      <span style={fmMetaPillStyle}>{frontmatterPills.date}</span>
                    )}
                    {frontmatterPills.tags.map((tag) => (
                      <span key={tag} style={fmTagPillStyle}>
                        #{tag}
                      </span>
                    ))}
                  </div>
                )}
              </div>
              {parsed.frontmatterBody !== null && frontmatterOpen && (
                <pre style={frontmatterPreStyle}>{parsed.frontmatterBody || '（空 Frontmatter）'}</pre>
              )}
            </div>
          )}

          {parsed.blocks.length === 0 ? (
            <textarea
              value={normalizedContent}
              onChange={(e) => handleManualEdit(e.target.value)}
              placeholder={isVaultMode ? '文档正文为空，从这里开始编辑...' : '从这里开始写你的底稿...'}
              style={emptyDocTextareaStyle}
            />
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              {parsed.blocks.map((block) => {
                const isEditing = editingBlock?.index === block.index
                const isHovered = hoveredBlockIndex === block.index
                const aigcMark = aigcMarkByBlock.get(block.index)

                if (isEditing && editingBlock) {
                  return (
                    <div
                      key={block.id}
                      ref={(el) => {
                        if (el) blockNodesRef.current.set(block.index, el)
                        else blockNodesRef.current.delete(block.index)
                      }}
                      style={editingBlockWrapStyle}
                    >
                      <textarea
                        ref={blockTextareaRef}
                        autoFocus
                        rows={1}
                        value={editingBlock.draftValue}
                        onChange={(e) =>
                          setEditingBlock((curr) => (curr ? { ...curr, draftValue: e.target.value } : null))
                        }
                        onBlur={() => {
                          commitEditingBlock(editingBlock)
                          props.onBlur?.()
                        }}
                        onKeyDown={(e) => {
                          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                            e.preventDefault()
                            commitEditingBlock(editingBlock)
                          }
                          if (e.key === 'Escape') {
                            e.preventDefault()
                            setEditingBlock(null)
                          }
                        }}
                        style={inlineBlockTextareaStyle}
                      />
                    </div>
                  )
                }

                const resolvedImage = block.kind === 'image'
                  ? resolveImageBlockSource(block.imageSrc, props.assetBaseDir, mediaApi.vaultAssetUrl)
                  : null

                return (
                  <div
                    key={block.id}
                    ref={(el) => {
                      if (el) blockNodesRef.current.set(block.index, el)
                      else blockNodesRef.current.delete(block.index)
                    }}
                    onMouseEnter={() => setHoveredBlockIndex(block.index)}
                    onMouseLeave={() => setHoveredBlockIndex((curr) => (curr === block.index ? null : curr))}
                    onMouseUp={(e) => captureBlockSelection(e, block)}
                    onDoubleClick={() => startEditingBlock(block)}
                    style={{
                      ...blockContainerStyle,
                      backgroundColor: aigcMark
                        ? aigcMarkBackground(aigcMark.label)
                        : isHovered
                          ? 'color-mix(in srgb, var(--dsw-alias-bg-layer-3) 55%, transparent)'
                          : 'transparent',
                      ...(aigcMark
                        ? { boxShadow: `inset 3px 0 0 ${aigcMarkColor(aigcMark.label)}` }
                        : {}),
                    }}
                  >
                    {isHovered && block.kind !== 'hr' && (
                      <div
                        style={blockFloatToolsStyle}
                        onMouseUp={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          onMouseUp={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation()
                            startEditingBlock(block)
                          }}
                          style={miniToolBtnStyle}
                        >
                          编辑
                        </button>
                      </div>
                    )}

                    {aigcMark && (
                      <div style={aigcBadgeRowStyle}>
                        <span
                          style={{
                            ...aigcBadgeStyle,
                            color: aigcMarkColor(aigcMark.label),
                            backgroundColor: aigcMarkBackground(aigcMark.label),
                            border: `1px solid ${aigcMarkBorder(aigcMark.label)}`,
                          }}
                        >
                          {aigcMark.label === 1 ? 'AI' : '疑似 AI'} {Math.round(aigcMark.confidence * 100)}%
                        </span>
                      </div>
                    )}

                    <div
                      ref={(el) => {
                        if (el) blockTextNodesRef.current.set(block.index, el)
                        else blockTextNodesRef.current.delete(block.index)
                      }}
                    >
                      {block.kind === 'h1' && (
                        <h1 style={h1BlockStyle}>{renderInline(block.text)}</h1>
                      )}
                      {block.kind === 'h2' && (
                        <h2 style={h2BlockStyle}>{renderInline(block.text)}</h2>
                      )}
                      {block.kind === 'h3' && (
                        <h3 style={h3BlockStyle}>{renderInline(block.text)}</h3>
                      )}
                      {block.kind === 'h4' && (
                        <h4 style={h4BlockStyle}>{renderInline(block.text)}</h4>
                      )}
                      {block.kind === 'quote' && (
                        <blockquote style={quoteBlockStyle}>{renderInline(block.text)}</blockquote>
                      )}
                      {block.kind === 'code' && (
                        <pre style={codeBlockStyle}>{block.text}</pre>
                      )}
                      {block.kind === 'hr' && <hr style={hrBlockStyle} />}
                      {block.kind === 'table' && block.rows && block.rows.length > 0 && (
                        <div style={tableWrapStyle}>
                          <table style={tableStyle}>
                            <thead>
                              <tr>
                                {block.rows[0]!.map((cell, ci) => (
                                  <th key={ci} style={tableHeaderCellStyle}>
                                    {renderInline(cell)}
                                  </th>
                                ))}
                              </tr>
                            </thead>
                            {block.rows.length > 1 && (
                              <tbody>
                                {block.rows.slice(1).map((row, ri) => {
                                  const colCount = Math.max(block.rows![0]!.length, row.length)
                                  return (
                                    <tr key={ri}>
                                      {Array.from({ length: colCount }, (_, ci) => (
                                        <td key={ci} style={tableBodyCellStyle}>
                                          {renderInline(row[ci] ?? '')}
                                        </td>
                                      ))}
                                    </tr>
                                  )
                                })}
                              </tbody>
                            )}
                          </table>
                        </div>
                      )}
                      {block.kind === 'image' && resolvedImage && (
                        <figure style={figureBlockStyle} onClick={(e) => e.stopPropagation()}>
                          {resolvedImage.kind === 'image' ? (
                            <img
                              src={resolvedImage.src}
                              alt={block.imageAlt ?? ''}
                              style={figureImageStyle}
                            />
                          ) : (
                            <div style={figurePlaceholderStyle}>
                              <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--dsw-alias-label-secondary)' }}>
                                {block.imageAlt || '图片资源占位'}
                              </span>
                              <span style={monoMetaStyle}>{resolvedImage.label}</span>
                            </div>
                          )}
                          {block.imageAlt && (
                            <figcaption style={figcaptionStyle}>{block.imageAlt}</figcaption>
                          )}
                        </figure>
                      )}
                      {block.kind === 'list' && (
                        <div style={paragraphBlockStyle}>
                          {block.raw.split('\n').map((line, i) => (
                            <div key={i} style={{ paddingLeft: 10 }}>
                              {renderInline(line)}
                            </div>
                          ))}
                        </div>
                      )}
                      {block.kind === 'paragraph' && (
                        <p style={paragraphBlockStyle}>{renderInline(block.text)}</p>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}

        </article>
      </div>
    </div>
  )
}

const canvasOuterStyle: CSSProperties = {
  flex: 1,
  display: 'flex',
  flexDirection: 'column',
  minHeight: 0,
  minWidth: 0,
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
}

const paperScrollStyle: CSSProperties = {
  flex: 1,
  minWidth: 0,
  overflowY: 'auto',
  overflowX: 'hidden',
  padding: '18px 24px 48px',
}

const paperCardStyle: CSSProperties = {
  width: '100%',
  maxWidth: 760,
  boxSizing: 'border-box',
  minWidth: 0,
  margin: '0 auto',
  padding: '26px 32px 56px',
  borderRadius: 'var(--dsw-radius-lg)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  boxShadow: 'var(--dsw-elevation-panel)',
  display: 'flex',
  flexDirection: 'column',
  gap: 18,
}

const frontmatterBoxStyle: CSSProperties = {
  padding: '10px 14px',
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid var(--dsw-alias-border-l1)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
}

const frontmatterHeaderRowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  flexWrap: 'wrap',
  gap: 8,
}

const frontmatterHeaderBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  padding: 0,
  border: 'none',
  backgroundColor: 'transparent',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 12,
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  cursor: 'pointer',
}

const frontmatterHeaderStaticStyle: CSSProperties = {
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 12,
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
}

const frontmatterPillsWrapStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  flexWrap: 'wrap',
  gap: 5,
}

const fmBasePillStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  padding: '1px 7px',
  borderRadius: 'var(--dsw-radius-sm)',
  fontSize: 11,
  lineHeight: 1.5,
  border: '1px solid var(--dsw-alias-border-l2)',
}

const fmTypePillStyle: CSSProperties = {
  ...fmBasePillStyle,
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent)',
  borderColor: 'color-mix(in srgb, var(--dsw-alias-brand-primary) 28%, transparent)',
  color: 'var(--dsw-alias-brand-primary)',
  fontWeight: 600,
}

const fmStatusPillStyle: CSSProperties = {
  ...fmBasePillStyle,
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 12%, transparent)',
  borderColor: 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 28%, transparent)',
  color: 'var(--dsw-alias-state-success-primary)',
  fontWeight: 600,
}

const fmMetaPillStyle: CSSProperties = {
  ...fmBasePillStyle,
  backgroundColor: 'var(--dsw-alias-bg-layer-3)',
  color: 'var(--dsw-alias-label-secondary)',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
}

const fmTagPillStyle: CSSProperties = {
  ...fmBasePillStyle,
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-secondary)',
}

const frontmatterPreStyle: CSSProperties = {
  margin: 0,
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  fontSize: 12,
  lineHeight: 1.65,
  color: 'var(--dsw-alias-label-secondary)',
  whiteSpace: 'pre-wrap',
}

function aigcMarkColor(label: AigcBlockMark['label']): string {
  return label === 1
    ? 'var(--dsw-alias-state-error-primary)'
    : 'var(--dsw-alias-state-warn-primary)'
}

function aigcMarkBackground(label: AigcBlockMark['label']): string {
  return `color-mix(in srgb, ${aigcMarkColor(label)} 9%, transparent)`
}

function aigcMarkBorder(label: AigcBlockMark['label']): string {
  return `color-mix(in srgb, ${aigcMarkColor(label)} 35%, transparent)`
}

const aigcBadgeRowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  marginBottom: 4,
}

const aigcBadgeStyle: CSSProperties = {
  padding: '1px 6px',
  borderRadius: 'var(--dsw-radius-sm)',
  fontSize: 10.5,
  lineHeight: 1.4,
  fontWeight: 600,
  whiteSpace: 'nowrap',
}

const blockContainerStyle: CSSProperties = {
  position: 'relative',
  padding: '4px 8px',
  margin: '0 -8px',
  borderRadius: 'var(--dsw-radius-sm)',
  transition: 'background-color 100ms ease',
  minWidth: 0,
}

const blockFloatToolsStyle: CSSProperties = {
  position: 'absolute',
  top: -10,
  right: 6,
  display: 'flex',
  gap: 4,
  padding: '2px 4px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  boxShadow: 'var(--dsw-elevation-panel)',
  zIndex: 2,
}

const miniToolBtnStyle: CSSProperties = {
  padding: '2px 6px',
  border: 'none',
  borderRadius: 'var(--dsw-radius-sm)',
  backgroundColor: 'transparent',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 11,
  cursor: 'pointer',
}

const h1BlockStyle: CSSProperties = {
  margin: '4px 0 8px',
  fontSize: 24,
  lineHeight: 1.38,
  fontWeight: 700,
  color: 'var(--dsw-alias-label-primary)',
}

const h2BlockStyle: CSSProperties = {
  margin: '10px 0 4px',
  fontSize: 19,
  lineHeight: 1.45,
  fontWeight: 700,
  color: 'var(--dsw-alias-label-primary)',
}

const h3BlockStyle: CSSProperties = {
  margin: '6px 0 2px',
  fontSize: 16,
  lineHeight: 1.5,
  fontWeight: 600,
  color: 'var(--dsw-alias-label-primary)',
}

const h4BlockStyle: CSSProperties = {
  margin: '4px 0 2px',
  fontSize: 15,
  lineHeight: 1.5,
  fontWeight: 600,
  color: 'var(--dsw-alias-label-secondary)',
}

const tableWrapStyle: CSSProperties = {
  overflowX: 'auto',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
}

const tableStyle: CSSProperties = {
  width: '100%',
  borderCollapse: 'collapse',
  fontSize: 13.5,
  lineHeight: 1.6,
}

const tableHeaderCellStyle: CSSProperties = {
  textAlign: 'left',
  padding: '8px 12px',
  fontWeight: 600,
  color: 'var(--dsw-alias-label-primary)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  borderBottom: '1px solid var(--dsw-alias-border-l2)',
  borderRight: '1px solid var(--dsw-alias-border-l1)',
}

const tableBodyCellStyle: CSSProperties = {
  padding: '7px 12px',
  color: 'var(--dsw-alias-label-primary)',
  borderTop: '1px solid var(--dsw-alias-border-l1)',
  borderRight: '1px solid var(--dsw-alias-border-l1)',
  verticalAlign: 'top',
}

const figureBlockStyle: CSSProperties = {
  margin: 0,
  padding: 10,
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  gap: 8,
}

const figureImageStyle: CSSProperties = {
  maxWidth: '100%',
  maxHeight: 480,
  borderRadius: 'var(--dsw-radius-sm)',
  display: 'block',
  objectFit: 'contain',
}

const figurePlaceholderStyle: CSSProperties = {
  width: '100%',
  padding: '16px 14px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px dashed var(--dsw-alias-border-l3)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  gap: 4,
  boxSizing: 'border-box',
}

const figcaptionStyle: CSSProperties = {
  fontSize: 12,
  color: 'var(--dsw-alias-label-secondary)',
  textAlign: 'center',
}

const wikilinkResolvedStyle: CSSProperties = {
  color: 'var(--dsw-alias-brand-primary)',
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-brand-primary) 10%, transparent)',
  borderBottom: '1px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 45%, transparent)',
  borderRadius: 3,
  padding: '0 3px',
  cursor: 'pointer',
}

const wikilinkMissingStyle: CSSProperties = {
  color: 'var(--dsw-alias-label-tertiary)',
  borderBottom: '1px dashed var(--dsw-alias-state-warn-primary)',
  borderRadius: 3,
  padding: '0 2px',
  cursor: 'help',
}

const wikilinkPlainStyle: CSSProperties = {
  color: 'var(--dsw-alias-label-secondary)',
  borderBottom: '1px solid var(--dsw-alias-border-l2)',
  padding: '0 2px',
}

const externalLinkStyle: CSSProperties = {
  color: 'var(--dsw-alias-brand-primary)',
  textDecoration: 'underline',
  textUnderlineOffset: 2,
  overflowWrap: 'anywhere',
}

const unsafeLinkTextStyle: CSSProperties = {
  color: 'var(--dsw-alias-label-tertiary)',
  textDecoration: 'line-through',
}

const paragraphBlockStyle: CSSProperties = {
  margin: 0,
  fontSize: 15,
  lineHeight: 1.9,
  color: 'var(--dsw-alias-label-primary)',
  whiteSpace: 'pre-wrap',
  overflowWrap: 'anywhere',
}

const quoteBlockStyle: CSSProperties = {
  margin: 0,
  padding: '10px 14px',
  borderLeft: '3px solid var(--dsw-alias-state-success-primary)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 14,
  lineHeight: 1.8,
  borderRadius: '0 var(--dsw-radius-sm) var(--dsw-radius-sm) 0',
}

const codeBlockStyle: CSSProperties = {
  margin: 0,
  padding: '12px 14px',
  borderRadius: 'var(--dsw-radius-sm)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-primary)',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  fontSize: 13,
  lineHeight: 1.65,
  overflowX: 'auto',
}

const hrBlockStyle: CSSProperties = {
  border: 'none',
  borderTop: '1px solid var(--dsw-alias-border-l2)',
  margin: '8px 0',
}

const inlineCodeStyle: CSSProperties = {
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  fontSize: '0.9em',
  padding: '1px 5px',
  borderRadius: 4,
  backgroundColor: 'var(--dsw-alias-bg-layer-3)',
  color: 'var(--dsw-alias-label-primary)',
}

const monoMetaStyle: CSSProperties = {
  fontSize: 11,
  color: 'var(--dsw-alias-label-tertiary)',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
}

const rejectBtnStyle: CSSProperties = {
  padding: '5px 12px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 12,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const acceptBtnStyle: CSSProperties = {
  padding: '5px 14px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: 'none',
  backgroundColor: 'var(--dsw-alias-state-success-primary)',
  color: 'var(--dsw-alias-label-primary-foreground)',
  fontSize: 12,
  fontWeight: 600,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const editingBlockWrapStyle: CSSProperties = {
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-state-success-primary)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  padding: 6,
}

const inlineBlockTextareaStyle: CSSProperties = {
  width: '100%',
  border: 'none',
  outline: 'none',
  resize: 'none',
  overflow: 'hidden',
  backgroundColor: 'transparent',
  color: 'var(--dsw-alias-label-primary)',
  fontFamily: 'inherit',
  fontSize: 15,
  lineHeight: 1.85,
  boxSizing: 'border-box',
  display: 'block',
}

const emptyDocTextareaStyle: CSSProperties = {
  width: '100%',
  minHeight: 360,
  border: 'none',
  outline: 'none',
  resize: 'vertical',
  backgroundColor: 'transparent',
  color: 'var(--dsw-alias-label-primary)',
  fontFamily: 'inherit',
  fontSize: 15,
  lineHeight: 1.85,
}

const sourceTextareaStyle: CSSProperties = {
  flex: 1,
  width: '100%',
  maxWidth: 820,
  margin: '16px auto',
  padding: '22px 28px',
  borderRadius: 'var(--dsw-radius-lg)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  fontSize: 13.5,
  lineHeight: 1.8,
  resize: 'none',
  outline: 'none',
  boxSizing: 'border-box',
}

const diffTopBarStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: 10,
  padding: '10px 18px',
  borderBottom: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  flexWrap: 'wrap',
}

const selectStyle: CSSProperties = {
  padding: '5px 8px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 12,
}

const diffScrollStyle: CSSProperties = {
  flex: 1,
  overflowY: 'auto',
  padding: '12px 0',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  fontSize: 13,
  lineHeight: 1.65,
}

const emptyDiffStyle: CSSProperties = {
  padding: 28,
  textAlign: 'center',
  color: 'var(--dsw-alias-label-tertiary)',
  fontSize: 13,
}

const diffRowStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '42px 42px 20px 1fr',
  padding: '1px 14px',
  alignItems: 'start',
}

const lineNumStyle: CSSProperties = {
  fontSize: 11,
  color: 'var(--dsw-alias-label-tertiary)',
  textAlign: 'right',
  paddingRight: 8,
  userSelect: 'none',
}

const diffMarkerStyle: CSSProperties = {
  fontWeight: 700,
  userSelect: 'none',
}

const diffTextStyle: CSSProperties = {
  whiteSpace: 'pre-wrap',
  wordBreak: 'break-word',
  color: 'var(--dsw-alias-label-primary)',
}
