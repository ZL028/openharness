import { ScriptedProvider, type AssistantBlock } from '@openharness/llm'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { Agent, agentTools, createRunCodeTool, defineTool, deriveMessages, PermissionGate, runProgram, Session, type AgentEvent, type ToolDefinition } from '../src/index.ts'

const echo = defineTool({
  name: 'echo',
  description: 'echo',
  schema: z.object({ text: z.string() }),
  async execute(input) {
    return { content: `echo:${input.text}` }
  },
})
const writes: string[] = []
const write = defineTool({
  name: 'write',
  description: 'write',
  schema: z.object({ path: z.string() }),
  permission: (input) => ({ kind: 'write', paths: [input.path], summary: input.path }),
  async execute(input) {
    writes.push(input.path)
    return { content: 'ok' }
  },
})

const call = (id: string, name: string, input: Record<string, unknown>): AssistantBlock => ({ type: 'tool_use', id, name, input })
const signal = () => new AbortController().signal

describe('runProgram', () => {
  it('runs tool calls from code and returns logs and the value', async () => {
    const calls: string[] = []
    const result = await runProgram(
      `const out = []
       for (const t of ['a', 'b', 'c']) out.push(await tools.echo({ text: t }))
       console.log('did', out.length)
       return out`,
      ['echo'],
      20_000,
      async (name, input) => {
        calls.push(`${name}:${(input as { text: string }).text}`)
        return { content: `echo:${(input as { text: string }).text}` }
      },
      signal(),
    )
    expect(calls).toEqual(['echo:a', 'echo:b', 'echo:c'])
    expect(result.isError).toBeFalsy()
    expect(result.content).toContain('did 3')
    expect(result.content).toContain('"echo:c"')
  })

  it('cannot read files or start processes directly (Node permission model)', async () => {
    const tryFs = await runProgram(`const fs = await import('node:fs'); return fs.readFileSync(${JSON.stringify(import.meta.filename)}, 'utf8').length`, [], 20_000, async () => ({ content: '' }), signal())
    expect(tryFs.isError).toBe(true)
    expect(String(tryFs.content)).toMatch(/ERR_ACCESS_DENIED|permission/i)
    const tryExec = await runProgram(`const cp = await import('node:child_process'); return cp.execSync('echo hi').toString()`, [], 20_000, async () => ({ content: '' }), signal())
    expect(tryExec.isError).toBe(true)
  })

  it('surfaces errors, unknown tools and timeouts', async () => {
    const failing = await runProgram(`await tools.nope({})`, ['echo'], 20_000, async () => ({ content: '' }), signal())
    expect(failing.isError).toBe(true)
    expect(String(failing.content)).toContain('not available in run_code')
    const slow = await runProgram(`await new Promise(() => {})`, [], 1500, async () => ({ content: '' }), signal())
    expect(slow.content).toContain('timed out')
  })
})

describe('run_code in the agent loop', () => {
  it('routes nested calls through permissions and nests their events', async () => {
    writes.length = 0
    const tools = [echo, write] as ToolDefinition[]
    const runCode = createRunCodeTool(tools.map((t) => t.name))
    const provider = new ScriptedProvider([
      [call('r1', 'run_code', { code: `const a = await tools.echo({ text: 'x' }); let denied = ''; try { await tools.write({ path: '/elsewhere/f' }) } catch (e) { denied = e.message } return { a, denied }` })],
      [{ type: 'text', text: 'done' }],
    ])
    const events: AgentEvent[] = []
    const agent = new Agent({ provider, model: 'm', session: Session.create({ cwd: '/w' }), cwd: '/w', systemPrompt: '', tools: [...tools, runCode], permissions: new PermissionGate({ mode: 'workspace-write', policy: 'never', cwd: '/w' }), onEvent: (e) => events.push(e) })
    await agent.runTurn('go')
    expect(writes).toEqual([])
    const result = JSON.stringify(provider.requests[1]!.messages.at(-1))
    expect(result).toContain('echo:x')
    expect(result).toContain('Denied without asking')
    const nested = events.filter((e) => e.type === 'subagent_event' && e.callId === 'r1')
    expect(nested.map((e) => (e.type === 'subagent_event' ? e.event.type : ''))).toEqual(['tool_call', 'tool_result', 'tool_call', 'tool_result'])
  })
})

describe('goals and notifications', () => {
  it('runs rounds until update_goal marks the goal complete', async () => {
    const provider = new ScriptedProvider([
      [{ type: 'text', text: 'Round one: started.' }],
      [call('g1', 'update_goal', { status: 'complete', summary: 'all done' })],
      [{ type: 'text', text: 'Finished.' }],
    ])
    const session = Session.create({ cwd: '/w' })
    const agent = new Agent({ provider, model: 'm', session, cwd: '/w', systemPrompt: '', tools: [...agentTools], permissions: new PermissionGate({ mode: 'workspace-write', policy: 'never', cwd: '/w' }) })
    const result = await agent.runGoal('ship the feature', { maxRounds: 5 })
    expect(result).toMatchObject({ status: 'complete', rounds: 2, summary: 'all done' })
    expect(JSON.stringify(provider.requests[0]!.messages)).toContain('Goal: ship the feature')
    expect(JSON.stringify(provider.requests[1]!.messages)).toContain('round 2 of 5')
    expect(session.events.filter((e) => e.type === 'goal').map((e) => (e.type === 'goal' ? e.status : ''))).toEqual(['active', 'active', 'complete'])
    expect(agent.goal).toBeUndefined()
  })

  it('stops at the round cap while still active', async () => {
    const provider = new ScriptedProvider([[{ type: 'text', text: '1' }], [{ type: 'text', text: '2' }]])
    const agent = new Agent({ provider, model: 'm', session: Session.create({ cwd: '/w' }), cwd: '/w', systemPrompt: '', tools: [...agentTools], permissions: new PermissionGate({ mode: 'workspace-write', policy: 'never', cwd: '/w' }) })
    expect(await agent.runGoal('x', { maxRounds: 2 })).toMatchObject({ status: 'active', rounds: 2 })
  })

  it('delivers notifications as system reminders', () => {
    const session = Session.create({ cwd: '/w' })
    const agent = new Agent({ provider: new ScriptedProvider([]), model: 'm', session, cwd: '/w', systemPrompt: '', tools: [], permissions: new PermissionGate({ mode: 'workspace-write', policy: 'never', cwd: '/w' }) })
    agent.notify('Background job job1 exited with code 0.')
    expect(JSON.stringify(deriveMessages(session.events))).toContain('<system-reminder>\\nBackground job job1 exited')
  })
})
