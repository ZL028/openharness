/**
 * Records scenario cassettes against the real DeepSeek API.
 *   pnpm record            # all scenarios
 *   pnpm record fix-bug    # one scenario
 * Needs DEEPSEEK_API_KEY (.env). Commit the updated cassettes with the change that required them.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { coalesceSse, createCassette, DeepSeekProvider, recordingFetch, redactPath } from '@openharness/llm'
import { loadEnvFiles } from '../src/config.ts'
import { cassettePath, prepareWorkspace, scenarioAgent, scenarios } from './scenarios.ts'

loadEnvFiles()
const apiKey = process.env.DEEPSEEK_API_KEY
if (!apiKey) throw new Error('DEEPSEEK_API_KEY is required to record cassettes')

const only = process.argv.slice(2)
for (const scenario of scenarios.filter((s) => only.length === 0 || only.includes(s.name))) {
  const dir = mkdtempSync(join(tmpdir(), `oh-record-${scenario.name}-`))
  prepareWorkspace(dir, scenario)
  const cassette = createCassette(scenario.name)
  const provider = new DeepSeekProvider({ apiKey, fetch: recordingFetch(cassette) })
  const agent = scenarioAgent(dir, scenario, provider)
  const result = await agent.runTurn(scenario.prompt)
  if (result.reason !== 'completed') throw new Error(`${scenario.name}: turn ended with ${result.reason} ${result.error ?? ''}`)
  scenario.check(dir)
  for (const interaction of cassette.interactions) interaction.response.body = coalesceSse(interaction.response.body)
  const text = redactPath(JSON.stringify(cassette, null, 2), dir)
  if (text.includes(basename(dir))) throw new Error(`${scenario.name}: the workspace path survived redaction`)
  const file = cassettePath(scenario.name)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${text}\n`, 'utf8')
  rmSync(dir, { recursive: true, force: true })
  console.log(`${scenario.name}: ${cassette.interactions.length} requests → ${file}\n  ${result.text.replace(/\s+/g, ' ').slice(0, 200)}`)
}
