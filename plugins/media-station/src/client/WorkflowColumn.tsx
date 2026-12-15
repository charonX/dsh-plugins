import { useState, type CSSProperties, type ReactElement } from 'react'
import type {
  AiCheckFinding,
  ArticleDetail,
  DbsSkillInfo,
  DbsSkillStage,
  DraftSnapshot,
} from '../shared/api.ts'
import {
  IconCheckSearch,
  IconHistory,
  IconLayouts,
  IconPackage,
  IconPen,
  IconRefresh,
  IconSpark,
  IconTarget,
} from './Icons.tsx'

export type WorkflowTab = 'rail' | 'history'
type RailStage = DbsSkillStage | 'draft'

export interface WorkflowColumnProps {
  readonly t: (key: string, params?: Record<string, unknown>) => string
  readonly activeTab: WorkflowTab
  readonly onTabChange: (tab: WorkflowTab) => void
  readonly article: ArticleDetail | null
  readonly skills: readonly DbsSkillInfo[]
  readonly busyAction: string | null
  readonly activeSnapshotId: string | null
  readonly onRunAiCheck: () => Promise<void>
  readonly onRunSkill: (skill: DbsSkillInfo) => Promise<void>
  readonly onLocateFinding: (finding: AiCheckFinding) => void
  readonly onSelectSnapshot: (snapshot: DraftSnapshot) => void
  readonly onRollbackSnapshot: (snapshotId: string) => Promise<void>
  readonly onOpenInterview: (mode: 'new' | 'article') => void
  readonly onNotify: (text: string, type?: 'info' | 'error') => void
}

const STAGE_CARDS: readonly {
  stage: DbsSkillStage
  title: string
  sub: string
  renderIcon: () => ReactElement
}[] = [
  { stage: 'polish', title: '1. 打磨', sub: 'dbs-polish', renderIcon: () => <IconPen size={14} /> },
  { stage: 'check', title: '2. 质检', sub: 'ai-check', renderIcon: () => <IconCheckSearch size={14} /> },
  { stage: 'package', title: '3. 包装', sub: 'package', renderIcon: () => <IconPackage size={14} /> },
]

function findingBadgeStyle(severity: AiCheckFinding['severity']): CSSProperties {
  if (severity === 'high') {
    return {
      color: 'var(--dsw-alias-state-error-primary)',
      backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-error-primary) 12%, transparent)',
    }
  }
  if (severity === 'low') {
    return {
      color: 'var(--dsw-alias-state-warn-primary)',
      backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-warn-primary) 14%, transparent)',
    }
  }
  return {
    color: 'var(--dsw-alias-state-error-primary)',
    backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-warn-primary) 16%, transparent)',
  }
}

function formatPosition(finding: AiCheckFinding): string {
  const parts: string[] = []
  if (finding.paragraphIndex) parts.push(`第 ${finding.paragraphIndex} 段`)
  if (finding.lineNumber) parts.push(`L${finding.lineNumber}`)
  return parts.length > 0 ? parts.join(' · ') : `#${finding.index}`
}

function formatSnapshotTime(iso: string): string {
  const date = new Date(iso)
  const mm = String(date.getMonth() + 1).padStart(2, '0')
  const dd = String(date.getDate()).padStart(2, '0')
  const hh = String(date.getHours()).padStart(2, '0')
  const mi = String(date.getMinutes()).padStart(2, '0')
  return `${mm}/${dd} ${hh}:${mi}`
}

