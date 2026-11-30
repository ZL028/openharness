import type { AssistantBlock, ModelProvider, ModelRequest, ModelResponse, StreamEvent, Usage } from './types.ts'

export type ScriptedStep =
  | AssistantBlock[]
  | ((request: ModelRequest) => AssistantBlock[] | Error)

/**
 * Deterministic provider for tests and offline demos: each call to `stream`
 * replays the next scripted assistant turn as if it came from the API.
 */
export class ScriptedProvider implements ModelProvider {
  readonly name = 'scripted'
  readonly requests: ModelRequest[] = []
  readonly #steps: ScriptedStep[]

  constructor(steps: ScriptedStep[]) {
    this.#steps = [...steps]
  }

  async *stream(request: ModelRequest): AsyncIterable<StreamEvent> {
    this.requests.push(structuredClone({ ...request, signal: undefined }))
    const step = this.#steps.shift()
    if (!step) throw new Error('ScriptedProvider: no scripted response left')
    const content = typeof step === 'function' ? step(request) : step
    if (content instanceof Error) throw content
    for (const block of content) {
      if (request.signal?.aborted) throw request.signal.reason
      if (block.type === 'thinking') yield { type: 'thinking_delta', text: block.thinking }
      else if (block.type === 'text') yield { type: 'text_delta', text: block.text }
      else {
        yield { type: 'tool_use_start', id: block.id, name: block.name }
        yield { type: 'tool_use_delta', id: block.id, partialJson: JSON.stringify(block.input) }
      }
    }
    const usage: Usage = { inputTokens: 10, cacheReadTokens: 0, outputTokens: 5 }
    const response: ModelResponse = {
      content: structuredClone(content),
      stopReason: content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn',
      usage,
      model: request.model,
    }
    yield { type: 'done', response }
  }
}
