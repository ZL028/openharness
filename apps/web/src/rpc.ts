import { UNAUTHORIZED_CLOSE_CODE, type MethodName, type Methods, type NotificationName, type Notifications } from '@openharness/protocol'

export type ConnectionState = 'connecting' | 'open' | 'reconnecting' | 'unauthorized'

/** Shown when the page is newer than the running server. */
export const OUTDATED_HINT = '后台服务是旧版本：请关闭正在运行的 pnpm web 后重新启动'

type NotificationHandler = <N extends NotificationName>(method: N, params: Notifications[N]) => void

interface PendingCall {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
}

/** Typed JSON-RPC client over a WebSocket that reconnects with backoff. */
export class RpcClient {
  readonly #url: string
  readonly #pending = new Map<number, PendingCall>()
  readonly #onNotification: NotificationHandler
  readonly #onState: (state: ConnectionState) => void
  #ws: WebSocket | undefined
  #id = 0
  #retry = 0
  #closed = false

  constructor(options: { url: string; onNotification: NotificationHandler; onState: (state: ConnectionState) => void }) {
    this.#url = options.url
    this.#onNotification = options.onNotification
    this.#onState = options.onState
  }

  connect(): void {
    this.#onState(this.#retry === 0 ? 'connecting' : 'reconnecting')
    const ws = new WebSocket(this.#url)
    this.#ws = ws
    ws.addEventListener('open', () => {
      this.#retry = 0
      this.#onState('open')
    })
    ws.addEventListener('message', (message) => this.#handle(String(message.data)))
    ws.addEventListener('close', (event) => {
      for (const call of this.#pending.values()) call.reject(new Error('连接已断开'))
      this.#pending.clear()
      if (event.code === UNAUTHORIZED_CLOSE_CODE) return this.#onState('unauthorized')
      if (this.#closed) return
      this.#onState('reconnecting')
      const delay = Math.min(10_000, 500 * 2 ** this.#retry++)
      setTimeout(() => this.connect(), delay)
    })
  }

  call<M extends MethodName>(method: M, params: Methods[M]['params']): Promise<Methods[M]['result']> {
    const ws = this.#ws
    if (!ws || ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error('未连接到服务'))
    const id = ++this.#id
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve: resolve as (value: unknown) => void, reject })
      ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }))
    })
  }

  close(): void {
    this.#closed = true
    this.#ws?.close()
  }

  #handle(raw: string): void {
    const message = JSON.parse(raw) as { id?: number | null; method?: NotificationName; params?: unknown; result?: unknown; error?: { code?: number; message: string } }
    if (message.method) {
      this.#onNotification(message.method, message.params as never)
      return
    }
    if (typeof message.id !== 'number') return
    const call = this.#pending.get(message.id)
    if (!call) return
    this.#pending.delete(message.id)
    if (message.error) {
      const missing = message.error.code === -32601
      call.reject(new Error(missing ? `${OUTDATED_HINT}（${message.error.message}）` : message.error.message))
    }
    else call.resolve(message.result)
  }
}

/** Reads the access token from `#token=…` once, keeps it for the tab, and removes it from the address bar. */
export function readToken(): string {
  const match = /token=([a-f0-9]+)/.exec(location.hash)
  if (match?.[1]) {
    sessionStorage.setItem('openharness-token', match[1])
    history.replaceState(null, '', location.pathname + location.search)
    return match[1]
  }
  return sessionStorage.getItem('openharness-token') ?? ''
}

export function rpcUrl(token: string): string {
  return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/rpc?token=${token}`
}
