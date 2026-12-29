import { useState, type CSSProperties, type ReactElement } from 'react'
import type {
  AspectRatio,
  ImageGenProvider,
  MediaStationSettingsPatch,
  MediaStationSettingsView,
} from '../shared/api.ts'
import type { Translate } from './locales.ts'

export interface SettingsModalProps {
  readonly settings: MediaStationSettingsView
  readonly onSave: (patch: MediaStationSettingsPatch) => Promise<void>
  readonly onClose: () => void
  readonly t: Translate
}

export function SettingsModal(props: SettingsModalProps): ReactElement {
  const [vaultDir, setVaultDir] = useState(props.settings.vaultDir)
  const [draftsDir, setDraftsDir] = useState(props.settings.draftsDir)
  const [dbsSkillsDir, setDbsSkillsDir] = useState(props.settings.dbsSkillsDir)
  const [extraDirsText, setExtraDirsText] = useState(props.settings.extraAssetDirs.join('\n'))

  const [aigcBaseUrl, setAigcBaseUrl] = useState(props.settings.aigc.baseUrl)
  const [aigcApiKeyEnv, setAigcApiKeyEnv] = useState(props.settings.aigc.apiKeyEnv)
  const [aigcApiKeyInput, setAigcApiKeyInput] = useState('')
  const [clearAigcStoredKey, setClearAigcStoredKey] = useState(false)

  const [imgEnabled, setImgEnabled] = useState(props.settings.imageGen.enabled)
  const [imgProvider, setImgProvider] = useState<ImageGenProvider>(props.settings.imageGen.provider)
  const [imgBaseUrl, setImgBaseUrl] = useState(props.settings.imageGen.baseUrl)
  const [imgModel, setImgModel] = useState(props.settings.imageGen.model)
  const [imgApiKeyEnv, setImgApiKeyEnv] = useState(props.settings.imageGen.apiKeyEnv)
  const [imgApiKeyInput, setImgApiKeyInput] = useState('')
  const [clearStoredKey, setClearStoredKey] = useState(false)
  const [imgRatio, setImgRatio] = useState<AspectRatio>(props.settings.imageGen.defaultAspectRatio)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleSave = async (): Promise<void> => {
    setSaving(true)
    setError(null)
    try {
      const patch: MediaStationSettingsPatch = {
        vaultDir: vaultDir.trim(),
        draftsDir: draftsDir.trim(),
        dbsSkillsDir: dbsSkillsDir.trim(),
        extraAssetDirs: extraDirsText
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean),
        aigc: {
          baseUrl: aigcBaseUrl.trim(),
          apiKeyEnv: aigcApiKeyEnv.trim(),
          ...(clearAigcStoredKey
            ? { apiKey: null }
            : aigcApiKeyInput.trim() !== ''
              ? { apiKey: aigcApiKeyInput.trim() }
              : {}),
        },
        imageGen: {
          enabled: imgEnabled,
          provider: imgProvider,
          baseUrl: imgBaseUrl.trim(),
          model: imgModel.trim(),
          apiKeyEnv: imgApiKeyEnv.trim(),
          defaultAspectRatio: imgRatio,
          ...(clearStoredKey
            ? { apiKey: null }
            : imgApiKeyInput.trim() !== ''
              ? { apiKey: imgApiKeyInput.trim() }
              : {}),
        },
      }
      await props.onSave(patch)
      props.onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div style={overlayStyle}>
      <div style={modalStyle}>
        <div style={headerStyle}>
          <span style={{ fontSize: 15, fontWeight: 600, color: 'var(--dsw-alias-label-primary)' }}>
            工作台配置
          </span>
          <button type="button" onClick={props.onClose} style={ghostBtnStyle}>
            关闭
          </button>
        </div>

        <div style={contentStyle}>
          <div style={groupStyle}>
            <div style={groupTitleStyle}>目录与 Skill 路径</div>
            <label style={labelStyle}>
              <span>知识库根目录（repos/knowledge）</span>
              <input value={vaultDir} onChange={(e) => setVaultDir(e.target.value)} style={inputStyle} />
            </label>
            <label style={labelStyle}>
              <span>文章底稿根目录（建议指向 repos/knowledge/30_Outputs/drafts）</span>
              <input value={draftsDir} onChange={(e) => setDraftsDir(e.target.value)} style={inputStyle} />
            </label>
            <label style={labelStyle}>
              <span>dbs 写作 Skill 目录（subskills 路径）</span>
              <input value={dbsSkillsDir} onChange={(e) => setDbsSkillsDir(e.target.value)} style={inputStyle} />
            </label>
            <label style={labelStyle}>
              <span>额外图片扫描目录（每行一个，如 99_System/Assets）</span>
              <textarea
                value={extraDirsText}
                onChange={(e) => setExtraDirsText(e.target.value)}
                rows={2}
                style={{ ...inputStyle, resize: 'vertical' }}
              />
            </label>
          </div>

          <div style={groupStyle}>
            <div style={groupTitleStyle}>{props.t('aigcSettingsTitle')}</div>
            <div style={{ fontSize: 11.5, lineHeight: 1.6, color: 'var(--dsw-alias-label-tertiary)' }}>
              {props.t('aigcSettingsDesc')}
            </div>
            <label style={labelStyle}>
              <span>{props.t('aigcSettingsBaseUrl')}</span>
              <input
                value={aigcBaseUrl}
                onChange={(e) => setAigcBaseUrl(e.target.value)}
                placeholder="https://ai-gateway.edgeone.link"
                style={inputStyle}
              />
            </label>
            <div style={twoColStyle}>
              <label style={labelStyle}>
                <span>{props.t('aigcSettingsEnv')}</span>
                <input
                  value={aigcApiKeyEnv}
                  onChange={(e) => setAigcApiKeyEnv(e.target.value)}
                  placeholder="MAKERS_MODELS_KEY"
                  style={inputStyle}
                />
                <span style={{ fontSize: 11, color: 'var(--dsw-alias-label-tertiary)' }}>
                  {props.settings.aigc.hasEnvKey
                    ? props.t('aigcSettingsEnvDetected')
                    : props.t('aigcSettingsEnvMissing')}
                </span>
              </label>
              <label style={labelStyle}>
                <span>{props.t('aigcSettingsKey')}</span>
                <input
                  type="password"
                  value={aigcApiKeyInput}
                  onChange={(e) => {
                    setAigcApiKeyInput(e.target.value)
                    setClearAigcStoredKey(false)
                  }}
                  placeholder={props.settings.aigc.hasApiKey
                    ? props.t('aigcSettingsKeyConfigured')
                    : props.t('aigcSettingsKeyPlaceholder')}
                  style={inputStyle}
                />
                {props.settings.aigc.hasApiKey && (
                  <button
                    type="button"
                    onClick={() => {
                      setClearAigcStoredKey(true)
                      setAigcApiKeyInput('')
                    }}
                    style={{ ...ghostBtnStyle, alignSelf: 'flex-start', padding: 0, color: 'var(--dsw-alias-state-error-primary)' }}
                  >
                    {clearAigcStoredKey
                      ? props.t('aigcSettingsClearPending')
                      : props.t('aigcSettingsClear')}
                  </button>
                )}
              </label>
            </div>
          </div>

          <div style={groupStyle}>
            <div style={groupTitleStyle}>图片生成配置（仅保存在本机 ~/.dsh，不入库）</div>
            <label style={checkboxLabelStyle}>
              <input
                type="checkbox"
                checked={imgEnabled}
                onChange={(e) => setImgEnabled(e.target.checked)}
              />
              <span>启用工作台内置生图</span>
            </label>
            <div style={twoColStyle}>
              <label style={labelStyle}>
                <span>生图协议</span>
                <select
                  value={imgProvider}
                  onChange={(e) => setImgProvider(e.target.value as ImageGenProvider)}
                  style={inputStyle}
                >
                  <option value="gemini">Gemini 原生接口</option>
                  <option value="openai-compatible">OpenAI Compatible (/images/generations)</option>
                </select>
              </label>
              <label style={labelStyle}>
                <span>默认比例</span>
                <select
                  value={imgRatio}
                  onChange={(e) => setImgRatio(e.target.value as AspectRatio)}
                  style={inputStyle}
                >
                  <option value="21:9">21:9（公众号头图）</option>
                  <option value="1:1">1:1（公众号次图）</option>
                  <option value="3:4">3:4（小红书／图文号）</option>
                  <option value="16:9">16:9（通用横图）</option>
                </select>
              </label>
            </div>
            <div style={twoColStyle}>
              <label style={labelStyle}>
                <span>模型名称</span>
                <input
                  value={imgModel}
                  onChange={(e) => setImgModel(e.target.value)}
                  placeholder="gemini-2.5-flash-image"
                  style={inputStyle}
                />
              </label>
              <label style={labelStyle}>
                <span>接口 Base URL（支持官方或代理中转）</span>
                <input
                  value={imgBaseUrl}
                  onChange={(e) => setImgBaseUrl(e.target.value)}
                  placeholder="https://generativelanguage.googleapis.com"
                  style={inputStyle}
                />
              </label>
            </div>
            <div style={twoColStyle}>
              <label style={labelStyle}>
                <span>优先读取的环境变量名</span>
                <input
                  value={imgApiKeyEnv}
                  onChange={(e) => setImgApiKeyEnv(e.target.value)}
                  placeholder="GEMINI_API_KEY"
                  style={inputStyle}
                />
                <span style={{ fontSize: 11, color: 'var(--dsw-alias-label-tertiary)' }}>
                  环境变量状态：{props.settings.imageGen.hasEnvKey ? '已检测到' : '未设置'}
                </span>
              </label>
              <label style={labelStyle}>
                <span>本机私有 API Key（可选，留空不改动）</span>
                <input
                  type="password"
                  value={imgApiKeyInput}
                  onChange={(e) => {
                    setImgApiKeyInput(e.target.value)
                    setClearStoredKey(false)
                  }}
                  placeholder={props.settings.imageGen.hasApiKey ? '已配置本机密钥（留空保持不变）' : '输入 API Key'}
                  style={inputStyle}
                />
                {props.settings.imageGen.hasApiKey && (
                  <button
                    type="button"
                    onClick={() => {
                      setClearStoredKey(true)
                      setImgApiKeyInput('')
                    }}
                    style={{ ...ghostBtnStyle, alignSelf: 'flex-start', padding: 0, color: 'var(--dsw-alias-state-error-primary)' }}
                  >
                    {clearStoredKey ? '保存时将清除已存密钥' : '清除本机已存密钥'}
                  </button>
                )}
              </label>
            </div>
          </div>

          {error && (
            <div style={{ fontSize: 12, color: 'var(--dsw-alias-state-error-primary)' }}>{error}</div>
          )}
        </div>

        <div style={footerStyle}>
          <button type="button" onClick={props.onClose} style={secondaryBtnStyle}>
            取消
          </button>
          <button type="button" disabled={saving} onClick={() => void handleSave()} style={primaryBtnStyle}>
            {saving ? '保存中...' : '保存配置'}
          </button>
        </div>
      </div>
    </div>
  )
}

