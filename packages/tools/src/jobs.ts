import { spawn } from 'node:child_process'
import { defineTool, type ToolDefinition } from '@openharness/core'
import { z } from 'zod'
import { killTree } from './process.ts'

const MAX_BUFFER = 1_000_000

export interface Job {
  id: string
  command: string
  pid: number | undefined
  startedAt: number
  output: string
  /** Characters of `output` already returned by job_output. */
  read: number
  exitCode: number | null
  finished: boolean
}

/**
 * Background processes started by the agent (dev servers, watchers, long builds).
 * Output is buffered (tail kept); completion is reported through `onExit`, which
 * the runtime turns into a notice for the model. All jobs die with the manager.
 */
export class JobManager {
  readonly #jobs = new Map<string, Job>()
  #next = 1
  onExit: ((job: Job) => void) | undefined

  start(executable: string, args: string[], options: { cwd: string; command: string }): Job {
    const child = spawn(executable, args, { cwd: options.cwd, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] })
    const job: Job = { id: `job${this.#next++}`, command: options.command, pid: child.pid, startedAt: Date.now(), output: '', read: 0, exitCode: null, finished: false }
    const decoder = new TextDecoder('utf-8')
    const append = (chunk: Buffer) => {
      job.output += decoder.decode(chunk, { stream: true })
      if (job.output.length > MAX_BUFFER) {
        const drop = job.output.length - MAX_BUFFER
        job.output = job.output.slice(drop)
        job.read = Math.max(0, job.read - drop)
      }
    }
    child.stdout.on('data', append)
    child.stderr.on('data', append)
    const finish = (code: number | null) => {
      if (job.finished) return
      job.finished = true
      job.exitCode = code
      this.onExit?.(job)
    }
    child.on('close', finish)
    child.on('error', (error) => {
      job.output += `\n[failed to start: ${error.message}]`
      finish(null)
    })
    this.#jobs.set(job.id, job)
    return job
  }

  get(id: string): Job | undefined {
    return this.#jobs.get(id)
  }

  list(): Job[] {
    return [...this.#jobs.values()]
  }

  kill(id: string): boolean {
    const job = this.#jobs.get(id)
    if (!job || job.finished) return false
    killTree(job.pid)
    return true
  }

  dispose(): void {
    this.onExit = undefined
    for (const job of this.#jobs.values()) if (!job.finished) killTree(job.pid)
  }
}

function describe(job: Job): string {
  const seconds = Math.round((Date.now() - job.startedAt) / 1000)
  return `${job.id} [${job.finished ? `exited ${job.exitCode ?? '?'}` : `running ${seconds}s`}] ${job.command}`
}

export function jobTools(jobs: JobManager): ToolDefinition[] {
  const output = defineTool({
    name: 'job_output',
    description: 'Read output of a background job started with run_in_background. Returns the job status and the output produced since your last read (or the last `tail` characters).',
    schema: z.object({
      id: z.string(),
      tail: z.number().int().min(100).max(200_000).optional().describe('Return the last N characters instead of only new output'),
    }),
    concurrencySafe: true,
    label: (input) => input.id,
    async execute(input) {
      const job = jobs.get(input.id)
      if (!job) return { content: `Unknown job ${input.id}. Use job_list.`, isError: true }
      const text = input.tail ? job.output.slice(-input.tail) : job.output.slice(job.read)
      job.read = job.output.length
      return { content: `${describe(job)}\n\n${text.trimEnd() || '(no new output)'}` }
    },
  })
  const kill = defineTool({
    name: 'job_kill',
    description: 'Stop a background job (and its child processes).',
    schema: z.object({ id: z.string() }),
    label: (input) => input.id,
    async execute(input) {
      return jobs.kill(input.id) ? { content: `Stopped ${input.id}.` } : { content: `${input.id} is not running.`, isError: true }
    },
  })
  const list = defineTool({
    name: 'job_list',
    description: 'List background jobs started in this session.',
    schema: z.object({}),
    concurrencySafe: true,
    async execute() {
      const all = jobs.list()
      return { content: all.length ? all.map(describe).join('\n') : 'No background jobs.' }
    },
  })
  return [output, kill, list] as ToolDefinition[]
}
