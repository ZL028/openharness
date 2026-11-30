import {
  addUsage,
  emptyUsage,
  isAbortError,
  type AssistantBlock,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
  type ReasoningEffort,
  type TextBlock,
  type ToolResultContent,
  type ToolSpec,
  type ToolUseBlock,
  type Usage,
  type UserBlock,
} from '@openharness/llm'
import type { TurnEndReason } from './events.ts'
import { RepeatToolGuard } from './guards.ts'
import { limitOutput, type OutputLimits } from './output.ts'
import type { PermissionGate } from './permissions.ts'
import { deriveMessages } from './projection.ts'
import type { Session } from './session.ts'
import { resultText, toolSpec, type ToolContext, type ToolDefinition, type ToolResult } from './tool.ts'

export interface AgentOptions {
  provider: ModelProvider
  model: string
  session: Session
  cwd: string
  systemPrompt: string
  tools: ToolDefinition[]
  permissions: PermissionGate
  effort?: ReasoningEffort
  thinking?: boolean
  maxTokens?: number
  maxStepsPerTurn?: number
  /** Retries of a step whose stream failed midway (pre-stream failures are retried by the provider). */
  maxStepRetries?: number
  outputLimits?: OutputLimits
  spillDir?: string
  onEvent?: (event: AgentEvent) => void
}

/** Live, process-local events for UIs. Durable facts go to the session log. */
export type AgentEvent =
  | { type: 'turn_start'; turn: number }
  | { type: 'step_start'; step: number }
  | { type: 'thinking_delta'; text: string }
  | { type: 'text_delta'; text: string }
  | { type: 'tool_use_start'; id: string; name: string }
  | { type: 'assistant_message'; content: AssistantBlock[]; usage: Usage }
  | { type: 'tool_call'; id: string; name: string; input: unknown; label: string }
  | { type: 'tool_result'; id: string; name: string; content: ToolResultContent; isError: boolean; durationMs: number }
  | { type: 'step_retry'; attempt: number; error: string }
  | { type: 'turn_end'; turn: number; reason: TurnEndReason; usage: Usage; error?: string }

export interface TurnResult {
  reason: TurnEndReason
  usage: Usage
  text: string
  error?: string
}

/**
 * The agent loop (ReAct with native tool calling):
 * a turn is a sequence of steps; a step is one model request plus the tool
 * calls it asked for. The turn ends when the model stops calling tools and no
 * steering message is queued.
 */
export class Agent {
  readonly session: Session
  readonly #options: AgentOptions
  readonly #tools = new Map<string, ToolDefinition>()
  readonly #toolSpecs: ToolSpec[]
  readonly #inbox: UserBlock[][] = []
  readonly #repeatGuard = new RepeatToolGuard()
  #running = false

  constructor(options: AgentOptions) {
    this.#options = options
    this.session = options.session
    for (const tool of options.tools) this.#tools.set(tool.name, tool)
    // Tool definitions are computed once and kept in a fixed order so the request prefix stays cache-stable.
    this.#toolSpecs = options.tools.map(toolSpec)
  }

  get running(): boolean {
    return this.#running
  }

  get toolSpecs(): readonly ToolSpec[] {
    return this.#toolSpecs
  }

  /** Queues a message that is delivered at the next step boundary of the running turn. */
  steer(text: string): void {
    this.#inbox.push([{ type: 'text', text }])
  }

