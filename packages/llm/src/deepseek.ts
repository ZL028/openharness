import { EventSourceParserStream } from 'eventsource-parser/stream'
import { ModelError } from './errors.ts'
import type {
  AssistantBlock,
  ModelProvider,
  ModelRequest,
  StopReason,
  StreamEvent,
  ToolUseBlock,
  Usage,
} from './types.ts'

export const DEEPSEEK_BASE_URL = 'https://api.deepseek.com/anthropic'

export interface DeepSeekOptions {
  apiKey: string
  baseURL?: string
  fetch?: typeof fetch
}

/**
 * DeepSeek adapter over the Anthropic-format Messages API. This format supports
 * thinking blocks across tool calls, deferred tool loading and mid-conversation
 * system messages, which the OpenAI-format endpoint does not.
 */
export class DeepSeekProvider implements ModelProvider {
  readonly name = 'deepseek'
  readonly #apiKey: string
  readonly #baseURL: string
  readonly #fetch: typeof fetch

  constructor(options: DeepSeekOptions) {
    if (!options.apiKey) throw new Error('DeepSeek API key is missing')
    this.#apiKey = options.apiKey
    this.#baseURL = (options.baseURL ?? DEEPSEEK_BASE_URL).replace(/\/+$/, '')
    this.#fetch = options.fetch ?? fetch
  }

  async *stream(request: ModelRequest): AsyncIterable<StreamEvent> {
    const response = await this.#fetch(`${this.#baseURL}/v1/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': this.#apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(buildRequestBody(request)),
      signal: request.signal ?? null,
    })
    if (!response.ok) throw await httpError(response)
    if (!response.body) throw new ModelError('Empty response body', { retryable: true })
    yield* parseMessageStream(response.body)
  }
}

export function buildRequestBody(request: ModelRequest): Record<string, unknown> {
  const thinking = request.thinking ?? true
  return {
    model: request.model,
    max_tokens: request.maxTokens,
    system: request.system,
    messages: request.messages,
    tools: request.tools?.length ? request.tools : undefined,
    tool_choice: request.tools?.length && request.toolChoice ? { type: request.toolChoice } : undefined,
    thinking: { type: thinking ? 'enabled' : 'disabled' },
    output_config: thinking && request.effort ? { effort: request.effort } : undefined,
    stream: true,
  }
}

async function httpError(response: Response): Promise<ModelError> {
  const text = await response.text().catch(() => '')
  let message = text
  try {
    const parsed = JSON.parse(text) as { error?: { message?: string } }
    message = parsed.error?.message ?? text
  } catch {
    // keep raw text
  }
  const status = response.status
  return new ModelError(`DeepSeek API ${status}: ${message || response.statusText}`, {
    status,
    retryable: status === 408 || status === 409 || status === 429 || status >= 500,
  })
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
  const frames = body.pipeThrough(new TextDecoderStream()).pipeThrough(new EventSourceParserStream())
  const blocks: AssistantBlock[] = []
  const toolJson = new Map<number, string>()
  let stopReason: StopReason = 'end_turn'
  let usage: Usage = { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 }
  let model = ''
  let finished = false

  for await (const frame of frames) {
    if (!frame.data) continue
    let data: StreamPayload
    try {
      data = JSON.parse(frame.data) as StreamPayload
    } catch {
      continue
    }
    if (!data.type && data.error) {
      throw new ModelError(data.error.message ?? 'Stream error', { retryable: true })
    }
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
  const content = blocks.filter((block): block is AssistantBlock => {
    if (!block) return false
    return block.type !== 'text' || block.text.length > 0
  })
  yield { type: 'done', response: { content, stopReason, usage, model } }
}

/** Unparseable arguments are kept so the tool pipeline can report them to the model. */
function parseToolInput(raw: string): ToolUseBlock['input'] {
  if (!raw.trim()) return {}
  try {
    const value: unknown = JSON.parse(raw)
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as ToolUseBlock['input']) : { _invalid_json: raw }
  } catch {
    return { _invalid_json: raw }
  }
}

function mergeUsage(current: Usage, raw: RawUsage | undefined): Usage {
  if (!raw) return current
  return {
    inputTokens: raw.input_tokens ?? current.inputTokens,
    cacheReadTokens: raw.cache_read_input_tokens ?? current.cacheReadTokens,
    outputTokens: raw.output_tokens ?? current.outputTokens,
  }
}
