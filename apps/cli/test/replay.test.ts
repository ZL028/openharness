import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DeepSeekProvider, replayingFetch, restorePath, type Cassette } from '@openharness/llm'
import { describe, expect, it } from 'vitest'
import { cassettePath, prepareWorkspace, scenarioAgent, scenarios } from './scenarios.ts'

interface RecordedBody {
  system: string
  messages: unknown[]
  tools: Array<{ name: string }>
}

/**
 * Replays real DeepSeek sessions through the real adapter, agent loop and file
 * tools. Besides the end result it pins down every request the loop sends, so
 * changes to the history projection or tool output show up as diffs here.
 */
describe.each(scenarios)('replay: $name', (scenario) => {
  const file = cassettePath(scenario.name)
  it.skipIf(!existsSync(file))('reproduces the recorded session', async () => {
    const dir = mkdtempSync(join(tmpdir(), `oh-replay-${scenario.name}-`))
    prepareWorkspace(dir, scenario)
    const raw = readFileSync(file, 'utf8')
    expect(raw).not.toMatch(/oh-record-/) // a leaked recording path would make tools touch another directory
    const cassette = JSON.parse(restorePath(raw, dir)) as Cassette
    const replay = replayingFetch(cassette)
    const agent = scenarioAgent(dir, scenario, new DeepSeekProvider({ apiKey: 'replay', fetch: replay.fetch }))

    const result = await agent.runTurn(scenario.prompt)
    expect(result.reason).toBe('completed')
    expect(replay.remaining).toBe(0)
    scenario.check(dir)

    const sent = replay.requests as RecordedBody[]
    const recorded = cassette.interactions.map((i) => i.request.body as RecordedBody)
    expect(sent.map((b) => b.messages)).toEqual(recorded.map((b) => b.messages))

    // Cache-friendly by construction: one system prompt and tool list, and each history extends the previous one.
    expect(new Set(sent.map((b) => b.system)).size).toBe(1)
    expect(new Set(sent.map((b) => JSON.stringify(b.tools))).size).toBe(1)
    for (let i = 1; i < sent.length; i++) {
      const previous = sent[i - 1]!.messages
      expect(sent[i]!.messages.slice(0, previous.length)).toEqual(previous)
    }
  })
})
