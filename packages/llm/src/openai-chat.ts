import { ModelError } from './errors.ts'
import { httpError, nonEmpty, parseToolInput, sseJson } from './shared.ts'
import type { AssistantBlock, ImageBlock, Message, ModelProvider, ModelRequest, StopReason, StreamEvent, TextBlock, ToolUseBlock, Usage } from './types.ts'

/**
 * How a Chat Completions endpoint takes thinking parameters. Vendors differ:
 * - `openai`: `reasoning_effort` (OpenAI reasoning models, Groq, many gateways)
 * - `qwen`: `enable_thinking` + `thinking_budget` (Alibaba DashScope, SiliconFlow)
 * - `type`: `thinking: {type: enabled|disabled}` (Zhipu GLM, DeepSeek, Doubao/Ark, Kimi)
 * - `openrouter`: `reasoning: {effort}` / `{enabled: false}`
 * - `none`: send nothing; the model decides
 */
export type ChatThinkingStyle = 'openai' | 'qwen' | 'type' | 'openrouter' | 'none'

export interface OpenAIChatOptions {
  apiKey: string
  baseURL: string
  name?: string
  thinkingStyle?: ChatThinkingStyle
  /** Send prior thinking back as `reasoning_content` (needed by DeepSeek/Qwen/Kimi/GLM during tool loops). */
  echoReasoning?: boolean
  /** Extra headers (e.g. OpenRouter attribution). */
  headers?: Record<string, string>
  fetch?: typeof fetch
}

const EFFORT = { low: 'low', medium: 'medium', high: 'high', max: 'high' } as const
const QWEN_BUDGET = { low: 2_048, medium: 8_192, high: 16_384, max: 32_768 } as const

export class OpenAIChatProvider implements ModelProvider {
  readonly name: string
  readonly #options: OpenAIChatOptions
  readonly #fetch: typeof fetch

  constructor(options: OpenAIChatOptions) {
    if (!options.apiKey) throw new Error(`${options.name ?? 'OpenAI'} API key is missing`)
    this.name = options.name ?? 'openai'
    this.#options = { ...options, baseURL: options.baseURL.replace(/\/+$/, '') }
    this.#fetch = options.fetch ?? fetch
  }

  async *stream(request: ModelRequest): AsyncIterable<StreamEvent> {
    const response = await this.#fetch(`${this.#options.baseURL}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.#options.apiKey}`, ...this.#options.headers },
      body: JSON.stringify(buildChatBody(request, this.#options.thinkingStyle ?? 'none', this.#options.echoReasoning ?? false)),
      signal: request.signal ?? null,
    })
    if (!response.ok) throw await httpError(this.name, response)
    if (!response.body) throw new ModelError('Empty response body', { retryable: true })
    yield* parseChatStream(response.body)
  }
}

type ChatContentPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }

type ChatMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string | ChatContentPart[] }
  | { role: 'assistant'; content: string | null; reasoning_content?: string; tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }> }
  | { role: 'tool'; tool_call_id: string; content: string }

function imagePart(block: ImageBlock): ChatContentPart {
  return { type: 'image_url', image_url: { url: `data:${block.source.media_type};base64,${block.source.data}` } }
}

function userContent(parts: Array<TextBlock | ImageBlock>): string | ChatContentPart[] {
  return parts.every((p) => p.type === 'text') ? parts.map((p) => (p as TextBlock).text).join('\n\n') : parts.map((p) => (p.type === 'text' ? { type: 'text', text: p.text } : imagePart(p)))
}

/** Anthropic-shaped history → Chat Completions messages. */
export function toChatMessages(system: string, messages: Message[], echoReasoning: boolean): ChatMessage[] {
  const out: ChatMessage[] = [{ role: 'system', content: system }]
  for (const message of messages) {
    if (message.role === 'assistant') {
      const text = message.content.filter((b): b is TextBlock => b.type === 'text').map((b) => b.text).join('')
      const reasoning = message.content.flatMap((b) => (b.type === 'thinking' ? [b.thinking] : [])).join('')
      const calls = message.content.filter((b): b is ToolUseBlock => b.type === 'tool_use')
      out.push({
        role: 'assistant',
        content: text || null,
        ...(echoReasoning && reasoning ? { reasoning_content: reasoning } : {}),
        ...(calls.length ? { tool_calls: calls.map((c) => ({ id: c.id, type: 'function' as const, function: { name: c.name, arguments: JSON.stringify(c.input) } })) } : {}),
      })
      continue
    }
    // Tool messages must directly follow the assistant tool_calls; images and other text go after them.
    const rest: Array<TextBlock | ImageBlock> = []
    for (const block of message.content) {
      if (block.type !== 'tool_result') {
        rest.push(block)
        continue
      }
      const parts = typeof block.content === 'string' ? [{ type: 'text' as const, text: block.content }] : block.content
      const text = parts.filter((p): p is TextBlock => p.type === 'text').map((p) => p.text).join('\n')
      out.push({ role: 'tool', tool_call_id: block.tool_use_id, content: `${block.is_error ? '[error] ' : ''}${text}` || '(no output)' })
      const images = parts.filter((p): p is ImageBlock => p.type === 'image')
      if (images.length) rest.push({ type: 'text', text: `Images returned by tool call ${block.tool_use_id}:` }, ...images)
    }
    if (rest.length) out.push({ role: 'user', content: userContent(rest) })
  }
  return out
}

