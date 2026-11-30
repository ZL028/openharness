#!/usr/bin/env node
import { createInterface } from 'node:readline/promises'
import { styleText } from 'node:util'
import type { PermissionMode } from '@openharness/core'
import { Command } from 'commander'
import { loadEnvFiles, resolveConfig, type CliOptions, type RunConfig } from './config.ts'
import { createTerminalApprover, TerminalRenderer } from './render.ts'
import { createRuntime, sessionStore, type Runtime } from './runtime.ts'

interface SessionOptions extends CliOptions {
  resume?: string
  continue?: boolean
}

loadEnvFiles()

const program = new Command()
  .name('openharness')
  .description('OpenHarness — a general-purpose agent that works on your computer, powered by DeepSeek')
  .version('0.1.0')

function withRunOptions(command: Command): Command {
  return command
    .option('-C, --cwd <dir>', '工作目录（默认当前目录）')
    .option('-m, --model <model>', '模型（默认 deepseek-flash）')
    .option('-e, --effort <effort>', '思考强度：low | high | max（默认 high）')
    .option('--no-thinking', '关闭思考模式')
    .option('--mode <mode>', '权限模式：read-only | workspace-write | full-access（默认 workspace-write）')
    .option('--approval <policy>', '审批策略：ask | never（交互终端默认 ask，否则 never）')
    .option('--hide-thinking', '不显示思考过程')
    .option('-r, --resume <id>', '恢复指定会话')
    .option('-c, --continue', '继续当前目录下最近的会话')
}

withRunOptions(program.command('run'))
  .description('无界面执行一个任务，完成后退出')
  .argument('[prompt...]', '任务描述；省略时从标准输入读取')
  .action(async (parts: string[], options: SessionOptions) => {
    const prompt = parts.join(' ').trim() || (process.stdin.isTTY ? '' : (await readStdin()).trim())
    if (!prompt) throw new Error('请提供任务描述，例如：openharness run "列出当前目录的文件"')
    const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY)
    const config = resolveConfig(options, interactive)
    const { runtime, renderer, setController } = start(config, options, interactive)
    const controller = new AbortController()
    setController(controller)
    const result = await runtime.agent.runTurn(prompt, { signal: controller.signal })
    renderer.notice(styleText('gray', `会话 ${runtime.session.id} · 继续对话：openharness run -r ${runtime.session.id} "..."`))
    process.exitCode = result.reason === 'completed' ? 0 : 1
  })

withRunOptions(program.command('chat'))
  .description('交互式多轮对话（/exit 退出，/mode <模式> 切换权限模式）')
  .action(async (options: SessionOptions) => {
    if (!process.stdin.isTTY) throw new Error('chat 需要交互式终端；非交互场景请使用 run')
    const config = resolveConfig(options, true)
    const { runtime, renderer, setController } = start(config, options, true)
    renderer.notice(styleText('gray', '输入任务开始对话；执行中按 Ctrl+C 取消本轮，空闲时按 Ctrl+C 或输入 /exit 退出。'))
    for (;;) {
      const line = await ask(styleText('green', '› '))
      if (line === null) break
      const text = line.trim()
      if (!text) continue
      if (text === '/exit' || text === '/quit') break
      if (text.startsWith('/mode')) {
        const mode = text.split(/\s+/)[1] as PermissionMode | undefined
        if (mode === 'read-only' || mode === 'workspace-write' || mode === 'full-access') {
          runtime.permissions.mode = mode
          renderer.notice(styleText('gray', `权限模式：${mode}`))
        } else renderer.notice(styleText('yellow', '用法：/mode read-only | workspace-write | full-access'))
        continue
      }
      const controller = new AbortController()
      setController(controller)
      await runtime.agent.runTurn(text, { signal: controller.signal })
      setController(undefined)
    }
    renderer.notice(styleText('gray', `会话 ${runtime.session.id} 已保存`))
  })

program
  .command('sessions')
  .description('列出最近的会话')
  .option('-n, --limit <n>', '显示数量', '20')
  .action((options: { limit: string }) => {
    const sessions = sessionStore().list().slice(0, Number(options.limit) || 20)
    if (sessions.length === 0) return console.log('还没有会话。')
    for (const s of sessions) {
      console.log(`${styleText('cyan', s.id)}  ${styleText('gray', new Date(s.updatedAt).toLocaleString('zh-CN', { hour12: false }))}  ${s.title || '(无标题)'}`)
      console.log(styleText('gray', `    ${s.cwd}`))
    }
  })

function start(config: RunConfig, options: SessionOptions, interactive: boolean) {
  const renderer = new TerminalRenderer({ showThinking: config.showThinking })
  let controller: AbortController | undefined
  let interrupts = 0
  const cancel = () => controller?.abort()
  process.on('SIGINT', () => {
    if (!controller || controller.signal.aborted || ++interrupts > 1) process.exit(130)
    renderer.notice(styleText('yellow', '正在取消…（再按一次 Ctrl+C 强制退出）'))
    cancel()
  })
  const runtime: Runtime = createRuntime({
    config,
    ...(options.resume ? { resume: options.resume } : {}),
    ...(options.continue ? { continueLatest: true } : {}),
    ...(interactive && config.approval === 'ask' ? { approvalHandler: createTerminalApprover(renderer, cancel) } : {}),
    onEvent: (event) => renderer.handle(event),
    onRetry: ({ attempt, delayMs, error }) =>
      renderer.notice(styleText('yellow', `请求失败，${Math.round(delayMs / 1000)}s 后重试（第 ${attempt} 次）：${error instanceof Error ? error.message : String(error)}`)),
  })
  renderer.notice(
    styleText('gray', `${runtime.resumed ? '恢复会话' : '新会话'} ${runtime.session.id} · ${config.model} · 思考 ${config.thinking ? config.effort : '关'} · ${config.mode} · 审批 ${config.approval}\n目录 ${runtime.session.meta.cwd}`),
  )
  return {
    runtime,
    renderer,
    setController(next: AbortController | undefined) {
      controller = next
      interrupts = 0
    },
  }
}

async function ask(question: string): Promise<string | null> {
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  const interrupt = new AbortController()
  rl.on('SIGINT', () => interrupt.abort())
  try {
    return await rl.question(question, { signal: interrupt.signal })
  } catch {
    return null
  } finally {
    rl.close()
  }
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks).toString('utf8')
}

program.parseAsync().catch((error: unknown) => {
  console.error(styleText('red', error instanceof Error ? error.message : String(error)))
  process.exit(1)
})
