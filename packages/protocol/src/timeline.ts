import type { TurnEndReasonName, WireEvent, WireTodo, WireUsage } from './wire.ts'

export type ToolStatus = 'running' | 'done' | 'error'

export type TimelineItem =
  | { kind: 'user'; id: string; text: string; steer: boolean }
  | {
      kind: 'assistant'
      id: string
      thinking: string
      text: string
      streaming: boolean
      /** Wall-clock thinking time observed live (absent or ~0 for replayed history). */
      thinkingStartedAt?: number
      thinkingMs?: number
    }
  | {
      kind: 'tool'
      id: string
      name: string
      label: string
      input: unknown
      status: ToolStatus
      /** Live output while running (e.g. shell commands). */
      output: string
      result?: string
      /** Images returned by the tool (data URLs), e.g. screenshots. */
      images?: string[]
      durationMs?: number
      /** Activity of a subagent started by this call. */
      children?: TimelineItem[]
    }
  | { kind: 'notice'; id: string; tone: 'info' | 'warn' | 'error' | 'plan'; text: string }
  | { kind: 'turn_end'; id: string; reason: TurnEndReasonName; usage: WireUsage; error?: string }

export interface Timeline {
  items: TimelineItem[]
  todos: WireTodo[]
  running: boolean
  planMode: boolean
  /** Shell output of the session, newest last, for terminal views. */
  terminal: string
  nextId: number
  /** When the running turn started (client clock), for elapsed-time displays. */
  turnStartedAt?: number
  /** A compaction is in progress (auto or manual). */
  compacting?: boolean
}

export function emptyTimeline(): Timeline {
  return { items: [], todos: [], running: false, planMode: false, terminal: '', nextId: 0 }
}

const MAX_OUTPUT = 200_000

/**
 * Folds one event into a timeline. It mutates `state` in place, so it can be
 * used directly on an Immer draft in the browser or on a plain object on the
 * server. Replayed history and live events go through the same function.
 */
export function applyEvent(state: Timeline, event: WireEvent): void {
  applyTo(state, state.items, event, true)
}

function applyTo(state: Timeline, items: TimelineItem[], event: WireEvent, root: boolean): void {
  const id = () => `i${state.nextId++}`
  switch (event.type) {
    case 'user_message':
      items.push({ kind: 'user', id: id(), text: event.text, steer: event.source === 'steer' })
      break
    case 'turn_start':
      if (root) {
        state.running = true
        state.turnStartedAt = Date.now()
      }
      break
    case 'thinking_delta':
    case 'text_delta': {
      let last = items.at(-1)
      if (last?.kind !== 'assistant' || !last.streaming) {
        last = { kind: 'assistant', id: id(), thinking: '', text: '', streaming: true }
        items.push(last)
      }
      if (event.type === 'thinking_delta') {
        last.thinkingStartedAt ??= Date.now()
        last.thinking += event.text
      } else {
        if (last.thinkingStartedAt !== undefined && last.thinkingMs === undefined) last.thinkingMs = Date.now() - last.thinkingStartedAt
        last.text += event.text
      }
      break
    }
    case 'assistant_message':
      finishStreaming(items)
      break
    case 'tool_call': {
      finishStreaming(items)
      items.push({ kind: 'tool', id: event.id, name: event.name, label: event.label, input: event.input, status: 'running', output: '' })
      if (root && event.name === 'todo_write') {
        const todos = (event.input as { todos?: WireTodo[] } | null)?.todos
        if (Array.isArray(todos)) state.todos = todos
      }
      break
    }
    case 'tool_output': {
      const tool = findTool(items, event.id)
      if (tool) tool.output = clip(tool.output + event.text)
      if (root) state.terminal = clip(state.terminal + event.text)
      break
    }
    case 'tool_result': {
      let tool = findTool(items, event.id)
      if (!tool) {
        // Calls rejected before execution (unknown tool, invalid arguments) have no tool_call event.
        finishStreaming(items)
        tool = { kind: 'tool', id: event.id, name: event.name, label: '', input: null, status: 'running', output: '' }
        items.push(tool)
      }
      tool.status = event.isError ? 'error' : 'done'
      tool.result = event.text
      tool.durationMs = event.durationMs
      if (event.images?.length) tool.images = event.images
      break
    }
    case 'step_retry':
      finishStreaming(items)
      items.push({ kind: 'notice', id: id(), tone: 'warn', text: `模型输出中断，正在重试（第 ${event.attempt} 次）：${event.error}` })
      break
    case 'plan_mode':
      if (root) state.planMode = event.active
      items.push({ kind: 'notice', id: id(), tone: 'plan', text: event.active ? '已进入计划模式：只调研、不修改，计划经你批准后才会执行。' : '已退出计划模式。' })
      break
    case 'compaction_start':
      if (root) state.compacting = true
      break
    case 'notice':
      items.push({ kind: 'notice', id: id(), tone: 'info', text: event.text })
      break
    case 'goal':
      if (!root) break
      items.push({
        kind: 'notice',
        id: id(),
        tone: event.status === 'blocked' ? 'warn' : 'plan',
        text: event.status === 'active' ? `目标第 ${event.round} 轮：${event.objective}` : `目标${event.status === 'complete' ? '已完成' : '受阻'}：${event.summary ?? ''}`,
      })
      break
    case 'compaction':
      if (root) state.compacting = false
      items.push({ kind: 'notice', id: id(), tone: 'info', text: `上下文已${event.trigger === 'auto' ? '自动' : '手动'}压缩（压缩前约 ${event.tokensBefore} tokens）` })
      break
    case 'subagent': {
      const parent = findTool(items, event.callId)
      if (!parent) break
      parent.children ??= []
      applyTo(state, parent.children, event.event, false)
      break
    }
    case 'turn_end':
      finishStreaming(items)
      for (const item of items) if (item.kind === 'tool' && item.status === 'running') item.status = 'error'
      if (root) {
        state.running = false
        state.compacting = false
        items.push({ kind: 'turn_end', id: id(), reason: event.reason, usage: event.usage, ...(event.error ? { error: event.error } : {}) })
      }
      break
    default:
      break
  }
}

function finishStreaming(items: TimelineItem[]): void {
  const last = items.at(-1)
  if (last?.kind !== 'assistant') return
  last.streaming = false
  if (last.thinkingStartedAt !== undefined && last.thinkingMs === undefined) last.thinkingMs = Date.now() - last.thinkingStartedAt
}

function findTool(items: TimelineItem[], id: string): Extract<TimelineItem, { kind: 'tool' }> | undefined {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!
    if (item.kind === 'tool' && item.id === id) return item
  }
  return undefined
}

function clip(text: string): string {
  return text.length > MAX_OUTPUT ? text.slice(-MAX_OUTPUT) : text
}

export function cacheHitRate(usage: WireUsage): number {
  const input = usage.inputTokens + usage.cacheReadTokens
  return input > 0 ? usage.cacheReadTokens / input : 0
}