export function buildChatBody(request: ModelRequest, style: ChatThinkingStyle, echoReasoning: boolean): Record<string, unknown> {
  const thinking = request.thinking ?? true
  const effort = request.effort ?? 'high'
  const tools = request.tools?.length ? request.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } })) : undefined
  const thinkingParams: Record<string, unknown> =
    style === 'openai'
      ? thinking
        ? { reasoning_effort: EFFORT[effort] }
        : {}
      : style === 'qwen'
        ? { enable_thinking: thinking, ...(thinking ? { thinking_budget: QWEN_BUDGET[effort] } : {}) }
        : style === 'type'
          ? { thinking: { type: thinking ? 'enabled' : 'disabled' } }
          : style === 'openrouter'
            ? { reasoning: thinking ? { effort: EFFORT[effort] } : { enabled: false } }
            : {}
  return {
    model: request.model,
    messages: toChatMessages(request.system, request.messages, echoReasoning && thinking),
    tools,
    tool_choice: tools && request.toolChoice ? request.toolChoice : undefined,
    ...(request.maxTokens ? { max_tokens: request.maxTokens } : {}),
    ...thinkingParams,
    stream: true,
    stream_options: { include_usage: true },
  }
}

interface ChatChunk {
  model?: string
  choices?: Array<{
    delta?: {
      content?: string | null
      reasoning_content?: string | null
      reasoning?: string | null
      tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }>
    }
    finish_reason?: string | null
  }>
  usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number }; prompt_cache_hit_tokens?: number } | null
  error?: { message?: string }
}

const FINISH: Record<string, StopReason> = { stop: 'end_turn', tool_calls: 'tool_use', function_call: 'tool_use', length: 'max_tokens', content_filter: 'refusal' }

export async function* parseChatStream(body: ReadableStream<Uint8Array>): AsyncGenerator<StreamEvent> {
  let thinking = ''
  let text = ''
  const calls: Array<{ id: string; name: string; args: string; started: boolean }> = []
  let finish: string | undefined
  let usage: Usage = { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 }
  let model = ''

  for await (const { data } of sseJson<ChatChunk>(body)) {
    if (data.error) throw new ModelError(data.error.message ?? 'Stream error', { retryable: true })
    model = data.model ?? model
    if (data.usage) {
      const cached = data.usage.prompt_tokens_details?.cached_tokens ?? data.usage.prompt_cache_hit_tokens ?? 0
      usage = { inputTokens: Math.max(0, (data.usage.prompt_tokens ?? 0) - cached), cacheReadTokens: cached, outputTokens: data.usage.completion_tokens ?? 0 }
    }
    const choice = data.choices?.[0]
    if (!choice) continue
    const delta = choice.delta ?? {}
    const reasoning = delta.reasoning_content ?? delta.reasoning
    if (reasoning) {
      thinking += reasoning
      yield { type: 'thinking_delta', text: reasoning }
    }
    if (delta.content) {
      text += delta.content
      yield { type: 'text_delta', text: delta.content }
    }
    for (const call of delta.tool_calls ?? []) {
      const index = call.index ?? calls.length
      const slot = (calls[index] ??= { id: '', name: '', args: '', started: false })
      if (call.id) slot.id = call.id
      if (call.function?.name) slot.name += call.function.name
      if (!slot.started && slot.id && slot.name) {
        slot.started = true
        yield { type: 'tool_use_start', id: slot.id, name: slot.name }
      }
      if (call.function?.arguments) {
        slot.args += call.function.arguments
        if (slot.started) yield { type: 'tool_use_delta', id: slot.id, partialJson: call.function.arguments }
      }
    }
    if (choice.finish_reason) finish = choice.finish_reason
  }

  if (!finish) throw new ModelError('Stream closed before finish_reason', { retryable: true })
  const blocks: AssistantBlock[] = []
  if (thinking) blocks.push({ type: 'thinking', thinking })
  if (text) blocks.push({ type: 'text', text })
  for (const [i, call] of calls.entries()) {
    if (!call) continue
    blocks.push({ type: 'tool_use', id: call.id || `call_${i}`, name: call.name, input: parseToolInput(call.args) })
  }
  const stopReason = calls.length && finish === 'stop' ? 'tool_use' : (FINISH[finish] ?? finish)
  yield { type: 'done', response: { content: nonEmpty(blocks), stopReason, usage, model } }
}
