import { ModelError } from './errors.ts'
import { foreignSignature, httpError, nonEmpty, parseToolInput, sseJson } from './shared.ts'
import type { AssistantBlock, Message, ModelProvider, ModelRequest, StopReason, StreamEvent, Usage } from './types.ts'

export const DEEPSEEK_BASE_URL = 'https://api.deepseek.com/anthropic'
export const ANTHROPIC_BASE_URL = 'https://api.anthropic.com'

/**
 * How thinking is requested on an Anthropic-format endpoint:
 * - `deepseek`: `thinking: {type: enabled|disabled}` plus `output_config.effort` (DeepSeek and compatible servers)
 * - `claude`: `thinking: {type: 'enabled', budget_tokens}` (Anthropic); thinking blocks must carry a valid signature
 * - `none`: no thinking parameters (servers that reject them)
 */
export type AnthropicThinkingStyle = 'deepseek' | 'claude' | 'none'

export interface AnthropicOptions {
  apiKey: string
  baseURL?: string
  /** Display name used in errors. */
  name?: string
  /** `x-api-key` (Anthropic, DeepSeek) or `Authorization: Bearer` (some compatible gateways). */
  auth?: 'x-api-key' | 'bearer'
  thinkingStyle?: AnthropicThinkingStyle
  fetch?: typeof fetch
}

const CLAUDE_DEFAULT_MAX_TOKENS = 64_000
/** DeepSeek accepts low / high / max. */
const DEEPSEEK_EFFORT = { low: 'low', medium: 'high', high: 'high', max: 'max' } as const

/**
 * Adapter for the Anthropic Messages API (SSE). The neutral message vocabulary in types.ts
 * follows this format, so blocks are sent back almost byte-for-byte; this format keeps
 * thinking blocks across tool calls and supports mid-conversation system messages.
 */
export class AnthropicProvider implements ModelProvider {
  readonly name: string
  readonly #apiKey: string
  readonly #baseURL: string
  readonly #auth: 'x-api-key' | 'bearer'
  readonly #style: AnthropicThinkingStyle
  readonly #fetch: typeof fetch

  constructor(options: AnthropicOptions) {
    if (!options.apiKey) throw new Error(`${options.name ?? 'Anthropic'} API key is missing`)
    this.name = options.name ?? 'anthropic'
    this.#apiKey = options.apiKey
    this.#baseURL = (options.baseURL ?? ANTHROPIC_BASE_URL).replace(/\/+$/, '')
    this.#auth = options.auth ?? 'x-api-key'
    this.#style = options.thinkingStyle ?? 'claude'
    this.#fetch = options.fetch ?? fetch
  }

  async *stream(request: ModelRequest): AsyncIterable<StreamEvent> {
    const response = await this.#fetch(`${this.#baseURL}/v1/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(this.#auth === 'bearer' ? { authorization: `Bearer ${this.#apiKey}` } : { 'x-api-key': this.#apiKey }),
        'anthropic-version': '2023-06-01',
        ...(request.fast && this.#style === 'claude' ? { 'anthropic-beta': 'fast-mode-2026-02-01' } : {}),
      },
      body: JSON.stringify(buildAnthropicBody(request, this.#style)),
      signal: request.signal ?? null,
    })
    if (!response.ok) throw await httpError(this.name, response)
    if (!response.body) throw new ModelError('Empty response body', { retryable: true })
    yield* parseMessageStream(response.body)
  }
}

/** DeepSeek over its Anthropic-format endpoint (the original default provider). */
export class DeepSeekProvider extends AnthropicProvider {
  constructor(options: { apiKey: string; baseURL?: string; fetch?: typeof fetch }) {
    if (!options.apiKey) throw new Error('DeepSeek API key is missing')
    super({ ...options, name: 'deepseek', baseURL: options.baseURL ?? DEEPSEEK_BASE_URL, thinkingStyle: 'deepseek' })
  }
}

/** Request body in the DeepSeek style (kept for existing callers and tests). */
export function buildRequestBody(request: ModelRequest): Record<string, unknown> {
  return buildAnthropicBody(request, 'deepseek')
}

export function buildAnthropicBody(request: ModelRequest, style: AnthropicThinkingStyle): Record<string, unknown> {
  const thinking = (request.thinking ?? true) && style !== 'none'
  const tools = request.tools?.length ? request.tools : undefined
  const base = {
    model: request.model,
    system: request.system,
    tools,
    tool_choice: tools && request.toolChoice ? { type: request.toolChoice } : undefined,
    stream: true,
  }
  if (style === 'claude') {
    // Current Claude models: adaptive thinking steered by effort; fast mode via speed.
    return {
      ...base,
      max_tokens: request.maxTokens ?? CLAUDE_DEFAULT_MAX_TOKENS,
      messages: claudeMessages(request.messages, thinking),
      thinking: { type: thinking ? 'adaptive' : 'disabled' },
      output_config: thinking ? { effort: request.effort ?? 'high' } : undefined,
      ...(request.fast ? { speed: 'fast' } : {}),
    }
  }
  return {
    ...base,
    max_tokens: request.maxTokens,
    messages: style === 'none' ? withoutThinking(request.messages) : withoutForeignThinking(request.messages),
    thinking: style === 'deepseek' ? { type: thinking ? 'enabled' : 'disabled' } : undefined,
    output_config: thinking && request.effort ? { effort: style === 'deepseek' ? DEEPSEEK_EFFORT[request.effort] : request.effort } : undefined,
  }
}

