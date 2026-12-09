export class TranslateError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'TranslateError'
  }
}

export function asTranslateError(error: unknown): TranslateError {
  if (error instanceof TranslateError) return error
  return new TranslateError(500, 'INTERNAL', error instanceof Error ? error.message : String(error))
}
