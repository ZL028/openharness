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
import { PLAN_MODE_DENIED, PLAN_MODE_OFF, PLAN_MODE_ON } from './agent-tools.ts'
import { isReadOnlyCommand } from './command-safety.ts'
import { DEFAULT_COMPACTION, summarizeHistory, type CompactionOptions } from './compaction.ts'
import type { GoalStatus, SessionEvent, TurnEndReason } from './events.ts'
import { RepeatToolGuard } from './guards.ts'
import type { Interaction } from './interaction.ts'
import { limitOutput, type OutputLimits } from './output.ts'
import { PermissionGate } from './permissions.ts'
import { deriveMessages, imageCutoff } from './projection.ts'
import { Session } from './session.ts'
import {
  isConcurrencySafe,
  toolSpec,
  type AgentHandle,
  type GoalState,
  type PermissionRequest,
  type SubagentRequest,
  type SubagentResult,
  type ToolContext,
  type ToolDefinition,
  type ToolResult,
} from './tool.ts'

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
  /** Fast mode (provider-specific faster inference). */
  fast?: boolean
  maxTokens?: number
  maxStepsPerTurn?: number
  /** Retries of a step whose stream failed midway (pre-stream failures are retried by the provider). */
  maxStepRetries?: number
  outputLimits?: OutputLimits
  spillDir?: string
  /** Automatic compaction settings; `false` disables it. */
  compaction?: CompactionOptions | false
  interaction?: Interaction
  /** 0 for the main agent, 1 for subagents. */
  depth?: number
  onEvent?: (event: AgentEvent) => void
  /**
   * Context recalled for a new user message (e.g. long-term memory). It is appended to the
   * history as a system note after the message, never folded into the system prompt.
   */
  recall?: (input: { text: string; first: boolean }) => string | undefined | Promise<string | undefined>
  /** Called after approval, right before a tool writes files (checkpoints). */
  beforeWrite?: (paths: string[], turn: number) => void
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
  | { type: 'tool_output'; id: string; text: string }
  | { type: 'tool_result'; id: string; name: string; content: ToolResultContent; isError: boolean; durationMs: number }
  | { type: 'step_retry'; attempt: number; error: string }
  | { type: 'plan_mode'; active: boolean }
  | { type: 'compaction_start'; trigger: 'auto' | 'manual'; tokensBefore: number }
  | { type: 'compaction'; trigger: 'auto' | 'manual'; tokensBefore: number; summary: string }
  | { type: 'subagent_event'; callId: string; description: string; sessionId: string; event: AgentEvent }
  | { type: 'notice'; text: string }
  | { type: 'goal'; objective: string; status: GoalStatus; round: number; summary?: string }
  | { type: 'turn_end'; turn: number; reason: TurnEndReason; usage: Usage; error?: string }

export interface TurnResult {
  reason: TurnEndReason
  usage: Usage
  text: string
  error?: string
}

const SUBAGENT_PROMPT = {
  explore: `# Subagent
You are a read-only subagent working for another agent. Complete the task in the prompt using read-only tools only, then reply with a concise, complete report of your findings (include file paths and line numbers where relevant). Your final message is all the other agent will see. You cannot ask the user questions.`,
  general: `# Subagent
You are a subagent working for another agent. Complete the task in the prompt, then reply with a concise report of what you did and found (include file paths). Your final message is all the other agent will see. You cannot ask the user questions.`,
}

/**
 * The agent loop (ReAct with native tool calling):
 * a turn is a sequence of steps; a step is one model request plus the tool
 * calls it asked for. The turn ends when the model stops calling tools and no
 * steering message is queued.
 */
export class Agent {
  readonly session: Session
  #options: AgentOptions
  readonly #tools = new Map<string, ToolDefinition>()
  readonly #toolSpecs: ToolSpec[]
  readonly #inbox: Array<{ content: UserBlock[]; source: 'steer' | 'system' }> = []
  readonly #repeatGuard = new RepeatToolGuard()
  #running = false
  #planMode: boolean
  #turnUsage = emptyUsage()
  #currentTurn = 0
  #goal: GoalState | undefined
  #goalRound = 0
  #nestedCount = 0

