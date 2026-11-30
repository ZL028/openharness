import { ScriptedProvider, type AssistantBlock, type ModelRequest } from '@openharness/llm'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  Agent,
  agentTools,
  defineTool,
  deriveMessages,
  MemorySessionStore,
  PermissionGate,
  PLAN_MODE_DENIED,
  Session,
  type AgentEvent,
  type Interaction,
  type ToolDefinition,
} from '../src/index.ts'

const writes: string[] = []
const readTool = defineTool({
  name: 'read',
  description: 'Read',
  schema: z.object({ path: z.string() }),
  concurrencySafe: true,
  async execute(input) {
    return { content: `contents of ${input.path}` }
  },
})
const writeTool = defineTool({
  name: 'write',
  description: 'Write',
  schema: z.object({ path: z.string() }),
  permission: (input) => ({ kind: 'write', paths: [input.path], summary: input.path }),
  async execute(input) {
    writes.push(input.path)
    return { content: `wrote ${input.path}` }
  },
})
const tools = [readTool, writeTool, ...agentTools] as ToolDefinition[]

const call = (id: string, name: string, input: Record<string, unknown>): AssistantBlock => ({ type: 'tool_use', id, name, input })
const text = (value: string): AssistantBlock => ({ type: 'text', text: value })
const lastUserText = (request: ModelRequest) => JSON.stringify(request.messages.at(-1))

function setup(script: ConstructorParameters<typeof ScriptedProvider>[0], options: { interaction?: Interaction; compactAt?: number } = {}) {
  writes.length = 0
  const provider = new ScriptedProvider(script)
  const store = new MemorySessionStore()
  const session = Session.create({ cwd: '/work', store })
  const events: AgentEvent[] = []
  const agent = new Agent({
    provider,
    model: 'm',
    session,
    cwd: '/work',
    systemPrompt: 'system',
    tools,
    permissions: new PermissionGate({ mode: 'workspace-write', policy: 'never', cwd: '/work' }),
    compaction: options.compactAt ? { autoThresholdTokens: options.compactAt } : false,
    ...(options.interaction ? { interaction: options.interaction } : {}),
    onEvent: (event) => events.push(event),
  })
  return { provider, store, session, agent, events }
}

describe('plan mode', () => {
  it('blocks writes, allows reads, and leaves plan mode once the plan is approved', async () => {
    const reviewed: string[] = []
    const interaction: Interaction = {
      reviewPlan: async (plan) => {
        reviewed.push(plan)
        return { approved: true }
      },
      askQuestions: async () => [],
    }
    const { agent, provider, session } = setup(
      [
        [call('c1', 'read', { path: 'a.ts' }), call('c2', 'write', { path: '/work/a.ts' })],
        [call('c3', 'exit_plan_mode', { plan: '1. edit a.ts' })],
        [call('c4', 'write', { path: '/work/a.ts' })],
        [text('done')],
      ],
      { interaction },
    )
    agent.setPlanMode(true)
    await agent.runTurn('refactor a.ts')

    expect(reviewed).toEqual(['1. edit a.ts'])
    expect(writes).toEqual(['/work/a.ts']) // only the write after approval ran
    expect(lastUserText(provider.requests[1]!)).toContain(PLAN_MODE_DENIED)
    expect(lastUserText(provider.requests[1]!)).toContain('contents of a.ts')
    expect(agent.planMode).toBe(false)
    // The mode change is announced in the history, never by changing the system prompt.
    expect(new Set(provider.requests.map((r) => r.system)).size).toBe(1)
    expect(JSON.stringify(provider.requests[0]!.messages)).toContain('Plan mode is active')
    expect(session.events.filter((e) => e.type === 'plan_mode').map((e) => (e.type === 'plan_mode' ? e.active : null))).toEqual([true, false])
  })

  it('stays in plan mode when the plan is rejected and forwards feedback', async () => {
    const interaction: Interaction = { reviewPlan: async () => ({ approved: false, feedback: 'also update docs' }), askQuestions: async () => [] }
    const { agent, provider } = setup([[call('c1', 'exit_plan_mode', { plan: 'p' })], [text('revised')]], { interaction })
    agent.setPlanMode(true)
    await agent.runTurn('go')
    expect(agent.planMode).toBe(true)
    expect(lastUserText(provider.requests[1]!)).toContain('also update docs')
  })

  it('restores plan mode from the log on resume', () => {
    const store = new MemorySessionStore()
    const session = Session.create({ cwd: '/w', store })
    const first = new Agent({ provider: new ScriptedProvider([]), model: 'm', session, cwd: '/w', systemPrompt: '', tools, permissions: new PermissionGate({ mode: 'workspace-write', policy: 'never', cwd: '/w' }) })
    first.setPlanMode(true)
    const resumed = new Agent({ provider: new ScriptedProvider([]), model: 'm', session: Session.load(store, session.id), cwd: '/w', systemPrompt: '', tools, permissions: new PermissionGate({ mode: 'workspace-write', policy: 'never', cwd: '/w' }) })
    expect(resumed.planMode).toBe(true)
  })
})

