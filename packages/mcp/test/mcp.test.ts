import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { PermissionGate, type ToolContext } from '@openharness/core'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { convertResult, loadMcpConfig, McpManager, mcpToolName } from '../src/index.ts'

function demoServer(): McpServer {
  const server = new McpServer({ name: 'demo', version: '1.0.0' })
  server.registerTool('add', { description: 'Add two numbers', inputSchema: { a: z.number(), b: z.number() }, annotations: { readOnlyHint: true } }, async ({ a, b }) => ({
    content: [{ type: 'text', text: String(a + b) }],
  }))
  server.registerTool('delete_note', { description: 'Delete a note', inputSchema: { id: z.string() } }, async ({ id }) => ({
    content: [{ type: 'text', text: `note ${id} not found` }],
    isError: true,
  }))
  return server
}

async function connectDemo() {
  return McpManager.connect(
    { demo: { command: 'unused' }, broken: { command: 'unused' } },
    {
      cwd: process.cwd(),
      createTransport: (name) => {
        if (name === 'broken') throw new Error('spawn failed')
        const [client, server] = InMemoryTransport.createLinkedPair()
        void demoServer().connect(server)
        return client
      },
    },
  )
}

const context = (): ToolContext => ({
  cwd: '/w',
  sessionId: 's',
  callId: 'c',
  signal: new AbortController().signal,
  agent: { depth: 0, planMode: false, exitPlanMode() {}, spawnSubagent: () => Promise.reject(new Error('n/a')), callTool: () => Promise.reject(new Error('n/a')), goal: undefined, setGoal() {} },
})

describe('McpManager', () => {
  it('exposes server tools with their JSON Schema and reports failed servers', async () => {
    const manager = await connectDemo()
    const tools = manager.tools()
    expect(tools.map((t) => t.name)).toEqual(['mcp__demo__add', 'mcp__demo__delete_note'])
    expect(tools[0]!.jsonSchema).toMatchObject({ type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } } })
    expect(manager.status()).toEqual([
      { name: 'broken', transport: 'stdio', connected: false, tools: [], error: 'spawn failed' },
      { name: 'demo', transport: 'stdio', connected: true, tools: ['mcp__demo__add', 'mcp__demo__delete_note'] },
    ])

    const add = tools[0]!
    expect(await add.execute({ a: 2, b: 3 }, context())).toEqual({ content: '5', isError: false })
    const del = tools[1]!
    expect(await del.execute({ id: 'x' }, context())).toEqual({ content: 'note x not found', isError: true })
    await manager.close()
  })

  it('lets read-only tools through and asks for the rest', async () => {
    const manager = await connectDemo()
    const gate = new PermissionGate({ mode: 'workspace-write', policy: 'ask', cwd: '/w' })
    const [add, del] = manager.tools()
    expect(gate.evaluate(add!.permission!({}, context())!).action).toBe('allow')
    expect(gate.evaluate(del!.permission!({}, context())!)).toMatchObject({ action: 'ask', rememberKey: 'mcp:demo' })
    expect(add!.concurrencySafe).toBe(true)
    await manager.close()
  })
})

describe('MCP helpers', () => {
  it('sanitises tool names', () => {
    expect(mcpToolName('my server', 'get.file')).toBe('mcp__my_server__get_file')
  })

  it('converts images and structured content', () => {
    expect(convertResult({ content: [{ type: 'image', data: 'AAA', mimeType: 'image/png' }, { type: 'text', text: 'caption' }] })).toEqual({
      content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAA' } }, { type: 'text', text: 'caption' }],
      isError: false,
    })
    expect(convertResult({ content: [], structuredContent: { ok: 1 } }).content).toContain('"ok": 1')
  })

  it('merges global and project config, project wins, disabled servers dropped', () => {
    const home = mkdtempSync(join(tmpdir(), 'oh-mcp-home-'))
    const cwd = mkdtempSync(join(tmpdir(), 'oh-mcp-cwd-'))
    writeFileSync(join(home, 'mcp.json'), JSON.stringify({ mcpServers: { a: { command: 'global-a' }, b: { command: 'b' } } }))
    mkdirSync(join(cwd, '.openharness'))
    writeFileSync(join(cwd, '.openharness', 'mcp.json'), JSON.stringify({ mcpServers: { a: { command: 'project-a' }, b: { command: 'b', disabled: true }, c: { url: 'https://example.com/mcp' } } }))
    const config = loadMcpConfig({ home, cwd })
    expect(config.errors).toEqual([])
    expect(config.servers).toEqual({ a: { command: 'project-a' }, c: { url: 'https://example.com/mcp' } })
  })

  it('reports invalid config files', () => {
    const home = mkdtempSync(join(tmpdir(), 'oh-mcp-bad-'))
    writeFileSync(join(home, 'mcp.json'), JSON.stringify({ mcpServers: { x: { args: [] } } }))
    expect(loadMcpConfig({ home, cwd: home }).errors).toHaveLength(1)
  })
})