/** Claude only accepts thinking blocks it signed itself, and none at all with thinking off. */
function claudeMessages(messages: Message[], thinking: boolean): Message[] {
  return messages.map((m) =>
    m.role === 'assistant'
      ? { ...m, content: m.content.filter((b) => b.type !== 'thinking' || (thinking && !!b.signature && !foreignSignature(b.signature, 'anthropic'))) }
      : m,
  )
}

function withoutForeignThinking(messages: Message[]): Message[] {
  return messages.map((m) => (m.role === 'assistant' ? { ...m, content: m.content.filter((b) => b.type !== 'thinking' || !foreignSignature(b.signature, 'anthropic')) } : m))
}

function withoutThinking(messages: Message[]): Message[] {
  return messages.map((m) => (m.role === 'assistant' ? { ...m, content: m.content.filter((b) => b.type !== 'thinking') } : m))
}

interface StreamPayload {
  type?: string
  index?: number
  message?: { model?: string; usage?: RawUsage }
  content_block?: { type: string; id?: string; name?: string; text?: string; thinking?: string; signature?: string }
  delta?: { type?: string; text?: string; thinking?: string; signature?: string; partial_json?: string; stop_reason?: string }
  usage?: RawUsage
  error?: { type?: string; message?: string }
}

interface RawUsage {
  input_tokens?: number
  cache_read_input_tokens?: number
  output_tokens?: number
}

/** Parses an Anthropic-format SSE body into stream events and a final response. */
export async function* parseMessageStream(body: ReadableStream<Uint8Array>): AsyncGenerator<StreamEvent> {
  const blocks: AssistantBlock[] = []
  const toolJson = new Map<number, string>()
  let stopReason: StopReason = 'end_turn'
  let usage: Usage = { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 }
  let model = ''
  let finished = false

  for await (const { data } of sseJson<StreamPayload>(body)) {
    if (!data.type && data.error) throw new ModelError(data.error.message ?? 'Stream error', { retryable: true })
    const index = data.index ?? 0
    switch (data.type) {
      case 'message_start':
        model = data.message?.model ?? model
        usage = mergeUsage(usage, data.message?.usage)
        break
      case 'content_block_start': {
        const block = data.content_block
        if (!block) break
        if (block.type === 'text') blocks[index] = { type: 'text', text: block.text ?? '' }
        else if (block.type === 'thinking') {
          blocks[index] = { type: 'thinking', thinking: block.thinking ?? '', ...(block.signature ? { signature: block.signature } : {}) }
        } else if (block.type === 'tool_use' && block.id && block.name) {
          blocks[index] = { type: 'tool_use', id: block.id, name: block.name, input: {} }
          toolJson.set(index, '')
          yield { type: 'tool_use_start', id: block.id, name: block.name }
        }
        break
      }
      case 'content_block_delta': {
        const block = blocks[index]
        const delta = data.delta
        if (!block || !delta) break
        if (delta.type === 'text_delta' && block.type === 'text' && delta.text) {
          block.text += delta.text
          yield { type: 'text_delta', text: delta.text }
        } else if (delta.type === 'thinking_delta' && block.type === 'thinking' && delta.thinking) {
          block.thinking += delta.thinking
          yield { type: 'thinking_delta', text: delta.thinking }
        } else if (delta.type === 'signature_delta' && block.type === 'thinking' && delta.signature) {
          block.signature = (block.signature ?? '') + delta.signature
        } else if (delta.type === 'input_json_delta' && block.type === 'tool_use' && delta.partial_json) {
          toolJson.set(index, (toolJson.get(index) ?? '') + delta.partial_json)
          yield { type: 'tool_use_delta', id: block.id, partialJson: delta.partial_json }
        }
        break
      }
      case 'content_block_stop': {
        const block = blocks[index]
        if (block?.type === 'tool_use') block.input = parseToolInput(toolJson.get(index) ?? '')
        break
      }
      case 'message_delta':
        stopReason = data.delta?.stop_reason ?? stopReason
        usage = mergeUsage(usage, data.usage)
        break
      case 'message_stop':
        finished = true
        break
      case 'error':
        throw new ModelError(data.error?.message ?? 'Stream error', {
          retryable: data.error?.type === 'overloaded_error' || data.error?.type === 'api_error',
        })
      default:
        break
    }
  }

  if (!finished) throw new ModelError('Stream closed before message_stop', { retryable: true })
  yield { type: 'done', response: { content: nonEmpty(blocks), stopReason, usage, model } }
}

function mergeUsage(current: Usage, raw: RawUsage | undefined): Usage {
  if (!raw) return current
  return {
    inputTokens: raw.input_tokens ?? current.inputTokens,
    cacheReadTokens: raw.cache_read_input_tokens ?? current.cacheReadTokens,
    outputTokens: raw.output_tokens ?? current.outputTokens,
  }
}
