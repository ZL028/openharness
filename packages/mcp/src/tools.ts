import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { defineTool, type ToolDefinition, type ToolResult } from '@openharness/core'
import type { ImageBlock, ImageMediaType, TextBlock } from '@openharness/llm'
import { z } from 'zod'

const IMAGE_TYPES = new Set<string>(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
const DEFAULT_CALL_TIMEOUT_MS = 120_000

export function mcpToolName(server: string, tool: string): string {
  const clean = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, '_')
  return `mcp__${clean(server)}__${clean(tool)}`.slice(0, 64)
}

interface ListedTool {
  name: string
  description?: string
  inputSchema: Record<string, unknown>
  annotations?: { readOnlyHint?: boolean; title?: string }
}

/** Wraps every tool of a connected MCP server as an agent tool, in the server's listing order. */
export async function toolsFromClient(server: string, client: Client, options: { timeoutMs?: number } = {}): Promise<ToolDefinition[]> {
  const listed: ListedTool[] = []
  let cursor: string | undefined
  do {
    const page = await client.listTools(cursor ? { cursor } : undefined)
    listed.push(...(page.tools as ListedTool[]))
    cursor = page.nextCursor
  } while (cursor)

  return listed.map((tool) => {
    const readOnly = tool.annotations?.readOnlyHint === true
    return defineTool({
      name: mcpToolName(server, tool.name),
      description: `[MCP ${server}] ${tool.description ?? tool.annotations?.title ?? tool.name}`.slice(0, 4000),
      schema: z.record(z.string(), z.unknown()),
      jsonSchema: { type: 'object', ...tool.inputSchema },
      concurrencySafe: readOnly,
      permission: (input) => {
        const target = actionWords(tool.name, input)
        return { kind: 'mcp', server, tool: tool.name, readOnly, summary: `${server}.${tool.name} ${truncate(JSON.stringify(input), 300)}`, ...(target ? { target } : {}) }
      },
      label: (input) => truncate(JSON.stringify(input), 120),
      async execute(input, context): Promise<ToolResult> {
        const result = await client.callTool({ name: tool.name, arguments: input }, undefined, {
          signal: context.signal,
          timeout: options.timeoutMs ?? DEFAULT_CALL_TIMEOUT_MS,
        })
        return convertResult(result as McpCallResult)
      },
    }) as ToolDefinition
  })
}

interface McpCallResult {
  content?: Array<{ type: string; text?: string; data?: string; mimeType?: string; resource?: { uri: string; text?: string; mimeType?: string }; uri?: string; name?: string }>
  structuredContent?: unknown
  isError?: boolean
}

export function convertResult(result: McpCallResult): ToolResult {
  const blocks: Array<TextBlock | ImageBlock> = []
  for (const item of result.content ?? []) {
    if (item.type === 'text' && item.text !== undefined) blocks.push({ type: 'text', text: item.text })
    else if (item.type === 'image' && item.data && item.mimeType && IMAGE_TYPES.has(item.mimeType)) {
      blocks.push({ type: 'image', source: { type: 'base64', media_type: item.mimeType as ImageMediaType, data: item.data } })
    } else if (item.type === 'resource' && item.resource) {
      blocks.push({ type: 'text', text: `[resource ${item.resource.uri}]\n${item.resource.text ?? `(${item.resource.mimeType ?? 'binary'} content omitted)`}` })
    } else if (item.type === 'resource_link' && item.uri) blocks.push({ type: 'text', text: `[resource link ${item.name ?? ''} ${item.uri}]` })
    else blocks.push({ type: 'text', text: `[unsupported ${item.type} content omitted]` })
  }
  if (blocks.length === 0 && result.structuredContent !== undefined) blocks.push({ type: 'text', text: JSON.stringify(result.structuredContent, null, 2) })
  if (blocks.length === 0) blocks.push({ type: 'text', text: '(no content)' })
  const isError = result.isError === true
  if (blocks.every((b) => b.type === 'text')) return { content: blocks.map((b) => (b as TextBlock).text).join('\n'), isError }
  return { content: blocks, isError }
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

const ACTION_TOOL = /click|type|press|key|select|fill|submit|drag|upload|dialog|tap|send/i
const NOT_WORDS = /url|href|ref|function|code|script|selector|path|xpath|id$/i

/**
 * The words a person would see for an action tool (the element description, typed text, chosen option),
 * so the permission gate can spot "pay" / "submit order" / "send". Navigation and reading return
 * nothing: opening a page never pays, and URLs (e.g. ?checkout=2026-12-06) must not be matched.
 */
export function actionWords(tool: string, input: unknown): string {
  if (!ACTION_TOOL.test(tool)) return ''
  const words: string[] = []
  const walk = (value: unknown, key: string) => {
    if (NOT_WORDS.test(key)) return
    if (typeof value === 'string') words.push(value)
    else if (Array.isArray(value)) value.forEach((v) => walk(v, key))
    else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) walk(v, k)
  }
  walk(input, '')
  return words.join(' ').slice(0, 500)
}