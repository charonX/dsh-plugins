// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AigcDetectionReport,
  AigcSegment,
  ArticleDetail,
  MediaStationSettingsView,
} from '../src/shared/api.ts'
import {
  aigcContentFingerprint,
  buildAigcBlockMarks,
} from '../src/shared/aigc.ts'
import { AigcCheckPane } from '../src/client/AigcCheckPane.tsx'
import { DraftEditor } from '../src/client/DraftEditor.tsx'
import { SettingsModal } from '../src/client/SettingsModal.tsx'
import { zh, type Translate } from '../src/client/locales.ts'

const t: Translate = (key, params) => {
  const template = (zh as Record<string, string>)[key] ?? key
  return template.replace(/\{(\w+)\}/g, (_match: string, name: string) => String(params?.[name] ?? `{${name}}`))
}

const draftText = '第一段是人工写的。\n\n第二段是 AI 生成的腔调。\n\n第三段疑似模型润色。'
const first = '第一段是人工写的。'
const second = '第二段是 AI 生成的腔调。'
const third = '第三段疑似模型润色。'

function makeSegment(
  text: string,
  label: AigcSegment['label'],
  confidence: number,
  order: number,
  start: number,
): AigcSegment {
  return {
    text,
    label,
    confidence,
    order,
    start,
    end: start + text.length,
  }
}

const report: AigcDetectionReport = {
  id: 'aigc-report-1',
  createdAt: '2026-12-28T09:00:00.000Z',
  provider: 'zhuque-text',
  contentFingerprint: aigcContentFingerprint(draftText),
  softmaxConfidence: 0.91,
  ratioConfidence: 0.63,
  labelsRatio: { human: 0.3, ai: 0.2, suspectedAi: 0.5 },
  segments: [
    makeSegment(first, 0, 0.98, 1, 0),
    makeSegment(second, 1, 0.93, 2, draftText.indexOf(second)),
    makeSegment(third, 2, 0.72, 3, draftText.indexOf(third)),
  ],
}

const settings: MediaStationSettingsView = {
  vaultDir: '/tmp/vault',
  draftsDir: '/tmp/vault/drafts',
  topicsDir: '/tmp/vault/topics',
  dbsSkillsDir: '/tmp/skills',
  extraAssetDirs: [],
  aigc: {
    baseUrl: 'https://ai-gateway.edgeone.link',
    apiKeyEnv: 'MAKERS_MODELS_KEY',
    hasApiKey: true,
    hasEnvKey: false,
  },
  imageGen: {
    enabled: false,
    provider: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com',
    model: 'gemini-2.5-flash-image',
    apiKeyEnv: 'GEMINI_API_KEY',
    hasApiKey: false,
    hasEnvKey: false,
    defaultAspectRatio: '21:9',
  },
}

function makeArticle(latest: AigcDetectionReport | null): ArticleDetail {
  return {
    summary: {
      slug: 'aigc-ui',
      title: 'AIGC UI',
      kind: 'bundle',
      status: 'draft',
      updatedAt: '2026-12-28T09:00:00.000Z',
      wordCount: 100,
      snapshotCount: 0,
      assetCount: 0,
      aiCheckCount: 0,
      hasWechatHtml: false,
      hasXiaohongshu: false,
      hasWechatTuwen: false,
    },
    content: draftText,
    snapshots: [],
    assets: [],
    extraAssets: [],
    latestAiCheck: null,
    latestAigcCheck: latest,
    latestSkillRuns: [],
    platforms: { wechatHtml: '', wechatMeta: null, xiaohongshu: '', wechatTuwen: '' },
    cards: {
      'wechat-cover': { channel: 'wechat-cover', hasHtml: false, meta: null, images: [], pairPreviewUrl: null },
      xiaohongshu: { channel: 'xiaohongshu', hasHtml: false, meta: null, images: [], pairPreviewUrl: null },
      'wechat-tuwen': { channel: 'wechat-tuwen', hasHtml: false, meta: null, images: [], pairPreviewUrl: null },
    },
    publishPrep: {
      wechat: { brief: null, plan: null },
      xiaohongshu: { brief: null, plan: null },
      'wechat-tuwen': { brief: null, plan: null },
    },
  }
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(cleanup)

describe('AigcCheckPane', () => {
  it('starts from an empty result, then shows risk-first paragraphs and locates a suspicious one', () => {
    const onRun = vi.fn()
    const onLocate = vi.fn()
    const { rerender, container } = render(
      <AigcCheckPane
        t={t}
        article={makeArticle(null)}
        draftText={draftText}
        settings={settings}
        busyAction={null}
        onRun={onRun}
        onOpenSettings={() => {}}
        onLocate={onLocate}
      />,
    )

    expect(screen.getByText('AIGC 检测')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '开始检测' }))
    expect(onRun).toHaveBeenCalledTimes(1)

    rerender(
      <AigcCheckPane
        t={t}
        article={makeArticle(report)}
        draftText={draftText}
        settings={settings}
        busyAction={null}
        onRun={onRun}
        onOpenSettings={() => {}}
        onLocate={onLocate}
      />,
    )

    expect(screen.getByText('整体 AI 置信度')).toBeTruthy()
    expect(screen.getByText('91%')).toBeTruthy()
    expect(screen.getByText('共 3 段：AI 1 · 疑似 AI 1 · 人工 1')).toBeTruthy()
    expect(screen.getByText('93%')).toBeTruthy()
    expect(screen.getByText('72%')).toBeTruthy()

    const rows = Array.from(container.querySelectorAll('[data-aigc-segment-order]'))
    expect(rows.map((row) => row.getAttribute('data-aigc-segment-order'))).toEqual(['2', '3', '1'])
    const labels = Array.from(container.querySelectorAll('[data-aigc-label]'))
      .map((node) => node.getAttribute('data-aigc-label'))
    expect(labels).toEqual(['1', '2', '0'])

    const aiRow = container.querySelector('[data-aigc-segment-order="2"]')
    expect(aiRow).not.toBeNull()
    fireEvent.click(within(aiRow as HTMLElement).getByRole('button', { name: '定位' }))
    expect(onLocate).toHaveBeenCalledWith(report.segments[1])
  })

  it('shows stale results after draft edits and blocks locating them', () => {
    render(
      <AigcCheckPane
        t={t}
        article={makeArticle(report)}
        draftText={`${draftText}多写了一个字`}
        settings={settings}
        busyAction={null}
        onRun={() => {}}
        onOpenSettings={() => {}}
        onLocate={() => {}}
      />,
    )

    expect(screen.getByRole('status').textContent).toContain('底稿已修改')
    for (const button of screen.getAllByRole('button', { name: '定位' })) {
      expect((button as HTMLButtonElement).disabled).toBe(true)
    }
  })

  it('guides the user to settings when the key is missing', () => {
    const onOpenSettings = vi.fn()
    render(
      <AigcCheckPane
        t={t}
        article={makeArticle(null)}
        draftText={draftText}
        settings={{
          ...settings,
          aigc: { ...settings.aigc, hasApiKey: false, hasEnvKey: false },
        }}
        busyAction={null}
        onRun={() => {}}
        onOpenSettings={onOpenSettings}
        onLocate={() => {}}
      />,
    )

    expect(screen.getByText('尚未配置朱雀 AIGC 检测 API Key。')).toBeTruthy()
    expect((screen.getByRole('button', { name: '开始检测' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '前往设置' }))
    expect(onOpenSettings).toHaveBeenCalledTimes(1)
  })
})

