import { ScriptedProvider, type AssistantBlock, type Message } from '@openharness/llm'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  Agent,
  defineTool,
  deriveMessages,
  MemorySessionStore,
  MISSING_RESULT_TEXT,
  PermissionGate,
  Session,
  type AgentEvent,
  type ApprovalHandler,
  type PermissionMode,
  type ToolDefinition,
} from '../src/index.ts'

const echoTool = defineTool({
  name: 'echo',
  description: 'Echo text',
  schema: z.object({ text: z.string() }),
  concurrencySafe: true,
  async execute(input) {
    return { content: `echo: ${input.text}` }
  },
})

const writes: string[] = []
const writeTool = defineTool({
  name: 'write',
  description: 'Write a file',
  schema: z.object({ path: z.string() }),
  permission: (input) => ({ kind: 'write', paths: [input.path], summary: input.path }),
  async execute(input) {
    writes.push(input.path)
    return { content: `wrote ${input.path}` }
  },
})

const call = (id: string, name: string, input: Record<string, unknown>): AssistantBlock => ({ type: 'tool_use', id, name, input })
const text = (value: string): AssistantBlock => ({ type: 'text', text: value })

function setup(script: ConstructorParameters<typeof ScriptedProvider>[0], options: { mode?: PermissionMode; handler?: ApprovalHandler; tools?: ToolDefinition[] } = {}) {
  const provider = new ScriptedProvider(script)
  const store = new MemorySessionStore()
  const session = Session.create({ cwd: '/work', store })
  const events: AgentEvent[] = []
  const agent = new Agent({
    provider,
    model: 'test-model',
    session,
    cwd: '/work',
    systemPrompt: 'system',
    tools: options.tools ?? [echoTool, writeTool],
    permissions: new PermissionGate({ mode: options.mode ?? 'workspace-write', policy: 'ask', cwd: '/work', ...(options.handler ? { handler: options.handler } : {}) }),
    onEvent: (event) => events.push(event),
  })
  return { provider, session, store, agent, events }
}

