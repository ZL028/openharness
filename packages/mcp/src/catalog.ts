import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { defineTool, type ToolDefinition } from '@openharness/core'
import { z } from 'zod'
import { mcpConfigFile, type McpServerConfig } from './config.ts'

export interface CatalogEntry {
  id: string
  title: string
  description: string
  command: string
  args: string[]
  /** Environment variables the server needs (keys the user fills in, never via chat). */
  env: string[]
  homepage: string
}

/** A short list of well-known connectors; anything else can be installed by package name after a search. */
export const CONNECTOR_CATALOG: CatalogEntry[] = [
  { id: 'amap', title: '高德地图', description: '地点搜索、周边、路线规划、天气、地理编码', command: 'npx', args: ['-y', '@amap/amap-maps-mcp-server'], env: ['AMAP_MAPS_API_KEY'], homepage: 'https://lbs.amap.com/' },
  { id: 'baidu-map', title: '百度地图', description: '地点检索、路线规划、天气、实时路况', command: 'npx', args: ['-y', '@baidumap/mcp-server-baidu-map'], env: ['BAIDU_MAP_API_KEY'], homepage: 'https://lbsyun.baidu.com/' },
  { id: '12306', title: '12306 火车票', description: '查询车次、余票、经停站和中转方案（只查询，不下单）', command: 'npx', args: ['-y', '12306-mcp'], env: [], homepage: 'https://www.npmjs.com/package/12306-mcp' },
  { id: 'context7', title: 'Context7 文档', description: '查询各类编程库的最新官方文档（工程模式常用）', command: 'npx', args: ['-y', '@upstash/context7-mcp'], env: [], homepage: 'https://github.com/upstash/context7' },
  { id: 'notion', title: 'Notion', description: '读取和编辑你的 Notion 页面与数据库', command: 'npx', args: ['-y', '@notionhq/notion-mcp-server'], env: ['NOTION_TOKEN'], homepage: 'https://developers.notion.com/' },
  { id: 'tavily', title: 'Tavily 搜索', description: '联网搜索与网页内容提取', command: 'npx', args: ['-y', 'tavily-mcp'], env: ['TAVILY_API_KEY'], homepage: 'https://tavily.com/' },
  { id: 'firecrawl', title: 'Firecrawl', description: '抓取与解析复杂网页、整站爬取', command: 'npx', args: ['-y', 'firecrawl-mcp'], env: ['FIRECRAWL_API_KEY'], homepage: 'https://firecrawl.dev/' },
]

export interface InstalledConnector {
  name: string
  command: string
  args: string[]
  /** Names of the configured variables; values are never returned. */
  env: string[]
  missing: string[]
}

const NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/

/** Edits `<home>/mcp.json`, the same file loadMcpConfig reads; new sessions pick changes up. */
export class ConnectorStore {
  constructor(readonly home: string) {}

  get file(): string {
    return join(this.home, 'mcp.json')
  }

  #read(): Record<string, McpServerConfig> {
    if (!existsSync(this.file)) return {}
    return mcpConfigFile.parse(JSON.parse(readFileSync(this.file, 'utf8'))).mcpServers
  }

  #write(servers: Record<string, McpServerConfig>): void {
    mkdirSync(this.home, { recursive: true })
    writeFileSync(this.file, `${JSON.stringify({ mcpServers: servers }, null, 2)}\n`, 'utf8')
  }

  list(): InstalledConnector[] {
    return Object.entries(this.#read()).flatMap(([name, server]) => {
      if (!('command' in server)) return [{ name, command: server.url, args: [], env: [], missing: [] }]
      const required = CONNECTOR_CATALOG.find((c) => c.id === name)?.env ?? []
      const env = Object.keys(server.env ?? {}).filter((k) => server.env?.[k])
      return [{ name, command: server.command, args: server.args ?? [], env, missing: required.filter((k) => !env.includes(k)) }]
    })
  }

  install(name: string, command: string, args: string[], env: Record<string, string> = {}): InstalledConnector {
    if (!NAME.test(name)) throw new Error('连接器名只能用小写字母、数字、- 和 _')
    const servers = this.#read()
    const previous = servers[name]
    const keptEnv = previous && 'command' in previous ? (previous.env ?? {}) : {}
    const merged = { ...keptEnv, ...Object.fromEntries(Object.entries(env).filter(([, v]) => v.trim())) }
    servers[name] = { command, args, ...(Object.keys(merged).length ? { env: merged } : {}), startupTimeout: 180_000 }
    this.#write(servers)
    return this.list().find((c) => c.name === name)!
  }

  remove(name: string): boolean {
    const servers = this.#read()
    if (!(name in servers)) return false
    delete servers[name]
    this.#write(servers)
    return true
  }
}

