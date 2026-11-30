import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { JsonlSessionStore, Session } from '../src/index.ts'

describe('JsonlSessionStore.list', () => {
  it('hides subagent sessions and titles sessions by the first user message', () => {
    const store = new JsonlSessionStore(mkdtempSync(join(tmpdir(), 'oh-sessions-')))
    const main = Session.create({ cwd: '/w', store })
    main.append({ type: 'user_message', content: [{ type: 'text', text: 'Plan mode is active.' }], source: 'system' })
    main.append({ type: 'user_message', content: [{ type: 'text', text: '重构日志模块' }], source: 'user' })
    const child = Session.create({ cwd: '/w', store, parent: { sessionId: main.id, callId: 'c1' } })
    child.append({ type: 'user_message', content: [{ type: 'text', text: 'You are exploring…' }], source: 'user' })

    const listed = store.list()
    expect(listed.map((s) => s.id)).toEqual([main.id])
    expect(listed[0]!.title).toBe('重构日志模块')
  })
})