const overlayStyle: CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: 9000,
  backgroundColor: 'color-mix(in srgb, var(--dsw-alias-bg-layer-1) 70%, transparent)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 20,
}

const modalStyle: CSSProperties = {
  width: 'min(640px, 95vw)',
  maxHeight: '88vh',
  display: 'flex',
  flexDirection: 'column',
  borderRadius: 'var(--dsw-radius-lg)',
  border: '1px solid var(--dsw-alias-border-l3)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  boxShadow: 'var(--dsw-elevation-overlay)',
}

const headerStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  padding: '14px 18px',
  borderBottom: '1px solid var(--dsw-alias-border-l2)',
}

const contentStyle: CSSProperties = {
  flex: 1,
  overflowY: 'auto',
  padding: 18,
  display: 'flex',
  flexDirection: 'column',
  gap: 16,
}

const footerStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'flex-end',
  gap: 8,
  padding: '12px 18px',
  borderTop: '1px solid var(--dsw-alias-border-l2)',
}

const groupStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
  padding: 12,
  borderRadius: 'var(--dsw-radius-md)',
  border: '1px solid var(--dsw-alias-border-l1)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
}

const groupTitleStyle: CSSProperties = {
  fontSize: 13,
  fontWeight: 600,
  color: 'var(--dsw-alias-label-primary)',
}

const labelStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  fontSize: 12,
  color: 'var(--dsw-alias-label-secondary)',
}

const checkboxLabelStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  fontSize: 12,
  color: 'var(--dsw-alias-label-primary)',
}

const twoColStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
  gap: 10,
}

const inputStyle: CSSProperties = {
  padding: '7px 9px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-2)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 12,
  outline: 'none',
  fontFamily: 'inherit',
}

const primaryBtnStyle: CSSProperties = {
  padding: '7px 14px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: 'none',
  backgroundColor: 'var(--dsw-alias-state-success-primary)',
  color: 'var(--dsw-alias-label-primary-foreground)',
  fontSize: 12,
  fontWeight: 500,
  cursor: 'pointer',
}

const secondaryBtnStyle: CSSProperties = {
  padding: '7px 14px',
  borderRadius: 'var(--dsw-radius-sm)',
  border: '1px solid var(--dsw-alias-border-l2)',
  backgroundColor: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 12,
  cursor: 'pointer',
}

const ghostBtnStyle: CSSProperties = {
  padding: '4px 8px',
  border: 'none',
  backgroundColor: 'transparent',
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 12,
  cursor: 'pointer',
}
