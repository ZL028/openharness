import { afterAll, describe, expect, it } from 'vitest'
import { DesktopHelper, desktopTools } from '../src/index.ts'

// Read-only checks only: tests must never click or type on the developer's desktop.
// CI runners have no interactive desktop session, so these run locally only.
describe.skipIf(process.platform !== 'win32' || Boolean(process.env.CI))('desktop helper (Windows)', () => {
  const helper = new DesktopHelper()
  afterAll(() => helper.dispose())

  it('answers requests over the JSON-line protocol', async () => {
    expect(await helper.request('ping')).toBe('pong')
    await expect(helper.request('nope')).rejects.toThrow('Unknown command')
  })

  it('lists windows and captures a downscaled screenshot', async () => {
    const tools = desktopTools(helper)
    const context = { cwd: '.', sessionId: 's', callId: 'c', signal: new AbortController().signal, agent: { depth: 0, planMode: false, exitPlanMode() {}, spawnSubagent: () => Promise.reject(new Error('n/a')), callTool: () => Promise.reject(new Error('n/a')), goal: undefined, setGoal() {} } }
    const list = await tools[0]!.execute({}, context)
    expect(String(list.content)).toMatch(/^handle \| process \| title/)

    const shot = await tools[2]!.execute({ max_width: 320 }, context)
    expect(Array.isArray(shot.content) && shot.content[0]).toMatchObject({ type: 'image', source: { media_type: 'image/png' } })
  })

  it('reports unknown windows clearly', async () => {
    await expect(helper.request('inspect', { window: 'no-such-window-oh-test' })).rejects.toThrow('No window matches')
  })

  it('marks actions as needing desktop permission and reads as free', () => {
    const tools = desktopTools(helper)
    const byName = new Map(tools.map((t) => [t.name, t]))
    expect(byName.get('desktop_inspect')!.permission).toBeUndefined()
    expect(byName.get('desktop_click')!.permission!({ ref: 'e1' }, {} as never)).toMatchObject({ kind: 'desktop', action: 'click' })
  })
})