describe('Agent loop', () => {
  it('runs model → tool → model until the model stops calling tools', async () => {
    const { agent, provider, session, store } = setup([[text('Let me check.'), call('c1', 'echo', { text: 'hi' })], [text('Done: hi')]])
    const result = await agent.runTurn('say hi')
    expect(result).toMatchObject({ reason: 'completed', text: 'Done: hi' })
    expect(provider.requests).toHaveLength(2)
    expect(provider.requests[1]!.messages).toEqual<Message[]>([
      { role: 'user', content: [{ type: 'text', text: 'say hi' }] },
      { role: 'assistant', content: [text('Let me check.'), call('c1', 'echo', { text: 'hi' })] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c1', content: 'echo: hi' }] },
    ])
    // System prompt and tool definitions are identical on every request (cache-stable prefix).
    expect(provider.requests[0]!.system).toBe(provider.requests[1]!.system)
    expect(provider.requests[0]!.tools).toEqual(provider.requests[1]!.tools)
    // The durable log is the source of truth: reloading reproduces the same history.
    expect(deriveMessages(Session.load(store, session.id).events)).toEqual(deriveMessages(session.events))
  })

  it('reports invalid arguments and unknown tools back to the model', async () => {
    const { agent, provider } = setup([[call('c1', 'echo', { text: 42 }), call('c2', 'nope', {})], [text('ok')]])
    await agent.runTurn('go')
    const results = provider.requests[1]!.messages.at(-1)!.content
    expect(results).toMatchObject([
      { type: 'tool_result', tool_use_id: 'c1', is_error: true },
      { type: 'tool_result', tool_use_id: 'c2', is_error: true },
    ])
    expect(JSON.stringify(results)).toContain('Unknown tool')
  })

  it('asks for approval outside the workspace and records the rejection', async () => {
    writes.length = 0
    const handler: ApprovalHandler = async () => ({ decision: 'reject', feedback: 'not there' })
    const { agent, provider, session } = setup([[call('c1', 'write', { path: '/elsewhere/x.txt' })], [text('ok')]], { handler })
    await agent.runTurn('write it')
    expect(writes).toEqual([])
    const result = provider.requests[1]!.messages.at(-1)!.content[0]
    expect(result).toMatchObject({ type: 'tool_result', is_error: true })
    expect(JSON.stringify(result)).toContain('not there')
    expect(session.events.find((e) => e.type === 'approval')).toMatchObject({ decision: 'rejected', by: 'user' })
  })

  it('allows workspace writes without asking', async () => {
    writes.length = 0
    const handler: ApprovalHandler = async () => {
      throw new Error('should not ask')
    }
    const { agent } = setup([[call('c1', 'write', { path: '/work/a.txt' })], [text('ok')]], { handler })
    await agent.runTurn('write it')
    expect(writes).toEqual(['/work/a.txt'])
  })

  it('fails closed without an approval channel', async () => {
    writes.length = 0
    const { agent } = setup([[call('c1', 'write', { path: '/work/a.txt' })], [text('ok')]], { mode: 'read-only' })
    await agent.runTurn('write it')
    expect(writes).toEqual([])
  })

  it('cancels mid-turn and answers every pending tool call', async () => {
    const controller = new AbortController()
    const slowTool = defineTool({
      name: 'slow',
      description: 'slow',
      schema: z.object({}),
      execute: (_input, context) =>
        new Promise((resolve) => {
          context.signal.addEventListener('abort', () => resolve({ content: 'stopped', isError: true }))
          controller.abort()
        }),
    })
    const { agent, session } = setup([[call('c1', 'slow', {}), call('c2', 'slow', {})]], { tools: [slowTool] })
    const result = await agent.runTurn('go', { signal: controller.signal })
    expect(result.reason).toBe('cancelled')
    const ids = session.events.filter((e) => e.type === 'tool_result').map((e) => (e.type === 'tool_result' ? e.callId : ''))
    expect(ids).toEqual(['c1', 'c2'])
    expect(session.events.at(-1)).toMatchObject({ type: 'turn_end', reason: 'cancelled' })
  })

  it('delivers steering messages at the next step boundary', async () => {
    const { agent, provider } = setup([
      () => {
        agent.steer('also mention bananas')
        return [call('c1', 'echo', { text: 'a' })]
      },
      [text('ok, bananas')],
    ])
    await agent.runTurn('go')
    const last = provider.requests[1]!.messages.at(-1)!
    expect(last.content).toMatchObject([{ type: 'tool_result', tool_use_id: 'c1' }, { type: 'text', text: 'also mention bananas' }])
  })

  it('retries a step whose stream failed and logs the error', async () => {
    const { agent, session } = setup([() => new Error('connection reset'), [text('recovered')]])
    const result = await agent.runTurn('go')
    expect(result).toMatchObject({ reason: 'completed', text: 'recovered' })
    expect(session.events.some((e) => e.type === 'model_error')).toBe(true)
  })

  it('appends a reminder when the same call repeats', async () => {
    const same = call('x', 'echo', { text: 'loop' })
    const script = [1, 2, 3].map((n) => [{ ...same, id: `c${n}` }] as AssistantBlock[])
    const { agent, provider } = setup([...script, [text('stop')]])
    await agent.runTurn('go')
    expect(JSON.stringify(provider.requests[3]!.messages.at(-1))).toContain('identical arguments 3 times')
  })

  it('stops at the step limit', async () => {
    const provider = new ScriptedProvider(Array.from({ length: 5 }, (_, i) => [call(`c${i}`, 'echo', { text: String(i) })]))
    const session = Session.create({ cwd: '/work' })
    const agent = new Agent({ provider, model: 'm', session, cwd: '/work', systemPrompt: '', tools: [echoTool], permissions: new PermissionGate({ mode: 'workspace-write', policy: 'never', cwd: '/work' }), maxStepsPerTurn: 3 })
    expect((await agent.runTurn('go')).reason).toBe('max_steps')
  })
})

describe('deriveMessages', () => {
  it('repairs tool calls that never got a result and keeps results before text', () => {
    const session = Session.create({ cwd: '/w' })
    session.append({ type: 'user_message', content: [{ type: 'text', text: 'hi' }], source: 'user' })
    session.append({ type: 'assistant_message', content: [call('c1', 'echo', {})], stopReason: 'tool_use', usage: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 }, model: 'm', durationMs: 0 })
    // crash here; next turn starts with a new user message
    session.append({ type: 'user_message', content: [{ type: 'text', text: 'continue' }], source: 'user' })
    expect(deriveMessages(session.events).at(-1)).toEqual({
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 'c1', content: MISSING_RESULT_TEXT, is_error: true },
        { type: 'text', text: 'continue' },
      ],
    })
  })
})