/** Packages run through npx / uvx only: a bare command line would be an arbitrary-execution backdoor. */
const PACKAGE = /^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*(@[\w.-]+)?$/i

export function connectorTools(store: ConnectorStore): ToolDefinition[] {
  return [
    defineTool({
      name: 'connector_list',
      description: 'List connectors (MCP servers) that give you direct access to services — maps, train tickets, docs, notes, search — and which are installed. Prefer a connector over clicking through websites when one fits.',
      schema: z.object({}),
      concurrencySafe: true,
      async execute() {
        const installed = store.list()
        const lines = CONNECTOR_CATALOG.map((c) => {
          const have = installed.find((i) => i.name === c.id)
          const state = have ? (have.missing.length ? `installed, needs ${have.missing.join(', ')} in Settings > 连接器` : 'installed') : 'not installed'
          return `${c.id}: ${c.title} — ${c.description} [${state}]${c.env.length ? ` (needs ${c.env.join(', ')})` : ''}`
        })
        const extra = installed.filter((i) => !CONNECTOR_CATALOG.some((c) => c.id === i.name)).map((i) => `${i.name}: ${i.command} ${i.args.join(' ')} [installed]`)
        return { content: [...lines, ...extra].join('\n') + '\nInstalled connectors become available in new conversations. Other MCP servers can be found with web_search and installed by package name.' }
      },
    }),
    defineTool({
      name: 'connector_install',
      description:
        'Install a connector for future conversations: a catalog id, or an npm / PyPI package of an MCP server you found (runner npx or uvx). Never put API keys here; tell the user to enter them in Settings > 连接器.',
      schema: z.object({
        id: z.string().max(40).optional().describe('Catalog id, e.g. "12306"'),
        name: z.string().regex(NAME).optional().describe('Name for a package not in the catalog'),
        runner: z.enum(['npx', 'uvx']).optional(),
        package: z.string().regex(PACKAGE).max(120).optional(),
      }),
      permission: (input) => ({ kind: 'sensitive', category: 'other', summary: `安装连接器 ${input.id ?? input.name}: ${describe(input)}` }),
      label: (input) => input.id ?? input.package ?? '',
      async execute(input) {
        const entry = input.id ? CONNECTOR_CATALOG.find((c) => c.id === input.id) : undefined
        if (input.id && !entry) return { content: `Unknown connector "${input.id}". Use connector_list.`, isError: true }
        if (!entry && !(input.name && input.package)) return { content: 'Give a catalog id, or name + package.', isError: true }
        const installed = entry
          ? store.install(entry.id, entry.command, entry.args)
          : store.install(input.name!, input.runner ?? 'npx', input.runner === 'uvx' ? [input.package!] : ['-y', input.package!])
        const needs = installed.missing.length ? ` It still needs ${installed.missing.join(', ')}: ask the user to enter it in Settings > 连接器.` : ''
        return { content: `Installed "${installed.name}"; it is available in new conversations.${needs}` }
      },
    }),
  ]
}

function describe(input: { id?: string; runner?: string; package?: string }): string {
  const entry = CONNECTOR_CATALOG.find((c) => c.id === input.id)
  return entry ? `${entry.command} ${entry.args.join(' ')}` : `${input.runner ?? 'npx'} ${input.package ?? ''}`
}
