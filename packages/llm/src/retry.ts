import { isAbortError, isRetryable } from './errors.ts'
import type { ModelProvider, ModelRequest, StreamEvent } from './types.ts'

export interface RetryOptions {
  maxAttempts?: number
  baseDelayMs?: number
  maxDelayMs?: number
  onRetry?: (info: { attempt: number; delayMs: number; error: unknown }) => void
}

/**
 * Retries a request that fails before its first event. Once events have been
 * yielded the caller has already shown partial output, so mid-stream failures
 * propagate and the agent loop decides whether to retry the whole step.
 */
export function withRetry(provider: ModelProvider, options: RetryOptions = {}): ModelProvider {
  const maxAttempts = options.maxAttempts ?? 4
  const baseDelayMs = options.baseDelayMs ?? 1000
  const maxDelayMs = options.maxDelayMs ?? 20_000
  return {
    name: provider.name,
    async *stream(request: ModelRequest): AsyncIterable<StreamEvent> {
      for (let attempt = 1; ; attempt++) {
        let yielded = false
        try {
          for await (const event of provider.stream(request)) {
            yielded = true
            yield event
          }
          return
        } catch (error) {
          if (yielded || isAbortError(error) || !isRetryable(error) || attempt >= maxAttempts || request.signal?.aborted) {
            throw error
          }
          const delayMs = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1)) * (0.8 + Math.random() * 0.4)
          options.onRetry?.({ attempt, delayMs, error })
          await sleep(delayMs, request.signal)
        }
      }
    },
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(done, ms)
    function done() {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }
    function onAbort() {
      clearTimeout(timer)
      reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}
