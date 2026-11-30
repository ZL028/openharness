import { createInterface } from 'node:readline/promises'
import { styleText } from 'node:util'
import { resultText, type AgentEvent, type ApprovalAnswer, type ApprovalRequest } from '@openharness/core'
import type { Usage } from '@openharness/llm'

type Section = 'none' | 'thinking' | 'text'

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
        this.#line(`${styleText('cyan', '●')} ${styleText('bold', event.name)}${event.label ? styleText('gray', ` ${truncate(oneLine(event.label), 120)}`) : ''}`)
        break
      case 'tool_result': {
        const text = resultText(event.content).trim()
        const first = truncate(oneLine(text.split('\n')[0] ?? ''), 140)
        const lines = text ? text.split('\n').length : 0
        const summary = lines > 1 ? `${first}  ${styleText('gray', `(+${lines - 1} lines)`)}` : first
        this.#line(`  ${styleText('gray', '⎿')} ${event.isError ? styleText('red', summary || 'error') : styleText('gray', summary || 'done')}`)
        break
      }
      case 'step_retry':
        this.#enter('none')
        this.#line(styleText('yellow', `模型输出中断，正在重试（第 ${event.attempt} 次）：${event.error}`))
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

export function formatUsage(usage: Usage): string {
  const input = usage.inputTokens + usage.cacheReadTokens
  const hitRate = input > 0 ? Math.round((usage.cacheReadTokens / input) * 100) : 0
  return `tokens 输入 ${input}（缓存命中 ${usage.cacheReadTokens}，${hitRate}%）· 输出 ${usage.outputTokens}`
}

/** Approval prompt on the terminal: y = once, a = always this session, n = reject (optional reason). */
export function createTerminalApprover(renderer: TerminalRenderer, onInterrupt: () => void) {
  return async (request: ApprovalRequest, signal: AbortSignal): Promise<ApprovalAnswer> => {
    const target = request.request.kind === 'execute' ? request.request.command : request.request.paths.join(', ')
    renderer.notice(
      [
        styleText('yellow', `需要确认 · ${request.tool}`),
        `  ${styleText('bold', truncate(target, 400))}`,
        styleText('gray', `  原因：${request.reason}`),
      ].join('\n'),
    )
    const choices = request.rememberable ? '[y] 允许一次  [a] 本会话内始终允许  [n] 拒绝' : '[y] 允许一次  [n] 拒绝'
    const rl = createInterface({ input: process.stdin, output: process.stdout })
    // Ctrl+C at the prompt rejects the action and cancels the whole turn.
    const interrupt = new AbortController()
    rl.on('SIGINT', () => {
      interrupt.abort()
      onInterrupt()
    })
    try {
      for (;;) {
        const answer = (await rl.question(`  ${choices} > `, { signal: AbortSignal.any([signal, interrupt.signal]) })).trim()
        const key = answer.toLowerCase()
        if (key === 'y' || key === 'yes') return { decision: 'allow_once' }
        if (request.rememberable && (key === 'a' || key === 'always')) return { decision: 'allow_always' }
        if (key === 'n' || key === 'no') return { decision: 'reject' }
        if (key.startsWith('n ')) return { decision: 'reject', feedback: answer.slice(2) }
        if (answer && !['y', 'a', 'n'].includes(key)) return { decision: 'reject', feedback: answer }
      }
    } finally {
      rl.close()
    }
  }
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}
