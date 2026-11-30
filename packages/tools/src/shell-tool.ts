import { spawnSync } from 'node:child_process'
import { defineTool, type ToolDefinition } from '@openharness/core'
import { z } from 'zod'
import type { JobManager } from './jobs.ts'
import { runProcess } from './process.ts'

const DEFAULT_TIMEOUT_MS = 120_000
const MAX_TIMEOUT_MS = 600_000

export interface ShellInfo {
  /** Model-facing tool name: `powershell` on Windows, `bash` elsewhere. */
  toolName: string
  executable: string
  dialect: 'powershell' | 'bash'
}

export function detectShell(platform: NodeJS.Platform = process.platform): ShellInfo {
  if (platform === 'win32') {
    const hasPwsh = spawnSync('pwsh.exe', ['-NoLogo', '-NoProfile', '-Command', 'exit 0'], { windowsHide: true, stdio: 'ignore' }).status === 0
    return { toolName: 'powershell', executable: hasPwsh ? 'pwsh.exe' : 'powershell.exe', dialect: 'powershell' }
  }
  return { toolName: 'bash', executable: '/bin/bash', dialect: 'bash' }
}

/**
 * PowerShell receives the script as -EncodedCommand (UTF-16LE base64), which
 * avoids every Windows command-line quoting problem. Console encoding is set to
 * UTF-8 so non-ASCII output (e.g. Chinese) is not garbled.
 */
export function shellArgs(shell: ShellInfo, command: string): string[] {
  if (shell.dialect === 'bash') return ['-c', command]
  const script = [
    "$ProgressPreference = 'SilentlyContinue'",
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    '$OutputEncoding = [System.Text.Encoding]::UTF8',
    command,
    'if ($LASTEXITCODE) { exit $LASTEXITCODE }',
  ].join('\n')
  return ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')]
}

export function createShellTool(shell: ShellInfo = detectShell(), jobs?: JobManager): ToolDefinition {
  const dialectHint =
    shell.dialect === 'powershell'
      ? `Commands run in ${shell.executable === 'pwsh.exe' ? 'PowerShell 7' : 'Windows PowerShell 5.1'}. Use PowerShell syntax ($env:NAME, Get-ChildItem, Windows paths). In Windows PowerShell 5.1 chain commands with ';' or 'if ($?) { ... }' rather than '&&'.`
      : 'Commands run in bash.'
  return defineTool({
    name: shell.toolName,
    description: `Run a shell command and return its combined stdout/stderr and exit code. ${dialectHint} Each call starts a fresh process in the working directory, so state such as cd or variables does not persist between calls. Do not use it to read, search or edit files when read, glob, grep or edit can do the job. Interactive programs are not supported. Default timeout ${DEFAULT_TIMEOUT_MS / 1000}s, maximum ${MAX_TIMEOUT_MS / 1000}s.${jobs ? ' For long-running processes (dev servers, watchers, long builds) set run_in_background: you get a job id immediately, read output with job_output, stop it with job_kill, and you are notified when it exits.' : ''}`,
    schema: z.object({
      command: z.string().min(1).describe('The command to run'),
      description: z.string().optional().describe('Five to ten words describing what the command does, shown to the user'),
      timeout_ms: z.number().int().min(1000).max(MAX_TIMEOUT_MS).optional(),
      ...(jobs ? { run_in_background: z.boolean().optional().describe('Start as a background job and return immediately') } : {}),
    }),
    label: (input) => input.command,
    permission: (input) => ({ kind: 'execute', command: input.command, summary: input.description ?? input.command }),
    async execute(input, context) {
      if (jobs && (input as { run_in_background?: boolean }).run_in_background) {
        const job = jobs.start(shell.executable, shellArgs(shell, input.command), { cwd: context.cwd, command: input.command })
        return { content: `Started background job ${job.id} (pid ${job.pid ?? '?'}). Read its output with job_output({ id: "${job.id}" }); stop it with job_kill. You will be notified when it exits.` }
      }
      const result = await runProcess(shell.executable, shellArgs(shell, input.command), {
        cwd: context.cwd,
        signal: context.signal,
        timeoutMs: input.timeout_ms ?? DEFAULT_TIMEOUT_MS,
        ...(context.onOutput ? { onOutput: context.onOutput } : {}),
      })
      const output = result.output.replace(/\s+$/, '')
      const notes: string[] = []
      if (result.timedOut) notes.push(`Command timed out after ${(input.timeout_ms ?? DEFAULT_TIMEOUT_MS) / 1000}s and was killed.`)
      if (result.aborted) notes.push('Command was cancelled by the user.')
      if (result.truncated) notes.push('Output exceeded the capture limit and was cut off.')
      notes.push(`Exit code: ${result.exitCode ?? 'none'}`)
      return {
        content: `${output || '(no output)'}\n\n${notes.join('\n')}`,
        isError: result.timedOut || result.aborted || result.exitCode !== 0,
      }
    },
  })
}