export function WorkflowColumn(props: WorkflowColumnProps): ReactElement {
  const [selectedStage, setSelectedStage] = useState<RailStage>('check')
  const stageSkills = props.skills.filter((s) => s.stage === selectedStage)
  const aiCheck = props.article?.latestAiCheck ?? null

  return (
    <section style={columnStyle}>
      <div style={headerRowStyle}>
        <div style={segmentedStyle}>
          <button
            type="button"
            onClick={() => props.onTabChange('rail')}
            style={{
              ...segBtnStyle,
              ...(props.activeTab === 'rail' ? segBtnActiveStyle : {}),
            }}
          >
            <IconLayouts size={13} />
            <span>写作步骤轨</span>
          </button>
          <button
            type="button"
            onClick={() => props.onTabChange('history')}
            style={{
              ...segBtnStyle,
              ...(props.activeTab === 'history' ? segBtnActiveStyle : {}),
            }}
          >
            <IconHistory size={13} />
            <span>历史快照</span>
          </button>
        </div>
      </div>

      <div style={bodyStyle}>
        {props.activeTab === 'rail' ? (
          <>
            <div style={subHeaderStyle}>
              <span style={subHeaderTitleStyle}>写作步骤轨</span>
              <span style={monoMutedStyle}>
                {selectedStage === 'draft' ? 'skills/interview-writing/' : 'skills/dbs/'}
              </span>
            </div>

            <button
              type="button"
              onClick={() => setSelectedStage('draft')}
              style={{
                ...stageCardStyle,
                flexDirection: 'row',
                alignItems: 'center',
                gap: 10,
                ...(selectedStage === 'draft' ? stageCardActiveStyle : {}),
              }}
            >
              <span
                style={{
                  color: selectedStage === 'draft'
                    ? 'var(--dsw-alias-state-success-primary)'
                    : 'var(--dsw-alias-label-secondary)',
                  display: 'inline-flex',
                }}
              >
                <IconSpark size={14} />
              </span>
              <span style={{ flex: 1, fontSize: 12, fontWeight: 600, color: 'var(--dsw-alias-label-primary)' }}>
                {props.t('interviewStageTitle')}
              </span>
              <span style={stageSubStyle}>{props.t('interviewStageSub')}</span>
            </button>

            <div style={stageGridStyle}>
              {STAGE_CARDS.map((card) => {
                const active = selectedStage === card.stage
                return (
                  <button
                    key={card.stage}
                    type="button"
                    onClick={() => setSelectedStage(card.stage)}
                    style={{
                      ...stageCardStyle,
                      ...(active ? stageCardActiveStyle : {}),
                    }}
                  >
                    <span style={{ color: active ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-label-secondary)' }}>
                      {card.renderIcon()}
                    </span>
                    <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--dsw-alias-label-primary)' }}>
                      {card.title}
                    </span>
                    <span style={stageSubStyle}>{card.sub}</span>
                  </button>
                )
              })}
            </div>

            {selectedStage === 'draft' ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={subHeaderStyle}>
                  <span style={subHeaderTitleStyle}>{props.t('interviewStageTitle')}</span>
                  <span style={monoMutedStyle}>{props.t('interviewStageSub')}</span>
                </div>
                <div style={skillCardStyle}>
                  <div style={skillDescStyle}>{props.t('interviewStageDesc')}</div>
                  {props.article ? (
                    <button
                      type="button"
                      disabled={props.busyAction !== null}
                      onClick={() => props.onOpenInterview('article')}
                      style={rescanBtnStyle}
                    >
                      {props.t('interviewStageOpen')}
                    </button>
                  ) : (
                    <>
                      <div style={emptyCardStyle}>{props.t('interviewStageNoArticle')}</div>
                      <button
                        type="button"
                        disabled={props.busyAction !== null}
                        onClick={() => props.onOpenInterview('new')}
                        style={rescanBtnStyle}
                      >
                        {props.t('interviewStageStart')}
                      </button>
                    </>
                  )}
                </div>
              </div>
            ) : selectedStage === 'check' ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={subHeaderStyle}>
                  <span style={subHeaderTitleStyle}>
                    质检命中 ({aiCheck ? aiCheck.findings.length : 0})
                  </span>
                  <button
                    type="button"
                    disabled={!props.article || props.busyAction !== null}
                    onClick={() => void props.onRunAiCheck()}
                    style={rescanBtnStyle}
                  >
                    <IconRefresh size={12} />
                    <span>{props.busyAction === 'ai-check' ? '扫描中...' : '重新扫描'}</span>
                  </button>
                </div>

                {!props.article ? (
                  <div style={emptyCardStyle}>请先选择一篇文章底稿。</div>
                ) : aiCheck === null ? (
                  <div style={emptyCardStyle}>
                    点击「重新扫描」调用 dbs-ai-check 检测当前底稿中的 AI 写作指纹；命中后可一键定位到对应段落原地改写。
                  </div>
                ) : aiCheck.findings.length === 0 ? (
                  <div style={emptyCardStyle}>{aiCheck.summary || '未检测到明显 AI 写作特征。'}</div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
                    {aiCheck.findings.map((finding) => (
                      <div key={finding.id} style={findingCardStyle}>
                        <div style={rowBetweenStyle}>
                          <span style={{ ...findingTagStyle, ...findingBadgeStyle(finding.severity) }}>
                            {finding.featureName}
                          </span>
                          <span style={monoMutedStyle}>{formatPosition(finding)}</span>
                        </div>
                        <div style={findingBodyStyle}>
                          {finding.quote ? `「${finding.quote.slice(0, 42)}${finding.quote.length > 42 ? '...' : ''}」` : ''}
                          {finding.issue}
                        </div>
                        <button
                          type="button"
                          onClick={() => props.onLocateFinding(finding)}
                          style={locateBtnStyle}
                        >
                          <IconTarget size={12} />
                          <span>{finding.start !== null ? '点击定位高亮原文' : '复制命中原文'}</span>
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {stageSkills
                  .filter((s) => s.id !== 'dbs-ai-check')
                  .map((skill) => {
                    const running = props.busyAction === `skill-${skill.id}`
                    return (
                      <div key={skill.id} style={skillCardStyle}>
                        <div style={rowBetweenStyle}>
                          <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--dsw-alias-label-primary)' }}>
                            {skill.title}
                          </span>
                          <button
                            type="button"
                            disabled={!props.article || props.busyAction !== null}
                            onClick={() => void props.onRunSkill(skill)}
                            style={rescanBtnStyle}
                          >
                            {running ? '运行中...' : '运行'}
                          </button>
                        </div>
                        <div style={skillDescStyle}>{skill.description}</div>
                      </div>
                    )
                  })}
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
                <div style={subHeaderStyle}>
                  <span style={subHeaderTitleStyle}>
                    {selectedStage === 'polish' ? '底稿打磨 Skill' : '包装与排版 Skill'}
                  </span>
                </div>
                {stageSkills.map((skill) => {
                  const running = props.busyAction === `skill-${skill.id}`
                  return (
                    <div key={skill.id} style={skillCardStyle}>
                      <div style={rowBetweenStyle}>
                        <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--dsw-alias-label-primary)' }}>
                          {skill.title}
                        </span>
                        <button
                          type="button"
                          disabled={!props.article || props.busyAction !== null}
                          onClick={() => void props.onRunSkill(skill)}
                          style={rescanBtnStyle}
                        >
                          {running ? '执行中...' : '执行'}
                        </button>
                      </div>
                      <div style={skillDescStyle}>{skill.description}</div>
                      <div style={monoMutedStyle}>{skill.id}</div>
                    </div>
                  )
                })}
              </div>
            )}

            {props.article && props.article.latestSkillRuns.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 4 }}>
                <div style={subHeaderStyle}>
                  <span style={subHeaderTitleStyle}>最近 Skill 诊断输出</span>
                </div>
                {props.article.latestSkillRuns.slice(0, 3).map((run) => (
                  <div key={run.id} style={skillCardStyle}>
                    <div style={rowBetweenStyle}>
                      <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--dsw-alias-label-primary)' }}>
                        {run.skillId}
                      </span>
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await navigator.clipboard.writeText(run.outputMarkdown)
                            props.onNotify(`已复制 ${run.skillId} 结果`)
                          } catch {
                            props.onNotify('复制失败，请检查剪贴板权限', 'error')
                          }
                        }}
                        style={locateBtnStyle}
                      >
                        复制全文
                      </button>
                    </div>
                    <pre style={skillPreStyle}>{run.outputMarkdown}</pre>
                  </div>
                ))}
              </div>
            )}
          </>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
            <div style={subHeaderStyle}>
              <span style={subHeaderTitleStyle}>
                版本快照 ({props.article?.snapshots.length ?? 0})
              </span>
              <span style={monoMutedStyle}>.history/</span>
            </div>
            {!props.article || props.article.snapshots.length === 0 ? (
              <div style={emptyCardStyle}>
                暂无历史快照。每次接受局部改写或点顶部「手动存档」都会自动保存一份可对比快照。
              </div>
            ) : (
              props.article.snapshots.map((snap) => {
                const selected = snap.id === props.activeSnapshotId
                return (
                  <div
                    key={snap.id}
                    style={{
                      ...findingCardStyle,
                      borderColor: selected
                        ? 'var(--dsw-alias-state-success-primary)'
                        : 'var(--dsw-alias-border-l2)',
                      backgroundColor: selected
                        ? 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 7%, var(--dsw-alias-bg-layer-1))'
                        : 'var(--dsw-alias-bg-layer-1)',
                    }}
                  >
                    <div style={rowBetweenStyle}>
                      <span style={snapshotBadgeStyle}>{snap.source}</span>
                      <span style={monoMutedStyle}>{formatSnapshotTime(snap.createdAt)}</span>
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--dsw-alias-label-primary)', lineHeight: 1.5 }}>
                      {snap.label}
                    </div>
                    <div style={rowBetweenStyle}>
                      <button
                        type="button"
                        onClick={() => props.onSelectSnapshot(snap)}
                        style={locateBtnStyle}
                      >
                        对比 Diff
                      </button>
                      <button
                        type="button"
                        disabled={props.busyAction !== null}
                        onClick={() => void props.onRollbackSnapshot(snap.id)}
                        style={rollbackBtnStyle}
                      >
                        回滚到此版
                      </button>
                    </div>
                  </div>
                )
              })
            )}
          </div>
        )}
      </div>
    </section>
  )
}

