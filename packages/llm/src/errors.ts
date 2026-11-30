export class ModelError extends Error {
  override readonly name = 'ModelError'
  readonly status: number | undefined
  readonly retryable: boolean

  constructor(message: string, options: { status?: number; retryable: boolean; cause?: unknown }) {
    super(message, { cause: options.cause })
    this.status = options.status
    this.retryable = options.retryable
  }
}

export function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')
}

export function isRetryable(error: unknown): boolean {
  if (error instanceof ModelError) return error.retryable
  // Network-level failures from fetch surface as TypeError.
  return error instanceof TypeError
}
