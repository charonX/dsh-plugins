import { DEFAULT_SUBMIT_KEY, type SubmitKey } from './api.ts'

export interface SubmitKeyInput {
  readonly key: string
  /** `KeyboardEvent.shiftKey`. */
  readonly shiftKey: boolean
  /** `KeyboardEvent.metaKey`. */
  readonly metaKey: boolean
  /** `KeyboardEvent.ctrlKey`. */
  readonly ctrlKey: boolean
  /** `KeyboardEvent.repeat`: true while the key is held down. */
  readonly repeat: boolean
  /** `KeyboardEvent.isComposing`: true while an IME composition is open. */
  readonly isComposing: boolean
  /** `KeyboardEvent.keyCode`, still the only IME signal some engines send. */
  readonly keyCode: number
}

export function isTranslateShortcut(
  event: SubmitKeyInput,
  mode: SubmitKey = DEFAULT_SUBMIT_KEY,
): boolean {
  // Browsers report the numeric Enter as "Enter"; `NumpadEnter` is accepted for
  // the engines that report the physical key instead.
  if ((event.key !== 'Enter' && event.key !== 'NumpadEnter') || event.shiftKey) return false
  if (event.repeat) return false
  // Enter confirms an IME candidate first; submitting here would swallow the
  // composition and translate a half-typed word. `keyCode` 229 is the legacy
  // signal an engine sends when it is still composing.
  if (event.isComposing || event.keyCode === 229) return false
  return mode === 'mod-enter' ? event.metaKey || event.ctrlKey : true
}
