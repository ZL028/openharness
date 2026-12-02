import { ModelError } from './errors.ts'
import { httpError, nonEmpty, parseToolInput, SIGNATURE_PREFIX, sseJson } from './shared.ts'
import type { AssistantBlock, ImageBlock, Message, ModelProvider, ModelRequest, StopReason, StreamEvent, TextBlock, Usage } from './types.ts'

export const OPENAI_BASE_URL = 'https://api.openai.com/v1'

export interface OpenAIResponsesOptions {
  apiKey: string
  baseURL?: string
  name?: string
  fetch?: typeof fetch
}

const EFFORT = { low: 'low', medium: 'medium', high: 'high', max: 'max' } as const

/**
 * OpenAI Responses API. Reasoning models keep their chain of thought server-side; with
 * `store: false` the encrypted reasoning items are returned and must be sent back during a
 * tool loop. They are kept in the thinking block's signature (prefixed `oai:`), next to the
 * readable reasoning summary.
 */
export class OpenAIResponsesProvider implements ModelProvider {
  readonly name: string
  readonly #apiKey: string
  readonly #baseURL: string
  readonly #fetch: typeof fetch

  constructor(options: OpenAIResponsesOptions) {
    if (!options.apiKey) throw new Error(`${options.name ?? 'OpenAI'} API key is missing`)
    this.name = options.name ?? 'openai'
    this.#apiKey = options.apiKey
    this.#baseURL = (options.baseURL ?? OPENAI_BASE_URL).replace(/\/+$/, '')
    this.#fetch = options.fetch ?? fetch
  }

  async *stream(request: ModelRequest): AsyncIterable<StreamEvent> {
    const response = await this.#fetch(`${this.#baseURL}/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.#apiKey}` },
      body: JSON.stringify(buildResponsesBody(request)),
      signal: request.signal ?? null,
    })
    if (!response.ok) throw await httpError(this.name, response)
    if (!response.body) throw new ModelError('Empty response body', { retryable: true })
    yield* parseResponsesStream(response.body)
  }
}

type InputContent = { type: 'input_text'; text: string } | { type: 'input_image'; image_url: string }

function inputContent(parts: Array<TextBlock | ImageBlock>): InputContent[] {
  return parts.map((p) => (p.type === 'text' ? { type: 'input_text', text: p.text } : { type: 'input_image', image_url: `data:${p.source.media_type};base64,${p.source.data}` }))
}

interface StoredReasoning {
  id: string
  encrypted_content: string
}

export function toResponsesInput(messages: Message[]): unknown[] {
  const items: unknown[] = []
  for (const message of messages) {
    if (message.role === 'assistant') {
      for (const block of message.content) {
        if (block.type === 'thinking') {
          if (!block.signature?.startsWith(SIGNATURE_PREFIX.openai)) continue
          const stored = JSON.parse(block.signature.slice(SIGNATURE_PREFIX.openai.length)) as StoredReasoning
          items.push({ type: 'reasoning', id: stored.id, encrypted_content: stored.encrypted_content, summary: block.thinking ? [{ type: 'summary_text', text: block.thinking }] : [] })
        } else if (block.type === 'text') {
          items.push({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: block.text }] })
        } else {
          items.push({ type: 'function_call', call_id: block.id, name: block.name, arguments: JSON.stringify(block.input) })
        }
      }
      continue
    }
    const rest: Array<TextBlock | ImageBlock> = []
    for (const block of message.content) {
      if (block.type !== 'tool_result') {
        rest.push(block)
        continue
      }
      const parts = typeof block.content === 'string' ? [{ type: 'text' as const, text: block.content }] : block.content
      const text = parts.filter((p): p is TextBlock => p.type === 'text').map((p) => p.text).join('\n')
      items.push({ type: 'function_call_output', call_id: block.tool_use_id, output: `${block.is_error ? '[error] ' : ''}${text}` || '(no output)' })
      const images = parts.filter((p): p is ImageBlock => p.type === 'image')
      if (images.length) rest.push({ type: 'text', text: `Images returned by tool call ${block.tool_use_id}:` }, ...images)
    }
    if (rest.length) items.push({ role: 'user', content: inputContent(rest) })
  }
  return items
}

export function buildResponsesBody(request: ModelRequest): Record<string, unknown> {
  const thinking = request.thinking ?? true
  const tools = request.tools?.length ? request.tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.input_schema, strict: false })) : undefined
  return {
    model: request.model,
    instructions: request.system,
    input: toResponsesInput(request.messages),
    tools,
    tool_choice: tools && request.toolChoice ? request.toolChoice : undefined,
    ...(thinking ? { reasoning: { effort: EFFORT[request.effort ?? 'high'], summary: 'auto' }, include: ['reasoning.encrypted_content'] } : {}),
    ...(request.maxTokens ? { max_output_tokens: request.maxTokens } : {}),
    ...(request.fast ? { service_tier: 'priority' } : {}),
    store: false,
    stream: true,
  }
}

