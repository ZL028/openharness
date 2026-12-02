import { ModelError } from './errors.ts'
import { httpError, nonEmpty, SIGNATURE_PREFIX, sseJson, toolNames } from './shared.ts'
import type { AssistantBlock, ImageBlock, Message, ModelProvider, ModelRequest, StopReason, StreamEvent, TextBlock, Usage } from './types.ts'

export const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta'

export interface GeminiOptions {
  apiKey: string
  baseURL?: string
  name?: string
  fetch?: typeof fetch
}

const BUDGET = { low: 2_048, medium: 8_192, high: 16_384, max: 24_576 } as const

/**
 * Google Gemini (generateContent over SSE). Thought signatures must be returned with the
 * function-call parts of the same turn; they are kept in a thinking block's signature
 * (prefixed `gemini:`) and re-attached when the history is sent back.
 */
export class GeminiProvider implements ModelProvider {
  readonly name: string
  readonly #apiKey: string
  readonly #baseURL: string
  readonly #fetch: typeof fetch

  constructor(options: GeminiOptions) {
    if (!options.apiKey) throw new Error(`${options.name ?? 'Gemini'} API key is missing`)
    this.name = options.name ?? 'gemini'
    this.#apiKey = options.apiKey
    this.#baseURL = (options.baseURL ?? GEMINI_BASE_URL).replace(/\/+$/, '')
    this.#fetch = options.fetch ?? fetch
  }

  async *stream(request: ModelRequest): AsyncIterable<StreamEvent> {
    const model = encodeURIComponent(request.model.replace(/^models\//, ''))
    const response = await this.#fetch(`${this.#baseURL}/models/${model}:streamGenerateContent?alt=sse`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': this.#apiKey },
      body: JSON.stringify(buildGeminiBody(request)),
      signal: request.signal ?? null,
    })
    if (!response.ok) throw await httpError(this.name, response)
    if (!response.body) throw new ModelError('Empty response body', { retryable: true })
    yield* parseGeminiStream(response.body, request.model)
  }
}

const SCHEMA_KEYS = new Set(['type', 'format', 'description', 'nullable', 'enum', 'properties', 'required', 'items', 'minItems', 'maxItems', 'minimum', 'maximum', 'anyOf', 'title'])

/** Gemini accepts an OpenAPI subset of JSON Schema; unknown keywords are rejected. */
export function geminiSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(geminiSchema)
  if (!schema || typeof schema !== 'object') return schema
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(schema)) {
    if (!SCHEMA_KEYS.has(key)) continue
    if (key === 'properties' && value && typeof value === 'object') out[key] = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, geminiSchema(v)]))
    else if (key === 'type' && Array.isArray(value)) {
      out.type = value.find((t) => t !== 'null') ?? 'string'
      if (value.includes('null')) out.nullable = true
    } else out[key] = key === 'items' || key === 'anyOf' ? geminiSchema(value) : value
  }
  return out
}

type Part =
  | { text: string; thought?: boolean; thoughtSignature?: string }
  | { inlineData: { mimeType: string; data: string } }
  | { functionCall: { name: string; args: Record<string, unknown> }; thoughtSignature?: string }
  | { functionResponse: { name: string; response: Record<string, unknown> } }

function inline(block: ImageBlock): Part {
  return { inlineData: { mimeType: block.source.media_type, data: block.source.data } }
}

export function toGeminiContents(messages: Message[]): Array<{ role: 'user' | 'model'; parts: Part[] }> {
  const names = toolNames(messages)
  const contents: Array<{ role: 'user' | 'model'; parts: Part[] }> = []
  for (const message of messages) {
    if (message.role === 'assistant') {
      const signature = message.content.find((b) => b.type === 'thinking' && b.signature?.startsWith(SIGNATURE_PREFIX.gemini))
      const sig = signature?.type === 'thinking' ? signature.signature!.slice(SIGNATURE_PREFIX.gemini.length) : undefined
      const parts: Part[] = []
      for (const block of message.content) {
        if (block.type === 'text') parts.push({ text: block.text })
        else if (block.type === 'tool_use') parts.push({ functionCall: { name: block.name, args: block.input } })
      }
      // The signature belongs on the first function call (or the first part when there is none).
      const target = parts.find((p) => 'functionCall' in p) ?? parts[0]
      if (sig && target && ('functionCall' in target || 'text' in target)) target.thoughtSignature = sig
      if (parts.length) contents.push({ role: 'model', parts })
      continue
    }
    const parts: Part[] = []
    const extra: Part[] = []
    for (const block of message.content) {
      if (block.type === 'text') parts.push({ text: block.text })
      else if (block.type === 'image') parts.push(inline(block))
      else {
        const items = typeof block.content === 'string' ? [{ type: 'text' as const, text: block.content }] : block.content
        const text = items.filter((p): p is TextBlock => p.type === 'text').map((p) => p.text).join('\n')
        parts.push({ functionResponse: { name: names.get(block.tool_use_id) ?? 'tool', response: block.is_error ? { error: text } : { content: text } } })
        for (const image of items.filter((p): p is ImageBlock => p.type === 'image')) extra.push(inline(image))
      }
    }
    contents.push({ role: 'user', parts: [...parts, ...extra] })
  }
  return contents
}