describe('subagents', () => {
  it('runs explore subagents in parallel, read-only, in their own sessions', async () => {
    const { agent, provider, store, session, events } = setup([
      [
        call('p1', 'subagent', { description: 'look at a', prompt: 'Inspect a.ts and try to write it' }),
        call('p2', 'subagent', { description: 'look at b', prompt: 'Inspect b.ts' }),
      ],
      // The two children consume the next scripted responses in start order.
      (request) => (lastUserText(request).includes('a.ts') ? [call('a1', 'write', { path: '/work/a.ts' })] : [text('b report')]),
      (request) => (lastUserText(request).includes('a.ts') ? [call('a1', 'write', { path: '/work/a.ts' })] : [text('b report')]),
      [text('a report')],
      [text('both done')],
    ])
    const result = await agent.runTurn('investigate')
    expect(result.text).toBe('both done')
    expect(writes).toEqual([]) // explore subagents cannot write

    const childIds = [...store.sessions.keys()].filter((id) => id !== session.id)
    expect(childIds).toHaveLength(2)
    for (const id of childIds) {
      const meta = store.load(id)[0]
      expect(meta?.type === 'session_meta' && meta.parent?.sessionId).toBe(session.id)
    }
    // Children get the subagent preamble and no delegation / plan tools.
    const childRequest = provider.requests[1]!
    expect(childRequest.system).toContain('# Subagent')
    expect(childRequest.tools?.map((t) => t.name)).toEqual(['read', 'write'])
    // Both reports come back to the parent as tool results.
    const parentResults = JSON.stringify(provider.requests.at(-1)!.messages.at(-1))
    expect(parentResults).toContain('a report')
    expect(parentResults).toContain('b report')
    expect(events.some((e) => e.type === 'subagent_event' && e.event.type === 'tool_call')).toBe(true)
  })
})

describe('image offload', () => {
  it('drops old screenshots in batches, keeping the newest ones', async () => {
    const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } } as const
    const shotTool = defineTool({
      name: 'shot',
      description: 'screenshot',
      schema: z.object({}),
      async execute() {
        return { content: [image, { type: 'text', text: 'shot' }] }
      },
    })
    const steps = Array.from({ length: 10 }, (_, i) => [call(`s${i}`, 'shot', {})])
    const provider = new ScriptedProvider([...steps, [text('done')]])
    const session = Session.create({ cwd: '/w' })
    const agent = new Agent({ provider, model: 'm', session, cwd: '/w', systemPrompt: '', tools: [shotTool] as ToolDefinition[], permissions: new PermissionGate({ mode: 'workspace-write', policy: 'never', cwd: '/w' }), compaction: false })
    await agent.runTurn('take screenshots')

    const countImages = (request: ModelRequest) => JSON.stringify(request.messages).split('"type":"image"').length - 1
    const counts = provider.requests.map(countImages)
    expect(Math.max(...counts)).toBeLessThanOrEqual(8)
    expect(counts.at(-1)).toBeGreaterThanOrEqual(4)
    // Offloading happens once per batch, not on every step.
    expect(session.events.filter((e) => e.type === 'image_offload')).toHaveLength(1)
    expect(JSON.stringify(provider.requests.at(-1)!.messages)).toContain('image removed from context')
  })
})

describe('compaction', () => {
  it('summarises automatically past the threshold and continues from the summary', async () => {
    const { agent, provider, session } = setup(
      [
        [call('c1', 'read', { path: 'big.log' })],
        [text('SUMMARY: user wants big.log analysed; read it already')],
        [text('analysis done')],
      ],
      { compactAt: 1 },
    )
    const result = await agent.runTurn('analyse big.log')
    expect(result.text).toBe('analysis done')

    const summaryRequest = provider.requests[1]!
    expect(summaryRequest.toolChoice).toBe('none')
    expect(summaryRequest.thinking).toBe(false)
    expect(summaryRequest.tools).toEqual(provider.requests[0]!.tools)

    const after = provider.requests[2]!.messages
    expect(after).toHaveLength(1)
    expect(JSON.stringify(after[0])).toContain('SUMMARY: user wants big.log analysed')
    expect(session.events.some((e) => e.type === 'compaction' && e.trigger === 'auto')).toBe(true)
    expect(agent.contextTokens()).toBeGreaterThan(0)
  })

  it('compacts on demand between turns', async () => {
    const { agent, session } = setup([[text('first answer')], [text('the summary')]])
    await agent.runTurn('hello')
    await agent.compact({ focus: 'greetings' })
    expect(deriveMessages(session.events)).toEqual([{ role: 'user', content: [{ type: 'text', text: expect.stringContaining('the summary') }] }])
  })
})