interface ResponsesEvent {
  type?: string
  output_index?: number
  item_id?: string
  delta?: string
  item?: { type?: string; id?: string; call_id?: string; name?: string; arguments?: string; encrypted_content?: string; summary?: Array<{ text?: string }> }
  response?: {
    model?: string
    status?: string
    incomplete_details?: { reason?: string }
    error?: { message?: string }
    usage?: { input_tokens?: number; output_tokens?: number; input_tokens_details?: { cached_tokens?: number } }
  }
  message?: string
}

export async function* parseResponsesStream(body: ReadableStream<Uint8Array>): AsyncGenerator<StreamEvent> {
  const blocks: AssistantBlock[] = []
  const args = new Map<number, string>()
  const callIds = new Map<string, string>()
  let usage: Usage = { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 }
  let model = ''
  let stopReason: StopReason | undefined

  for await (const { data } of sseJson<ResponsesEvent>(body)) {
    const index = data.output_index ?? 0
    switch (data.type) {
      case 'response.created':
        model = data.response?.model ?? model
        break
      case 'response.output_item.added': {
        const item = data.item
        if (item?.type === 'reasoning') blocks[index] = { type: 'thinking', thinking: '' }
        else if (item?.type === 'message') blocks[index] = { type: 'text', text: '' }
        else if (item?.type === 'function_call' && item.call_id && item.name) {
          blocks[index] = { type: 'tool_use', id: item.call_id, name: item.name, input: {} }
          if (item.id) callIds.set(item.id, item.call_id)
          args.set(index, '')
          yield { type: 'tool_use_start', id: item.call_id, name: item.name }
        }
        break
      }
      case 'response.reasoning_summary_text.delta': {
        const block = (blocks[index] ??= { type: 'thinking', thinking: '' })
        if (block.type === 'thinking' && data.delta) {
          block.thinking += data.delta
          yield { type: 'thinking_delta', text: data.delta }
        }
        break
      }
      case 'response.output_text.delta': {
        const block = (blocks[index] ??= { type: 'text', text: '' })
        if (block.type === 'text' && data.delta) {
          block.text += data.delta
          yield { type: 'text_delta', text: data.delta }
        }
        break
      }
      case 'response.function_call_arguments.delta': {
        if (!data.delta) break
        args.set(index, (args.get(index) ?? '') + data.delta)
        const id = (data.item_id && callIds.get(data.item_id)) || (blocks[index]?.type === 'tool_use' ? (blocks[index] as { id: string }).id : '')
        if (id) yield { type: 'tool_use_delta', id, partialJson: data.delta }
        break
      }
      case 'response.output_item.done': {
        const item = data.item
        const block = blocks[index]
        if (item?.type === 'reasoning' && item.id) {
          const summary = item.summary?.map((s) => s.text ?? '').join('\n\n') ?? ''
          blocks[index] = {
            type: 'thinking',
            thinking: block?.type === 'thinking' && block.thinking ? block.thinking : summary,
            ...(item.encrypted_content ? { signature: SIGNATURE_PREFIX.openai + JSON.stringify({ id: item.id, encrypted_content: item.encrypted_content }) } : {}),
          }
        } else if (item?.type === 'function_call' && block?.type === 'tool_use') {
          block.input = parseToolInput(item.arguments ?? args.get(index) ?? '')
        }
        break
      }
      case 'response.completed':
      case 'response.incomplete': {
        const r = data.response
        model = r?.model ?? model
        const cached = r?.usage?.input_tokens_details?.cached_tokens ?? 0
        usage = { inputTokens: Math.max(0, (r?.usage?.input_tokens ?? 0) - cached), cacheReadTokens: cached, outputTokens: r?.usage?.output_tokens ?? 0 }
        stopReason = data.type === 'response.incomplete' ? (r?.incomplete_details?.reason === 'max_output_tokens' ? 'max_tokens' : (r?.incomplete_details?.reason ?? 'incomplete')) : undefined
        stopReason ??= blocks.some((b) => b?.type === 'tool_use') ? 'tool_use' : 'end_turn'
        break
      }
      case 'response.failed':
        throw new ModelError(data.response?.error?.message ?? 'Response failed', { retryable: true })
      case 'error':
        throw new ModelError(data.message ?? 'Stream error', { retryable: true })
      default:
        break
    }
  }

  if (!stopReason) throw new ModelError('Stream closed before response.completed', { retryable: true })
  yield { type: 'done', response: { content: nonEmpty(blocks.filter((b) => b?.type !== 'thinking' || b.thinking || b.signature)), stopReason, usage, model } }
}