const columnStyle: CSSProperties = {
  width: 252,
  flexShrink: 0,
  display: 'flex',
  flexDirection: 'column',
  minHeight: 0,
  borderRight: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
}

const headerRowStyle: CSSProperties = {
  padding: '10px 12px',
  borderBottom: '1px solid var(--dsw-alias-border-l2)',
}

const segmentedStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '1fr 1fr',
  gap: 4,
  padding: 3,
  borderRadius: 'var(--dsw-radius-md)',
  backgroundColor: 'var(--dsw-alias-bg-layer-3)',
}

const segBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 5,
  padding: '6px 8px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: 'none',
  backgroundColor: 'transparent',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 12,
  fontWeight: 500,
  cursor: 'pointer',
}

const segBtnActiveStyle: CSSProperties = {
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  boxShadow: 'var(--dsw-elevation-panel)',
  fontWeight: 600,
}

const bodyStyle: CSSProperties = {
  flex: 1,
  overflowY: 'auto',
  padding: 12,
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
}

const subHeaderStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: 6,
}

const subHeaderTitleStyle: CSSProperties = {
  fontSize: 12,
  fontWeight: 600,
  color: 'var(--dsw-alias-label-primary)',
}

const monoMutedStyle: CSSProperties = {
  fontSize: 11,
  color: 'var(--dsw-alias-label-tertiary)',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
}

const stageGridStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
  gap: 6,
}

const stageCardStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'flex-start',
  gap: 4,
  padding: '10px 8px',
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  cursor: 'pointer',
  textAlign: 'left',
}

const stageCardActiveStyle: CSSProperties = {
  borderColor: 'var(--dsw-alias-state-success-primary)',
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, var(--dsw-alias-bg-layer-1))',
}

const stageSubStyle: CSSProperties = {
  fontSize: 10,
  color: 'var(--dsw-alias-label-tertiary)',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  maxWidth: '100%',
}

const rescanBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  padding: '4px 8px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 11,
  cursor: 'pointer',
}

const emptyCardStyle: CSSProperties = {
  padding: 12,
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px dashed var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  fontSize: 12,
  color: 'var(--dsw-alias-label-tertiary)',
  lineHeight: 1.6,
}

const findingCardStyle: CSSProperties = {
  padding: '10px 11px',
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  display: 'flex',
  flexDirection: 'column',
  gap: 7,
}

const rowBetweenStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: 6,
}

const findingTagStyle: CSSProperties = {
  fontSize: 11,
  fontWeight: 600,
  padding: '2px 6px',
  borderRadius: 'var(--dsw-radius-sm)',
}

const findingBodyStyle: CSSProperties = {
  fontSize: 12,
  color: 'var(--dsw-alias-label-secondary)',
  lineHeight: 1.6,
}

const locateBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  padding: 0,
  border: 'none',
  backgroundColor: 'transparent',
  color: 'var(--dsw-alias-state-success-primary)',
  fontSize: 11,
  fontWeight: 500,
  cursor: 'pointer',
  alignSelf: 'flex-start',
}

const rollbackBtnStyle: CSSProperties = {
  padding: '2px 7px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 11,
  cursor: 'pointer',
}

const snapshotBadgeStyle: CSSProperties = {
  fontSize: 10,
  padding: '1px 6px',
  borderRadius: 'var(--dsw-radius-sm)',
  backgroundColor: 'var(--dsw-alias-bg-layer-3)',
  color: 'var(--dsw-alias-label-secondary)',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
}

const skillCardStyle: CSSProperties = {
  padding: '9px 10px',
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  display: 'flex',
  flexDirection: 'column',
  gap: 5,
}

const skillDescStyle: CSSProperties = {
  fontSize: 11,
  color: 'var(--dsw-alias-label-secondary)',
  lineHeight: 1.5,
}

const skillPreStyle: CSSProperties = {
  margin: 0,
  whiteSpace: 'pre-wrap',
  wordBreak: 'break-word',
  fontFamily: 'inherit',
  fontSize: 11,
  lineHeight: 1.6,
  color: 'var(--dsw-alias-label-secondary)',
  maxHeight: 180,
  overflowY: 'auto',
}
