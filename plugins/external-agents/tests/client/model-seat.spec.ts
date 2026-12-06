import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { transform } from 'lightningcss'
import { JSDOM } from 'jsdom'
import { describe, expect, it, vi } from 'vitest'
import type { ExternalModelControlProps } from '../../src/client/ModelControl.tsx'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  IconCheckOutlineRegular: () => null,
  IconChevronDownOutlineRegular: () => null,
  IconCloseFillRegular: () => null,
  IconDataOutlineRegular: () => null,
  StateDot: () => null,
}))
vi.mock('../../src/client/ModelControl.module.css', () => ({ default: {} }))

const { ExternalModelControl } = await import('../../src/client/ModelControl.tsx')

const MODEL_CONTROL_TSX = fileURLToPath(new URL('../../src/client/ModelControl.tsx', import.meta.url))
const MODEL_CONTROL_CSS = fileURLToPath(new URL('../../src/client/ModelControl.module.css', import.meta.url))

function propsFor(agentId: 'native' | 'ext-agy'): ExternalModelControlProps {
  return {
    getAgentId: () => agentId,
    subscribeAgent: () => () => {},
    getCachedCatalog: () => undefined,
    subscribeCatalog: () => () => {},
    getCachedState: () => undefined,
    getCachedConfig: () => undefined,
    fetchCatalog: async () => [],
    fetchConfig: async () => ({ agents: {} }),
    fetchSessionState: async () => ({ agentId }),
    selectModel: async () => ({ agentId }),
    useProjection: () => undefined,
    t: (key: string) => key,
  } as unknown as ExternalModelControlProps
}

function renderControl(agentId: 'native' | 'ext-agy'): string {
  return renderToStaticMarkup(createElement(ExternalModelControl, propsFor(agentId)))
}

function compileCss(): string {
  const code = readFileSync(MODEL_CONTROL_CSS)
  const result = transform({
    filename: 'ModelControl.module.css',
    code,
    cssModules: { pattern: '[hash]_[local]' },
    minify: true,
  })
  return result.code.toString()
}

// Mirrors the shipped renderer: every slot anchor carries an inline `display: contents`.
const COMPOSER_FIXTURE = `<!doctype html><html><head><style>${compileCss()}</style></head><body>
  <div data-composer-card="card-1">
    <div data-slot="conversation.input.right" style="display: contents"></div>
    <div data-slot="conversation.input.model" style="display: contents"><div class="native-model"><button type="button">native</button></div></div>
  </div>
  <div data-composer-card="card-2">
    <div data-slot="conversation.input.right" style="display: contents"></div>
    <div data-slot="conversation.input.model" style="display: contents"><div class="native-model"><button type="button">native</button></div></div>
  </div>
</body></html>`

interface ComposerCard {
  readonly right: HTMLElement
  readonly seat: HTMLElement
  readonly native: HTMLElement
}

function composerFixture(): {
  readonly dom: JSDOM
  readonly first: ComposerCard
  readonly second: ComposerCard
} {
  const dom = new JSDOM(COMPOSER_FIXTURE)
  const document = dom.window.document
  const cardFor = (id: string): ComposerCard => {
    const card = document.querySelector(`[data-composer-card="${id}"]`)
    const right = card?.querySelector<HTMLElement>('[data-slot="conversation.input.right"]')
    const seat = card?.querySelector<HTMLElement>('[data-slot="conversation.input.model"]')
    const native = seat?.querySelector<HTMLElement>('.native-model')
    if (card === null || card === undefined || right === undefined || right === null
      || seat === undefined || seat === null || native === undefined || native === null) {
      throw new Error(`incomplete composer fixture for ${id}`)
    }
    return { right, seat, native }
  }
  return { dom, first: cardFor('card-1'), second: cardFor('card-2') }
}

function insertControl(dom: JSDOM, slot: HTMLElement, agentId: 'native' | 'ext-agy'): HTMLElement | null {
  slot.insertAdjacentHTML('beforeend', renderControl(agentId))
  return slot.querySelector<HTMLElement>('[data-ext-model-control]')
}

describe('external model seat', () => {
  it('AC1 renders nothing for native sessions', () => {
    expect(renderControl('native')).toBe('')
  })

  it('AC2 renders a model-specific control marker for external agents', () => {
    const markup = renderControl('ext-agy')
    expect(markup).toContain('data-ext-model-control')
    expect(markup).not.toContain('data-ext-agent-control')
    expect(markup).toContain('aria-haspopup="dialog"')
  })

  it('AC3 keeps no imperative DOM suppression in the model control source', () => {
    const source = readFileSync(MODEL_CONTROL_TSX, 'utf8')
    for (const forbidden of ['MutationObserver', 'MAX_CONTROL_ROW_DEPTH', 'standardControls', 'aria-haspopup="menu"']) {
      expect(source).not.toContain(forbidden)
    }
  })

  it('AC4 hides only the native model seat of the composer card that carries the real control', () => {
    const { dom, first, second } = composerFixture()
    const control = insertControl(dom, first.right, 'ext-agy')
    expect(control).not.toBeNull()

    expect(dom.window.getComputedStyle(first.seat).display).toBe('contents')
    expect(dom.window.getComputedStyle(first.native).display).toBe('none')
    expect(dom.window.getComputedStyle(control as HTMLElement).display).not.toBe('none')

    expect(dom.window.getComputedStyle(second.seat).display).toBe('contents')
    expect(dom.window.getComputedStyle(second.native).display).not.toBe('none')

    control?.remove()
    expect(dom.window.getComputedStyle(first.native).display).not.toBe('none')
    expect(dom.window.getComputedStyle(first.seat).display).toBe('contents')

    expect(insertControl(dom, second.right, 'native')).toBeNull()
    expect(dom.window.document.querySelectorAll('[data-ext-model-control]').length).toBe(0)
    expect(dom.window.getComputedStyle(second.native).display).not.toBe('none')

    dom.window.close()
  })
})
