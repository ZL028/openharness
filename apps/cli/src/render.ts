import { styleText } from 'node:util'
import { resultText, type AgentEvent } from '@openharness/core'
import type { Usage } from '@openharness/llm'

type Section = 'none' | 'thinking' | 'text'

interface TodoLike {
  content: string
  status: 'pending' | 'in_progress' | 'completed'
}

/** Streams agent events to the terminal. */
export class TerminalRenderer {
  readonly #out: NodeJS.WriteStream
  readonly #showThinking: boolean
  #section: Section = 'none'
  #atLineStart = true

  constructor(options: { out?: NodeJS.WriteStream; showThinking: boolean }) {
    this.#out = options.out ?? process.stdout
    this.#showThinking = options.showThinking
  }

  handle(event: AgentEvent): void {
    switch (event.type) {
      case 'thinking_delta':
        if (!this.#showThinking) return
        this.#enter('thinking')
        this.#write(styleText('gray', event.text))
        break
      case 'text_delta':
        this.#enter('text')
        this.#write(event.text)
        break
      case 'tool_call':
        this.#enter('none')
        if (event.name === 'todo_write') this.#line(formatTodos((event.input as { todos: TodoLike[] }).todos))
        else this.#line(`${styleText('cyan', '●')} ${styleText('bold', event.name)}${event.label ? styleText('gray', ` ${truncate(oneLine(event.label), 120)}`) : ''}`)
        break
      case 'tool_result': {
        if (event.name === 'todo_write' && !event.isError) break
        this.#line(`  ${styleText('gray', '⎿')} ${summarizeResult(event.content, event.isError)}`)
        break
      }
      case 'subagent_event':
        this.#subagent(event.description, event.event)
        break
      case 'plan_mode':
        this.notice(styleText('magenta', event.active ? '已进入计划模式：只调研、不修改，计划经你批准后才会执行。' : '已退出计划模式。'))
        break
      case 'compaction_start':
        this.notice(styleText('gray', `上下文约 ${event.tokensBefore} tokens，正在压缩…`))
        break
      case 'compaction':
        this.notice(styleText('gray', `上下文已压缩（${event.trigger === 'auto' ? '自动' : '手动'}），摘要 ${event.summary.length} 字`))
        break
      case 'notice':
        this.notice(styleText('cyan', `通知：${event.text}`))
        break
      case 'goal':
        if (event.status === 'active') this.notice(styleText('magenta', `── 目标第 ${event.round} 轮 ── ${truncate(event.objective, 100)}`))
        else this.notice(styleText(event.status === 'complete' ? 'green' : 'yellow', `目标${event.status === 'complete' ? '已完成' : '受阻'}：${event.summary ?? ''}`))
        break
      case 'step_retry':
        this.notice(styleText('yellow', `模型输出中断，正在重试（第 ${event.attempt} 次）：${event.error}`))
        break
      case 'turn_end':
        this.#enter('none')
        if (event.reason === 'cancelled') this.#line(styleText('yellow', '已取消。'))
        else if (event.reason === 'error') this.#line(styleText('red', `出错：${event.error ?? 'unknown error'}`))
        else if (event.reason === 'max_steps') this.#line(styleText('yellow', '已达到本轮最大步数，停止。'))
        else if (event.reason === 'max_tokens') this.#line(styleText('yellow', '模型输出达到长度上限。'))
        this.#line(styleText('gray', formatUsage(event.usage)))
        break
      default:
        break
    }
  }

  notice(text: string): void {
    this.#enter('none')
    this.#line(text)
  }

  #subagent(description: string, event: AgentEvent): void {
    const prefix = styleText('magenta', `  ↳ ${truncate(description, 40)}`)
    if (event.type === 'tool_call') {
      this.#enter('none')
      this.#line(`${prefix} ${styleText('gray', `${event.name} ${truncate(oneLine(event.label), 90)}`)}`)
    } else if (event.type === 'tool_result' && event.isError) {
      this.#line(`${prefix} ${styleText('red', truncate(oneLine(resultText(event.content)), 100))}`)
    } else if (event.type === 'turn_end') {
      this.#line(`${prefix} ${styleText('gray', `完成（${event.reason}）· ${formatUsage(event.usage)}`)}`)
    }
  }

  #enter(section: Section): void {
    if (section === this.#section) return
    if (!this.#atLineStart) this.#write('\n')
    if (this.#section !== 'none' && section !== 'none') this.#write('\n')
    if (section === 'thinking') this.#write(styleText('gray', '思考 › '))
    this.#section = section
  }

  #line(text: string): void {
    if (!this.#atLineStart) this.#write('\n')
    this.#write(`${text}\n`)
  }

  #write(text: string): void {
    if (!text) return
    this.#out.write(text)
    this.#atLineStart = text.endsWith('\n')
  }
}

export function formatTodos(todos: TodoLike[]): string {
  const lines = todos.map((todo) => {
    if (todo.status === 'completed') return styleText('green', `  [x] ${styleText('strikethrough', todo.content)}`)
    if (todo.status === 'in_progress') return styleText('yellow', `  [~] ${todo.content}`)
    return `  [ ] ${todo.content}`
  })
  return [styleText('cyan', '● 待办'), ...lines].join('\n')
}

export function formatUsage(usage: Usage): string {
  const input = usage.inputTokens + usage.cacheReadTokens
  const hitRate = input > 0 ? Math.round((usage.cacheReadTokens / input) * 100) : 0
  return `tokens 输入 ${input}（缓存命中 ${usage.cacheReadTokens}，${hitRate}%）· 输出 ${usage.outputTokens}`
}

function summarizeResult(content: Parameters<typeof resultText>[0], isError: boolean): string {
  const text = resultText(content).trim()
  const first = truncate(oneLine(text.split('\n')[0] ?? ''), 140)
  const lines = text ? text.split('\n').length : 0
  const summary = lines > 1 ? `${first}  ${styleText('gray', `(+${lines - 1} lines)`)}` : first
  return isError ? styleText('red', summary || 'error') : styleText('gray', summary || 'done')
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}
