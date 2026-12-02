import { EventSourceParserStream } from 'eventsource-parser/stream'
import { ModelError } from './errors.ts'
import type { AssistantBlock, Message, ReasoningEffort, ToolUseBlock } from './types.ts'

/** Unified thinking level used by the UI; `off` disables thinking where the provider allows it. */
export type ThinkingLevel = 'off' | ReasoningEffort

export async function httpError(provider: string, response: Response): Promise<ModelError> {
  const text = await response.text().catch(() => '')
  let message = text
  try {
    const parsed = JSON.parse(text) as { error?: { message?: string } | string; message?: string }
    message = (typeof parsed.error === 'string' ? parsed.error : parsed.error?.message) ?? parsed.message ?? text
  } catch {
    // keep raw text
  }
  const status = response.status
  return new ModelError(`${provider} API ${status}: ${message || response.statusText}`, {
    status,
    retryable: status === 408 || status === 409 || status === 429 || status >= 500,
  })
}

/** SSE data payloads as parsed JSON; unparseable frames are skipped. */
export async function* sseJson<T>(body: ReadableStream<Uint8Array>): AsyncGenerator<{ event: string | undefined; data: T }> {
  const frames = body.pipeThrough(new TextDecoderStream()).pipeThrough(new EventSourceParserStream())
  for await (const frame of frames) {
    if (!frame.data || frame.data === '[DONE]') continue
    try {
      yield { event: frame.event, data: JSON.parse(frame.data) as T }
    } catch {
      // ignore keep-alives and malformed frames
    }
  }
}

/** Unparseable arguments are kept so the tool pipeline can report them to the model. */
export function parseToolInput(raw: string): ToolUseBlock['input'] {
  if (!raw.trim()) return {}
  try {
    const value: unknown = JSON.parse(raw)
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as ToolUseBlock['input']) : { _invalid_json: raw }
  } catch {
    return { _invalid_json: raw }
  }
}

export function nonEmpty(blocks: Array<AssistantBlock | undefined>): AssistantBlock[] {
  return blocks.filter((block): block is AssistantBlock => !!block && (block.type !== 'text' || block.text.length > 0))
}

/**
 * Signatures are opaque and provider-specific; adapters that create them prefix them so a
 * different provider can drop blocks it cannot verify (e.g. after a mid-session model switch).
 */
export const SIGNATURE_PREFIX = { openai: 'oai:', gemini: 'gemini:' } as const

export function foreignSignature(signature: string | undefined, own: keyof typeof SIGNATURE_PREFIX | 'anthropic'): boolean {
  if (!signature) return false
  const prefix = Object.entries(SIGNATURE_PREFIX).find(([, p]) => signature.startsWith(p))?.[0]
  return own === 'anthropic' ? prefix !== undefined : prefix !== own
}

/** tool_use id → tool name across the history (Gemini function responses need the name). */
export function toolNames(messages: readonly Message[]): Map<string, string> {
  const names = new Map<string, string>()
  for (const message of messages) {
    if (message.role !== 'assistant') continue
    for (const block of message.content) if (block.type === 'tool_use') names.set(block.id, block.name)
  }
  return names
}
