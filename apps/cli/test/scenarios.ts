import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Agent, buildSystemPrompt, exitPlanModeTool, PermissionGate, Session, type Interaction, type ToolDefinition } from '@openharness/core'
import type { ModelProvider } from '@openharness/llm'
import { editTool, globTool, grepTool, readTool, todoWriteTool, writeTool } from '@openharness/tools'

/**
 * End-to-end scenarios recorded against the real DeepSeek API (record.ts) and
 * replayed offline in replay.test.ts. They use file tools only, so a recording
 * made on Windows replays on any OS.
 */
export interface Scenario {
  name: string
  files: Record<string, string>
  prompt: string
  planMode?: boolean
  check(dir: string): void
}

const CALC = `def add(a, b):
    return a - b


def mul(a, b):
    return a * b
`

export const scenarios: Scenario[] = [
  {
    name: 'fix-bug',
    files: { 'calc.py': CALC, 'README.md': '# calc\n\nTiny math helpers. Known issue: add() returns wrong results.\n' },
    prompt: 'calc.py 里的 add 函数有 bug，请修复，并把 README 里的 Known issue 那句删掉。只使用文件工具，不要运行命令。最后用一句话说明改了什么。',
    check(dir) {
      const calc = readFileSync(join(dir, 'calc.py'), 'utf8')
      if (!calc.includes('return a + b')) throw new Error(`add() not fixed:\n${calc}`)
      if (readFileSync(join(dir, 'README.md'), 'utf8').includes('Known issue')) throw new Error('README not updated')
    },
  },
  {
    name: 'plan-mode',
    files: { 'calc.py': CALC },
    prompt: '给 calc.py 增加一个 sub(a, b) 函数（返回 a - b），并给每个函数加上一行 docstring。只使用文件工具，不要运行命令。',
    planMode: true,
    check(dir) {
      const calc = readFileSync(join(dir, 'calc.py'), 'utf8')
      if (!/def sub\(a, b\)/.test(calc)) throw new Error(`sub() missing:\n${calc}`)
    },
  },
]

/** Approves any plan, so plan-mode scenarios run unattended. */
export const autoApprove: Interaction = {
  reviewPlan: async () => ({ approved: true }),
  askQuestions: async (questions) => questions.map(() => '按你的判断来'),
}

export function prepareWorkspace(dir: string, scenario: Scenario): void {
  for (const [path, content] of Object.entries(scenario.files)) {
    const file = join(dir, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, content, 'utf8')
  }
}

export function scenarioAgent(dir: string, scenario: Scenario, provider: ModelProvider): Agent {
  const tools = [readTool, writeTool, editTool, globTool, grepTool, todoWriteTool, exitPlanModeTool] as ToolDefinition[]
  const agent = new Agent({
    provider,
    model: 'deepseek-flash',
    effort: 'high',
    session: Session.create({ cwd: dir }),
    cwd: dir,
    systemPrompt: buildSystemPrompt({ cwd: dir, platform: 'linux', shellTool: 'none', toolNames: tools.map((t) => t.name), date: '2026-11-30' }),
    tools,
    permissions: new PermissionGate({ mode: 'workspace-write', policy: 'never', cwd: dir }),
    interaction: autoApprove,
    compaction: false,
  })
  if (scenario.planMode) agent.setPlanMode(true)
  return agent
}

export function cassettePath(name: string): string {
  return join(import.meta.dirname, 'cassettes', `${name}.json`)
}
