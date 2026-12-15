import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement } from 'react'
import type { DraftSnapshot, SelectionRewriteResponse } from '../shared/api.ts'
import { computeLineDiff, diffStats } from '../shared/diff.ts'

export interface SelectionRange {
  start: number
  end: number
  text: string
}

export interface DraftEditorProps {
  readonly articleKey: number
  readonly content: string
  readonly snapshots: readonly DraftSnapshot[]
  readonly diffMode: boolean
  readonly focusRange: { start: number; end: number; nonce: number } | null
  readonly busy: boolean
  readonly onChange: (nextContent: string) => void
  readonly onConsumeFocusRange: () => void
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
  { label: '说人话', instruction: '改成更自然、像真人随口说的口语表达，保留原意。', skillId: 'dbs-speak-human' },
  { label: '去营销腔', instruction: '去掉抽象包装、痛点渲染和 AI 套话，按事实平铺直叙。', skillId: 'dbs-plain-writing' },
  { label: '精简压缩', instruction: '删掉废话和重复铺垫，压缩到更紧凑有力。' },
  { label: '加强具体细节', instruction: '保留事实前提下，让表达更具体有画面感，避免空泛概括。' },
]

export function DraftEditor(props: DraftEditorProps): ReactElement {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const contentRef = useRef(props.content)
  contentRef.current = props.content
  const articleKeyRef = useRef(props.articleKey)
  articleKeyRef.current = props.articleKey
  const onConsumeFocusRef = useRef(props.onConsumeFocusRange)
  onConsumeFocusRef.current = props.onConsumeFocusRange

  const [selection, setSelection] = useState<SelectionRange | null>(null)
  const [instruction, setInstruction] = useState('')
  const [rewriting, setRewriting] = useState(false)
  const [rewriteError, setRewriteError] = useState<string | null>(null)
  const [pendingRewrite, setPendingRewrite] = useState<{
    range: SelectionRange
    instruction: string
    result: SelectionRewriteResponse
  } | null>(null)
  const [selectedSnapshotId, setSelectedSnapshotId] = useState<string>('')

  useEffect(() => {
    setSelection(null)
    setInstruction('')
    setRewriting(false)
    setPendingRewrite(null)
    setRewriteError(null)
    setSelectedSnapshotId('')
  }, [props.articleKey])

  useEffect(() => {
    if (props.snapshots.length > 0 && !props.snapshots.some((s) => s.id === selectedSnapshotId)) {
      setSelectedSnapshotId(props.snapshots[0]!.id)
    }
  }, [props.snapshots, selectedSnapshotId])

  useEffect(() => {
    const focus = props.focusRange
    const el = textareaRef.current
    if (!focus || !el || props.diffMode) return
    const latest = contentRef.current
    const safeStart = Math.max(0, Math.min(focus.start, latest.length))
    const safeEnd = Math.max(safeStart, Math.min(focus.end, latest.length))
    el.focus()
    el.setSelectionRange(safeStart, safeEnd)
    const beforeLines = latest.slice(0, safeStart).split('\n').length
    const lineHeight = 28
    el.scrollTop = Math.max(0, (beforeLines - 4) * lineHeight)
    const text = latest.slice(safeStart, safeEnd)
    if (text.trim()) {
      setSelection({ start: safeStart, end: safeEnd, text })
      setPendingRewrite(null)
      setRewriteError(null)
    }
    onConsumeFocusRef.current()
  }, [props.focusRange, props.diffMode])

  const captureSelection = (): void => {
    const el = textareaRef.current
    if (!el) return
    const start = el.selectionStart
    const end = el.selectionEnd
    if (end > start) {
      const text = props.content.slice(start, end)
      if (text.trim().length > 0) {
        setSelection({ start, end, text })
        setRewriteError(null)
        return
      }
    }
    if (!pendingRewrite) {
      setSelection(null)
    }
  }

  const runRewrite = async (customInstruction?: string, skillId?: string): Promise<void> => {
    if (!selection) return
    const finalInstruction = (customInstruction ?? instruction).trim() || '优化这段表达，使其更自然直接。'
    const currentArticleKey = props.articleKey
    const targetSelection = { ...selection }
    setRewriting(true)
    setRewriteError(null)
    try {
      const result = await props.onRewriteSelection(targetSelection, finalInstruction, skillId)
      if (articleKeyRef.current !== currentArticleKey) return
      setPendingRewrite({
        range: targetSelection,
        instruction: finalInstruction,
        result,
      })
    } catch (error) {
      if (articleKeyRef.current !== currentArticleKey) return
      setRewriteError(error instanceof Error ? error.message : String(error))
    } finally {
      if (articleKeyRef.current === currentArticleKey) {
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
      setPendingRewrite(null)
      setSelection(null)
      setInstruction('')
    }
  }

  const handleManualEdit = (nextContent: string): void => {
    if (pendingRewrite) {
      setPendingRewrite(null)
      setSelection(null)
    }
    props.onChange(nextContent)
  }

  const activeSnapshot = useMemo(
    () => props.snapshots.find((s) => s.id === selectedSnapshotId) ?? props.snapshots[0] ?? null,
    [props.snapshots, selectedSnapshotId],
  )

  const historyLines = useMemo(() => {
    if (!props.diffMode || !activeSnapshot) return []
    return computeLineDiff(activeSnapshot.content, props.content)
  }, [props.diffMode, activeSnapshot, props.content])

  const stats = useMemo(() => diffStats(historyLines), [historyLines])

  if (props.diffMode) {
    return (
      <div style={containerStyle}>
        <div style={diffBarStyle}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--dsw-alias-label-primary)' }}>
              对比基线版本
            </span>
            {props.snapshots.length === 0 ? (
              <span style={{ fontSize: 12, color: 'var(--dsw-alias-label-tertiary)' }}>
                暂无历史快照（每次接受 AI 改稿或点“存快照”会自动留档）
              </span>
            ) : (
              <select
                value={activeSnapshot?.id ?? ''}
                onChange={(e) => setSelectedSnapshotId(e.target.value)}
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
                新增 {stats.added} 行 / 删除 {stats.removed} 行
              </span>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            {activeSnapshot && (
              <button
                type="button"
                disabled={props.busy}
                onClick={() => void props.onRollback(activeSnapshot.id)}
                style={secondaryBtnStyle}
              >
                回滚到此版本
              </button>
            )}
            <button type="button" onClick={props.onExitDiff} style={primaryBtnStyle}>
              返回编辑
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

  return (
    <div style={containerStyle}>
      {selection && (
        <div style={popoverCardStyle} data-testid="selection-rewrite-popover">
          <div style={popoverHeaderStyle}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
              <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--dsw-alias-brand-primary)', flexShrink: 0 }}>
                已选中 {selection.text.length} 字
              </span>
              <span style={quotePreviewStyle}>
                {selection.text.replace(/\s+/g, ' ').slice(0, 64)}
                {selection.text.length > 64 ? '...' : ''}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                setSelection(null)
                setPendingRewrite(null)
                setRewriteError(null)
              }}
              style={ghostBtnStyle}
            >
              关闭
            </button>
          </div>

          {!pendingRewrite ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  type="text"
                  value={instruction}
                  onChange={(e) => setInstruction(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault()
                      void runRewrite()
                    }
                  }}
                  placeholder="直接说出这段怎么改，例如：改成大白话、删掉铺垫、换个更具体的例子（回车发送）"
                  style={inputStyle}
                  disabled={rewriting}
                />
                <button
                  type="button"
                  disabled={rewriting}
                  onClick={() => void runRewrite()}
                  style={primaryBtnStyle}
                >
                  {rewriting ? '改写中...' : '生成改写'}
                </button>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 11, color: 'var(--dsw-alias-label-tertiary)' }}>快捷改法：</span>
                {QUICK_REWRITE_ACTIONS.map((act) => (
                  <button
                    key={act.label}
                    type="button"
                    disabled={rewriting}
                    onClick={() => {
                      setInstruction(act.instruction)
                      void runRewrite(act.instruction, act.skillId)
                    }}
                    style={chipBtnStyle}
                  >
                    {act.label}
                  </button>
                ))}
              </div>
              {rewriteError && (
                <div style={{ fontSize: 12, color: 'var(--dsw-alias-state-error-primary)' }}>
                  {rewriteError}
                </div>
              )}
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ fontSize: 12, color: 'var(--dsw-alias-label-secondary)' }}>
                改动对比（模型：{pendingRewrite.result.model}）：
              </div>
              <div style={inlineDiffBoxStyle}>
                {pendingRewrite.result.segments.map((seg, idx) => {
                  if (seg.type === 'remove') {
                    return (
                      <del
                        key={idx}
                        style={{
                          backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-error-primary) 18%, transparent)',
                          color: 'var(--dsw-alias-state-error-primary)',
                          textDecoration: 'line-through',
                          padding: '0 2px',
                          borderRadius: 3,
                        }}
                      >
                        {seg.text}
                      </del>
                    )
                  }
                  if (seg.type === 'add') {
                    return (
                      <ins
                        key={idx}
                        style={{
                          backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 18%, transparent)',
                          color: 'var(--dsw-alias-state-success-primary)',
                          textDecoration: 'none',
                          padding: '0 2px',
                          borderRadius: 3,
                        }}
                      >
                        {seg.text}
                      </ins>
                    )
                  }
                  return <span key={idx}>{seg.text}</span>
                })}
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <button
                  type="button"
                  disabled={rewriting}
                  onClick={() => setPendingRewrite(null)}
                  style={ghostBtnStyle}
                >
                  修改意见重试
                </button>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    onClick={() => setPendingRewrite(null)}
                    style={secondaryBtnStyle}
                  >
                    放弃
                  </button>
                  <button
                    type="button"
                    disabled={props.busy}
                    onClick={() => void acceptPending()}
                    style={primaryBtnStyle}
                  >
                    接受并存快照
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      <div style={editorHintBarStyle}>
        <span>底稿主编辑区：直接手动编辑，或划选任意句子／段落弹出局部改写与 Diff 对比</span>
      </div>

      <textarea
        ref={textareaRef}
        value={props.content}
        onChange={(e) => handleManualEdit(e.target.value)}
        onMouseUp={captureSelection}
        onKeyUp={captureSelection}
        spellCheck={false}
        placeholder="在这里写作或粘贴你的公众号底稿（支持 Markdown）..."
        style={textareaStyle}
      />
    </div>
  )
}

const containerStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  flex: 1,
  minHeight: 0,
  minWidth: 0,
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  position: 'relative',
}

const editorHintBarStyle: CSSProperties = {
  padding: '6px 24px',
  fontSize: 12,
  color: 'var(--dsw-alias-label-tertiary)',
  borderBottom: '1px solid var(--dsw-alias-border-l1)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
}

const textareaStyle: CSSProperties = {
  flex: 1,
  width: '100%',
  resize: 'none',
  border: 'none',
  outline: 'none',
  padding: '20px 28px 60px',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  fontFamily: 'inherit',
  fontSize: 15,
  lineHeight: 1.85,
  boxSizing: 'border-box',
}

const popoverCardStyle: CSSProperties = {
  margin: '12px 24px 0',
  padding: '12px 14px',
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid var(--dsw-alias-border-l3)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  boxShadow: 'var(--dsw-elevation-overlay)',
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
}

const popoverHeaderStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: 8,
}

const quotePreviewStyle: CSSProperties = {
  fontSize: 12,
  color: 'var(--dsw-alias-label-secondary)',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}

const inputStyle: CSSProperties = {
  flex: 1,
  padding: '7px 10px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 13,
  outline: 'none',
}

const inlineDiffBoxStyle: CSSProperties = {
  padding: '10px 12px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 14,
  lineHeight: 1.75,
  whiteSpace: 'pre-wrap',
  maxHeight: 220,
  overflowY: 'auto',
}

const primaryBtnStyle: CSSProperties = {
  padding: '6px 12px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: 'none',
  backgroundColor: 'var(--dsw-alias-brand-primary)',
  color: 'var(--dsw-alias-label-primary-foreground)',
  fontSize: 12,
  fontWeight: 500,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const secondaryBtnStyle: CSSProperties = {
  padding: '6px 12px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 12,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const ghostBtnStyle: CSSProperties = {
  padding: '4px 8px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: 'none',
  backgroundColor: 'transparent',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 12,
  cursor: 'pointer',
}

const chipBtnStyle: CSSProperties = {
  padding: '3px 8px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-3)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 12,
  cursor: 'pointer',
}

const diffBarStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: 12,
  padding: '10px 18px',
  borderBottom: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  flexWrap: 'wrap',
}

const selectStyle: CSSProperties = {
  padding: '5px 8px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 12,
}

const diffScrollStyle: CSSProperties = {
  flex: 1,
  overflowY: 'auto',
  padding: '12px 0',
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
