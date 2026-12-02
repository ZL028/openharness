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
        : String(url).includes('baidu')
          ? new Response('<div class="result c-container new-pmd" mu="https://real.example/a"><h3 class="t"><a href="http://www.baidu.com/link?url=x">春熙路 <em>酒店</em></a></h3><span>含早 双床</span></div>')
          : new Response('<li class="b_algo"><h2><a href="https://b">Bing</a></h2></li>', { headers: { 'content-type': 'text/html' } })
    }) as typeof fetch
    let key: string | undefined
    const tools = webTools({ fetch: fakeFetch, searchKey: () => key })
    const keyless = await run(tools, 'web_search', { query: '成都 酒店' })
    expect(keyless).toContain('Results from Baidu')
    expect(keyless).toContain('1. 春熙路 酒店\n   https://real.example/a\n   含早 双床')
    key = 'tvly-x'
    expect(await run(tools, 'web_search', { query: '成都 酒店' })).toContain('Results from Tavily')
    expect(urls[0]).toContain('www.baidu.com/s?wd=%E6%88%90%E9%83%BD')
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
    expect(library.list().find((s) => s.name === 'hotel')).toMatchObject({ builtin: true, title: '订酒店检查清单' })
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

describe('location', () => {
  it('uses the device position when allowed, else an IP estimate', async () => {
    const { locationTools } = await import('../src/index.ts')
    const fakeFetch = (async (url: string | URL | Request) =>
      String(url).includes('bigdatacloud')
        ? new Response(JSON.stringify({ countryName: '中国', principalSubdivision: '四川省', city: '成都市', locality: '锦江区' }))
        : new Response(JSON.stringify({ latitude: 30.6, longitude: 104.0, city: 'Chengdu', region: 'Sichuan', country_name: 'China' }))) as typeof fetch
    const [tool] = locationTools({ fetch: fakeFetch })
    const withUser = (position: { latitude: number; longitude: number; accuracy?: number } | null) =>
      ({ ...context, interaction: { reviewPlan: async () => ({ approved: true }), askQuestions: async () => [], locate: async () => position } }) as unknown as ToolContext
    const device = (await tool!.execute({ reason: '找附近酒店' }, withUser({ latitude: 30.65739, longitude: 104.08053, accuracy: 35 }))).content as string
    expect(device).toContain('中国 四川省 成都市 锦江区 — 30.65739, 104.08053 (WGS-84, device location, ±35 m)')
    const ip = (await tool!.execute({ reason: '找附近酒店' }, withUser(null))).content as string
    expect(ip).toContain('declined')
    expect(ip).toContain('IP estimate')
  })
})

describe('schedules', () => {
  it('adds, fires once or repeatedly, cancels, and notifies', async () => {
    const { mkdtempSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { ScheduleStore, scheduleTools } = await import('../src/index.ts')
    const store = new ScheduleStore(join(mkdtempSync(join(tmpdir(), 'oh-sched-')), 'schedules.json'))
    const notices: Array<{ title: string; body: string }> = []
    const tools = scheduleTools(store, (n) => notices.push(n))
    expect(await run(tools, 'schedule_add', { kind: 'reminder', title: '出发去机场', at: '2026-12-04T08:00:00+08:00' })).toContain('Scheduled')
    expect(await run(tools, 'schedule_add', { kind: 'task', title: '酒店降价监控', at: '2026-12-04T08:00:00+08:00', every: 360, prompt: '查全季春熙路价格，低于 400 就 notify_user' })).toContain('every 360 min')
    expect(await run(tools, 'schedule_add', { kind: 'task', title: '空任务', at: '2026-12-04T08:00:00+08:00' })).toContain('needs a prompt')
    expect(store.takeDue(new Date('2026-12-04T07:59:00+08:00'))).toHaveLength(0)
    expect(store.takeDue(new Date('2026-12-04T08:00:30+08:00')).map((e) => e.title)).toEqual(['出发去机场', '酒店降价监控'])
    expect(store.takeDue(new Date('2026-12-04T09:00:00+08:00'))).toHaveLength(0)
    const watch = store.list().find((e) => e.kind === 'task')!
    expect(watch).toMatchObject({ enabled: true, runs: 1, at: new Date('2026-12-04T14:00:00+08:00').toISOString() })
    expect(store.list().find((e) => e.kind === 'reminder')).toMatchObject({ enabled: false, runs: 1 })
    expect(await run(tools, 'schedule_cancel', { id: watch.id })).toContain('Cancelled')
    await run(tools, 'notify_user', { title: '降价了', body: '全季春熙路 ¥388' })
    expect(notices).toEqual([{ title: '降价了', body: '全季春熙路 ¥388' }])
  })
})
