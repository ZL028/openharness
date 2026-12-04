import { randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { extname, join, normalize, resolve, sep } from 'node:path'
import type { ModelProvider } from '@openharness/llm'
import { PROTOCOL_VERSION, RpcErrorCode, UNAUTHORIZED_CLOSE_CODE, type MethodName, type Methods, type NotificationName, type Notifications } from '@openharness/protocol'
import { WebSocket, WebSocketServer } from 'ws'
import { z } from 'zod'
import type { RunConfig } from '../config.ts'
import { readSettings, writeSettings } from '../settings.ts'
import { SkillLibrary } from '@openharness/assistant'
import { CONNECTOR_CATALOG, ConnectorStore } from '@openharness/mcp'
import { harnessHome } from '../config.ts'
import { listDirs } from './dirs.ts'
import { HubError, SessionHub } from './hub.ts'

export interface WebServerOptions {
  config: RunConfig
  host: string
  port: number
  /** Built web client (apps/web/dist). */
  staticDir: string
  /** Extra origins allowed to open the RPC socket, e.g. the Vite dev server. */
  allowedOrigins?: string[]
  token?: string
  provider?: ModelProvider
}

export interface WebServer {
  url: string
  port: number
  token: string
  hub: SessionHub
  close(): Promise<void>
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
}

const mode = z.enum(['read-only', 'workspace-write', 'full-access'])
const sessionId = z.string().min(1)
const providerId = z.string().min(1).max(100)
const selection = z.object({ provider: providerId, model: z.string().min(1).max(200), thinking: z.boolean(), effort: z.enum(['low', 'medium', 'high', 'max']), fast: z.boolean().optional() })
const protocol = z.enum(['anthropic', 'openai-chat', 'openai-responses', 'gemini'])
const memoryKind = z.enum(['profile', 'fact', 'project'])
const memoryCategory = z.enum(['basic', 'life', 'tech', 'people', 'project'])
const httpURL = z.string().max(2048).regex(/^https?:\/\//i, '必须是 http(s) 地址')
const paramSchemas: { [M in MethodName]: z.ZodType<Methods[M]['params']> } = {
  'server/info': z.object({}).strict() as z.ZodType<Record<string, never>>,
  'session/list': z.object({}).strict() as z.ZodType<Record<string, never>>,
  'session/create': z.object({ cwd: z.string().optional(), mode: mode.optional(), plan: z.boolean().optional(), model: selection.optional(), profile: z.enum(['engineering', 'assistant']).optional(), incognito: z.boolean().optional() }),
  'memory/list': z.object({ query: z.string().max(500).optional(), kind: memoryKind.optional() }),
  'memory/add': z.object({ content: z.string().min(1).max(500), kind: memoryKind, category: memoryCategory.optional(), project: z.string().max(4096).nullable().optional() }),
  'memory/update': z.object({ id: z.number().int().positive(), content: z.string().min(1).max(500).optional(), kind: memoryKind.optional(), category: memoryCategory.optional(), expiresAt: z.string().max(40).nullable().optional(), pinned: z.boolean().optional() }),
  'memory/delete': z.object({ id: z.number().int().positive(), undo: z.boolean().optional() }),
  'memory/clear': z.object({}).strict() as z.ZodType<Record<string, never>>,
  'memory/export': z.object({}).strict() as z.ZodType<Record<string, never>>,
  'search/sessions': z.object({ query: z.string().min(1).max(500) }),
  'session/setModel': selection.extend({ sessionId }),
  'models/providers': z.object({}).strict() as z.ZodType<Record<string, never>>,
  'models/list': z.object({ provider: providerId, refresh: z.boolean().optional() }),
  'models/setKey': z.object({ provider: providerId, apiKey: z.string().max(4096).nullable(), baseURL: httpURL.nullable().optional() }),
  'models/addCustom': z.object({ name: z.string().min(1).max(80), protocol, baseURL: httpURL, apiKey: z.string().max(4096).optional(), contextWindow: z.number().int().min(1000).max(100_000_000).optional() }),
  'models/removeCustom': z.object({ provider: providerId }),
  'models/setDefault': selection,
  'models/addModel': z.object({ provider: providerId, model: z.string().min(1).max(200) }),
  'models/removeModel': z.object({ provider: providerId, model: z.string().min(1).max(200) }),
  'models/setCapabilities': z.object({
    provider: providerId,
    model: z.string().min(1).max(200),
    capabilities: z.object({ efforts: z.array(z.enum(['low', 'medium', 'high', 'max'])).max(4).optional(), canDisable: z.boolean().optional(), fast: z.boolean().optional() }).strict().nullable(),
  }),
  'assistant/main': z.object({}).strict() as z.ZodType<Record<string, never>>,
  'assistant/segments': z.object({}).strict() as z.ZodType<Record<string, never>>,
  'assistant/roll': z.object({ sessionId: z.string().min(1) }),
  'session/history': z.object({ sessionId: z.string().min(1) }),
  'connectors/list': z.object({}).strict() as z.ZodType<Record<string, never>>,
  'connectors/install': z.object({ name: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,39}$/), command: z.string().min(1).max(200).optional(), args: z.array(z.string().max(500)).max(40).optional(), env: z.record(z.string().max(100), z.string().max(4096)).optional() }),
  'connectors/remove': z.object({ name: z.string().min(1).max(40) }),
  'session/checkpoints': z.object({ sessionId: z.string().min(1) }),
  'session/restore': z.object({ sessionId: z.string().min(1), turn: z.number().int().positive().optional(), path: z.string().min(1).max(4096).optional() }),
  'session/changes': z.object({ sessionId: z.string().min(1), path: z.string().min(1).max(4096).optional() }),
  'schedules/list': z.object({}).strict() as z.ZodType<Record<string, never>>,
  'schedules/cancel': z.object({ id: z.string().min(1).max(40) }),
  'skills/list': z.object({}).strict() as z.ZodType<Record<string, never>>,
  'skills/save': z.object({ name: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,47}$/), title: z.string().min(1).max(80), body: z.string().min(1).max(8000) }),
  'skills/delete': z.object({ name: z.string().min(1).max(48) }),
  'search/getConfig': z.object({}).strict() as z.ZodType<Record<string, never>>,
  'search/setKey': z.object({ apiKey: z.string().max(4096).nullable() }),
  'settings/get': z.object({}).strict() as z.ZodType<Record<string, never>>,
  'settings/set': z.object({ fullAccessNoConfirm: z.boolean().optional(), hiddenWorkspaces: z.array(z.string().max(4096)).max(500).optional(), memoryEnabled: z.boolean().optional(), spendLimit: z.number().positive().max(1e9).nullable().optional(), projects: z.array(z.string().max(4096)).max(500).optional() }).strict(),
  'session/open': z.object({ sessionId }),
  'session/send': z.object({ sessionId, text: z.string().min(1) }),
  'session/cancel': z.object({ sessionId }),
  'session/setMode': z.object({ sessionId, mode }),
  'session/setPlanMode': z.object({ sessionId, active: z.boolean() }),
  'session/compact': z.object({ sessionId, focus: z.string().optional() }),
  'session/mcp': z.object({ sessionId }),
  'session/rename': z.object({ sessionId, title: z.string().min(1).max(200) }),
  'session/delete': z.object({ sessionId }),
  'session/stats': z.object({ sessionId }),
  'session/pin': z.object({ sessionId, pinned: z.boolean() }),
  'fs/listDirs': z.object({ path: z.string().max(4096).optional() }),
  'interaction/respond': z.object({
    requestId: z.string(),
    response: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('approval'), decision: z.enum(['allow_once', 'allow_always', 'reject']), feedback: z.string().optional() }),
      z.object({ kind: z.literal('plan'), approved: z.boolean(), feedback: z.string().optional() }),
      z.object({ kind: z.literal('questions'), answers: z.array(z.string()) }),
  z.object({ kind: z.literal('location'), position: z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180), accuracy: z.number().nonnegative().optional() }).nullable(), error: z.string().max(500).optional() }),
    ]),
  }),
}

