import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type ReactElement } from 'react'
import type { DraftSnapshot, SelectionRewriteResponse } from '../shared/api.ts'
import { computeLineDiff, diffStats } from '../shared/diff.ts'
import {
  mapRenderedRangeToRaw,
  normalizeLineEndings,
  parseDraftDocument,
  tokenizeInlineMarkdown,
  type DraftBlock,
} from '../shared/draftBlocks.ts'
import { IconChevron, IconDiff, IconSpark } from './Icons.tsx'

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
  readonly onConsumeFocusRange: () => void
  readonly onRequestSourceMode: () => void
  readonly onSelectSnapshotId: (id: string) => void
  readonly onRewriteSelection: (
    range: SelectionRange,
    instruction: string,
    skillId?: string,
  ) => Promise<SelectionRewriteResponse>
  readonly onAcceptRewrite: (range: SelectionRange, rewrittenText: string, instruction: string) => Promise<boolean>
  readonly onRollback: (snapshotId: string) => Promise<void>
  readonly onExitDiff: () => void
}

const QUICK_REWRITE_ACTIONS: readonly { label: string; instruction: string; skillId?: string }[] = [
  { label: '精简压缩', instruction: '删掉废话和重复铺垫，压缩到更紧凑有力。' },
  { label: '去 AI 味', instruction: '去掉空泛套话、匀速排比和抽象包装，用第一人称自然表达。', skillId: 'dbs-plain-writing' },
  { label: '补充案例', instruction: '在不编造虚假数据的前提下，让这段表述落到具体场景或操作细节上。' },
  { label: '说人话', instruction: '改成更像真人随口聊天的口语表达，保留原意。', skillId: 'dbs-speak-human' },
]