describe('DraftEditor AIGC marks', () => {
  it('renders AI and suspected-AI badges without marking human paragraphs', async () => {
    const onSelectionChange = vi.fn()
    const onConsumeFocusRange = vi.fn()
    const marks = buildAigcBlockMarks(draftText, report)
    const props = {
      articleKey: 1,
      content: draftText,
      snapshots: [],
      diffMode: false,
      sourceMode: false,
      activeSnapshotId: null,
      focusRange: null,
      busy: false,
      aigcMarks: marks,
      onChange: () => {},
      onConsumeFocusRange,
      onRequestSourceMode: () => {},
      onSelectSnapshotId: () => {},
      onSelectionChange,
      onRollback: async () => {},
      onExitDiff: () => {},
      onBlur: () => {},
    }
    const { rerender } = render(<DraftEditor {...props} />)

    expect(screen.getByText('AI 93%')).toBeTruthy()
    expect(screen.getByText('疑似 AI 72%')).toBeTruthy()
    expect(screen.queryByText('人工 98%')).toBeNull()

    rerender(
      <DraftEditor
        {...props}
        focusRange={{
          start: report.segments[1]!.start!,
          end: report.segments[1]!.end!,
          nonce: 1,
        }}
      />,
    )

    await waitFor(() => {
      expect(onSelectionChange).toHaveBeenCalledWith(expect.objectContaining({
        start: report.segments[1]!.start,
        end: report.segments[1]!.end,
      }))
    })
    expect(onConsumeFocusRange).toHaveBeenCalled()
  })
})

describe('SettingsModal AIGC configuration', () => {
  it('saves the gateway, env name, and private API key through the settings patch', async () => {
    const onSave = vi.fn(async () => {})
    const onClose = vi.fn()
    render(
      <SettingsModal
        t={t}
        settings={{
          ...settings,
          aigc: { ...settings.aigc, hasApiKey: false, hasEnvKey: false },
        }}
        onSave={onSave}
        onClose={onClose}
      />,
    )

    expect(screen.getByText('AIGC 检测（腾讯云 EdgeOne Makers · 朱雀文本）')).toBeTruthy()
    fireEvent.change(screen.getByDisplayValue('https://ai-gateway.edgeone.link'), {
      target: { value: 'https://gateway.example' },
    })
    fireEvent.change(screen.getByDisplayValue('MAKERS_MODELS_KEY'), {
      target: { value: 'CUSTOM_MAKERS_KEY' },
    })
    fireEvent.change(screen.getByPlaceholderText('输入 Makers API Key'), {
      target: { value: 'secret-aigc-key' },
    })
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }))

    await waitFor(() => {
      expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
        aigc: {
          baseUrl: 'https://gateway.example',
          apiKeyEnv: 'CUSTOM_MAKERS_KEY',
          apiKey: 'secret-aigc-key',
        },
      }))
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
