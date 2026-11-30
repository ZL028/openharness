import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

export const HELPER_SCRIPT = process.env.OPENHARNESS_DESKTOP_HELPER || join(import.meta.dirname, '..', 'helper', 'desktop-helper.ps1')

interface Pending {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

/**
 * Client for the long-running PowerShell helper. Requests are JSON lines with
 * an id; the helper is started lazily, and restarted on the next request if it
 * exits. One helper keeps element refs from the latest inspect between calls.
 */
export class DesktopHelper {
  #child: ChildProcessWithoutNullStreams | undefined
  #id = 0
  readonly #pending = new Map<number, Pending>()

  async request<T>(cmd: string, args: Record<string, unknown> = {}, options: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<T> {
    const child = this.#start()
    const id = ++this.#id
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id)
        reject(new Error(`desktop helper timed out on ${cmd}`))
      }, options.timeoutMs ?? 30_000)
      const onAbort = () => {
        clearTimeout(timer)
        this.#pending.delete(id)
        reject(new Error('cancelled'))
      }
      options.signal?.addEventListener('abort', onAbort, { once: true })
      this.#pending.set(id, {
        resolve: (value) => {
          options.signal?.removeEventListener('abort', onAbort)
          resolve(value as T)
        },
        reject: (error) => {
          options.signal?.removeEventListener('abort', onAbort)
          reject(error)
        },
        timer,
      })
      child.stdin.write(`${JSON.stringify({ id, cmd, args })}\n`)
    })
  }

  dispose(): void {
    this.#child?.kill()
    this.#child = undefined
  }

  #start(): ChildProcessWithoutNullStreams {
    if (this.#child && this.#child.exitCode === null) return this.#child
    const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', HELPER_SCRIPT], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    child.stdout.setEncoding('utf8')
    child.stderr.resume()
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (!line.startsWith('{')) return
      let message: { id: number; ok: boolean; result?: unknown; error?: string }
      try {
        message = JSON.parse(line) as typeof message
      } catch {
        return
      }
      const pending = this.#pending.get(message.id)
      if (!pending) return
      this.#pending.delete(message.id)
      clearTimeout(pending.timer)
      if (message.ok) pending.resolve(message.result)
      else pending.reject(new Error(message.error ?? 'desktop helper error'))
    })
    child.on('exit', () => {
      for (const pending of this.#pending.values()) {
        clearTimeout(pending.timer)
        pending.reject(new Error('desktop helper exited'))
      }
      this.#pending.clear()
      if (this.#child === child) this.#child = undefined
    })
    this.#child = child
    return child
  }
}
