import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolContext } from '@openharness/core'
import { describe, expect, it } from 'vitest'
import { connectorTools, ConnectorStore, loadMcpConfig } from '../src/index.ts'

const context = { cwd: '/', sessionId: 's', callId: 'c', signal: new AbortController().signal } as unknown as ToolContext

describe('connectors', () => {
  it('installs catalog and package connectors into mcp.json, keeps keys write-only', async () => {
    const home = mkdtempSync(join(tmpdir(), 'oh-conn-'))
    const store = new ConnectorStore(home)
    const [list, install] = connectorTools(store)
    const run = async (tool: typeof list, input: unknown) => (await tool!.execute(tool!.schema.parse(input), context)).content as string
    expect(install!.permission?.({ id: '12306' } as never, context)).toMatchObject({ kind: 'sensitive' })
    expect(await run(install, { id: '12306' })).toContain('Installed "12306"')
    expect(await run(install, { id: 'amap' })).toContain('needs AMAP_MAPS_API_KEY')
    expect(await run(install, { name: 'weather-x', package: '@foo/weather-mcp' })).toContain('weather-x')
    expect(() => install!.schema.parse({ name: 'x', package: 'evil && rm -rf /' })).toThrow()
    store.install('amap', 'npx', ['-y', '@amap/amap-maps-mcp-server'], { AMAP_MAPS_API_KEY: 'secret-key' })
    expect(store.list().find((c) => c.name === 'amap')).toEqual({ name: 'amap', command: 'npx', args: ['-y', '@amap/amap-maps-mcp-server'], env: ['AMAP_MAPS_API_KEY'], missing: [] })
    expect(JSON.stringify(store.list())).not.toContain('secret-key')
    expect(await run(list, {})).toContain('12306: 12306 火车票')
    expect(Object.keys(loadMcpConfig({ home, cwd: home }).servers).toSorted()).toEqual(['12306', 'amap', 'weather-x'])
    expect(store.remove('weather-x')).toBe(true)
    expect(readFileSync(join(home, 'mcp.json'), 'utf8')).not.toContain('weather-x')
  })
})
describe('actionWords', () => {
  it('collects visible words of action tools only, never URLs', async () => {
    const { actionWords } = await import('../src/index.ts')
    expect(actionWords('browser_navigate', { url: 'https://x/?checkout=1' })).toBe('')
    expect(actionWords('browser_click', { element: '提交订单 按钮', ref: 'e5' })).toBe('提交订单 按钮')
    expect(actionWords('browser_fill_form', { fields: [{ name: '备注', value: '尽快发货', ref: 'e2' }] })).toBe('备注 尽快发货')
    expect(actionWords('browser_type', { element: '搜索框', text: 'checkout 页面', url: 'https://pay.example' })).toBe('搜索框 checkout 页面')
  })
})