function renderInlineMarkdown(text: string): Array<string | ReactElement> {
  return tokenizeInlineMarkdown(text).map((token, idx) => {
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

function resolveBlockPrefixLength(block: DraftBlock): number {
  if (block.kind === 'h1' || block.kind === 'h2' || block.kind === 'h3') {
    const m = /^#{1,3}\s+/.exec(block.raw)
    return m ? m[0].length : 0
  }
  if (block.kind === 'quote') {
    const m = /^>\s?/.exec(block.raw)
    return m ? m[0].length : 0
  }
  return 0
}

export function DraftEditor(props: DraftEditorProps): ReactElement {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const promptTextareaRef = useRef<HTMLTextAreaElement | null>(null)
  const blockTextareaRef = useRef<HTMLTextAreaElement | null>(null)
  const blockNodesRef = useRef<Map<number, HTMLDivElement>>(new Map())
  const blockTextNodesRef = useRef<Map<number, HTMLElement>>(new Map())
  const contentRef = useRef(props.content)
  contentRef.current = props.content
  const articleKeyRef = useRef(props.articleKey)
  articleKeyRef.current = props.articleKey
  const rewriteReqIdRef = useRef(0)
  const onConsumeFocusRef = useRef(props.onConsumeFocusRange)
  onConsumeFocusRef.current = props.onConsumeFocusRange
  const onRequestSourceRef = useRef(props.onRequestSourceMode)
  onRequestSourceRef.current = props.onRequestSourceMode

  const [frontmatterOpen, setFrontmatterOpen] = useState(true)
  const [editingBlock, setEditingBlock] = useState<{
    index: number
    start: number
    end: number
    draftValue: string
  } | null>(null)
  const [hoveredBlockIndex, setHoveredBlockIndex] = useState<number | null>(null)
  const [selection, setSelection] = useState<SelectionRange | null>(null)
  const [instruction, setInstruction] = useState('')
  const [rewriting, setRewriting] = useState(false)
  const [rewriteError, setRewriteError] = useState<string | null>(null)
  const [pendingRewrite, setPendingRewrite] = useState<{
    range: SelectionRange
    instruction: string
    result: SelectionRewriteResponse
  } | null>(null)

  const normalizedContent = useMemo(() => normalizeLineEndings(props.content), [props.content])
  const parsed = useMemo(() => parseDraftDocument(normalizedContent), [normalizedContent])

  useEffect(() => {
    rewriteReqIdRef.current += 1
    setSelection(null)
    setInstruction('')
    setRewriting(false)
    setPendingRewrite(null)
    setRewriteError(null)
    setEditingBlock(null)
  }, [props.articleKey])

  useEffect(() => {
    if (props.sourceMode || props.diffMode) {
      setEditingBlock(null)
    }
  }, [props.sourceMode, props.diffMode])

  useLayoutEffect(() => {
    const el = promptTextareaRef.current
    if (!el) return
    el.style.height = '0px'
    const nextHeight = Math.min(Math.max(el.scrollHeight, 26), 220)
    el.style.height = `${nextHeight}px`
    el.style.overflowY = el.scrollHeight > 220 ? 'auto' : 'hidden'
  }, [instruction, selection, pendingRewrite])

  useLayoutEffect(() => {
    const el = blockTextareaRef.current
    if (!el) return
    el.style.height = '0px'
    const nextHeight = Math.max(el.scrollHeight, 36)
    el.style.height = `${nextHeight}px`
  }, [editingBlock?.draftValue, editingBlock?.index])

  useEffect(() => {
    const focus = props.focusRange
    if (!focus || props.diffMode) return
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
      if (selectedText.trim()) {
        rewriteReqIdRef.current += 1
        setRewriting(false)
        setSelection({ start: safeStart, end: safeEnd, text: selectedText })
        if (focus.hint) setInstruction(focus.hint)
        setPendingRewrite(null)
        setRewriteError(null)
      }
      onConsumeFocusRef.current()
      return
    }

    const doc = parseDraftDocument(latest)
    const hitBlock = doc.blocks.find((b) => safeStart >= b.start && safeStart <= b.end)
    if (hitBlock) {
      setEditingBlock(null)
      rewriteReqIdRef.current += 1
      setRewriting(false)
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
      if (focus.hint) setInstruction(focus.hint)
      setPendingRewrite(null)
      setRewriteError(null)
      const node = blockNodesRef.current.get(hitBlock.index)
      node?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      onConsumeFocusRef.current()
      return
    }

    onRequestSourceRef.current()
  }, [props.focusRange, props.diffMode, props.sourceMode])

  const cancelRewriteState = (): void => {
    rewriteReqIdRef.current += 1
    setRewriting(false)
    setSelection(null)
    setPendingRewrite(null)
    setRewriteError(null)
  }

  const captureTextareaSelection = (): void => {
    const el = textareaRef.current
    if (!el) return
    const start = el.selectionStart
    const end = el.selectionEnd
    if (end > start) {
      const text = normalizedContent.slice(start, end)
      if (text.trim().length > 0) {
        rewriteReqIdRef.current += 1
        setRewriting(false)
        setSelection({ start, end, text })
        setPendingRewrite(null)
        setRewriteError(null)
        return
      }
    }
    if (!pendingRewrite) {
      setSelection(null)
    }
  }

  const captureBlockSelection = (event: MouseEvent<HTMLDivElement>, block: DraftBlock): void => {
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

    if (block.kind === 'paragraph' || block.kind === 'h1' || block.kind === 'h2' || block.kind === 'h3') {
      const prefixLen = resolveBlockPrefixLength(block)
      const bodyRaw = block.raw.slice(prefixLen)
      const mapped = mapRenderedRangeToRaw(bodyRaw, measured.start, measured.end)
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

    rewriteReqIdRef.current += 1
    setRewriting(false)
    setEditingBlock(null)
    setPendingRewrite(null)
    if (rangeStart !== null && rangeEnd !== null && rangeEnd > rangeStart) {
      setRewriteError(null)
      setSelection({
        start: rangeStart,
        end: rangeEnd,
        text: normalizedContent.slice(rangeStart, rangeEnd),
        blockIndex: block.index,
        paragraphIndex: block.paragraphIndex,
      })
    } else {
      setRewriteError('当前块含复杂多行标记，已改为选中整块供局部改写。')
      setSelection({
        start: block.start,
        end: block.end,
        text: block.raw,
        blockIndex: block.index,
        paragraphIndex: block.paragraphIndex,
      })
    }
  }

  const openBlockRewrite = (block: DraftBlock): void => {
    rewriteReqIdRef.current += 1
    setRewriting(false)
    setEditingBlock(null)
    setSelection({
      start: block.start,
      end: block.end,
      text: block.raw,
      blockIndex: block.index,
      paragraphIndex: block.paragraphIndex,
    })
    setPendingRewrite(null)
    setRewriteError(null)
  }

  const startEditingBlock = (block: DraftBlock): void => {
    window.getSelection()?.removeAllRanges()
    cancelRewriteState()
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

  const runRewrite = async (customInstruction?: string, skillId?: string): Promise<void> => {
    if (!selection) return
    const finalInstruction = (customInstruction ?? instruction).trim() || '优化这段表达，使其更自然直接。'
    const currentArticleKey = props.articleKey
    const reqId = ++rewriteReqIdRef.current
    const targetSelection = { ...selection }
    setRewriting(true)
    setRewriteError(null)
    try {
      const result = await props.onRewriteSelection(targetSelection, finalInstruction, skillId)
      if (articleKeyRef.current !== currentArticleKey || rewriteReqIdRef.current !== reqId) return
      setPendingRewrite({
        range: targetSelection,
        instruction: finalInstruction,
        result,
      })
    } catch (error) {
      if (articleKeyRef.current !== currentArticleKey || rewriteReqIdRef.current !== reqId) return
      setRewriteError(error instanceof Error ? error.message : String(error))
    } finally {
      if (articleKeyRef.current === currentArticleKey && rewriteReqIdRef.current === reqId) {
        setRewriting(false)
      }
    }
  }

  const acceptPending = async (): Promise<void> => {
    if (!pendingRewrite) return
    const ok = await props.onAcceptRewrite(
      pendingRewrite.range,
      pendingRewrite.result.rewrittenText,
      pendingRewrite.instruction,
    )
    if (ok) {
      cancelRewriteState()
      setInstruction('')
    }
  }

  const handleManualEdit = (nextContent: string): void => {
    cancelRewriteState()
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

  const renderInlineRewriteCard = (paragraphLabel?: string, block?: DraftBlock): ReactElement | null => {
    if (!selection) return null
    const prefixLen = block ? resolveBlockPrefixLength(block) : 0
    const blockBodyStart = block ? block.start + prefixLen : selection.start
    const clampedStart = block
      ? Math.max(blockBodyStart, Math.min(selection.start, block.end))
      : selection.start
    const clampedEnd = block
      ? Math.max(clampedStart, Math.min(selection.end, block.end))
      : selection.end
    const beforeSelection = block ? normalizedContent.slice(blockBodyStart, clampedStart) : ''
    const afterSelection = block ? normalizedContent.slice(clampedEnd, block.end) : ''

    return (
      <div style={inlineRewriteCardStyle} data-testid="selection-rewrite-popover">
        <div style={rewriteCardHeaderStyle}>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: 'var(--dsw-alias-state-success-primary)' }}>
            <IconDiff size={13} />
            <span style={{ fontSize: 12, fontWeight: 600 }}>选区局部改写 Diff</span>
          </div>
          <span style={monoMetaStyle}>
            {paragraphLabel ?? (selection.paragraphIndex ? `第 ${selection.paragraphIndex} 段` : `已选 ${selection.text.length} 字`)}
          </span>
        </div>

        <div style={rewriteDiffBodyStyle}>
          {beforeSelection && (
            <span style={unselectedContextStyle}>{renderInlineMarkdown(beforeSelection)}</span>
          )}
          {pendingRewrite ? (
            pendingRewrite.result.segments.map((seg, idx) => {
              if (seg.type === 'remove') {
                return (
                  <del key={idx} style={diffRemoveInlineStyle}>
                    {seg.text}
                  </del>
                )
              }
              if (seg.type === 'add') {
                return (
                  <ins key={idx} style={diffAddInlineStyle}>
                    {seg.text}
                  </ins>
                )
              }
              return <span key={idx}>{seg.text}</span>
            })
          ) : (
            <span style={selectedPreviewTextStyle}>{selection.text}</span>
          )}
          {afterSelection && (
            <span style={unselectedContextStyle}>{renderInlineMarkdown(afterSelection)}</span>
          )}
        </div>

        <div style={rewriteControlsBoxStyle}>
          <div style={promptInputWrapStyle}>
            <span style={{ color: 'var(--dsw-alias-label-tertiary)', display: 'inline-flex', marginTop: 3 }}>
              <IconSpark size={13} />
            </span>
            <textarea
              ref={promptTextareaRef}
              rows={1}
              value={instruction}
              onChange={(e) => setInstruction(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  void runRewrite()
                }
              }}
              placeholder="输入修改意见，例如：去掉 AI 套话，用第一人称讲清「单一底稿」原则（Enter 发送，Shift+Enter 换行）"
              style={promptTextareaStyle}
              disabled={rewriting}
            />
          </div>

          {rewriteError && (
            <div style={{ fontSize: 12, color: 'var(--dsw-alias-state-error-primary)' }}>
              {rewriteError}
            </div>
          )}

          <div style={rewriteFooterRowStyle}>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {QUICK_REWRITE_ACTIONS.map((act) => (
                <button
                  key={act.label}
                  type="button"
                  disabled={rewriting}
                  onClick={() => {
                    setInstruction(act.instruction)
                    void runRewrite(act.instruction, act.skillId)
                  }}
                  style={quickChipStyle}
                >
                  {act.label}
                </button>
              ))}
            </div>
            <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
              <button
                type="button"
                onClick={cancelRewriteState}
                style={rejectBtnStyle}
              >
                拒绝
              </button>
              {pendingRewrite ? (
                <button
                  type="button"
                  disabled={props.busy}
                  onClick={() => void acceptPending()}
                  style={acceptBtnStyle}
                >
                  接受修改
                </button>
              ) : (
                <button
                  type="button"
                  disabled={rewriting}
                  onClick={() => void runRewrite()}
                  style={acceptBtnStyle}
                >
                  {rewriting ? '改写中...' : '生成改写'}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    )
  }

  if (props.diffMode) {
    return (
      <div style={canvasOuterStyle}>
        <div style={diffTopBarStyle}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--dsw-alias-label-primary)' }}>
              历史版本 Diff 对比
            </span>
            {props.snapshots.length === 0 ? (
              <span style={{ fontSize: 12, color: 'var(--dsw-alias-label-tertiary)' }}>
                暂无历史快照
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
            <div style={emptyDiffStyle}>还没有可对比的历史快照。</div>
          ) : historyLines.length === 0 ? (
            <div style={emptyDiffStyle}>当前底稿与所选快照内容完全一致。</div>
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
        {selection && (
          <div style={{ padding: '12px 24px 0', maxWidth: 780, width: '100%', margin: '0 auto', boxSizing: 'border-box' }}>
            {renderInlineRewriteCard()}
          </div>
        )}
        <textarea
          ref={textareaRef}
          value={normalizedContent}
          onChange={(e) => handleManualEdit(e.target.value)}
          onMouseUp={captureTextareaSelection}
          onKeyUp={captureTextareaSelection}
          spellCheck={false}
          placeholder="在这里编写或粘贴 Markdown 底稿..."
          style={sourceTextareaStyle}
        />
      </div>
    )
  }

  return (
    <div style={canvasOuterStyle}>
      <div style={paperScrollStyle}>
        <article style={paperCardStyle}>
          {parsed.frontmatterBody !== null && (
            <div style={frontmatterBoxStyle}>
              <button
                type="button"
                onClick={() => setFrontmatterOpen((prev) => !prev)}
                style={frontmatterHeaderBtnStyle}
              >
                <IconChevron open={frontmatterOpen} size={11} />
                <span>YAML Frontmatter (draft.md)</span>
              </button>
              {frontmatterOpen && (
                <pre style={frontmatterPreStyle}>{parsed.frontmatterBody || '（空 Frontmatter）'}</pre>
              )}
            </div>
          )}

          {parsed.blocks.length === 0 ? (
            <textarea
              value={normalizedContent}
              onChange={(e) => handleManualEdit(e.target.value)}
              placeholder="从这里开始写你的底稿..."
              style={emptyDocTextareaStyle}
            />
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              {parsed.blocks.map((block) => {
                const isSelectedBlock = selection?.blockIndex === block.index
                const isEditing = editingBlock?.index === block.index
                const isHovered = hoveredBlockIndex === block.index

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
                        onBlur={() => commitEditingBlock(editingBlock)}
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

                if (isSelectedBlock) {
                  return (
                    <div
                      key={block.id}
                      ref={(el) => {
                        if (el) blockNodesRef.current.set(block.index, el)
                        else blockNodesRef.current.delete(block.index)
                      }}
                    >
                      {renderInlineRewriteCard(
                        block.paragraphIndex ? `第 ${block.paragraphIndex} 段` : `L${block.startLine}`,
                        block,
                      )}
                    </div>
                  )
                }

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
                      backgroundColor: isHovered
                        ? 'color-mix(in srgb, var(--dsw-alias-bg-layer-3) 55%, transparent)'
                        : 'transparent',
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
                        <button
                          type="button"
                          onMouseUp={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation()
                            openBlockRewrite(block)
                          }}
                          style={miniToolAccentBtnStyle}
                        >
                          AI 改写
                        </button>
                      </div>
                    )}

                    <div
                      ref={(el) => {
                        if (el) blockTextNodesRef.current.set(block.index, el)
                        else blockTextNodesRef.current.delete(block.index)
                      }}
                    >
                      {block.kind === 'h1' && (
                        <h1 style={h1BlockStyle}>{renderInlineMarkdown(block.text)}</h1>
                      )}
                      {block.kind === 'h2' && (
                        <h2 style={h2BlockStyle}>{renderInlineMarkdown(block.text)}</h2>
                      )}
                      {block.kind === 'h3' && (
                        <h3 style={h3BlockStyle}>{renderInlineMarkdown(block.text)}</h3>
                      )}
                      {block.kind === 'quote' && (
                        <blockquote style={quoteBlockStyle}>{renderInlineMarkdown(block.text)}</blockquote>
                      )}
                      {block.kind === 'code' && (
                        <pre style={codeBlockStyle}>{block.text}</pre>
                      )}
                      {block.kind === 'hr' && <hr style={hrBlockStyle} />}
                      {block.kind === 'list' && (
                        <div style={paragraphBlockStyle}>
                          {block.raw.split('\n').map((line, i) => (
                            <div key={i} style={{ paddingLeft: 10 }}>
                              {renderInlineMarkdown(line)}
                            </div>
                          ))}
                        </div>
                      )}
                      {block.kind === 'paragraph' && (
                        <p style={paragraphBlockStyle}>{renderInlineMarkdown(block.text)}</p>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}

          {selection && selection.blockIndex === undefined && (
            <div style={{ marginTop: 14 }}>{renderInlineRewriteCard()}</div>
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
  overflowY: 'auto',
  padding: '18px 24px 48px',
}

const paperCardStyle: CSSProperties = {
  maxWidth: 740,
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
  gap: 6,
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
  alignSelf: 'flex-start',
}

const frontmatterPreStyle: CSSProperties = {
  margin: 0,
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  fontSize: 12,
  lineHeight: 1.65,
  color: 'var(--dsw-alias-label-secondary)',
  whiteSpace: 'pre-wrap',
}

const blockContainerStyle: CSSProperties = {
  position: 'relative',
  padding: '4px 8px',
  margin: '0 -8px',
  borderRadius: 'var(--dsw-radius-sm)',
  transition: 'background-color 100ms ease',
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

const miniToolAccentBtnStyle: CSSProperties = {
  padding: '2px 6px',
  border: 'none',
  borderRadius: 'var(--dsw-radius-sm)',
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 14%, transparent)',
  color: 'var(--dsw-alias-state-success-primary)',
  fontSize: 11,
  fontWeight: 600,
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

const paragraphBlockStyle: CSSProperties = {
  margin: 0,
  fontSize: 15,
  lineHeight: 1.9,
  color: 'var(--dsw-alias-label-primary)',
  whiteSpace: 'pre-wrap',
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

const inlineRewriteCardStyle: CSSProperties = {
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid var(--dsw-alias-border-l3)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  boxShadow: 'var(--dsw-elevation-overlay)',
  overflow: 'hidden',
  display: 'flex',
  flexDirection: 'column',
}

const rewriteCardHeaderStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  padding: '9px 14px',
  borderBottom: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
}

const monoMetaStyle: CSSProperties = {
  fontSize: 11,
  color: 'var(--dsw-alias-label-tertiary)',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
}

const rewriteDiffBodyStyle: CSSProperties = {
  padding: '14px 16px',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  fontSize: 15,
  lineHeight: 1.85,
  color: 'var(--dsw-alias-label-primary)',
  whiteSpace: 'pre-wrap',
}

const selectedPreviewTextStyle: CSSProperties = {
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-warn-primary) 16%, transparent)',
  padding: '1px 2px',
  borderRadius: 3,
}

const unselectedContextStyle: CSSProperties = {
  color: 'var(--dsw-alias-label-secondary)',
}

const diffRemoveInlineStyle: CSSProperties = {
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-error-primary) 14%, transparent)',
  color: 'var(--dsw-alias-state-error-primary)',
  textDecoration: 'line-through',
  padding: '0 2px',
  borderRadius: 3,
}

const diffAddInlineStyle: CSSProperties = {
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 14%, transparent)',
  color: 'var(--dsw-alias-state-success-primary)',
  textDecoration: 'none',
  padding: '0 2px',
  borderRadius: 3,
}

const rewriteControlsBoxStyle: CSSProperties = {
  padding: '10px 14px 12px',
  borderTop: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
}

const promptInputWrapStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'flex-start',
  gap: 8,
  padding: '7px 10px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
}

const promptTextareaStyle: CSSProperties = {
  flex: 1,
  border: 'none',
  outline: 'none',
  resize: 'none',
  overflowY: 'hidden',
  backgroundColor: 'transparent',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 13,
  lineHeight: 1.55,
  fontFamily: 'inherit',
  padding: 0,
}

const rewriteFooterRowStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: 8,
  flexWrap: 'wrap',
}

const quickChipStyle: CSSProperties = {
  padding: '4px 9px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 11,
  cursor: 'pointer',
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
