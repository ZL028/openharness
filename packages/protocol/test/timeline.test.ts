import { describe, expect, it } from 'vitest'
import { applyEvent, cacheHitRate, emptyTimeline, type WireEvent } from '../src/index.ts'

const usage = { inputTokens: 20, cacheReadTokens: 80, outputTokens: 5 }

function fold(events: WireEvent[]) {
  const state = emptyTimeline()
  for (const event of events) applyEvent(state, event)
  return state
}

describe('applyEvent', () => {
  it('builds user, streamed assistant, tool and turn-end items', () => {
    const state = fold([
      { type: 'user_message', text: 'hi', source: 'user' },
      { type: 'turn_start', turn: 1 },
      { type: 'thinking_delta', text: 'let me ' },
      { type: 'thinking_delta', text: 'look' },
      { type: 'text_delta', text: 'Checking.' },
      { type: 'assistant_message', usage },
      { type: 'tool_call', id: 't1', name: 'powershell', label: 'ls', input: { command: 'ls' } },
      { type: 'tool_output', id: 't1', text: 'a.txt\n' },
      { type: 'tool_result', id: 't1', name: 'powershell', text: 'a.txt', isError: false, durationMs: 12 },
      { type: 'text_delta', text: 'Done.' },
      { type: 'assistant_message', usage },
      { type: 'turn_end', turn: 1, reason: 'completed', usage },
    ])
    expect(state.items.map((i) => i.kind)).toEqual(['user', 'assistant', 'tool', 'assistant', 'turn_end'])
    expect(state.items[1]).toMatchObject({ thinking: 'let me look', text: 'Checking.', streaming: false })
    expect(state.items[2]).toMatchObject({ status: 'done', output: 'a.txt\n', result: 'a.txt', durationMs: 12 })
    expect(state.terminal).toBe('a.txt\n')
    expect(state.running).toBe(false)
  })

  it('tracks todos, plan mode and nests subagent activity under its call', () => {
    const state = fold([
      { type: 'turn_start', turn: 1 },
      { type: 'plan_mode', active: true },
      { type: 'tool_call', id: 'todo', name: 'todo_write', label: '', input: { todos: [{ content: 'a', status: 'in_progress' }] } },
      { type: 'tool_call', id: 's1', name: 'subagent', label: 'explore', input: {} },
      { type: 'subagent', callId: 's1', sessionId: 'child', event: { type: 'tool_call', id: 'c1', name: 'read', label: 'a.ts', input: {} } },
      { type: 'subagent', callId: 's1', sessionId: 'child', event: { type: 'tool_result', id: 'c1', name: 'read', text: '...', isError: false, durationMs: 1 } },
      { type: 'subagent', callId: 's1', sessionId: 'child', event: { type: 'turn_end', turn: 1, reason: 'completed', usage } },
    ])
    expect(state.planMode).toBe(true)
    expect(state.todos).toEqual([{ content: 'a', status: 'in_progress' }])
    const subagent = state.items.find((i) => i.kind === 'tool' && i.id === 's1')
    expect(subagent?.kind === 'tool' && subagent.children?.map((c) => c.kind)).toEqual(['tool'])
    expect(state.running).toBe(true) // the child's turn_end does not end the parent turn
  })

  it('shows results of calls that never started and closes dangling tools at turn end', () => {
    const state = fold([
      { type: 'tool_result', id: 'x', name: 'nope', text: 'Unknown tool', isError: true, durationMs: 0 },
      { type: 'tool_call', id: 'y', name: 'read', label: '', input: {} },
      { type: 'turn_end', turn: 1, reason: 'cancelled', usage },
    ])
    expect(state.items[0]).toMatchObject({ kind: 'tool', name: 'nope', status: 'error' })
    expect(state.items[1]).toMatchObject({ status: 'error' })
  })

  it('computes the cache hit rate', () => {
    expect(cacheHitRate(usage)).toBe(0.8)
    expect(cacheHitRate({ inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 })).toBe(0)
  })
})
