import { spawn, spawnSync } from 'node:child_process'

export interface RunOptions {
  cwd: string
  signal?: AbortSignal
  timeoutMs?: number
  /** Stop buffering after this many bytes (the process keeps running to completion). */
  maxBytes?: number
  env?: NodeJS.ProcessEnv
  /** Receives decoded output as it arrives (stdout and stderr interleaved). */
  onOutput?: (text: string) => void
}

export interface RunResult {
  /** stdout and stderr interleaved in arrival order. */
  output: string
  stdout: string
  exitCode: number | null
  timedOut: boolean
  aborted: boolean
  truncated: boolean
}

/** Runs a program without a shell, capturing output and killing the whole process tree on timeout or abort. */
export function runProcess(command: string, args: string[], options: RunOptions): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const maxBytes = options.maxBytes ?? 5_000_000
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const combined: Buffer[] = []
    const stdout: Buffer[] = []
    let bytes = 0
    let truncated = false
    let timedOut = false
    let aborted = false

    const decoder = options.onOutput ? new TextDecoder('utf-8') : undefined
    const collect = (chunk: Buffer, isStdout: boolean) => {
      if (decoder && options.onOutput) {
        const text = decoder.decode(chunk, { stream: true })
        if (text) options.onOutput(text)
      }
      if (bytes >= maxBytes) {
        truncated = true
        return
      }
      const slice = chunk.subarray(0, maxBytes - bytes)
      bytes += slice.length
      if (slice.length < chunk.length) truncated = true
      combined.push(slice)
      if (isStdout) stdout.push(slice)
    }
    child.stdout.on('data', (chunk: Buffer) => collect(chunk, true))
    child.stderr.on('data', (chunk: Buffer) => collect(chunk, false))

    const timer = options.timeoutMs
      ? setTimeout(() => {
          timedOut = true
          killTree(child.pid)
        }, options.timeoutMs)
      : undefined
    const onAbort = () => {
      aborted = true
      killTree(child.pid)
    }
    options.signal?.addEventListener('abort', onAbort, { once: true })

    child.on('error', (error) => {
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
      reject(error)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
      resolve({
        output: Buffer.concat(combined).toString('utf8'),
        stdout: Buffer.concat(stdout).toString('utf8'),
        exitCode: code,
        timedOut,
        aborted,
        truncated,
      })
    })
  })
}

export function killTree(pid: number | undefined): void {
  if (!pid) return
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    else process.kill(-pid, 'SIGKILL')
  } catch {
    // already exited
  }
}