/**
 * Local web server: serves the built client and one authenticated JSON-RPC
 * WebSocket at /rpc. It binds to localhost by default; because the agent can
 * run commands, the socket requires a random token and a same-origin (or
 * explicitly allowed) Origin header, which blocks drive-by pages.
 */
export async function startWebServer(options: WebServerOptions): Promise<WebServer> {
  const token = options.token ?? randomBytes(24).toString('hex')
  const sockets = new Set<WebSocket>()
  const broadcast = <N extends NotificationName>(method: N, params: Notifications[N]) => {
    const message = JSON.stringify({ jsonrpc: '2.0', method, params })
    for (const socket of sockets) if (socket.readyState === WebSocket.OPEN) socket.send(message)
  }
  const hub = new SessionHub({ config: options.config, broadcast, ...(options.provider ? { provider: options.provider } : {}) })
  hub.startScheduler()

  const http = createServer((req, res) => serveStatic(options.staticDir, req, res))
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 })

  http.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (url.pathname !== '/rpc') return socket.destroy()
    if (!originAllowed(req, options.allowedOrigins ?? [])) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n')
      return socket.destroy()
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      if (!tokenMatches(url.searchParams.get('token') ?? '', token)) return ws.close(UNAUTHORIZED_CLOSE_CODE, 'unauthorized')
      sockets.add(ws)
      ws.on('close', () => sockets.delete(ws))
      ws.on('message', (data) => void handleMessage(ws, String(data)))
    })
  })

  async function handleMessage(ws: WebSocket, raw: string): Promise<void> {
    let id: number | null = null
    try {
      const message = JSON.parse(raw) as { id?: unknown; method?: unknown; params?: unknown }
      id = typeof message.id === 'number' ? message.id : null
      if (id === null || typeof message.method !== 'string') return reply(ws, id, undefined, { code: RpcErrorCode.InvalidRequest, message: 'Invalid request' })
      const method = message.method as MethodName
      const schema = paramSchemas[method]
      if (!schema) return reply(ws, id, undefined, { code: RpcErrorCode.MethodNotFound, message: `Unknown method ${method}` })
      const params = schema.safeParse(message.params ?? {})
      if (!params.success) return reply(ws, id, undefined, { code: RpcErrorCode.InvalidParams, message: params.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') })
      reply(ws, id, await dispatch(method, params.data))
    } catch (error) {
      if (error instanceof SyntaxError) return reply(ws, null, undefined, { code: RpcErrorCode.ParseError, message: 'Parse error' })
      const code = error instanceof HubError ? (error.code === 'not_found' ? RpcErrorCode.NotFound : error.code === 'conflict' ? RpcErrorCode.Conflict : RpcErrorCode.InvalidParams) : RpcErrorCode.Internal
      reply(ws, id, undefined, { code, message: error instanceof Error ? error.message : String(error) })
    }
  }

  async function dispatch(method: MethodName, params: unknown): Promise<unknown> {
    const p = params as Record<string, never> & Methods['session/send']['params'] & Methods['session/create']['params']
    switch (method) {
      case 'server/info':
        return {
          version: '0.1.0',
          protocol: PROTOCOL_VERSION,
          defaultCwd: options.config.cwd,
          model: options.config.model,
          effort: options.config.thinking ? options.config.effort : 'off',
          platform: process.platform,
          selection: hub.registry.defaultSelection(options.config.modelOverride),
        }
      case 'session/setModel': {
        const { sessionId: id, ...sel } = params as Methods['session/setModel']['params']
        return hub.setModel(id, sel)
      }
      case 'models/providers':
        return hub.registry.views()
      case 'models/list': {
        const q = params as Methods['models/list']['params']
        try {
          return await hub.registry.models(q.provider, q.refresh)
        } catch (error) {
          throw new HubError(error instanceof Error ? error.message : String(error), 'invalid')
        }
      }
      case 'models/setKey': {
        const q = params as Methods['models/setKey']['params']
        hub.registry.setKey(q.provider, q.apiKey, q.baseURL)
        return hub.registry.views()
      }
      case 'models/addCustom':
        hub.registry.addCustom(params as Methods['models/addCustom']['params'])
        return hub.registry.views()
      case 'models/removeCustom':
        hub.registry.removeCustom((params as Methods['models/removeCustom']['params']).provider)
        return hub.registry.views()
      case 'models/addModel': {
        const q = params as Methods['models/addModel']['params']
        hub.registry.addModel(q.provider, q.model)
        return hub.registry.models(q.provider)
      }
      case 'models/removeModel': {
        const q = params as Methods['models/removeModel']['params']
        hub.registry.removeModel(q.provider, q.model)
        return hub.registry.models(q.provider)
      }
      case 'models/setCapabilities': {
        const q = params as Methods['models/setCapabilities']['params']
        hub.registry.setCapabilities(q.provider, q.model, q.capabilities)
        return hub.registry.models(q.provider)
      }
      case 'memory/list': {
        const q = params as Methods['memory/list']['params']
        return hub.memories(q.query, q.kind)
      }
      case 'memory/add': {
        const q = params as Methods['memory/add']['params']
        return hub.addMemory(q.content, q.kind, q.project, q.category)
      }
      case 'memory/update': {
        const { id, ...patch } = params as Methods['memory/update']['params']
        return hub.updateMemory(id, patch)
      }
      case 'memory/delete': {
        const q = params as Methods['memory/delete']['params']
        return hub.deleteMemory(q.id, q.undo)
      }
      case 'memory/clear':
        return hub.clearMemories()
      case 'memory/export':
        return hub.exportMemories()
      case 'search/sessions':
        return hub.searchSessions((params as Methods['search/sessions']['params']).query)
      case 'assistant/main':
        return hub.main()
      case 'assistant/segments':
        return hub.mainSegments()
      case 'assistant/roll':
        return hub.rollMain((params as Methods['assistant/roll']['params']).sessionId)
      case 'session/history':
        return hub.history((params as Methods['session/history']['params']).sessionId)
      case 'connectors/list':
        return { catalog: CONNECTOR_CATALOG, installed: connectors().list() }
      case 'connectors/install': {
        const c = params as Methods['connectors/install']['params']
        const entry = CONNECTOR_CATALOG.find((e) => e.id === c.name)
        const existing = connectors().list().find((e) => e.name === c.name)
        const command = c.command ?? entry?.command ?? existing?.command
        if (!command) throw new HubError(`unknown connector ${c.name}`, 'invalid')
        return connectors().install(c.name, command, c.args ?? entry?.args ?? existing?.args ?? [], c.env)
      }
      case 'connectors/remove':
        return { deleted: connectors().remove((params as Methods['connectors/remove']['params']).name) }
      case 'session/checkpoints':
        return hub.checkpoints((params as Methods['session/checkpoints']['params']).sessionId)
      case 'session/restore': {
        const r = params as Methods['session/restore']['params']
        return hub.restore(r.sessionId, r.turn, r.path)
      }
      case 'session/changes': {
        const r = params as Methods['session/changes']['params']
        return hub.changes(r.sessionId, r.path)
      }
      case 'schedules/list':
        return hub.schedules.list()
      case 'schedules/cancel':
        return { deleted: hub.schedules.cancel((params as Methods['schedules/cancel']['params']).id) }
      case 'skills/list':
        return skills().list()
      case 'skills/save': {
        const skill = params as Methods['skills/save']['params']
        return skills().save(skill.name, skill.title, skill.body)
      }
      case 'skills/delete':
        return { deleted: skills().delete((params as Methods['skills/delete']['params']).name) }
      case 'search/getConfig':
        return { hasKey: !!hub.registry.searchKey(), keyHint: hub.registry.searchKeyHint() }
      case 'search/setKey':
        hub.registry.setSearchKey((params as Methods['search/setKey']['params']).apiKey)
        return { hasKey: !!hub.registry.searchKey(), keyHint: hub.registry.searchKeyHint() }
      case 'settings/get':
        return readSettings()
      case 'settings/set':
        return writeSettings(params as Methods['settings/set']['params'])
      case 'models/setDefault': {
        const sel = params as Methods['models/setDefault']['params']
        hub.registry.setDefaultSelection(sel)
        return sel
      }
      case 'session/list':
        return hub.list()
      case 'session/create':
        return hub.create(params as Methods['session/create']['params'])
      case 'session/open':
        return hub.open(p.sessionId)
      case 'session/send':
        return hub.send(p.sessionId, p.text)
      case 'session/cancel':
        return hub.cancel(p.sessionId)
      case 'session/setMode':
        return hub.setMode(p.sessionId, (params as Methods['session/setMode']['params']).mode)
      case 'session/setPlanMode':
        return hub.setPlanMode(p.sessionId, (params as Methods['session/setPlanMode']['params']).active)
      case 'session/compact': {
        const { focus } = params as Methods['session/compact']['params']
        return hub.compact(p.sessionId, focus)
      }
      case 'session/mcp':
        return hub.mcp(p.sessionId)
      case 'session/rename':
        return hub.rename(p.sessionId, (params as Methods['session/rename']['params']).title)
      case 'session/delete':
        return hub.delete(p.sessionId)
      case 'session/stats':
        return hub.stats(p.sessionId)
      case 'session/pin':
        return hub.pin(p.sessionId, (params as Methods['session/pin']['params']).pinned)
      case 'fs/listDirs':
        try {
          return listDirs((params as Methods['fs/listDirs']['params']).path)
        } catch (error) {
          throw new HubError(error instanceof Error ? error.message : String(error), 'invalid')
        }
      case 'interaction/respond': {
        const { requestId, response } = params as Methods['interaction/respond']['params']
        return hub.respond(requestId, response)
      }
    }
  }

  await new Promise<void>((resolvePromise, reject) => {
    http.once('error', reject)
    http.listen(options.port, options.host, () => resolvePromise())
  })
  const address = http.address()
  const port = typeof address === 'object' && address ? address.port : options.port
  const host = options.host === '0.0.0.0' || options.host === '::' ? '127.0.0.1' : options.host
  return {
    url: `http://${host.includes(':') ? `[${host}]` : host}:${port}/#token=${token}`,
    port,
    token,
    hub,
    async close() {
      for (const socket of sockets) socket.close(1001, 'server shutting down')
      await hub.close()
      wss.close()
      await new Promise<void>((resolvePromise) => http.close(() => resolvePromise()))
    },
  }
}

function reply(ws: WebSocket, id: number | null, result: unknown, error?: { code: number; message: string }): void {
  if (ws.readyState !== WebSocket.OPEN) return
  ws.send(JSON.stringify(error ? { jsonrpc: '2.0', id, error } : { jsonrpc: '2.0', id, result: result ?? null }))
}

function tokenMatches(given: string, expected: string): boolean {
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

/** Browsers always send Origin on WebSocket upgrades; non-browser clients may omit it. */
function originAllowed(req: IncomingMessage, extra: string[]): boolean {
  const origin = req.headers.origin
  if (!origin) return true
  if (extra.includes(origin)) return true
  try {
    return new URL(origin).host === req.headers.host
  } catch {
    return false
  }
}

function serveStatic(root: string, req: IncomingMessage, res: ServerResponse): void {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405).end()
    return
  }
  const base = resolve(root)
  if (!existsSync(join(base, 'index.html'))) {
    res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' }).end('Web client is not built. Run `pnpm build:web` and restart.')
    return
  }
  const pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname)
  let file = normalize(join(base, pathname))
  if (file !== base && !file.startsWith(base + sep)) {
    res.writeHead(403).end()
    return
  }
  if (!existsSync(file) || statSync(file).isDirectory()) file = join(base, 'index.html')
  const type = MIME[extname(file)] ?? 'application/octet-stream'
  const immutable = file.includes(`${sep}assets${sep}`)
  res.writeHead(200, {
    'content-type': type,
    'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  })
  res.end(req.method === 'HEAD' ? undefined : readFileSync(file))
}

const skills = () => new SkillLibrary(join(harnessHome(), 'skills'))
const connectors = () => new ConnectorStore(harnessHome())
