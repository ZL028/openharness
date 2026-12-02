import type { ToolContext, ToolDefinition } from '@openharness/core'
import { describe, expect, it } from 'vitest'
import { htmlToText, lifeTools, parseBing, webTools } from '../src/index.ts'

const context = { cwd: '/', sessionId: 's', callId: 'c', signal: new AbortController().signal } as unknown as ToolContext
const run = async (tools: ToolDefinition[], name: string, input: unknown) => {
  const tool = tools.find((t) => t.name === name)!
  const result = await tool.execute(tool.schema.parse(input), context)
  return typeof result.content === 'string' ? result.content : ''
}

describe('web tools', () => {
  it('parses Bing result blocks and page text', () => {
    const html = '<li class="b_algo"><h2><a href="https://a.example/x">春熙路 &amp; 酒店</a></h2><div class="b_caption"><p>离地铁 <strong>200 米</strong></p></div></li><li class="b_algo"><h2><a href="https://b.example">B</a></h2></li>'
    expect(parseBing(html)).toEqual([
      { title: '春熙路 & 酒店', url: 'https://a.example/x', snippet: '离地铁 200 米' },
      { title: 'B', url: 'https://b.example', snippet: '' },
    ])
    expect(htmlToText('<html><title>T</title><script>x()</script><p>第一段</p><div>第二段</div></html>')).toEqual({ title: 'T', text: '第一段\n第二段' })
  })

  it('uses the search API when a key is set, else the HTML fallback', async () => {
    const urls: string[] = []
    const fakeFetch = (async (url: string | URL | Request) => {
      urls.push(String(url))
      return String(url).includes('tavily')
        ? new Response(JSON.stringify({ results: [{ title: 'T', url: 'https://t', content: 'tavily' }] }))
        : new Response('<li class="b_algo"><h2><a href="https://b">Bing</a></h2></li>', { headers: { 'content-type': 'text/html' } })
    }) as typeof fetch
    let key: string | undefined
    const tools = webTools({ fetch: fakeFetch, searchKey: () => key })
    expect(await run(tools, 'web_search', { query: '成都 酒店' })).toContain('Results from Bing')
    key = 'tvly-x'
    expect(await run(tools, 'web_search', { query: '成都 酒店' })).toContain('Results from Tavily')
    expect(urls[0]).toContain('cn.bing.com/search?q=%E6%88%90%E9%83%BD')
  })
})

describe('life tools', () => {
  it('geocodes, then formats a daily forecast', async () => {
    const fakeFetch = (async (url: string | URL | Request) =>
      String(url).includes('geocoding')
        ? new Response(JSON.stringify({ results: [{ name: '成都', latitude: 30.66, longitude: 104.06, country: '中国', admin1: '四川', timezone: 'Asia/Shanghai' }] }))
        : new Response(JSON.stringify({ daily: { time: ['2026-12-04'], weather_code: [61], temperature_2m_min: [6], temperature_2m_max: [12], precipitation_probability_max: [70], wind_speed_10m_max: [9] } }))) as typeof fetch
    const text = await run(lifeTools({ fetch: fakeFetch }), 'weather', { place: '成都', days: 1 })
    expect(text).toContain('中国 · 四川 · 成都')
    expect(text).toContain('2026-12-04 小雨 6~12°C 降水概率70%')
  })

  it('builds map links and serves checklists', async () => {
    const tools = lifeTools()
    expect(await run(tools, 'map_link', { kind: 'search', query: '春熙路 酒店', city: '成都' })).toMatch(/^https:\/\/uri\.amap\.com\/search\?keyword=/)
    expect(await run(tools, 'map_link', { kind: 'route', from: '成都东站', to: '春熙路', mode: 'transit' })).toMatch(/^https:\/\/api\.map\.baidu\.com\/direction\?origin=/)
    expect(await run(tools, 'checklist', { scenario: 'hotel' })).toContain('免费取消')
    expect(await run(tools, 'present_options', { options: [{ name: 'A 酒店', price: '¥468/晚' }] })).toContain('A 酒店')
  })
})

describe('skill library', () => {
  it('lists built-ins, saves, overrides and deletes user skills', async () => {
    const { mkdtempSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { SkillLibrary, skillTools } = await import('../src/index.ts')
    const library = new SkillLibrary(join(mkdtempSync(join(tmpdir(), 'oh-skills-')), 'skills'))
    expect(library.list().find((s) => s.name === 'hotel')?.builtin).toBe(true)
    const tools = skillTools(library)
    expect(await run(tools, 'skill_save', { name: 'train-12306', title: '12306 买火车票', body: '1. 打开 12306 官网\n2. 登录需用户完成' })).toContain('train-12306')
    expect(await run(tools, 'skill_list', {})).toContain('train-12306: 12306 买火车票')
    expect(await run(tools, 'skill_load', { name: 'train-12306' })).toContain('打开 12306')
    library.save('hotel', '我的订酒店清单', '只看华住会')
    expect(library.get('hotel')).toMatchObject({ builtin: false, title: '我的订酒店清单' })
    expect(library.delete('hotel')).toBe(true)
    expect(library.get('hotel')?.builtin).toBe(true)
    expect(() => library.save('Bad Name', 't', 'b')).toThrow()
  })
})
