import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ScriptedProvider } from '@openharness/llm'
import { applyEvent, emptyTimeline, PROTOCOL_VERSION, UNAUTHORIZED_CLOSE_CODE, type InteractionRequest, type MethodName, type Methods, type SessionOpened } from '@openharness/protocol'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { resolveConfig } from '../src/config.ts'
import { startWebServer, type WebServer } from '../src/web/server.ts'

const home = mkdtempSync(join(tmpdir(), 'oh-web-home-'))
const workspace = mkdtempSync(join(tmpdir(), 'oh-web-ws-'))
process.env.OPENHARNESS_HOME = home

interface Notification {
  method: string
  params: Record<string, unknown>
}

class TestClient {
  readonly notifications: Notification[] = []
  readonly #ws: WebSocket
  readonly #pending = new Map<number, (message: { result?: unknown; error?: { message: string } }) => void>()
  readonly #waiters: Array<{ match: (n: Notification) => boolean; resolve: (n: Notification) => void }> = []
  #id = 0

  private constructor(ws: WebSocket) {
    this.#ws = ws
    ws.on('message', (data) => {
      const message = JSON.parse(String(data)) as { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown; error?: { message: string } }
      if (message.method) {
        const n = { method: message.method, params: message.params ?? {} }
        this.notifications.push(n)
        for (const waiter of this.#waiters.slice()) {
          if (waiter.match(n)) {
            this.#waiters.splice(this.#waiters.indexOf(waiter), 1)
            waiter.resolve(n)
          }
        }
      } else if (message.id !== undefined) this.#pending.get(message.id)?.(message)
    })
  }

  static connect(url: string, headers: Record<string, string> = {}): Promise<TestClient> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url, { headers })
      ws.once('open', () => resolve(new TestClient(ws)))
      ws.once('error', reject)
    })
  }

  call<M extends MethodName>(method: M, params: Methods[M]['params']): Promise<Methods[M]['result']> {
    const id = ++this.#id
    return new Promise((resolve, reject) => {
      this.#pending.set(id, (message) => (message.error ? reject(new Error(message.error.message)) : resolve(message.result as Methods[M]['result'])))
      this.#ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }))
    })
  }

  waitFor(match: (n: Notification) => boolean): Promise<Notification> {
    const existing = this.notifications.find(match)
    if (existing) return Promise.resolve(existing)
    return new Promise((resolve) => this.#waiters.push({ match, resolve }))
  }

  close(): void {
    this.#ws.close()
  }
}

const isTurnEnd = (sessionId: string) => (n: Notification) =>
  n.method === 'session/event' && n.params.sessionId === sessionId && (n.params.event as { type: string }).type === 'turn_end'

let server: WebServer
const provider = new ScriptedProvider([
  [{ type: 'text', text: 'Hello from the agent.' }],
  [{ type: 'tool_use', id: 'w1', name: 'write', input: { path: join(tmpdir(), 'outside-oh-test.txt'), content: 'x' } }],
  [{ type: 'text', text: 'Understood, I will not write there.' }],
])

beforeAll(async () => {
  const config = { ...resolveConfig({ cwd: workspace }, true), approval: 'ask' as const }
  server = await startWebServer({ config, host: '127.0.0.1', port: 0, staticDir: join(home, 'no-dist'), provider })
})
afterAll(async () => {
  await server.close()
})

const rpcUrl = () => `ws://127.0.0.1:${server.port}/rpc?token=${server.token}`