  constructor(options: AgentOptions) {
    this.#options = options
    this.session = options.session
    for (const tool of options.tools) this.#tools.set(tool.name, tool)
    // Tool definitions are computed once and kept in a fixed order so the request prefix stays cache-stable.
    this.#toolSpecs = options.tools.map(toolSpec)
    const lastMode = this.session.events.findLast((event) => event.type === 'plan_mode')
    this.#planMode = lastMode?.type === 'plan_mode' && lastMode.active
  }

  get running(): boolean {
    return this.#running
  }

  get planMode(): boolean {
    return this.#planMode
  }

  get toolSpecs(): readonly ToolSpec[] {
    return this.#toolSpecs
  }

  get tools(): readonly ToolDefinition[] {
    return this.#options.tools
  }

  get depth(): number {
    return this.#options.depth ?? 0
  }

  /** Queues a message that is delivered at the next step boundary of the running turn. */
  steer(text: string): void {
    this.#inbox.push({ content: [{ type: 'text', text }], source: 'steer' })
  }

  /** Enters or leaves plan mode. The change is logged and announced to the model in the history, not in the system prompt. */
  setPlanMode(active: boolean): void {
    if (active === this.#planMode) return
    this.#planMode = active
    this.session.append({ type: 'plan_mode', active })
    this.session.append({ type: 'user_message', content: [{ type: 'text', text: active ? PLAN_MODE_ON : PLAN_MODE_OFF }], source: 'system' })
    this.#emit({ type: 'plan_mode', active })
  }

  async #recall(content: UserBlock[], first: boolean): Promise<string | undefined> {
    const text = content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n')
    try {
      return await this.#options.recall?.({ text, first })
    } catch {
      // Memory is best-effort: a failing store must never block a turn.
      return undefined
    }
  }

  get model(): string {
    return this.#options.model
  }

  get thinking(): boolean {
    return this.#options.thinking ?? true
  }

  get effort(): ReasoningEffort | undefined {
    return this.#options.effort
  }

  get fast(): boolean {
    return this.#options.fast ?? false
  }

  /**
   * Switches model / provider from the next request on (a running turn picks it up at its
   * next step). The system prompt and tools are unchanged; only the request target moves.
   */
  setModel(selection: { providerId: string; provider: ModelProvider; model: string; thinking: boolean; effort?: ReasoningEffort | undefined; fast?: boolean; compactAt?: number }): void {
    const { providerId, provider, model, thinking, effort, fast = false, compactAt } = selection
    const compaction = compactAt && this.#options.compaction ? { compaction: { ...this.#options.compaction, autoThresholdTokens: compactAt } } : {}
    this.#options = { ...this.#options, provider, model, thinking, fast, ...(effort ? { effort } : {}), ...compaction }
    if (!effort) delete this.#options.effort
    this.session.append({ type: 'model_switch', provider: providerId, model, thinking, ...(effort ? { effort } : {}), ...(fast ? { fast } : {}) })
  }

  /** Context size that triggers automatic compaction (undefined when auto compaction is off). */
  get compactAt(): number | undefined {
    const compaction = this.#options.compaction
    return compaction ? compaction.autoThresholdTokens : undefined
  }

  /** Input tokens of the latest request since the last compaction: the current context size. */
  contextTokens(): number {
    for (let i = this.session.events.length - 1; i >= 0; i--) {
      const event = this.session.events[i]!
      if (event.type === 'compaction') return 0
      if (event.type === 'assistant_message' && !event.interrupted) {
        return event.usage.inputTokens + event.usage.cacheReadTokens + event.usage.outputTokens
      }
    }
    return 0
  }

