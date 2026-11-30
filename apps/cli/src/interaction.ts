import { createInterface } from 'node:readline/promises'
import { styleText } from 'node:util'
import type { ApprovalAnswer, ApprovalRequest, Interaction, PlanReview, UserQuestion } from '@openharness/core'
import type { TerminalRenderer } from './render.ts'

/** Reads one line. Ctrl+C at the prompt calls `onInterrupt` (which cancels the turn) and rejects. */
export async function askLine(question: string, signal: AbortSignal, onInterrupt?: () => void): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  const interrupt = new AbortController()
  rl.on('SIGINT', () => {
    interrupt.abort()
    onInterrupt?.()
  })
  try {
    return await rl.question(question, { signal: AbortSignal.any([signal, interrupt.signal]) })
  } finally {
    rl.close()
  }
}

/** Approval prompt: y = once, a = always this session, n = reject (anything else typed is sent as feedback). */
export function createTerminalApprover(renderer: TerminalRenderer, onInterrupt: () => void) {
  return async (request: ApprovalRequest, signal: AbortSignal): Promise<ApprovalAnswer> => {
    const target =
      request.request.kind === 'execute' ? request.request.command : request.request.kind === 'write' ? request.request.paths.join(', ') : request.request.summary
    renderer.notice(
      [styleText('yellow', `需要确认 · ${request.tool}`), `  ${styleText('bold', truncate(target, 400))}`, styleText('gray', `  原因：this action ${request.reason}`)].join('\n'),
    )
    const choices = request.rememberable ? '[y] 允许一次  [a] 本会话内始终允许  [n] 拒绝（或直接输入拒绝理由）' : '[y] 允许一次  [n] 拒绝（或直接输入拒绝理由）'
    for (;;) {
      const answer = (await askLine(`  ${choices} > `, signal, onInterrupt)).trim()
      const key = answer.toLowerCase()
      if (key === 'y' || key === 'yes') return { decision: 'allow_once' }
      if (request.rememberable && (key === 'a' || key === 'always')) return { decision: 'allow_always' }
      if (key === 'n' || key === 'no') return { decision: 'reject' }
      if (answer) return { decision: 'reject', feedback: answer }
    }
  }
}

export function createTerminalInteraction(renderer: TerminalRenderer, onInterrupt: () => void): Interaction {
  return {
    async reviewPlan(plan: string, signal: AbortSignal): Promise<PlanReview> {
      renderer.notice([styleText('magenta', '── 计划 ─────────────────────────'), plan.trim(), styleText('magenta', '────────────────────────────────')].join('\n'))
      for (;;) {
        const answer = (await askLine('  [y] 批准并开始执行  [n] 继续完善（或直接输入修改意见） > ', signal, onInterrupt)).trim()
        const key = answer.toLowerCase()
        if (key === 'y' || key === 'yes') return { approved: true }
        if (key === 'n' || key === 'no') return { approved: false }
        if (answer) return { approved: false, feedback: answer }
      }
    },
    async askQuestions(questions: UserQuestion[], signal: AbortSignal): Promise<string[]> {
      const answers: string[] = []
      for (const [index, question] of questions.entries()) {
        const lines = [styleText('cyan', `问题 ${index + 1}/${questions.length}：${question.question}`)]
        question.options?.forEach((option, i) => lines.push(`  ${i + 1}. ${option}`))
        renderer.notice(lines.join('\n'))
        const hint = question.options?.length ? '  输入序号或自己的回答 > ' : '  你的回答 > '
        const raw = (await askLine(hint, signal, onInterrupt)).trim()
        const picked = question.options?.[Number(raw) - 1]
        answers.push(/^\d+$/.test(raw) && picked ? picked : raw)
      }
      return answers
    },
  }
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}