export function buildGeminiBody(request: ModelRequest): Record<string, unknown> {
  const thinking = request.thinking ?? true
  const tools = request.tools?.length ? [{ functionDeclarations: request.tools.map((t) => ({ name: t.name, description: t.description, parameters: geminiSchema(t.input_schema) })) }] : undefined
  return {
    systemInstruction: { parts: [{ text: request.system }] },
    contents: toGeminiContents(request.messages),
    tools,
    toolConfig: tools ? { functionCallingConfig: { mode: request.toolChoice === 'none' ? 'NONE' : 'AUTO' } } : undefined,
    generationConfig: {
      ...(request.maxTokens ? { maxOutputTokens: request.maxTokens } : {}),
      thinkingConfig: thinking ? { thinkingBudget: BUDGET[request.effort ?? 'high'], includeThoughts: true } : { thinkingBudget: 0 },
    },
  }
}

interface GeminiChunk {
  candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean; thoughtSignature?: string; functionCall?: { name?: string; args?: Record<string, unknown>; id?: string } }> }; finishReason?: string }>
  usageMetadata?: { promptTokenCount?: number; cachedContentTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number }
  modelVersion?: string
  error?: { message?: string }
}

const FINISH: Record<string, StopReason> = { STOP: 'end_turn', MAX_TOKENS: 'max_tokens', SAFETY: 'refusal', RECITATION: 'refusal' }

export async function* parseGeminiStream(body: ReadableStream<Uint8Array>, requestedModel: string): AsyncGenerator<StreamEvent> {
  let thinking = ''
  let text = ''
  let signature: string | undefined
  const calls: AssistantBlock[] = []
  let finish: string | undefined
  let usage: Usage = { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 }
  let model = requestedModel

  for await (const { data } of sseJson<GeminiChunk>(body)) {
    if (data.error) throw new ModelError(data.error.message ?? 'Stream error', { retryable: true })
    model = data.modelVersion ?? model
    if (data.usageMetadata) {
      const u = data.usageMetadata
      const cached = u.cachedContentTokenCount ?? 0
      usage = { inputTokens: Math.max(0, (u.promptTokenCount ?? 0) - cached), cacheReadTokens: cached, outputTokens: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0) }
    }
    const candidate = data.candidates?.[0]
    for (const part of candidate?.content?.parts ?? []) {
      if (part.thoughtSignature) signature = part.thoughtSignature
      if (part.functionCall?.name) {
        const id = part.functionCall.id ?? `call_${calls.length}_${Date.now().toString(36)}`
        const input = part.functionCall.args ?? {}
        calls.push({ type: 'tool_use', id, name: part.functionCall.name, input })
        yield { type: 'tool_use_start', id, name: part.functionCall.name }
        yield { type: 'tool_use_delta', id, partialJson: JSON.stringify(input) }
      } else if (part.text && part.thought) {
        thinking += part.text
        yield { type: 'thinking_delta', text: part.text }
      } else if (part.text) {
        text += part.text
        yield { type: 'text_delta', text: part.text }
      }
    }
    if (candidate?.finishReason) finish = candidate.finishReason
  }

  if (!finish) throw new ModelError('Stream closed before finishReason', { retryable: true })
  const blocks: AssistantBlock[] = []
  if (thinking || signature) blocks.push({ type: 'thinking', thinking, ...(signature ? { signature: SIGNATURE_PREFIX.gemini + signature } : {}) })
  if (text) blocks.push({ type: 'text', text })
  blocks.push(...calls)
  const stopReason = calls.length ? 'tool_use' : (FINISH[finish] ?? finish.toLowerCase())
  yield { type: 'done', response: { content: nonEmpty(blocks), stopReason, usage, model } }
}
