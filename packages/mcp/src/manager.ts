import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import type { ToolDefinition } from '@openharness/core'
import type { McpServerConfig } from './config.ts'
import { toolsFromClient } from './tools.ts'

export interface McpServerStatus {
  name: string
  transport: 'stdio' | 'http'
  connected: boolean
  tools: string[]
  error?: string
}

const CONNECT_TIMEOUT_MS = 60_000

/**
 * Connects to every configured MCP server in parallel. A server that fails to
 * start is reported in `status()` and skipped; it never blocks the session.
 */
export class McpManager {
  readonly #clients: Client[] = []
  readonly #tools: ToolDefinition[] = []
  readonly #status: McpServerStatus[] = []

  static async connect(servers: Record<string, McpServerConfig>, options: { cwd: string; createTransport?: (name: string, config: McpServerConfig) => Transport } = { cwd: process.cwd() }): Promise<McpManager> {
    const manager = new McpManager()
    const names = Object.keys(servers).toSorted()
    const results = await Promise.all(
      names.map(async (name) => {
        const config = servers[name]!
        const transportKind = 'url' in config ? 'http' : 'stdio'
        const client = new Client({ name: 'openharness', version: '0.1.0' })
        try {
          const transport = options.createTransport?.(name, config) ?? createTransport(config, options.cwd)
          await withTimeout(client.connect(transport), config.startupTimeout ?? CONNECT_TIMEOUT_MS, `connecting to ${name} timed out`)
          const tools = await toolsFromClient(name, client, config.timeout ? { timeoutMs: config.timeout } : {})
          return { name, client, tools, status: { name, transport: transportKind, connected: true, tools: tools.map((t) => t.name) } satisfies McpServerStatus }
        } catch (error) {
          await client.close().catch(() => {})
          const message = error instanceof Error ? error.message : String(error)
          return { name, client: undefined, tools: [], status: { name, transport: transportKind, connected: false, tools: [], error: message } satisfies McpServerStatus }
        }
      }),
    )
    // Sorted by server name so the tool list (part of the cached prompt prefix) is deterministic.
    for (const result of results) {
      if (result.client) manager.#clients.push(result.client)
      manager.#tools.push(...result.tools)
      manager.#status.push(result.status)
    }
    return manager
  }

  tools(): ToolDefinition[] {
    return [...this.#tools]
  }

  status(): McpServerStatus[] {
    return [...this.#status]
  }

  async close(): Promise<void> {
    await Promise.all(this.#clients.map((client) => client.close().catch(() => {})))
  }
}

function createTransport(config: McpServerConfig, cwd: string): Transport {
  if ('url' in config) {
    return new StreamableHTTPClientTransport(new URL(config.url), config.headers ? { requestInit: { headers: config.headers } } : undefined)
  }
  return new StdioClientTransport({
    command: config.command,
    args: config.args ?? [],
    env: { ...getDefaultEnvironment(), ...config.env },
    cwd: config.cwd ?? cwd,
    stderr: 'ignore',
  })
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}
