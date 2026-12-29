import type { AspectRatio } from '../shared/api.js'
import { MediaStationError } from './errors.js'
import type { SettingsStore } from './settings.js'

export interface GeneratedImageResult {
  readonly buffer: Buffer
  readonly mimeType: string
  readonly extension: string
}

export interface GenerateImageParams {
  readonly prompt: string
  readonly aspectRatio: AspectRatio
  readonly signal?: AbortSignal
}

export type FetchFn = typeof fetch

const IMAGE_GEN_TIMEOUT_MS = 120_000

function mimeToExt(mimeType: string): string {
  const lower = mimeType.toLowerCase()
  if (lower.includes('jpeg') || lower.includes('jpg')) return '.jpg'
  if (lower.includes('webp')) return '.webp'
  return '.png'
}

function aspectToOpenAiSize(aspectRatio: AspectRatio): string {
  switch (aspectRatio) {
    case '1:1':
      return '1024x1024'
    case '3:4':
      return '1024x1536'
    case '16:9':
    case '21:9':
      return '1536x1024'
  }
}

export class ImageGenService {
  private readonly settings: SettingsStore
  private readonly fetchImpl: FetchFn

  constructor(settings: SettingsStore, fetchImpl: FetchFn = fetch) {
    this.settings = settings
    this.fetchImpl = fetchImpl
  }

  async generate(params: GenerateImageParams): Promise<GeneratedImageResult> {
    const cfg = this.settings.getRaw().imageGen
    if (!cfg.enabled) {
      throw new MediaStationError(400, 'IMAGE_GEN_DISABLED', 'Image generation is disabled in settings')
    }
    const apiKey = this.settings.resolveImageApiKey()
    if (!apiKey) {
      throw new MediaStationError(
        400,
        'IMAGE_GEN_NO_KEY',
        `Missing image generation API key (set ${cfg.apiKeyEnv || 'GEMINI_API_KEY'} or configure key in settings)`,
      )
    }
    const prompt = params.prompt.trim()
    if (!prompt) {
      throw new MediaStationError(400, 'EMPTY_PROMPT', 'Image prompt cannot be empty')
    }

    const deadline = AbortSignal.timeout(IMAGE_GEN_TIMEOUT_MS)
    const combinedSignal = params.signal ? AbortSignal.any([params.signal, deadline]) : deadline

    if (cfg.provider === 'openai-compatible') {
      return await this.generateOpenAiCompatible(cfg.baseUrl, cfg.model, apiKey, prompt, params.aspectRatio, combinedSignal)
    }
    return await this.generateGemini(cfg.baseUrl, cfg.model, apiKey, prompt, params.aspectRatio, combinedSignal)
  }

  private async generateGemini(
    baseUrl: string,
    model: string,
    apiKey: string,
    prompt: string,
    aspectRatio: AspectRatio,
    signal: AbortSignal,
  ): Promise<GeneratedImageResult> {
    const cleanBase = (baseUrl || 'https://generativelanguage.googleapis.com').replace(/\/+$/, '')
    const endpoint = `${cleanBase}/v1beta/models/${encodeURIComponent(model)}:generateContent`
    const response = await this.fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        contents: [
          {
            parts: [{ text: `${prompt}\nAspect ratio: ${aspectRatio}.` }],
          },
        ],
        generationConfig: {
          responseModalities: ['TEXT', 'IMAGE'],
          imageConfig: {
            aspectRatio,
          },
        },
      }),
      signal,
    })

    if (!response.ok) {
      const errText = await response.text().catch(() => '')
      throw new MediaStationError(
        502,
        'IMAGE_GEN_FAILED',
        `Gemini image generation failed (${response.status}): ${errText.slice(0, 240)}`,
      )
    }

    const data = (await response.json()) as {
      candidates?: Array<{
        content?: {
          parts?: Array<{
            inlineData?: { mimeType?: string; data?: string }
            inline_data?: { mime_type?: string; data?: string }
          }>
        }
      }>
    }

    const parts = data.candidates?.[0]?.content?.parts ?? []
    for (const part of parts) {
      const inline = part.inlineData ?? part.inline_data
      if (inline?.data) {
        const mimeType = ('mimeType' in inline && inline.mimeType)
          ? inline.mimeType
          : ('mime_type' in inline && inline.mime_type)
            ? inline.mime_type
            : 'image/png'
        return {
          buffer: Buffer.from(inline.data, 'base64'),
          mimeType,
          extension: mimeToExt(mimeType),
        }
      }
    }

    throw new MediaStationError(502, 'IMAGE_GEN_EMPTY', 'Gemini response did not contain image data')
  }

  private async generateOpenAiCompatible(
    baseUrl: string,
    model: string,
    apiKey: string,
    prompt: string,
    aspectRatio: AspectRatio,
    signal: AbortSignal,
  ): Promise<GeneratedImageResult> {
    const cleanBase = (baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '')
    const endpoint = cleanBase.endsWith('/images/generations') ? cleanBase : `${cleanBase}/images/generations`
    const response = await this.fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        prompt,
        size: aspectToOpenAiSize(aspectRatio),
        response_format: 'b64_json',
      }),
      signal,
    })

    if (!response.ok) {
      const errText = await response.text().catch(() => '')
      throw new MediaStationError(
        502,
        'IMAGE_GEN_FAILED',
        `Image generation failed (${response.status}): ${errText.slice(0, 240)}`,
      )
    }

    const data = (await response.json()) as {
      data?: Array<{ b64_json?: string; url?: string }>
    }
    const first = data.data?.[0]
    if (first?.b64_json) {
      return {
        buffer: Buffer.from(first.b64_json, 'base64'),
        mimeType: 'image/png',
        extension: '.png',
      }
    }
    if (first?.url) {
      const imgResp = await this.fetchImpl(first.url, { signal })
      if (!imgResp.ok) {
        throw new MediaStationError(502, 'IMAGE_GEN_FETCH_FAILED', `Failed to fetch generated image (${imgResp.status})`)
      }
      const mimeType = imgResp.headers.get('content-type') ?? 'image/png'
      const arr = await imgResp.arrayBuffer()
      return {
        buffer: Buffer.from(arr),
        mimeType,
        extension: mimeToExt(mimeType),
      }
    }
    throw new MediaStationError(502, 'IMAGE_GEN_EMPTY', 'Image generation endpoint returned no image')
  }
}