  async runTurn(input: string | UserBlock[], options: { signal?: AbortSignal } = {}): Promise<TurnResult> {
    if (this.#running) throw new Error('A turn is already running')
    this.#running = true
    const signal = options.signal ?? new AbortController().signal
    const turn = this.session.turnCount + 1
    const content: UserBlock[] = typeof input === 'string' ? [{ type: 'text', text: input }] : input
    let usage = emptyUsage()
    let lastText = ''
    let reason: TurnEndReason = 'completed'
    let error: string | undefined

    this.#repeatGuard.reset()
    this.session.append({ type: 'turn_start', turn })
    this.session.append({ type: 'user_message', content, source: 'user' })
    this.#emit({ type: 'turn_start', turn })

    try {
      const maxSteps = this.#options.maxStepsPerTurn ?? 200
      for (let step = 1; ; step++) {
        signal.throwIfAborted()
        this.#drainInbox()
        if (step > maxSteps) {
          reason = 'max_steps'
          break
        }
        this.#emit({ type: 'step_start', step })
        const response = await this.#callModel(signal)
        usage = addUsage(usage, response.usage)
        const text = response.content.filter((b): b is TextBlock => b.type === 'text').map((b) => b.text).join('')
        if (text) lastText = text

        const calls = response.content.filter((b): b is ToolUseBlock => b.type === 'tool_use')
        if (calls.length > 0) {
          await this.#runTools(calls, signal)
          continue
        }
        if (this.#inbox.length > 0) continue
        if (response.stopReason === 'max_tokens') reason = 'max_tokens'
        break
      }
    } catch (err) {
      if (signal.aborted || isAbortError(err)) reason = 'cancelled'
      else {
        reason = 'error'
        error = err instanceof Error ? err.message : String(err)
      }
    } finally {
      this.#running = false
    }

    this.session.append({ type: 'turn_end', turn, reason, ...(error ? { error } : {}) })
    this.#emit({ type: 'turn_end', turn, reason, usage, ...(error ? { error } : {}) })
    return { reason, usage, text: lastText, ...(error ? { error } : {}) }
  }

  #drainInbox(): void {
    for (const content of this.#inbox.splice(0)) this.session.append({ type: 'user_message', content, source: 'steer' })
  }

  #buildRequest(signal: AbortSignal): ModelRequest {
    const o = this.#options
    return {
      model: o.model,
      system: o.systemPrompt,
      messages: deriveMessages(this.session.events),
      tools: this.#toolSpecs,
      thinking: o.thinking ?? true,
      signal,
      ...(o.effort ? { effort: o.effort } : {}),
      ...(o.maxTokens ? { maxTokens: o.maxTokens } : {}),
    }
  }

  async #callModel(signal: AbortSignal): Promise<ModelResponse> {
    const maxRetries = this.#options.maxStepRetries ?? 2
    for (let attempt = 1; ; attempt++) {
      const started = Date.now()
      let partialText = ''
      try {
        let response: ModelResponse | undefined
        for await (const event of this.#options.provider.stream(this.#buildRequest(signal))) {
          if (event.type === 'done') response = event.response
          else if (event.type === 'text_delta') {
            partialText += event.text
            this.#emit(event)
          } else if (event.type === 'thinking_delta') this.#emit(event)
          else if (event.type === 'tool_use_start') this.#emit(event)
        }
        if (!response) throw new Error('Model stream ended without a response')
        this.session.append({ type: 'assistant_message', content: response.content, stopReason: response.stopReason, usage: response.usage, model: response.model, durationMs: Date.now() - started })
        this.#emit({ type: 'assistant_message', content: response.content, usage: response.usage })
        return response
      } catch (err) {
        if (signal.aborted || isAbortError(err)) {
          // Keep text the user already saw so the next turn has the same context.
          if (partialText.trim()) {
            this.session.append({ type: 'assistant_message', content: [{ type: 'text', text: `${partialText}\n\n[interrupted by the user]` }], stopReason: 'end_turn', usage: emptyUsage(), model: this.#options.model, durationMs: Date.now() - started, interrupted: true })
          }
          throw err
        }
        const message = err instanceof Error ? err.message : String(err)
        this.session.append({ type: 'model_error', message, attempt })
        if (attempt > maxRetries) throw err
        this.#emit({ type: 'step_retry', attempt, error: message })
      }
    }
  }

  async #runTools(calls: ToolUseBlock[], signal: AbortSignal): Promise<void> {
    // Consecutive concurrency-safe calls run in parallel; everything else runs in order.
    let index = 0
    while (index < calls.length) {
      const first = calls[index]!
      const batch = [first]
      if (this.#tools.get(first.name)?.concurrencySafe) {
        while (index + batch.length < calls.length && this.#tools.get(calls[index + batch.length]!.name)?.concurrencySafe) {
          batch.push(calls[index + batch.length]!)
        }
      }
      index += batch.length
      const results = signal.aborted
        ? batch.map(() => cancelledResult())
        : await Promise.all(batch.map((call) => this.#runTool(call, signal)))
      batch.forEach((call, i) => {
        const { result, durationMs } = results[i]!
        const isError = result.isError ?? false
        this.session.append({ type: 'tool_result', callId: call.id, name: call.name, content: result.content, isError, durationMs })
        this.#emit({ type: 'tool_result', id: call.id, name: call.name, content: result.content, isError, durationMs })
      })
    }
    signal.throwIfAborted()
  }

  async #runTool(call: ToolUseBlock, signal: AbortSignal): Promise<{ result: ToolResult; durationMs: number }> {
    const started = Date.now()
    const finish = (result: ToolResult) => ({ result, durationMs: Date.now() - started })
    const tool = this.#tools.get(call.name)
    if (!tool) {
      return finish({ content: `Unknown tool "${call.name}". Available tools: ${[...this.#tools.keys()].join(', ')}`, isError: true })
    }
    if ('_invalid_json' in call.input) {
      return finish({ content: `The arguments were not valid JSON: ${String(call.input._invalid_json).slice(0, 500)}`, isError: true })
    }
    const parsed = tool.schema.safeParse(call.input)
    if (!parsed.success) {
      return finish({ content: `Invalid arguments for ${call.name}:\n${parsed.error.issues.map((i) => `- ${i.path.join('.') || '(root)'}: ${i.message}`).join('\n')}`, isError: true })
    }

    const context: ToolContext = { cwd: this.#options.cwd, sessionId: this.session.id, callId: call.id, signal }
    // Announce the call before any approval prompt so UIs can show what is being asked about.
    this.#emit({ type: 'tool_call', id: call.id, name: call.name, input: parsed.data, label: tool.label?.(parsed.data) ?? '' })
    const request = tool.permission?.(parsed.data, context) ?? null
    if (request) {
      const verdict = await this.#options.permissions.check(call.name, call.id, request, signal)
      this.session.append({ type: 'approval', callId: call.id, tool: call.name, decision: verdict.allowed ? 'allowed' : 'rejected', by: verdict.by, ...(verdict.allowed ? {} : { reason: verdict.message }) })
      if (!verdict.allowed) return finish({ content: verdict.message, isError: true })
    }

    let result: ToolResult
    try {
      result = await tool.execute(parsed.data, context)
    } catch (err) {
      if (signal.aborted) return finish(cancelledResult().result)
      result = { content: `Tool ${call.name} failed: ${err instanceof Error ? err.message : String(err)}`, isError: true }
    }

    result = { ...result, content: this.#limit(result.content, call.id) }
    const reminder = this.#repeatGuard.record(call.name, call.input)
    if (reminder) result = { ...result, content: `${resultText(result.content)}\n\n<system-reminder>${reminder}</system-reminder>` }
    return finish(result)
  }

  #limit(content: ToolResult['content'], callId: string): ToolResult['content'] {
    const spill = { name: callId, ...(this.#options.outputLimits ? { limits: this.#options.outputLimits } : {}), ...(this.#options.spillDir ? { spillDir: this.#options.spillDir } : {}) }
    if (typeof content === 'string') return limitOutput(content, spill)
    return content.map((block) => (block.type === 'text' ? { ...block, text: limitOutput(block.text, spill) } : block))
  }

  #emit(event: AgentEvent): void {
    this.#options.onEvent?.(event)
  }
}

function cancelledResult(): { result: ToolResult; durationMs: number } {
  return { result: { content: 'Cancelled by the user before it finished.', isError: true }, durationMs: 0 }
}
