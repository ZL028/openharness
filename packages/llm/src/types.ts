/**
 * Provider-neutral message vocabulary. The shapes follow the Anthropic Messages
 * format because DeepSeek serves it natively (https://api.deepseek.com/anthropic),
 * so blocks can be sent back to the API byte-for-byte.
 */

export interface TextBlock {
  type: 'text'
  text: string
}

export interface ThinkingBlock {
  type: 'thinking'
  thinking: string
  signature?: string
}

export type ImageMediaType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'

export interface ImageBlock {
  type: 'image'
  source: { type: 'base64'; media_type: ImageMediaType; data: string }
}

export interface ToolUseBlock {
  type: 'tool_use'
  id: string
  name: string
  input: Record<string, unknown>
}

export type ToolResultContent = string | Array<TextBlock | ImageBlock>

export interface ToolResultBlock {
  type: 'tool_result'
  tool_use_id: string
  content: ToolResultContent
  is_error?: boolean
}

export type AssistantBlock = TextBlock | ThinkingBlock | ToolUseBlock
export type UserBlock = TextBlock | ImageBlock | ToolResultBlock

export type Message =
  | { role: 'user'; content: UserBlock[] }
  | { role: 'assistant'; content: AssistantBlock[] }

export interface ToolSpec {
  name: string
  description: string
  input_schema: Record<string, unknown>
}

/** Reasoning effort, lowest to highest. Each model supports a subset (see providers.ts capabilities). */
export type ReasoningEffort = 'low' | 'medium' | 'high' | 'max'

export const REASONING_EFFORTS: readonly ReasoningEffort[] = ['low', 'medium', 'high', 'max']

export interface ModelRequest {
  model: string
  system: string
  messages: Message[]
  tools?: ToolSpec[]
  /** `none` keeps tool definitions in the prompt (cache prefix) but forbids calling them. */
  toolChoice?: 'auto' | 'none'
  maxTokens?: number
  /** Thinking mode; defaults to enabled. */
  thinking?: boolean
  effort?: ReasoningEffort
  /** Faster inference at a higher price, same model (Claude speed "fast", OpenAI priority tier). */
  fast?: boolean
  signal?: AbortSignal
}

export interface Usage {
  /** Input tokens that missed the context cache. */
  inputTokens: number
  /** Input tokens served from the context cache. */
  cacheReadTokens: number
  outputTokens: number
}

export type StopReason = 'end_turn' | 'tool_use' | 'max_tokens' | 'stop_sequence' | 'refusal' | (string & {})

export interface ModelResponse {
  content: AssistantBlock[]
  stopReason: StopReason
  usage: Usage
  model: string
}

export type StreamEvent =
  | { type: 'thinking_delta'; text: string }
  | { type: 'text_delta'; text: string }
  | { type: 'tool_use_start'; id: string; name: string }
  | { type: 'tool_use_delta'; id: string; partialJson: string }
  | { type: 'done'; response: ModelResponse }

export interface ModelProvider {
  readonly name: string
  stream(request: ModelRequest): AsyncIterable<StreamEvent>
}

export function emptyUsage(): Usage {
  return { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 }
}

export function addUsage(a: Usage, b: Usage): Usage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
    outputTokens: a.outputTokens + b.outputTokens,
  }
}