  /** Summarises the history so far and continues from the summary. */
  async compact(options: { signal?: AbortSignal; focus?: string; trigger?: 'auto' | 'manual' } = {}): Promise<void> {
    const trigger = options.trigger ?? 'manual'
    const messages = deriveMessages(this.session.events)
    if (messages.length === 0) return
    const tokensBefore = this.contextTokens()
    this.#emit({ type: 'compaction_start', trigger, tokensBefore })
    const { summary, usage } = await summarizeHistory({
      provider: this.#options.provider,
      model: this.#options.model,
      system: this.#options.systemPrompt,
      messages,
      tools: this.#toolSpecs,
      signal: options.signal ?? new AbortController().signal,
      ...(options.focus ? { focus: options.focus } : {}),
    })
    this.#turnUsage = addUsage(this.#turnUsage, usage)
    this.session.append({ type: 'compaction', summary, tokensBefore, trigger, usage })
    this.#emit({ type: 'compaction', trigger, tokensBefore, summary })
  }

  async runTurn(input: string | UserBlock[], options: { signal?: AbortSignal } = {}): Promise<TurnResult> {
    if (this.#running) throw new Error('A turn is already running')
    this.#running = true
    const signal = options.signal ?? new AbortController().signal
    const turn = this.session.turnCount + 1
    const content: UserBlock[] = typeof input === 'string' ? [{ type: 'text', text: input }] : input
    let lastText = ''
    let reason: TurnEndReason = 'completed'
    let error: string | undefined

    this.#turnUsage = emptyUsage()
    this.#repeatGuard.reset()
    this.#currentTurn = turn
    this.session.append({ type: 'turn_start', turn })
    this.session.append({ type: 'user_message', content, source: 'user' })
    const recalled = await this.#recall(content, turn === 1)
    if (recalled) this.session.append({ type: 'user_message', content: [{ type: 'text', text: recalled }], source: 'system' })
    this.#emit({ type: 'turn_start', turn })

    try {
      const maxSteps = this.#options.maxStepsPerTurn ?? 200
      const compaction = this.#options.compaction === false ? undefined : (this.#options.compaction ?? DEFAULT_COMPACTION)
      for (let step = 1; ; step++) {
        signal.throwIfAborted()
        this.#drainInbox()
        if (step > maxSteps) {
          reason = 'max_steps'
          break
        }
        if (compaction && this.contextTokens() >= compaction.autoThresholdTokens) await this.compact({ signal, trigger: 'auto' })
        this.#offloadImages()
        this.#emit({ type: 'step_start', step })
        const response = await this.#callModel(signal)
        this.#turnUsage = addUsage(this.#turnUsage, response.usage)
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

    const usage = this.#turnUsage
    this.session.append({ type: 'turn_end', turn, reason, ...(error ? { error } : {}) })
    this.#emit({ type: 'turn_end', turn, reason, usage, ...(error ? { error } : {}) })
    return { reason, usage, text: lastText, ...(error ? { error } : {}) }
  }

  /**
   * Screenshots are large. Once more than `maxImages` are in context, older
   * ones are replaced by a placeholder, keeping the newest `keepImages`. The
   * cut is made in batches so the cached prefix changes rarely.
   */
  #offloadImages(maxImages = 8, keepImages = 4): void {
    const cutoff = imageCutoff(this.session.events)
    const withImages = this.session.events.filter((event) => event.seq >= cutoff && hasImage(event))
    if (withImages.length <= maxImages) return
    const keepFrom = withImages[withImages.length - keepImages]!
    this.session.append({ type: 'image_offload', beforeSeq: keepFrom.seq })
  }

  /** Tells the model something at the next step (or at the start of the next turn when idle), e.g. a finished background job. */
  notify(text: string): void {
    const content: UserBlock[] = [{ type: 'text', text }]
    if (this.#running) this.#inbox.push({ content, source: 'system' })
    else this.session.append({ type: 'user_message', content, source: 'system' })
    this.#emit({ type: 'notice', text })
  }

  get goal(): GoalState | undefined {
    return this.#goal
  }

  /**
   * Outer loop for long tasks: keeps starting turns toward `objective` until
   * the model marks it complete or blocked with update_goal, the turn fails or
   * is cancelled, or `maxRounds` is reached.
   */
  async runGoal(objective: string, options: { maxRounds?: number; signal?: AbortSignal } = {}): Promise<{ status: GoalStatus; rounds: number; summary?: string; usage: Usage }> {
    const maxRounds = options.maxRounds ?? 10
    this.#goal = { objective, status: 'active' }
    let usage = emptyUsage()
    let round = 0
    while (round < maxRounds) {
      round++
      this.#goalRound = round
      this.session.append({ type: 'goal', objective, status: 'active', round })
      this.#emit({ type: 'goal', objective, status: 'active', round })
      const prompt = round === 1 ? goalPrompt(objective, maxRounds) : `Continue working toward the goal (round ${round} of ${maxRounds}). Check what is already done, do the next part, and call update_goal once the goal is complete or blocked.`
      const result = await this.runTurn(prompt, options.signal ? { signal: options.signal } : {})
      usage = addUsage(usage, result.usage)
      if (this.#goal.status !== 'active' || result.reason === 'cancelled' || result.reason === 'error') break
    }
    const final = this.#goal
    this.#goal = undefined
    return { status: final.status, rounds: round, ...(final.summary ? { summary: final.summary } : {}), usage }
  }

  #setGoal(status: GoalStatus, summary: string): void {
    if (!this.#goal) return
    this.#goal = { ...this.#goal, status, summary }
    this.session.append({ type: 'goal', objective: this.#goal.objective, status, round: this.#goalRound, summary })
    this.#emit({ type: 'goal', objective: this.#goal.objective, status, round: this.#goalRound, summary })
  }

  /** A tool call made by another tool (run_code). Its events are nested under the parent call for UIs. */
  async #nestedCall(parentId: string, name: string, input: unknown, signal: AbortSignal): Promise<ToolResult> {
    const id = `${parentId}.${++this.#nestedCount}`
    const emit = (event: AgentEvent) => this.#emit({ type: 'subagent_event', callId: parentId, description: 'run_code', sessionId: this.session.id, event })
    const block: ToolUseBlock = { type: 'tool_use', id, name, input: (input && typeof input === 'object' ? input : {}) as Record<string, unknown> }
    const { result, durationMs } = await this.#runTool(block, signal, emit)
    emit({ type: 'tool_result', id, name, content: result.content, isError: result.isError ?? false, durationMs })
    return result
  }

  #drainInbox(): void {
    for (const { content, source } of this.#inbox.splice(0)) this.session.append({ type: 'user_message', content, source })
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
      ...(o.fast ? { fast: true } : {}),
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
    const safe = (call: ToolUseBlock) => isConcurrencySafe(this.#tools.get(call.name), call.input)
    let index = 0
    while (index < calls.length) {
      const first = calls[index]!
      const batch = [first]
      if (safe(first)) {
        while (index + batch.length < calls.length && safe(calls[index + batch.length]!)) batch.push(calls[index + batch.length]!)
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

  async #runTool(call: ToolUseBlock, signal: AbortSignal, emit: (event: AgentEvent) => void = (event) => this.#emit(event)): Promise<{ result: ToolResult; durationMs: number }> {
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

    const context: ToolContext = {
      cwd: this.#options.cwd,
      sessionId: this.session.id,
      callId: call.id,
      signal,
      agent: this.#handle(call.id),
      onOutput: (text) => emit({ type: 'tool_output', id: call.id, text }),
      ...(this.#options.interaction ? { interaction: this.#options.interaction } : {}),
    }
    // Announce the call before any approval prompt so UIs can show what is being asked about.
    emit({ type: 'tool_call', id: call.id, name: call.name, input: parsed.data, label: tool.label?.(parsed.data) ?? '' })
    const request = tool.permission?.(parsed.data, context) ?? null
    if (request) {
      if (this.#planMode && !allowedInPlanMode(request)) return finish({ content: PLAN_MODE_DENIED, isError: true })
      const verdict = await this.#options.permissions.check(call.name, call.id, request, signal)
      this.session.append({ type: 'approval', callId: call.id, tool: call.name, decision: verdict.allowed ? 'allowed' : 'rejected', by: verdict.by, ...(verdict.allowed ? {} : { reason: verdict.message }) })
      if (!verdict.allowed) return finish({ content: verdict.message, isError: true })
      if (request.kind === 'write') {
        try {
          this.#options.beforeWrite?.(request.paths, this.#currentTurn)
        } catch {
          // A failed snapshot must not block the edit; the file just cannot be restored.
        }
      }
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
    if (reminder) {
      const note = `<system-reminder>${reminder}</system-reminder>`
      // Keep non-text parts (e.g. screenshots) intact; only append the reminder.
      result = { ...result, content: typeof result.content === 'string' ? `${result.content}\n\n${note}` : [...result.content, { type: 'text', text: note }] }
    }
    return finish(result)
  }

  #handle(callId: string): AgentHandle {
    const isPlanMode = () => this.#planMode
    const goal = () => this.#goal
    return {
      depth: this.depth,
      get planMode() {
        return isPlanMode()
      },
      exitPlanMode: () => this.setPlanMode(false),
      spawnSubagent: (request, signal) => this.#spawnSubagent(request, callId, signal),
      callTool: (name, input, signal) => this.#nestedCall(callId, name, input, signal),
      setGoal: (status, summary) => this.#setGoal(status, summary),
      get goal() {
        return goal()
      },
    }
  }

  async #spawnSubagent(request: SubagentRequest, callId: string, signal: AbortSignal): Promise<SubagentResult> {
    const o = this.#options
    // Plan mode allows research only, so delegated work is read-only as well.
    const type = this.#planMode ? 'explore' : request.type
    const session = Session.create({ cwd: o.cwd, ...(this.session.store ? { store: this.session.store } : {}), parent: { sessionId: this.session.id, callId } })
    const permissions = type === 'explore' ? new PermissionGate({ mode: 'read-only', policy: 'never', cwd: o.cwd }) : o.permissions
    const child = new Agent({
      ...o,
      session,
      permissions,
      tools: o.tools.filter((tool) => tool.availableToSubagents !== false),
      systemPrompt: `${o.systemPrompt}\n\n${SUBAGENT_PROMPT[type]}`,
      depth: this.depth + 1,
      interaction: undefined,
      onEvent: (event) => this.#emit({ type: 'subagent_event', callId, description: request.description, sessionId: session.id, event }),
    })
    const result = await child.runTurn(request.prompt, { signal })
    this.#turnUsage = addUsage(this.#turnUsage, result.usage)
    return { sessionId: session.id, text: result.text, reason: result.reason, usage: result.usage }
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

function goalPrompt(objective: string, maxRounds: number): string {
  return `Goal: ${objective}

Work autonomously toward this goal. You have up to ${maxRounds} rounds; each round is one turn and you will be prompted to continue. Track the steps with todo_write. When the goal is fully achieved and verified, call update_goal with status "complete" and a short summary. If you cannot continue without the user's input or a decision, call update_goal with status "blocked" and explain what you need.`
}

function hasImage(event: SessionEvent): boolean {
  if (event.type === 'user_message') return event.content.some((block) => block.type === 'image')
  if (event.type === 'tool_result') return Array.isArray(event.content) && event.content.some((block) => block.type === 'image')
  return false
}

function allowedInPlanMode(request: PermissionRequest): boolean {
  if (request.kind === 'execute') return isReadOnlyCommand(request.command)
  if (request.kind === 'mcp') return request.readOnly
  return false
}

function cancelledResult(): { result: ToolResult; durationMs: number } {
  return { result: { content: 'Cancelled by the user before it finished.', isError: true }, durationMs: 0 }
}
