import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { z } from 'zod'
import { defineTool, resultText, type ToolDefinition, type ToolResult } from './tool.ts'

export const RUN_CODE_RUNNER = process.env.OPENHARNESS_RUN_CODE_RUNNER || join(import.meta.dirname, 'run-code-runner.mjs')
const DEFAULT_TIMEOUT_MS = 120_000
const MAX_CALLS = 200
const MAX_LOG = 20_000

/** Tools a program must not call: interactive, delegating or meta tools. */
export const RUN_CODE_EXCLUDED = new Set(['run_code', 'subagent', 'exit_plan_mode', 'ask_user_question', 'todo_write', 'update_goal'])

/**
 * Programmatic tool calling: the model writes a small JavaScript program that
 * calls tools in loops and chains, and only the program's output enters the
 * context. Intermediate results never cost tokens or round trips.
 */
export function createRunCodeTool(toolNames: string[]): ToolDefinition {
  const names = toolNames.filter((name) => !RUN_CODE_EXCLUDED.has(name))
  return defineTool({
    name: 'run_code',
    description: `Run a JavaScript async function body that calls tools programmatically. Use it when a task needs many similar calls or chained lookups (e.g. read 30 files and aggregate, grep then read each match), so intermediate results stay out of the conversation. Call tools as \`await tools.<name>(input)\` (or \`tools["name"](input)\`); each resolves to the tool's text result and throws with the error text on failure. Log with console.log and \`return\` the final value. Available tools: ${names.join(', ')}. The program runs in a separate Node process without direct file, process or worker access; every side effect goes through the tools and their normal approvals. At most ${MAX_CALLS} tool calls; default timeout ${DEFAULT_TIMEOUT_MS / 1000}s.`,
    schema: z.object({
      code: z.string().min(1).describe('Body of an async function; may use await and return'),
      timeout_ms: z.number().int().min(1000).max(600_000).optional(),
    }),
    availableToSubagents: false,
    label: (input) => input.code.split('\n').find((line) => line.trim())?.trim().slice(0, 100) ?? '',
    async execute(input, context) {
      return runProgram(input.code, names, input.timeout_ms ?? DEFAULT_TIMEOUT_MS, (name, toolInput) => context.agent.callTool(name, toolInput, context.signal), context.signal, context.onOutput)
    },
  })
}

export function runProgram(
  code: string,
  tools: string[],
  timeoutMs: number,
  callTool: (name: string, input: unknown) => Promise<ToolResult>,
  signal: AbortSignal,
  onOutput?: (text: string) => void,
): Promise<ToolResult> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--permission', `--allow-fs-read=${RUN_CODE_RUNNER}`, RUN_CODE_RUNNER], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    let logs = ''
    let stderr = ''
    let calls = 0
    let settled = false
    const finish = (result: ToolResult) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      child.kill()
      const logPart = logs ? `Console output:\n${logs.trimEnd()}\n\n` : ''
      resolve({ ...result, content: `${logPart}${resultText(result.content)}` })
    }
    const timer = setTimeout(() => finish({ content: `Program timed out after ${timeoutMs / 1000}s and was stopped.`, isError: true }), timeoutMs)
    const onAbort = () => finish({ content: 'Program was cancelled.', isError: true })
    signal.addEventListener('abort', onAbort, { once: true })

    const reply = (message: object) => {
      if (!settled) child.stdin.write(`${JSON.stringify(message)}\n`)
    }
    createInterface({ input: child.stdout }).on('line', (line) => {
      let message: { type: string; id?: number; name?: string; input?: unknown; text?: string; value?: unknown; message?: string }
      try {
        message = JSON.parse(line) as typeof message
      } catch {
        return
      }
      if (message.type === 'log' && message.text !== undefined) {
        if (logs.length < MAX_LOG) logs += `${message.text}\n`
        onOutput?.(`${message.text}\n`)
      } else if (message.type === 'call' && message.id !== undefined && message.name) {
        const { id, name } = message
        if (++calls > MAX_CALLS) return reply({ type: 'result', id, isError: true, text: `Tool call limit (${MAX_CALLS}) reached.` })
        if (!tools.includes(name)) return reply({ type: 'result', id, isError: true, text: `Tool "${name}" is not available in run_code. Available: ${tools.join(', ')}` })
        void callTool(name, message.input).then(
          (result) => reply({ type: 'result', id, isError: result.isError ?? false, text: resultText(result.content) }),
          (error: unknown) => reply({ type: 'result', id, isError: true, text: error instanceof Error ? error.message : String(error) }),
        )
      } else if (message.type === 'done') {
        const value = message.value === null || message.value === undefined ? '(no return value)' : typeof message.value === 'string' ? message.value : JSON.stringify(message.value, null, 2)
        finish({ content: `Return value (${calls} tool calls):\n${value}` })
      } else if (message.type === 'error') {
        finish({ content: `Program failed after ${calls} tool calls:\n${cleanStack(message.message ?? '')}`, isError: true })
      }
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    child.on('close', () => finish({ content: `Program runner exited unexpectedly.${stderr ? `\n${stderr.slice(-2000)}` : ''}`, isError: true }))
    child.stdin.write(`${JSON.stringify({ type: 'run', code, tools })}\n`)
  })
}

function cleanStack(stack: string): string {
  return stack
    .split('\n')
    .filter((line) => !line.includes('run-code-runner.mjs') && !line.includes('node:internal'))
    .join('\n')
    .slice(0, 4000)
}
