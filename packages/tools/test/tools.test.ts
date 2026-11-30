import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolContext, ToolDefinition, ToolResult } from '@openharness/core'
import { beforeEach, describe, expect, it } from 'vitest'
import { createShellTool, detectShell, editTool, globTool, grepTool, JobManager, jobTools, readTool, writeTool } from '../src/index.ts'

let dir: string
let context: ToolContext

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'oh-tools-'))
  context = {
    cwd: dir,
    sessionId: 's',
    callId: 'c',
    signal: new AbortController().signal,
    agent: { depth: 0, planMode: false, exitPlanMode() {}, spawnSubagent: () => Promise.reject(new Error('not available')), callTool: () => Promise.reject(new Error('not available')), goal: undefined, setGoal() {} },
  }
})

function run<T extends ToolDefinition>(tool: T, input: unknown): Promise<ToolResult> {
  return tool.execute(tool.schema.parse(input), context)
}

const text = (result: ToolResult) => (typeof result.content === 'string' ? result.content : '')

describe('read', () => {
  it('numbers lines and pages with offset/limit', async () => {
    writeFileSync(join(dir, 'a.txt'), 'one\r\ntwo\r\nthree\n')
    expect(text(await run(readTool, { path: 'a.txt' }))).toBe('1\tone\n2\ttwo\n3\tthree')
    expect(text(await run(readTool, { path: 'a.txt', offset: 2, limit: 1 }))).toContain('2\ttwo\n\n(Showing lines 2-2 of 3')
  })

  it('refuses binary files and directories', async () => {
    writeFileSync(join(dir, 'b.bin'), Buffer.from([1, 0, 2]))
    expect((await run(readTool, { path: 'b.bin' })).isError).toBe(true)
    expect((await run(readTool, { path: '.' })).isError).toBe(true)
  })
})

describe('write / edit', () => {
  it('creates parent directories', async () => {
    await run(writeTool, { path: 'deep/nested/f.txt', content: 'x\ny' })
    expect(readFileSync(join(dir, 'deep/nested/f.txt'), 'utf8')).toBe('x\ny')
  })

  it('requires a unique match unless replace_all', async () => {
    writeFileSync(join(dir, 'e.txt'), 'a = 1\na = 1\n')
    expect((await run(editTool, { path: 'e.txt', old_string: 'a = 1', new_string: 'a = 2' })).isError).toBe(true)
    await run(editTool, { path: 'e.txt', old_string: 'a = 1', new_string: 'a = 2', replace_all: true })
    expect(readFileSync(join(dir, 'e.txt'), 'utf8')).toBe('a = 2\na = 2\n')
  })

  it('preserves CRLF line endings and BOM', async () => {
    writeFileSync(join(dir, 'w.txt'), '\uFEFFfirst\r\nsecond\r\n')
    await run(editTool, { path: 'w.txt', old_string: 'first\nsecond', new_string: 'first\nSECOND' })
    expect(readFileSync(join(dir, 'w.txt'), 'utf8')).toBe('\uFEFFfirst\r\nSECOND\r\n')
  })

  it('does not treat $ patterns in new_string specially', async () => {
    writeFileSync(join(dir, 'd.txt'), 'price')
    await run(editTool, { path: 'd.txt', old_string: 'price', new_string: "$& and $'" })
    expect(readFileSync(join(dir, 'd.txt'), 'utf8')).toBe("$& and $'")
  })

  it('declares write permission with the absolute path', () => {
    expect(writeTool.permission?.({ path: 'x.txt', content: '' }, context)).toMatchObject({ kind: 'write', paths: [join(dir, 'x.txt')] })
  })
})

describe('glob / grep', () => {
  beforeEach(() => {
    mkdirSync(join(dir, 'src'))
    writeFileSync(join(dir, 'src', 'main.ts'), 'export const answer = 42\n')
    writeFileSync(join(dir, 'src', 'util.ts'), 'export function helper() {}\n')
    writeFileSync(join(dir, 'notes.md'), 'TODO: answer the question\n')
  })

  it('finds files by pattern with forward slashes', async () => {
    expect(text(await run(globTool, { pattern: '**/*.ts' }))).toBe('src/main.ts\nsrc/util.ts')
  })

  it('searches content in several modes', async () => {
    expect(text(await run(grepTool, { pattern: 'answer' })).split('\n')).toHaveLength(2)
    expect(text(await run(grepTool, { pattern: 'answer', output_mode: 'content', glob: '*.ts' }))).toContain(':1:export const answer = 42')
    expect(text(await run(grepTool, { pattern: 'nothing-here' }))).toBe('No matches found.')
  })
})

describe('shell', () => {
  const shell = detectShell()
  const tool = createShellTool(shell)

  it('runs a command in the working directory and reports the exit code', async () => {
    const command = shell.dialect === 'powershell' ? 'Write-Output "中文输出 $(Get-Location)"' : 'echo "中文输出 $(pwd)"'
    const result = await run(tool, { command })
    expect(result.isError).toBe(false)
    expect(text(result)).toContain('中文输出')
    expect(text(result)).toContain('Exit code: 0')
  })

  it('passes quotes through unchanged', async () => {
    const result = await run(tool, { command: `echo 'single "double" quotes'` })
    expect(text(result)).toContain('single "double" quotes')
  })

  it('marks non-zero exits as errors', async () => {
    const result = await run(tool, { command: 'exit 3' })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('Exit code: 3')
  })

  it('runs background jobs, reports their output and completion', async () => {
    const jobs = new JobManager()
    const exited = new Promise<number | null>((resolve) => {
      jobs.onExit = (job) => resolve(job.exitCode)
    })
    const background = createShellTool(shell, jobs)
    const started = await run(background, { command: 'node -e "console.log(\'job-output\')"', run_in_background: true })
    expect(text(started)).toContain('Started background job job1')
    expect(await exited).toBe(0)
    const [output, , list] = jobTools(jobs)
    expect(text(await run(output!, { id: 'job1' }))).toContain('job-output')
    expect(text(await run(output!, { id: 'job1' }))).toContain('(no new output)')
    expect(text(await run(list!, {}))).toContain('exited 0')
    jobs.dispose()
  })

  it('kills commands that exceed the timeout', async () => {
    const command = shell.dialect === 'powershell' ? 'Start-Sleep -Seconds 30' : 'sleep 30'
    const result = await run(tool, { command, timeout_ms: 1500 })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('timed out')
  })
})
