// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ArticleDetail, MediaStationSettingsView } from '../src/shared/api.ts'
import { AssetManagerPane } from '../src/client/AssetManagerPane.tsx'
import type { Translate } from '../src/client/locales.ts'

const t: Translate = (key) => key

const article: ArticleDetail = {
  summary: {
    slug: 'gemini-image',
    title: 'Gemini image',
    kind: 'bundle',
    status: 'draft',
    updatedAt: '2026-12-18T00:00:00.000Z',
    wordCount: 100,
    snapshotCount: 0,
    assetCount: 0,
    aiCheckCount: 0,
    hasWechatHtml: false,
    hasXiaohongshu: false,
    hasWechatTuwen: false,
  },
  content: '# Gemini image',
  snapshots: [],
  assets: [],
  extraAssets: [],
  latestAiCheck: null,
  latestAigcCheck: null,
  latestSkillRuns: [],
  platforms: {
    wechatHtml: '',
    wechatMeta: null,
    xiaohongshu: '',
    wechatTuwen: '',
  },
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

const settings: MediaStationSettingsView = {
  vaultDir: '/tmp/vault',
  draftsDir: '/tmp/vault/drafts',
  topicsDir: '/tmp/vault/topics',
  dbsSkillsDir: '/tmp/skills',
  extraAssetDirs: [],
  aigc: {
    baseUrl: 'https://ai-gateway.edgeone.link',
    apiKeyEnv: 'MAKERS_MODELS_KEY',
    hasApiKey: false,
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

afterEach(cleanup)

describe('AssetManagerPane Gemini skill entry', () => {
  it('sends the optional prompt, aspect ratio and resolution to the bound AI session', () => {
    const onRequestGeminiImage = vi.fn()
    render(
      <AssetManagerPane
        article={article}
        settings={settings}
        busyAction={null}
        onUploadAsset={async () => {}}
        onImportExtraAsset={async () => {}}
        onDeleteAsset={async () => {}}
        onGenerateImage={async () => {}}
        onRequestGeminiImage={onRequestGeminiImage}
        onOpenSettings={() => {}}
        onNotify={() => {}}
        t={t}
      />,
    )

    fireEvent.change(screen.getByPlaceholderText('assetsSkillPromptPlaceholder'), {
      target: { value: '暖色编辑插画' },
    })
    fireEvent.change(screen.getByLabelText('assetsSkillAspect'), {
      target: { value: '16:9' },
    })
    fireEvent.change(screen.getByLabelText('assetsSkillResolution'), {
      target: { value: '1K' },
    })
    fireEvent.click(screen.getByText('assetsSkillSubmit'))

    expect(onRequestGeminiImage).toHaveBeenCalledTimes(1)
    expect(onRequestGeminiImage).toHaveBeenCalledWith('暖色编辑插画', '16:9', '1K')
  })
})
