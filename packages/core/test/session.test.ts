import { mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { emptyUsage } from '@openharness/llm'
import { deriveMessages, JsonlSessionStore, MemorySessionStore, Session } from '../src/index.ts'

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

describe('model switch', () => {
  it('drops thinking from before a switch to another provider, keeps it within one provider', () => {
    const session = Session.create({ cwd: '/w', store: new MemorySessionStore() })
    const think = (text: string) => session.append({ type: 'assistant_message', content: [{ type: 'thinking', thinking: text }, { type: 'text', text: 'ok' }], stopReason: 'end_turn', usage: emptyUsage(), model: 'm', durationMs: 1 })
    session.append({ type: 'user_message', content: [{ type: 'text', text: 'hi' }], source: 'user' })
    think('a')
    session.append({ type: 'model_switch', provider: 'deepseek', model: 'deepseek-v4-pro', thinking: true })
    session.append({ type: 'user_message', content: [{ type: 'text', text: 'again' }], source: 'user' })
    think('b')
    const thinkingOf = () => deriveMessages(session.events).flatMap((m) => m.content.flatMap((b) => (b.type === 'thinking' ? [b.thinking] : [])))
    expect(thinkingOf()).toEqual(['a', 'b'])
    session.append({ type: 'model_switch', provider: 'openai', model: 'x', thinking: true })
    session.append({ type: 'user_message', content: [{ type: 'text', text: 'third' }], source: 'user' })
    think('c')
    expect(thinkingOf()).toEqual(['c'])
  })
})

describe('JsonlSessionStore pin / delete', () => {
  it('reports pinned sessions and deletes a session with its subagent logs', () => {
    const store = new JsonlSessionStore(mkdtempSync(join(tmpdir(), 'oh-sessions-')))
    const main = Session.create({ cwd: '/w', store })
    main.append({ type: 'user_message', content: [{ type: 'text', text: 'task' }], source: 'user' })
    main.append({ type: 'session_pinned', pinned: true })
    Session.create({ cwd: '/w', store, parent: { sessionId: main.id, callId: 'c1' } })
    const other = Session.create({ cwd: '/w', store })
    other.append({ type: 'user_message', content: [{ type: 'text', text: 'other' }], source: 'user' })
    expect(store.list().find((s) => s.id === main.id)?.pinned).toBe(true)
    expect(store.delete(main.id)).toBe(true)
    expect(store.list().map((s) => s.id)).toEqual([other.id])
    expect(readdirSync(store.dir)).toHaveLength(1)
  })
})