describe('web server', () => {
  it('rejects a wrong token and a foreign origin', async () => {
    const closed = await new Promise<number>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${server.port}/rpc?token=wrong`)
      ws.on('close', (code) => resolve(code))
      ws.on('error', () => {})
    })
    expect(closed).toBe(UNAUTHORIZED_CLOSE_CODE)
    await expect(TestClient.connect(rpcUrl(), { origin: 'https://evil.example' })).rejects.toThrow()
  })

  it('runs a turn and replays it as a snapshot', async () => {
    const client = await TestClient.connect(rpcUrl())
    const opened = await client.call('session/create', { cwd: workspace })
    expect(opened.cwd).toBe(workspace)
    expect(await client.call('session/send', { sessionId: opened.sessionId, text: 'hi' })).toEqual({ steered: false })
    await client.waitFor(isTurnEnd(opened.sessionId))

    const live = emptyTimeline()
    for (const n of client.notifications) if (n.method === 'session/event' && n.params.sessionId === opened.sessionId) applyEvent(live, n.params.event as never)

    const reopened = await client.call('session/open', { sessionId: opened.sessionId })
    const replayed = emptyTimeline()
    for (const event of reopened.snapshot) applyEvent(replayed, event)
    // History rebuilt from the log looks the same as what the live client saw.
    expect(replayed.items.map(strip)).toEqual(live.items.map(strip))
    expect(replayed.items.map((i) => i.kind)).toEqual(['user', 'assistant', 'turn_end'])

    expect((await client.call('session/list', {})).map((s) => s.id)).toContain(opened.sessionId)
    client.close()
  })

  it('routes approvals to clients and fails closed on rejection', async () => {
    const client = await TestClient.connect(rpcUrl())
    const opened: SessionOpened = await client.call('session/create', { cwd: workspace })
    await client.call('session/send', { sessionId: opened.sessionId, text: 'write outside' })
    const request = (await client.waitFor((n) => n.method === 'interaction/request')).params as unknown as InteractionRequest
    expect(request).toMatchObject({ kind: 'approval', tool: 'write', sessionId: opened.sessionId, rememberable: true })
    // A reopened session reports the pending request, e.g. for a second browser tab.
    expect((await client.call('session/open', { sessionId: opened.sessionId })).pending).toHaveLength(1)

    expect(await client.call('interaction/respond', { requestId: request.requestId, response: { kind: 'approval', decision: 'reject', feedback: 'not there' } })).toEqual({ accepted: true })
    expect(await client.call('interaction/respond', { requestId: request.requestId, response: { kind: 'approval', decision: 'allow_once' } })).toEqual({ accepted: false })
    await client.waitFor(isTurnEnd(opened.sessionId))
    const result = client.notifications.find((n) => n.method === 'session/event' && (n.params.event as { type: string }).type === 'tool_result')
    expect(JSON.stringify(result)).toContain('not there')
    client.close()
  })

  it('renames, reports stats for, and deletes a session', async () => {
    const client = await TestClient.connect(rpcUrl())
    const opened = await client.call('session/create', { cwd: workspace })
    expect(await client.call('session/rename', { sessionId: opened.sessionId, title: '  我的  任务 ' })).toEqual({ title: '我的 任务' })
    expect((await client.call('session/list', {})).find((s) => s.id === opened.sessionId)?.title).toBe('我的 任务')
    expect(await client.call('session/stats', { sessionId: opened.sessionId })).toMatchObject({ turns: 0, toolCalls: 0, costUsd: 0 })
    await client.call('session/pin', { sessionId: opened.sessionId, pinned: true })
    expect((await client.call('session/list', {})).find((s) => s.id === opened.sessionId)?.pinned).toBe(true)
    expect(await client.call('session/delete', { sessionId: opened.sessionId })).toEqual({ deleted: true })
    expect((await client.call('session/list', {})).some((s) => s.id === opened.sessionId)).toBe(false)
    client.close()
  })

  it('logs the permission mode so a resumed session keeps it, and stores settings', async () => {
    const client = await TestClient.connect(rpcUrl())
    const opened = await client.call('session/create', { cwd: workspace, mode: 'full-access' })
    await client.call('session/setMode', { sessionId: opened.sessionId, mode: 'read-only' })
    const log = readFileSync(join(home, 'sessions', `${opened.sessionId}.jsonl`), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { type: string; mode?: string })
    expect(log.filter((e) => e.type === 'permission_mode').map((e) => e.mode)).toEqual(['full-access', 'read-only'])
    expect(await client.call('settings/get', {})).toEqual({ fullAccessNoConfirm: false, hiddenWorkspaces: [], memoryEnabled: true, spendLimit: null, projects: [] })
    expect(await client.call('settings/set', { fullAccessNoConfirm: true })).toMatchObject({ fullAccessNoConfirm: true })
    await client.call('settings/set', { fullAccessNoConfirm: false })
    expect((await client.call('server/info', {})).protocol).toBe(PROTOCOL_VERSION)
    client.close()
  })

  it('creates assistant sessions in a private folder and manages long-term memory', async () => {
    const client = await TestClient.connect(rpcUrl())
    const opened = await client.call('session/create', { profile: 'assistant', incognito: true })
    expect(opened).toMatchObject({ profile: 'assistant', incognito: true, cwd: join(home, 'assistant') })
    expect((await client.call('session/list', {})).find((s) => s.id === opened.sessionId)?.profile).toBe('assistant')

    const saved = await client.call('memory/add', { content: '订酒店要含早餐', kind: 'profile' })
    expect(saved).toMatchObject({ kind: 'profile', origin: 'user' })
    expect(await client.call('memory/add', { content: '密码是 hunter2', kind: 'fact' })).toBeNull()
    expect((await client.call('memory/list', { query: '含早餐' })).map((m) => m.content)).toEqual(['订酒店要含早餐'])
    expect(await client.call('memory/update', { id: saved!.id, pinned: true })).toMatchObject({ pinned: true })
    expect((await client.call('memory/export', {})).markdown).toContain('订酒店要含早餐')
    expect(await client.call('memory/delete', { id: saved!.id, undo: true })).toEqual({ deleted: true })
    expect(await client.call('memory/list', {})).toEqual([])
    client.close()
  })

  it('keeps one main assistant conversation and serves read-only history', async () => {
    const client = await TestClient.connect(rpcUrl())
    const first = await client.call('assistant/main', {})
    expect(first).toMatchObject({ profile: 'assistant', thread: 'main' })
    expect((await client.call('assistant/main', {})).sessionId).toBe(first.sessionId)
    expect((await client.call('assistant/segments', {})).map((s) => s.id)).toEqual([first.sessionId])
    expect((await client.call('session/list', {})).find((s) => s.id === first.sessionId)?.thread).toBe('main')
    const history = await client.call('session/history', { sessionId: first.sessionId })
    expect(history).toMatchObject({ sessionId: first.sessionId })
    expect(Array.isArray(history.snapshot)).toBe(true)

    const second = await client.call('assistant/roll', { sessionId: first.sessionId })
    expect(second).toMatchObject({ thread: 'main' })
    expect((await client.call('assistant/main', {})).sessionId).toBe(second.sessionId)
    const segments = await client.call('assistant/segments', {})
    expect(segments.map((s) => s.id)).toEqual([first.sessionId, second.sessionId])
    expect(segments[1]?.previous).toBe(first.sessionId)
    await client.call('session/delete', { sessionId: second.sessionId })
    await client.call('session/delete', { sessionId: first.sessionId })
    client.close()
  })

  it('lists folders (not files) for the workspace picker', async () => {
    mkdirSync(join(workspace, 'picker', 'sub'), { recursive: true })
    writeFileSync(join(workspace, 'picker', 'file.txt'), 'x')
    const client = await TestClient.connect(rpcUrl())
    const listing = await client.call('fs/listDirs', { path: join(workspace, 'picker') })
    expect(listing.dirs.map((d) => d.name)).toEqual(['sub'])
    expect(listing.parent).toBe(workspace)
    expect((await client.call('fs/listDirs', {})).dirs.length).toBeGreaterThan(0)
    await expect(client.call('fs/listDirs', { path: join(workspace, 'picker', 'file.txt') })).rejects.toThrow()
    client.close()
  })

  it('manages provider keys without ever returning them, and lists models from the provider API', async () => {
    const fake = createServer((req, res) => {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify(req.headers.authorization === 'Bearer sk-test-1234567890' ? { data: [{ id: 'local-model', context_length: 8192 }] } : { error: 'bad key' }))
    })
    await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r))
    const port = (fake.address() as { port: number }).port
    const client = await TestClient.connect(rpcUrl())
    const views = await client.call('models/addCustom', { name: 'My Gateway', protocol: 'openai-chat', baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'sk-test-1234567890' })
    const custom = views.find((v) => v.name === 'My Gateway')!
    expect(custom).toMatchObject({ custom: true, hasKey: true, keyHint: 'sk-…7890' })
    expect(JSON.stringify(await client.call('models/providers', {}))).not.toContain('sk-test-1234567890')
    expect(await client.call('models/list', { provider: custom.id })).toEqual([{ id: 'local-model', contextWindow: 8192, efforts: [], canDisable: false, fast: false }])
    const added = await client.call('models/addModel', { provider: custom.id, model: 'my-reasoner' })
    expect(added.map((m) => m.id)).toEqual(['local-model', 'my-reasoner'])
    const tuned = await client.call('models/setCapabilities', { provider: custom.id, model: 'my-reasoner', capabilities: { efforts: ['low', 'high'], canDisable: true } })
    expect(tuned.find((m) => m.id === 'my-reasoner')).toMatchObject({ custom: true, efforts: ['low', 'high'], canDisable: true })
    await client.call('models/setDefault', { provider: custom.id, model: 'local-model', thinking: false, effort: 'high' })
    expect((await client.call('server/info', {})).selection).toEqual({ provider: custom.id, model: 'local-model', thinking: false, effort: 'high' })
    const removed = await client.call('models/setKey', { provider: custom.id, apiKey: null })
    expect(removed.find((v) => v.id === custom.id)?.hasKey).toBe(false)
    await client.call('models/removeCustom', { provider: custom.id })
    expect((await client.call('server/info', {})).selection.provider).toBe('deepseek')
    await expect(client.call('models/addCustom', { name: 'x', protocol: 'openai-chat', baseURL: 'file:///etc' })).rejects.toThrow()
    client.close()
    fake.close()
  })

  it('validates params and reports unknown sessions', async () => {
    const client = await TestClient.connect(rpcUrl())
    await expect(client.call('session/send', { sessionId: 'x', text: '' })).rejects.toThrow('text')
    await expect(client.call('session/open', { sessionId: 'missing' })).rejects.toThrow('会话不存在')
    client.close()
  })
})

function strip(item: object): object {
  return { ...item, id: undefined }
}
